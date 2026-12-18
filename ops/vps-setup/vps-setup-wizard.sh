#!/usr/bin/env bash
#
# Interactive first-time VPS setup wizard for account-disks (ticket #62,
# spec #21).
#
# Walks a human through the one-time manual setup (decision #13) that turns
# a clean Ubuntu VPS into a ready-to-start deployment directory: deployment
# user, Docker, /opt/account-disks with the data bind mount, deployment
# files, the mode-600 .env with the Telegram secrets, the DNS check, and
# the first-start instructions. The reference document with the same order
# is docs/vps-first-setup.md; the deployment layout itself is
# docs/deployment.md.
#
# Run it ON the VPS, as root, over SSH:
#
#   scp ops/vps-setup/vps-setup-wizard.sh root@VPS:/root/
#   ssh root@VPS
#   bash /root/vps-setup-wizard.sh            # interactive run
#   bash /root/vps-setup-wizard.sh --dry-run  # print the plan only
#
# The wizard is idempotent-safe: every step checks the current state and
# skips what is already done, so re-running it after an interruption is
# fine. It never starts the stack and never prints a secret value back:
# the first `docker compose up -d` is a deliberate human decision at the
# very end.
#
# Structure follows the /wizard skill template (stage-by-stage progress,
# confirmation gates, hidden secret entry, closing summary), adapted for a
# headless server: no browser opening, no GitHub CLI, and .env values are
# written UNQUOTED because every value this wizard accepts is validated to
# a simple character set, and unquoted values parse identically in every
# docker compose version (older env_file parsers do not strip quotes).

set -euo pipefail

# ──────────────────────────────────────────────────────────────────────────
# Wizard library: consistent UX (adapted from the /wizard skill template).
# ──────────────────────────────────────────────────────────────────────────

if [[ -t 1 ]] && command -v tput >/dev/null 2>&1 && [[ "$(tput colors 2>/dev/null || echo 0)" -ge 8 ]]; then
  BOLD=$(tput bold || true); DIM=$(tput dim || printf '\033[2m'); RESET=$(tput sgr0 || true)
  BLUE=$(tput setaf 4 || true); GREEN=$(tput setaf 2 || true); YELLOW=$(tput setaf 3 || true)
else
  BOLD=""; DIM=""; RESET=""; BLUE=""; GREEN=""; YELLOW=""
fi

# Author sets this at the top of the stages section.
TOTAL_STAGES=0

_STAGE_INDEX=0
WRITTEN_ENV=()    # KEYs written to ENV_FILE this run
SKIPPED=()        # things we could not or did not do (listed in the summary)

# _clear wipes the terminal so only the current step is on screen. No-op when
# output isn't a terminal, so piped logs stay readable.
_clear() {
  [[ -t 1 ]] || return 0
  if command -v tput >/dev/null 2>&1 && tput clear 2>/dev/null; then return 0; fi
  printf '\033[2J\033[3J\033[H'
}

# banner "Title" shows the opening frame: what this wizard does.
banner() {
  _clear
  printf '\n%s%s  %s%s\n' "$BOLD" "$BLUE" "$1" "$RESET"
  printf '%s  %s stages%s\n\n' "$DIM" "$TOTAL_STAGES" "$RESET"
  printf '%s  Этот мастер запускается НА самом VPS под root по SSH. Он ведёт\n' "$DIM"
  printf '  по шагам и сохраняет значения, поэтому прерванный запуск можно\n'
  printf '  повторить: выполненные шаги будут пропущены.%s\n' "$RESET"
  pause "Готовы начать?"
}

# stage "Name" clears the screen, then announces a stage and shows progress.
# Clearing keeps only the current step on screen.
stage() {
  _clear
  _STAGE_INDEX=$((_STAGE_INDEX + 1))
  printf '\n%s%s▸ Шаг %s/%s · %s%s\n' \
    "$BOLD" "$BLUE" "$_STAGE_INDEX" "$TOTAL_STAGES" "$1" "$RESET"
}

# say "..." prints a plain instruction line.
say()  { printf '  %s\n' "$1"; }
# step "..." is a numbered-feeling action the human takes.
step() { printf '  %s•%s %s\n' "$BLUE" "$RESET" "$1"; }
note() { printf '  %s%s%s\n' "$DIM" "$1" "$RESET"; }
warn() { printf '  %s⚠ %s%s\n' "$YELLOW" "$1" "$RESET"; }

# pause "msg" waits for the human to confirm they've done the manual part.
pause() {
  printf '  %s%s%s ' "$DIM" "${1:-Нажмите Enter, чтобы продолжить}" "$RESET"
  read -r _ || true
}

# confirm "question" is a y/N gate; returns success on yes.
confirm() {
  local reply=""
  printf '  %s? %s [y/N] ' "$YELLOW" "$1"
  read -r reply || true
  [[ "$reply" =~ ^[Yy] ]]
}

# _existing KEY: current value of KEY in ENV_FILE, if any, with write_env's
# plain unquoted dotenv value undone.
_existing() {
  [[ -f "$ENV_FILE" ]] || return 1
  local line value
  line=$(grep -E "^${1}=" "$ENV_FILE" | tail -n1) || return 1
  value="${line#*=}"
  printf '%s' "$value"
}

# ask KEY "Prompt" reads a value into $KEY. Offers the existing .env value
# as the default on re-runs (Enter keeps it), which is what makes the
# secrets stage idempotent. Visible input (non-secret), edited with
# Readline. Fails at EOF with no input.
ask() {
  local key="$1" prompt="$2" current="" input="" s=$'\001' e=$'\002' p rc=0
  current=$(_existing "$key" || true)
  # Readline needs the colour codes wrapped in \001..\002 to place the cursor.
  p="  $s$BOLD$e$prompt$s$RESET$e "
  [[ -n "$current" ]] && p+="${s}${DIM}${e}[Enter оставит текущее]${s}${RESET}${e} "
  read -e -r -p "$p" input || rc=1
  if (( rc )) && [[ -z "$input" ]]; then return 1; fi
  [[ -z "$input" && -n "$current" ]] && input="$current"
  printf -v "$key" '%s' "$input"
}

# ask_secret KEY "Prompt" is like ask, but input is hidden and never echoed.
ask_secret() {
  local key="$1" prompt="$2" current="" input="" rc=0
  current=$(_existing "$key" || true)
  if [[ -n "$current" ]]; then
    printf '  %s%s%s %s[Enter оставит текущее]%s ' "$BOLD" "$prompt" "$RESET" "$DIM" "$RESET"
  else
    printf '  %s%s%s ' "$BOLD" "$prompt" "$RESET"
  fi
  read -rs input || rc=1
  printf '\n'
  if (( rc )) && [[ -z "$input" ]]; then return 1; fi
  [[ -z "$input" && -n "$current" ]] && input="$current"
  printf -v "$key" '%s' "$input"
}

# ENV_FILE is the deployment .env this wizard maintains (set in constants).
# write_env KEY VALUE upserts KEY=VALUE into ENV_FILE and sets $KEY.
# Idempotent. Creates ENV_FILE at mode 0600; keeps an existing file's mode.
# Values are written UNQUOTED on purpose: the wizard validates every value
# to a simple character set, and unquoted values are parsed identically by
# all docker compose versions (see the header note).
write_env() {
  local key="$1" value="$2" tmp
  [[ -e "$ENV_FILE" ]] || (umask 077 && : > "$ENV_FILE")
  tmp=$(mktemp)
  grep -vE "^${key}=" "$ENV_FILE" > "$tmp" || true
  printf '%s=%s\n' "$key" "$value" >> "$tmp"
  cat "$tmp" > "$ENV_FILE"
  rm -f "$tmp"
  chmod 600 "$ENV_FILE"
  printf -v "$key" '%s' "$value"
  WRITTEN_ENV+=("$key")
  printf '  %s✓ записано%s %s → %s (значение не показывается)\n' \
    "$GREEN" "$RESET" "$key" "$ENV_FILE"
}

# finish shows a closing summary of everything configured.
finish() {
  _clear
  printf '\n%s%s  ✓ Подготовка завершена%s\n' "$BOLD" "$GREEN" "$RESET"
  if (( ${#WRITTEN_ENV[@]} )); then
    note "записано значений в ${ENV_FILE}: ${WRITTEN_ENV[*]} (значения не показываются)"
  fi
  if (( ${#SKIPPED[@]} )); then
    printf '\n'; warn "осталось сделать вручную:"
    for skipped_item in "${SKIPPED[@]}"; do note "  - $skipped_item"; done
  fi
  printf '\n'
}

# ──────────────────────────────────────────────────────────────────────────
# STAGES: the eight steps of the first-time setup.
# ──────────────────────────────────────────────────────────────────────────

# Deployment constants (docs/deployment.md pins this layout).
DEPLOYMENT_DIR="/opt/account-disks"
DATA_DIR="$DEPLOYMENT_DIR/data"
# The app container runs as the unprivileged node user with uid/gid 1000.
CONTAINER_USER_ID=1000
CONTAINER_GROUP_ID=1000
ENV_FILE="$DEPLOYMENT_DIR/.env"
DEFAULT_DEPLOY_USER="account-disks"
# The repository to clone when no checkout exists on the VPS.
REPOSITORY_URL_DEFAULT="https://github.com/vladpap/account-disks.git"
# Files the deployment directory needs (docs/deployment.md).
DEPLOYMENT_FILES=("docker-compose.yml" "Caddyfile" ".env.example")

# Timeout in seconds for the two external network requests the server
# check makes (public-IP lookup, reachability probe): a hung request
# must not hold the interactive wizard open.
EXTERNAL_REQUEST_TIMEOUT_SECONDS=10

# Minimum recommended resources for the documented 2–4 GB VPS guidance
# (spec #21, card #8): below these the wizard warns but continues, since
# a smaller server may still run the stack with less headroom.
MIN_RECOMMENDED_FREE_DISK_GB=5
MIN_RECOMMENDED_MEMORY_MB=1800

STAGE_TITLES=(
  "Проверка сервера и подготовленности"
  "Пользователь развёртывания"
  "Docker и docker compose"
  "Каталоги /opt/account-disks"
  "Файлы развёртывания"
  "Секреты и .env (режим 600)"
  "DNS-запись домена"
  "Итоги и первый запуск"
)
STAGE_SUMMARIES=(
  "Ubuntu, root, свободный диск, память, сеть"
  "создать пользователя (или подтвердить существующего), sudo и группа docker"
  "установить Docker, если его нет, и включить службу"
  "создать каталог развёртывания и data с владельцем 1000:1000"
  "положить docker-compose.yml, Caddyfile, .env.example из чекаута или клонировать репозиторий"
  "собрать токен бота, ID группы, ID администратора и домен; .env с режимом 600"
  "проверить, что A-запись домена указывает на этот VPS (иначе Let's Encrypt не сработает)"
  "чек-лист, команда первого запуска docker compose up -d и проверка /health"
)
# The values the wizard collects (printed by --dry-run).
COLLECTED_VALUES=(
  "TELEGRAM_BOT_TOKEN — токен бота из @BotFather (секрет, ввод скрыт)"
  "TELEGRAM_GROUP_CHAT_ID — ID группы (отрицательное число) или @username"
  "ADMIN_TELEGRAM_ID — ваш числовой Telegram ID (первый администратор)"
  "APP_DOMAIN — поддомен второго уровня, например disks.example.com"
)

# ── Value validators. Every value the wizard writes to .env must pass one
# of these before it is accepted, which is what makes the unquoted .env
# format safe and lets the wizard refuse typos.

# Each validator is passed by name to prompt_until_valid_secret /
# prompt_until_valid_public, so shellcheck cannot see a direct call.

# shellcheck disable=SC2329
is_valid_bot_token() {
  # BotFather tokens look like 123456789:AA... (digits, colon, url-safe chars).
  [[ "$1" =~ ^[0-9]{5,}:[A-Za-z0-9_-]{20,}$ ]]
}

# shellcheck disable=SC2329
is_valid_chat_id() {
  # .env.example: a negative integer (group/supergroup id) or @username.
  [[ "$1" =~ ^-[0-9]+$ || "$1" =~ ^@[A-Za-z0-9_]{5,}$ ]]
}

# shellcheck disable=SC2329
is_valid_telegram_user_id() {
  [[ "$1" =~ ^[0-9]{5,}$ ]]
}

# shellcheck disable=SC2329
is_valid_domain() {
  # A second-level domain such as disks.example.com (at least one dot).
  [[ "$1" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$ ]]
}

# prompt_until_valid_secret KEY PROMPT VALIDATOR_FUNCTION
# Prompts with hidden input until the value passes the validator.
prompt_until_valid_secret() {
  local key="$1" prompt="$2" validator="$3" value=""
  while true; do
    ask_secret "$key" "$prompt" || return 1
    value="${!key}"
    if [[ -z "$value" ]]; then
      warn "нужно непустое значение — попробуйте ещё раз"
      continue
    fi
    if "$validator" "$value"; then return 0; fi
    warn "неверный формат значения — попробуйте ещё раз"
  done
}

# prompt_until_valid_public KEY PROMPT VALIDATOR_FUNCTION
# Like prompt_until_valid_secret, but input is visible.
prompt_until_valid_public() {
  local key="$1" prompt="$2" validator="$3" value=""
  while true; do
    ask "$key" "$prompt" || return 1
    value="${!key}"
    if [[ -z "$value" ]]; then
      warn "нужно непустое значение — попробуйте ещё раз"
      continue
    fi
    if "$validator" "$value"; then return 0; fi
    warn "неверный формат значения — попробуйте ещё раз"
  done
}

# detect_public_ipv4 prints the VPS public IPv4 address, or fails. Tries an
# external echo service first; falls back to the default route's source
# address (which may be private behind NAT).
detect_public_ipv4() {
  local address="" endpoint=""
  for endpoint in "https://api.ipify.org" "https://ifconfig.me/ip"; do
    if address=$(curl -fsS --max-time "$EXTERNAL_REQUEST_TIMEOUT_SECONDS" "$endpoint" 2>/dev/null) \
      && [[ "$address" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then
      printf '%s' "$address"
      return 0
    fi
  done
  address=$(ip -4 route get 1.1.1.1 2>/dev/null \
    | awk '{for (field_index = 1; field_index < NF; field_index++) if ($field_index == "src") print $(field_index + 1)}')
  if [[ -n "$address" ]]; then
    printf '%s' "$address"
    return 0
  fi
  return 1
}

# resolve_domain_ipv4 prints the first A record of the domain, or fails.
# Uses dig when present, otherwise getent (always present on Ubuntu).
resolve_domain_ipv4() {
  local domain="$1" resolved=""
  if command -v dig >/dev/null 2>&1; then
    resolved=$(dig +short A "$domain" 2>/dev/null | grep -E '^[0-9.]+$' | head -n1 || true)
  else
    resolved=$(getent ahostsv4 "$domain" 2>/dev/null | awk '{print $1; exit}' || true)
  fi
  [[ -n "$resolved" ]] || return 1
  printf '%s' "$resolved"
}

# ── Stage 1: server check ─────────────────────────────────────────────────

stage_server_check() {
  stage "${STAGE_TITLES[0]}"
  say "Проверяю, что этот сервер подходит для первой настройки."

  # Operating system: the setup targets a clean Ubuntu VPS.
  if [[ ! -r /etc/os-release ]]; then
    warn "/etc/os-release не найден — не похоже на Ubuntu. Продолжаю, но осторожно."
  elif ! grep -q '^ID=ubuntu' /etc/os-release; then
    warn "это не Ubuntu ($(grep '^ID=' /etc/os-release || true)). Продолжаю, но шаги могут отличаться."
  else
    local ubuntu_version="" ubuntu_major_version=""
    # shellcheck source=/dev/null
    ubuntu_version=$(. /etc/os-release && echo "${VERSION_ID:-unknown}")
    say "Ubuntu ${ubuntu_version} — подходит."
    ubuntu_major_version="${ubuntu_version%%.*}"
    if [[ "$ubuntu_major_version" =~ ^[0-9]+$ ]] && (( ubuntu_major_version < 22 )); then
      warn "Ubuntu ${ubuntu_version} старее 22.04 — поддерживается, но проверьте обновления безопасности."
    fi
  fi

  # Free disk: the Docker images plus one year of logs need headroom.
  local free_disk_gb=""
  free_disk_gb=$(df -BG --output=avail / 2>/dev/null | tail -n1 | tr -dc '0-9' || true)
  if [[ -n "$free_disk_gb" ]] && (( free_disk_gb < MIN_RECOMMENDED_FREE_DISK_GB )); then
    warn "свободно всего ~${free_disk_gb} ГБ на /. Рекомендуется минимум ${MIN_RECOMMENDED_FREE_DISK_GB} ГБ."
  else
    say "Свободного места на диске достаточно (~${free_disk_gb:-?} ГБ)."
  fi

  # Memory: the product targets a 2-4 GB VPS (spec #21, card #8).
  local memory_mb=""
  memory_mb=$(awk '/MemTotal/ {print int($2 / 1024)}' /proc/meminfo 2>/dev/null || true)
  if [[ -n "$memory_mb" ]] && (( memory_mb < MIN_RECOMMENDED_MEMORY_MB )); then
    warn "оперативной памяти ~${memory_mb} МБ — меньше рекомендованных 2 ГБ. Продолжаю."
  else
    say "Оперативной памяти достаточно (~${memory_mb:-?} МБ)."
  fi

  # Network: needed later for Docker install, DNS, and Let's Encrypt.
  if curl -fsS --max-time "$EXTERNAL_REQUEST_TIMEOUT_SECONDS" https://ubuntu.com >/dev/null 2>&1; then
    say "Сеть работает (внешний HTTPS-запрос успешен)."
  else
    warn "внешняя сеть не проверяется — установка Docker и DNS могут не сработать."
  fi

  pause "Всё в порядке? Enter — продолжить."
}

# ── Stage 2: deployment user ──────────────────────────────────────────────

stage_deployment_user() {
  stage "${STAGE_TITLES[1]}"
  say "Стек будет запускаться под отдельным непривилегированным пользователем"
  say "(docs/deployment.md: «on the VPS, as the deploy user»)."

  local deploy_user=""
  ask deploy_user "Имя пользователя развёртывания [${DEFAULT_DEPLOY_USER}]:"
  deploy_user="${deploy_user:-$DEFAULT_DEPLOY_USER}"

  if id "$deploy_user" >/dev/null 2>&1; then
    say "Пользователь ${deploy_user} уже существует."
    if ! confirm "Используем его?"; then
      warn "Остановите мастер, выберите другое имя или удалите пользователя вручную, и запустите снова."
      exit 1
    fi
  else
    if ! confirm "Создать пользователя ${deploy_user} с паролем и доступом sudo?"; then
      exit 1
    fi
    adduser --disabled-password --gecos "" "$deploy_user"
    passwd "$deploy_user"
    usermod -aG sudo "$deploy_user"
    say "Пользователь ${deploy_user} создан, добавлен в группу sudo."
  fi

  # Optional: an SSH public key so the human can log in as this user later.
  local ssh_public_key=""
  if confirm "Добавить SSH-ключ для входа под этим пользователем?"; then
    ask ssh_public_key "Вставьте содержимое публичного ключа (одна строка, начинается с ssh-):"
    if [[ "$ssh_public_key" =~ ^(ssh-(rsa|ed25519|dss)|ecdsa-sha2-[A-Za-z0-9]+) ]]; then
      install -d -m 700 -o "$deploy_user" -g "$deploy_user" "/home/$deploy_user/.ssh"
      local authorized_keys_file="/home/$deploy_user/.ssh/authorized_keys"
      touch "$authorized_keys_file"
      if ! grep -qxF "$ssh_public_key" "$authorized_keys_file"; then
        printf '%s\n' "$ssh_public_key" >> "$authorized_keys_file"
      fi
      chown "$deploy_user:$deploy_user" "$authorized_keys_file"
      chmod 600 "$authorized_keys_file"
      say "Ключ добавлен в ${authorized_keys_file}."
    else
      warn "строка не похожа на публичный ключ — шаг пропущен."
      SKIPPED+=("SSH-ключ пользователя ${deploy_user} не добавлен")
    fi
  else
    note "Ключ пропущен; вход по паролю или добавьте ключ позже вручную."
  fi

  DEPLOY_USER="$deploy_user"
  say "Пользователь развёртывания: ${DEPLOY_USER}."
}

# ── Stage 3: Docker ───────────────────────────────────────────────────────

stage_docker() {
  stage "${STAGE_TITLES[2]}"
  say "Проверяю Docker и плагин compose."

  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    say "Docker уже установлен: $(docker --version)."
    say "Compose: $(docker compose version --short)."
  else
    warn "Docker (или compose) не найден."
    if ! confirm "Установить Docker официальным скриптом get.docker.com?"; then
      SKIPPED+=("Docker не установлен — установите его и запустите мастер снова")
      return 0
    fi
    if ! command -v curl >/dev/null 2>&1; then
      apt-get update -qq
      apt-get install -y -qq curl
    fi
    curl -fsSL https://get.docker.com | sh
    systemctl enable --now docker
    say "Docker установлен: $(docker --version)."
  fi

  # The deployment user must reach the Docker daemon without sudo.
  if ! getent group docker >/dev/null 2>&1; then
    groupadd docker
  fi
  if grep -qw docker <<< "$(id -nG "$DEPLOY_USER")"; then
    say "Пользователь ${DEPLOY_USER} уже в группе docker."
  else
    usermod -aG docker "$DEPLOY_USER"
    say "Пользователь ${DEPLOY_USER} добавлен в группу docker."
    note "Группа применится после нового входа ${DEPLOY_USER} в систему."
  fi

  pause "Enter — продолжить."
}

# ── Stage 4: directories ──────────────────────────────────────────────────

stage_directories() {
  stage "${STAGE_TITLES[3]}"
  say "Создаю каталог развёртывания и data bind mount (docs/deployment.md)."

  install -d -m 755 "$DEPLOYMENT_DIR"
  say "${DEPLOYMENT_DIR} — готов."

  # The data directory must be writable by the container user (uid 1000).
  install -d -m 755 "$DATA_DIR"
  local current_owner=""
  current_owner=$(stat -c '%u:%g' "$DATA_DIR")
  if [[ "$current_owner" == "${CONTAINER_USER_ID}:${CONTAINER_GROUP_ID}" ]]; then
    say "${DATA_DIR} уже принадлежит ${CONTAINER_USER_ID}:${CONTAINER_GROUP_ID}."
  else
    chown "${CONTAINER_USER_ID}:${CONTAINER_GROUP_ID}" "$DATA_DIR"
    say "${DATA_DIR}: владелец изменён на ${CONTAINER_USER_ID}:${CONTAINER_GROUP_ID}."
  fi

  # The deployment directory itself belongs to the deploy user: they edit
  # .env and the deployment files daily. (data/ keeps its numeric owner.)
  chown "$DEPLOY_USER:$DEPLOY_USER" "$DEPLOYMENT_DIR"
  say "${DEPLOYMENT_DIR} принадлежит ${DEPLOY_USER}."

  pause "Enter — продолжить."
}

# ── Stage 5: deployment files ─────────────────────────────────────────────

# copy_deployment_files_from SOURCE_DIR copies the required files into the
# deployment directory, asking before overwriting anything that exists.
copy_deployment_files_from() {
  local source_dir="$1" file_name="" target_path=""
  for file_name in "${DEPLOYMENT_FILES[@]}"; do
    if [[ ! -f "$source_dir/$file_name" ]]; then
      warn "в ${source_dir} нет файла ${file_name} — источник не подходит."
      return 1
    fi
  done
  for file_name in "${DEPLOYMENT_FILES[@]}"; do
    target_path="$DEPLOYMENT_DIR/$file_name"
    if [[ -e "$target_path" ]]; then
      if cmp -s "$source_dir/$file_name" "$target_path"; then
        say "${file_name} уже на месте (совпадает)."
        continue
      fi
      if confirm "${file_name} уже существует и отличается. Заменить версией из ${source_dir}?"; then
        install -m 644 "$source_dir/$file_name" "$target_path"
        chown "$DEPLOY_USER:$DEPLOY_USER" "$target_path"
        say "${file_name} обновлён."
      else
        say "${file_name} оставлен без изменений."
      fi
    else
      install -m 644 "$source_dir/$file_name" "$target_path"
      chown "$DEPLOY_USER:$DEPLOY_USER" "$target_path"
      say "${file_name} скопирован."
    fi
  done
  return 0
}

stage_deployment_files() {
  stage "${STAGE_TITLES[4]}"
  say "Каталогу ${DEPLOYMENT_DIR} нужны docker-compose.yml, Caddyfile и .env.example"
  say "(из репозитория; secrets в них нет — .env мы создадим отдельно)."

  local checkout_dir="" source_dir=""
  ask checkout_dir "Путь к чекауту репозитория на этом сервере (Enter — клонировать):"

  if [[ -n "$checkout_dir" ]] && [[ -d "$checkout_dir" ]]; then
    if copy_deployment_files_from "$checkout_dir"; then
      source_dir="$checkout_dir"
    fi
  fi

  # No usable checkout: clone the repository instead.
  if [[ -z "${source_dir:-}" ]]; then
    if ! confirm "Клонировать репозиторий ${REPOSITORY_URL_DEFAULT}?"; then
      SKIPPED+=("Файлы развёртывания не скопированы — скопируйте docker-compose.yml, Caddyfile, .env.example вручную")
      return 0
    fi
    if ! command -v git >/dev/null 2>&1; then
      apt-get update -qq
      apt-get install -y -qq git
    fi
    checkout_dir="/root/account-disks"
    if [[ -d "$checkout_dir/.git" ]]; then
      say "Чекаут уже есть: ${checkout_dir}."
      git -C "$checkout_dir" pull --ff-only || warn "git pull не удался — использую текущее состояние."
    elif ! git clone --depth 1 "$REPOSITORY_URL_DEFAULT" "$checkout_dir"; then
      # A private repository needs credentials the wizard does not have.
      warn "клонирование не удалось (возможно, репозиторий приватный)."
      SKIPPED+=("Репозиторий не склонирован — скопируйте docker-compose.yml, Caddyfile, .env.example вручную (scp) и запустите мастер снова")
      return 0
    fi
    if copy_deployment_files_from "$checkout_dir"; then
      source_dir="$checkout_dir"
    else
      SKIPPED+=("Клонирование не помогло — скопируйте файлы вручную (scp) и запустите мастер снова")
      return 0
    fi
  fi

  # The .env itself is created in the secrets stage, never copied blindly.
  if [[ ! -e "$ENV_FILE" ]]; then
    (umask 077 && cp "$DEPLOYMENT_DIR/.env.example" "$ENV_FILE")
    chmod 600 "$ENV_FILE"
    chown "$DEPLOY_USER:$DEPLOY_USER" "$ENV_FILE"
    say ".env создан из .env.example (режим 600) — заполним на следующем шаге."
  else
    say ".env уже существует — существующие значения не трогаю."
  fi

  pause "Enter — продолжить."
}

# ── Stage 6: secrets and .env ─────────────────────────────────────────────

stage_secrets() {
  stage "${STAGE_TITLES[5]}"
  say "Собираю значения для ${ENV_FILE}. Ввод секретов скрыт, значения"
  say "не отображаются; файл хранится в режиме 600 (только владелец)."

  # The bot must already exist: creating it in BotFather is a human-only
  # step the wizard can only remind about.
  step "Если бот ещё не создан: Telegram → @BotFather → /newbot → имя → username."
  step "Скопируйте токен бота (выглядит как 123456789:AAE...). Это секрет."
  prompt_until_valid_secret TELEGRAM_BOT_TOKEN "Вставьте токен бота (скрытый ввод):" is_valid_bot_token
  write_env TELEGRAM_BOT_TOKEN "$TELEGRAM_BOT_TOKEN"

  step "Создайте группу, добавьте в неё бота и назначьте администратором"
  step "(бот отправляет уведомления в эту группу и проверяет членство)."
  step "Значение: ID группы (отрицательное число) или @username публичной группы."
  note "Числовой ID группы можно узнать, например, добавив в группу бота @getidsbot."
  prompt_until_valid_public TELEGRAM_GROUP_CHAT_ID "Вставьте ID группы или @username:" is_valid_chat_id
  write_env TELEGRAM_GROUP_CHAT_ID "$TELEGRAM_GROUP_CHAT_ID"

  step "ADMIN_TELEGRAM_ID — ваш личный числовой Telegram ID."
  step "Он становится первым администратором ТОЛЬКО при самом первом запуске"
  step "(один раз, пока таблица пользователей пуста — docs/deployment.md)."
  note "Свой ID можно узнать, например, у бота @userinfobot."
  prompt_until_valid_public ADMIN_TELEGRAM_ID "Вставьте ваш числовой Telegram ID:" is_valid_telegram_user_id
  write_env ADMIN_TELEGRAM_ID "$ADMIN_TELEGRAM_ID"

  step "APP_DOMAIN — поддомен второго уровня, который обслуживает Caddy"
  step "(например, disks.example.com). DNS проверим на следующем шаге."
  prompt_until_valid_public APP_DOMAIN "Вставьте домен:" is_valid_domain
  write_env APP_DOMAIN "$APP_DOMAIN"

  # Optional display name for the seeded administrator (default in the app).
  local admin_first_name=""
  ask admin_first_name "Отображаемое имя администратора (Enter — пропустить, будет «Администратор»):"
  if [[ -n "$admin_first_name" ]]; then
    write_env ADMIN_FIRST_NAME "$admin_first_name"
  fi

  chmod 600 "$ENV_FILE"
  chown "$DEPLOY_USER:$DEPLOY_USER" "$ENV_FILE"
  say "Права на .env: $(stat -c '%a' "$ENV_FILE") (должно быть 600)."

  pause "Enter — продолжить."
}

# ── Stage 7: DNS ──────────────────────────────────────────────────────────

stage_dns_check() {
  stage "${STAGE_TITLES[6]}"
  say "Let's Encrypt выдаст сертификат только если A-запись домена"
  say "${APP_DOMAIN} уже указывает на этот VPS. Проверяю."

  local vps_ip="" resolved_ip=""
  if ! vps_ip=$(detect_public_ipv4); then
    warn "не удалось определить публичный IP этого сервера — сравнение пропущено."
  else
    say "Публичный IP этого VPS: ${vps_ip}."
  fi

  if ! resolved_ip=$(resolve_domain_ipv4 "$APP_DOMAIN"); then
    warn "домен ${APP_DOMAIN} не резолвится."
    if [[ -n "${vps_ip:-}" ]]; then
      say "Создайте A-запись: ${APP_DOMAIN} → ${vps_ip} у вашего DNS-провайдера."
    fi
    SKIPPED+=("DNS ${APP_DOMAIN} не настроен — создайте A-запись и перезапустите мастер до первого запуска")
    if ! confirm "Продолжить, не исправляя DNS? (первый запуск тогда не выдаст сертификат)"; then
      say "Остановлено. Настройте DNS и запустите мастер снова — выполненные шаги будут пропущены."
      exit 1
    fi
    return 0
  fi

  say "Домен ${APP_DOMAIN} резолвится в: ${resolved_ip}."
  if [[ -n "${vps_ip:-}" ]] && [[ "$resolved_ip" != "$vps_ip" ]]; then
    warn "IP домена (${resolved_ip}) отличается от IP этого VPS (${vps_ip})."
    warn "Проверьте A-запись: должно быть ${APP_DOMAIN} → ${vps_ip}."
    if ! confirm "Продолжить, несмотря на несовпадение?"; then
      say "Остановлено. Исправьте DNS и запустите мастер снова."
      exit 1
    fi
    SKIPPED+=("DNS ${APP_DOMAIN} указывает не на этот VPS (${resolved_ip} вместо ${vps_ip})")
  else
    say "DNS в порядке: A-запись указывает на этот VPS."
  fi

  pause "Enter — продолжить."
}

# ── Stage 8: summary and first start ──────────────────────────────────────

stage_summary_and_first_start() {
  stage "${STAGE_TITLES[7]}"
  say "Готово. Чек-лист того, что сделано и что осталось:"
  echo
  note "  ✓ пользователь развёртывания: ${DEPLOY_USER}"
  note "  ✓ каталог ${DEPLOYMENT_DIR} (data: ${CONTAINER_USER_ID}:${CONTAINER_GROUP_ID})"
  note "  ✓ docker-compose.yml, Caddyfile, .env.example на месте"
  note "  ✓ ${ENV_FILE} заполнен (режим 600): TELEGRAM_BOT_TOKEN, TELEGRAM_GROUP_CHAT_ID,"
  note "    ADMIN_TELEGRAM_ID, APP_DOMAIN"
  echo
  say "Первый запуск — выполняется вручную, под пользователем развёртывания:"
  echo
  printf '    %ssu - %s -c '"'"'cd %s && docker compose up -d'"'"'%s\n' \
    "$BOLD" "$DEPLOY_USER" "$DEPLOYMENT_DIR" "$RESET"
  echo
  note "Если образ ещё не опубликован в GHCR (CD из тикета #61 ещё не разворачивался),"
  note "запустите сборку локально: docker compose up -d --build (тот же каталог)."
  note "Если репозиторий образов приватный: docker login ghcr.io (под ${DEPLOY_USER})."
  echo
  say "Проверка после запуска:"
  echo
  printf '    %scurl -i https://%s/health%s        # 200 {"status":"ok"}\n' "$DIM" "$APP_DOMAIN" "$RESET"
  printf '    %sdocker compose ps%s                 # оба контейнера Up\n' "$DIM" "$RESET"
  printf '    %sdocker compose logs -f app%s        # логи приложения (JSON)\n' "$DIM" "$RESET"
  echo
  note "Подробности: docs/deployment.md и docs/vps-first-setup.md в репозитории."

  pause "На этом всё. Enter — завершить."
}

# ── Dry-run plan printing ─────────────────────────────────────────────────

# print_plan prints what the wizard would do, without touching anything.
# Works without root and without a TTY, so it is safe to run anywhere.
print_plan() {
  printf 'План первой настройки VPS (режим --dry-run: ничего не выполняется)\n\n'
  printf 'Каталог развёртывания: %s\n' "$DEPLOYMENT_DIR"
  printf 'Файл секретов: %s (режим 600)\n' "$ENV_FILE"
  printf 'Файлы из репозитория: %s\n\n' "${DEPLOYMENT_FILES[*]}"
  local stage_index=0
  while (( stage_index < ${#STAGE_TITLES[@]} )); do
    printf '%s) %s\n   %s\n\n' \
      "$(( stage_index + 1 ))" "${STAGE_TITLES[$stage_index]}" "${STAGE_SUMMARIES[$stage_index]}"
    stage_index=$(( stage_index + 1 ))
  done
  printf 'Мастер соберёт значения:\n'
  for collected_value in "${COLLECTED_VALUES[@]}"; do
    printf '  - %s\n' "$collected_value"
  done
  printf '\nМастер НЕ выполняет: создание бота в BotFather, создание DNS-записи,'
  printf ' первый запуск стека.\n'
}

usage() {
  cat <<'USAGE'
Использование: bash vps-setup-wizard.sh [--dry-run | --help]

  (без аргументов)  интерактивная настройка VPS (запускать от root НА VPS)
  --dry-run         напечатать план шагов, ничего не меняя
  --help            эта справка

Подробности и ручной порядок шагов: docs/vps-first-setup.md.
USAGE
}

# ── Entry point ───────────────────────────────────────────────────────────

main() {
  case "${1:-}" in
    --help|-h) usage; exit 0 ;;
    --dry-run) print_plan; exit 0 ;;
    "") ;;
    *) printf 'Неизвестный аргумент: %s\n\n' "$1" >&2; usage >&2; exit 1 ;;
  esac

  if [[ "$(id -u)" -ne 0 ]]; then
    printf 'Этот мастер должен запускаться от root на VPS: sudo bash %s\n' "$0" >&2
    exit 1
  fi

  TOTAL_STAGES=${#STAGE_TITLES[@]}
  DEPLOY_USER="$DEFAULT_DEPLOY_USER"

  banner "Первая настройка VPS: account-disks"
  stage_server_check
  stage_deployment_user
  stage_docker
  stage_directories
  stage_deployment_files
  stage_secrets
  stage_dns_check
  stage_summary_and_first_start
  finish
}

main "$@"; exit