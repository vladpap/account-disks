#!/usr/bin/env bash
#
# setup-test-contour.sh — wizard for the manual test-contour steps
# (ticket #66, decision #15).
#
# Walks a human through everything only a human can do before the test
# contour acceptance: create the SECOND bot via @BotFather, create the
# test group, make the bot an administrator of it, find the group chat
# id, get the owner's Telegram user id (first administrator of the test
# database), point the DNS record for the test subdomain at the VPS,
# register the mini app for the test bot and pin its link in the test
# group, and prepare the test deployment directory
# (/opt/account-disks-test by default) with its .env at mode 0600.
#
# Run it ON THE VPS as the deploy user:
#
#   bash ops/test-contour/setup-test-contour.sh
#
# Values are written to <deployment directory>/.env (created at mode
# 0600). Re-runs offer the saved values as defaults, so it is safe to
# stop at any point and resume later. Pass --dry-run to print the
# stage plan without executing anything, or --help for usage. The
# library below this header is identical in every wizard generated
# from the /wizard skill template — do not hand-edit it.

set -euo pipefail

# ──────────────────────────────────────────────────────────────────────────
# Wizard library: delightful, consistent UX, identical across every wizard.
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
ENV_FILE="${ENV_FILE:-.env}"
WRITTEN_ENV=()    # KEYs written to ENV_FILE this run
WRITTEN_SECRET=() # secret NAMEs set this run
SKIPPED=()        # things we couldn't do (e.g. gh missing)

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
  printf '%s  You drive the browser; this wizard tells you exactly what to do and\n' "$DIM"
  printf '  captures the values you copy back. Stop any time with Ctrl-C and re-run\n'
  printf '  later, since it remembers values already saved.%s\n' "$RESET"
  pause "Ready to start?"
}

# stage "Name" clears the screen, then announces a stage and shows progress.
# Clearing keeps only the current step on screen.
stage() {
  _clear
  _STAGE_INDEX=$((_STAGE_INDEX + 1))
  printf '\n%s%s▸ Stage %s/%s · %s%s\n' \
    "$BOLD" "$BLUE" "$_STAGE_INDEX" "$TOTAL_STAGES" "$1" "$RESET"
}

# say "..." prints a plain instruction line.
say()  { printf '  %s\n' "$1"; }
# step "..." is a numbered-feeling action the human takes in the browser.
step() { printf '  %s•%s %s\n' "$BLUE" "$RESET" "$1"; }
note() { printf '  %s%s%s\n' "$DIM" "$1" "$RESET"; }
warn() { printf '  %s⚠ %s%s\n' "$YELLOW" "$1" "$RESET"; }

# open_url URL opens it in the human's browser, cross-platform incl. WSL.
open_url() {
  local url="$1"
  printf '  %s↗ opening%s %s\n' "$GREEN" "$RESET" "$url"
  { if   command -v wslview     >/dev/null 2>&1; then wslview "$url"
    elif command -v explorer.exe >/dev/null 2>&1; then explorer.exe "$url"
    elif command -v xdg-open    >/dev/null 2>&1; then xdg-open "$url"
    elif command -v open        >/dev/null 2>&1; then open "$url"
    else false; fi
  } >/dev/null 2>&1 || warn "couldn't open a browser, so visit it manually: $url"
}

# pause "msg" waits for the human to confirm they've done the manual part.
pause() {
  printf '  %s%s%s ' "$DIM" "${1:-Press Enter to continue}" "$RESET"
  read -r _ || true
}

# confirm "question" is a y/N gate; returns success on yes.
confirm() {
  local reply=""
  printf '  %s? %s [y/N] ' "$YELLOW" "$1"
  read -r reply || true
  [[ "$reply" =~ ^[Yy] ]]
}

# _existing KEY: current value of KEY in ENV_FILE, if any, with write_env's single
# quotes or a plain dotenv double-quoted value undone.
_existing() {
  [[ -f "$ENV_FILE" ]] || return 1
  local line value sq="'\\''"; line=$(grep -E "^${1}=" "$ENV_FILE" | tail -n1) || return 1
  value="${line#*=}"
  if [[ "$value" == \'*\' ]]; then value="${value:1:${#value}-2}"; value="${value//"$sq"/\'}"
  elif [[ "$value" == \"*\" ]]; then
    value="${value:1:${#value}-2}"
    [[ "$value" == *[\\\$\"]* ]] && return 1   # escapes, $ or ": can't decode safely; ask again
  fi
  printf '%s' "$value"
}

# ask KEY "Prompt" reads a value into $KEY. Offers the existing .env value as
# a default on re-runs (Enter keeps it). Visible input (non-secret), edited
# with Readline. Fails at EOF with no input.
ask() {
  local key="$1" prompt="$2" current input s=$'\001' e=$'\002' p rc=0
  current=$(_existing "$key" || true)
  # Readline needs the colour codes wrapped in \001..\002 to place the cursor.
  p="  $s$BOLD$e$prompt$s$RESET$e "
  [[ -n "$current" ]] && p+="$s$DIM$e[Enter keeps current]$s$RESET$e "
  read -e -r -p "$p" input || rc=1
  if (( rc )) && [[ -z "$input" ]]; then return 1; fi
  [[ -z "$input" && -n "$current" ]] && input="$current"
  printf -v "$key" '%s' "$input"
}

# ask_secret KEY "Prompt" is like ask, but input is hidden.
ask_secret() {
  local key="$1" prompt="$2" current input rc=0
  current=$(_existing "$key" || true)
  if [[ -n "$current" ]]; then
    printf '  %s%s%s %s[Enter keeps current]%s ' "$BOLD" "$prompt" "$RESET" "$DIM" "$RESET"
  else
    printf '  %s%s%s ' "$BOLD" "$prompt" "$RESET"
  fi
  read -rs input || rc=1
  printf '\n'
  if (( rc )) && [[ -z "$input" ]]; then return 1; fi
  [[ -z "$input" && -n "$current" ]] && input="$current"
  printf -v "$key" '%s' "$input"
}

# write_env KEY VALUE upserts KEY='VALUE' into ENV_FILE (replaces any existing
# line) and sets $KEY. Idempotent. Creates ENV_FILE at mode 0600; writes through
# a symlink and keeps an existing file's mode.
write_env() {
  local key="$1" value="$2" tmp sq="'\\''"
  [[ -e "$ENV_FILE" ]] || (umask 077 && : > "$ENV_FILE")
  tmp=$(mktemp)
  grep -vE "^${key}=" "$ENV_FILE" > "$tmp" || true
  printf "%s='%s'\n" "$key" "${value//\'/$sq}" >> "$tmp"
  cat "$tmp" > "$ENV_FILE"
  rm -f "$tmp"
  printf -v "$key" '%s' "$value"
  WRITTEN_ENV+=("$key")
  printf '  %s✓ wrote%s %s → %s\n' "$GREEN" "$RESET" "$key" "$ENV_FILE"
}

# set_secret NAME VALUE sets a GitHub Actions repo secret via gh. Falls back
# to a warning (and records it) if gh is unavailable or unauthenticated.
set_secret() {
  local name="$1" value="$2"
  if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    if printf '%s' "$value" | gh secret set "$name" >/dev/null 2>&1; then
      WRITTEN_SECRET+=("$name")
      printf '  %s✓ set%s GitHub secret %s\n' "$GREEN" "$RESET" "$name"
      return
    fi
  fi
  SKIPPED+=("GitHub secret $name (set it manually: gh secret set $name)")
  warn "skipped GitHub secret $name: gh not ready; set it later"
}

# set_var NAME VALUE sets a GitHub Actions repo variable (non-secret).
set_var() {
  local name="$1" value="$2"
  if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
    if gh variable set "$name" --body "$value" >/dev/null 2>&1; then
      printf '  %s✓ set%s GitHub variable %s\n' "$GREEN" "$RESET" "$name"
      return
    fi
  fi
  SKIPPED+=("GitHub variable $name")
  warn "skipped GitHub variable $name, gh not ready; set it later"
}

# finish clears, then shows a closing summary of everything configured.
finish() {
  _clear
  printf '\n%s%s  ✓ Setup complete%s\n' "$BOLD" "$GREEN" "$RESET"
  (( ${#WRITTEN_ENV[@]} ))    && note "wrote ${#WRITTEN_ENV[@]} value(s) to $ENV_FILE: ${WRITTEN_ENV[*]}"
  (( ${#WRITTEN_SECRET[@]} )) && note "set ${#WRITTEN_SECRET[@]} GitHub secret(s): ${WRITTEN_SECRET[*]}"
  if (( ${#SKIPPED[@]} )); then
    printf '\n'; warn "still to do by hand:"
    for s in "${SKIPPED[@]}"; do note "  - $s"; done
  fi
  printf '\n'
}

# ──────────────────────────────────────────────────────────────────────────
# STAGES: the manual steps of the test contour (ticket #66, decision #15).
# Console prompts are in Russian; the wizard library above stays English.
# ──────────────────────────────────────────────────────────────────────────

run_wizard() {

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
  cat <<'USAGE'
Использование: bash setup-test-contour.sh [--dry-run | --help]

Мастер ручной подготовки тестового контура (тикеты #66, решение #15):
второй бот в @BotFather, тестовая группа и права администратора боту,
id тест-группы, ваш Telegram id, тест-поддомен и DNS, mini app и
закреплённая ссылка в группе, каталог /opt/account-disks-test с .env
(режим 600). Запускается на VPS под пользователем деплоя.

  --dry-run         напечатать план шагов, ничего не меняя
  --help            эта справка

Повторный запуск безопасен: сохранённые значения .env предлагаются
как значения по умолчанию (Enter — оставить текущее).
USAGE
  exit 0
fi

# --dry-run prints the stage plan and exits without touching anything:
# a plan mode for operators who want to see the steps before running
# the wizard for real.
if [[ "${1:-}" == "--dry-run" ]]; then
  echo "Тестовый контур — план ручных шагов (ничего не выполняется):"
  echo "  1. Каталог тестового контура на VPS (по умолчанию /opt/account-disks-test)"
  echo "  2. Второй бот через @BotFather → TELEGRAM_BOT_TOKEN"
  echo "  3. Тестовая группа в Telegram"
  echo "  4. Бот в группе и права администратора"
  echo "  5. id тест-группы → TELEGRAM_GROUP_CHAT_ID (запрос к Telegram API)"
  echo "  6. Ваш Telegram id → ADMIN_TELEGRAM_ID (первый администратор)"
  echo "  7. Тест-поддомен и DNS-запись → TEST_APP_DOMAIN"
  echo "  8. Mini App тест-бота (/newapp) и закреплённая ссылка t.me/<bot>/<app>"
  echo "  9. Файлы развёртывания и .env (режим 600)"
  exit 0
fi

TOTAL_STAGES=9

# The deployment directory and its .env: asked in stage 1, then the
# write target of every value captured afterwards (re-runs offer saved
# values as defaults through _existing).
DEPLOYMENT_DIR="/opt/account-disks-test"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TELEGRAM_API="https://api.telegram.org"
# Timeout in seconds for the single Telegram API call below; a hung
# request must not hold the wizard open (same pattern as the sibling
# ops scripts, which name every HTTP timeout).
TELEGRAM_API_TIMEOUT_SECONDS=15
CONTAINER_DATA_UID=1000

banner "Тестовый контур: ручная подготовка перед приёмкой"

# ── Stage 1: deployment directory on the VPS ──────────────────────────────
stage "Каталог тестового контура на VPS"
say "Мастер работает на VPS под пользователем деплоя (нужен sudo)."
say "Тестовый контур живёт отдельно от боевого: свой каталог, свой .env,"
say "свои данные. Боевой контур (/opt/account-disks) мастер не трогает."
printf '  Каталог тестового контура [%s]: ' "$DEPLOYMENT_DIR"
read -r deployment_dir_input || true
[[ -n "$deployment_dir_input" ]] && DEPLOYMENT_DIR="$deployment_dir_input"
if ! mkdir -p "$DEPLOYMENT_DIR/data-test" 2>/dev/null; then
  sudo mkdir -p "$DEPLOYMENT_DIR/data-test" || {
    warn "не удалось создать $DEPLOYMENT_DIR — запустите мастер на VPS с sudo"
    exit 1
  }
fi
# The deploy user writes .env and the compose files; the container
# (uid 1000) writes the data directory — same convention as production.
sudo chown "$(id -un):$(id -gn)" "$DEPLOYMENT_DIR" 2>/dev/null || true
sudo chown -R "$CONTAINER_DATA_UID:$CONTAINER_DATA_UID" "$DEPLOYMENT_DIR/data-test" 2>/dev/null || true
ENV_FILE="$DEPLOYMENT_DIR/.env"
note "Каталог готов: $DEPLOYMENT_DIR (данные: $DEPLOYMENT_DIR/data-test)"
note "Файл значений: $ENV_FILE (режим 600, в git не попадает)"
pause

# ── Stage 2: second bot via BotFather ─────────────────────────────────────
stage "Второй бот через @BotFather"
say "Тестовому контуру нужен ВТОРОЙ бот (решение #15):"
say "боевой токен не переиспользуем."
open_url "https://t.me/BotFather"
step "Запустите бота @BotFather и отправьте ему /newbot."
step "Введите название, например: Учет носителей — ТЕСТ."
step "Введите username, который заканчивается на bot,"
step "например: nika_disks_test_bot."
step "BotFather пришлёт токен вида 1234567890:AAE... — скопируйте его."
ask_secret TELEGRAM_BOT_TOKEN "Токен тест-бота:"
write_env TELEGRAM_BOT_TOKEN "$TELEGRAM_BOT_TOKEN"
# The username is not part of the .env contract; the wizard keeps it only
# to build the mini app link (t.me/<bot>/<app>) in stage 8.
ask BOT_USERNAME "Username тест-бота (без @):" || BOT_USERNAME=""

# ── Stage 3: create the test group ────────────────────────────────────────
stage "Тестовая группа в Telegram"
say "Создайте тестовую группу — копию боевой «Учет материалов Ника Диджитал»."
step "В Telegram: «Создать группу» → название, например: Учет материалов — ТЕСТ."
step "Добавьте себя; других участников можно не добавлять."
note "Бот в эту группу отправит уведомления приёмки — боевую группу не трогаем."
pause "Группа создана. Enter — продолжить"

# ── Stage 4: add the bot and make it an administrator ─────────────────────
stage "Бот в группе и права администратора"
say "Тест-бот должен быть администратором тест-группы (спецификация #18:"
say "без прав администратора getChatMember для бота не работает)."
step "Откройте группу → «Добавить участников» → найдите тест-бота → добавьте."
step "«Управление группой» → «Администраторы» → «Добавить администратора» → бот."
step "Достаточно прав по умолчанию (чтение и публикация сообщений)."
pause "Бот добавлен в группу и назначен администратором. Enter — продолжить"

# ── Stage 5: test group chat id ───────────────────────────────────────────
stage "id тест-группы"
say "Отправьте в тестовую группу любое сообщение (например, «проверка»)."
say "Мастер запросит Telegram API и сам найдёт id группы (отрицательное число)."
note "Бот — администратор группы, поэтому получает все сообщения группы."
updates_json="$(curl -fsS --max-time "$TELEGRAM_API_TIMEOUT_SECONDS" "$TELEGRAM_API/bot${TELEGRAM_BOT_TOKEN}/getUpdates" 2>/dev/null || true)"
group_chat_id="$(printf '%s' "$updates_json" \
  | grep -oE '"chat":\{"id":-?[0-9]+' | grep -oE -- '-?[0-9]+$' \
  | grep -E '^-' | head -n 1 || true)"
chat_id_confirmed=0
if [[ -n "$group_chat_id" ]] && confirm "Найден id группы: $group_chat_id — это ваша тестовая группа?"; then
  write_env TELEGRAM_GROUP_CHAT_ID "$group_chat_id"
  chat_id_confirmed=1
fi
if (( ! chat_id_confirmed )); then
  warn "Автоматически найти id не удалось (нет сообщений? API недоступен без VPN?)."
  say "Откройте в браузере URL, подставив токен тест-бота:"
  say "  $TELEGRAM_API/bot<ТОКЕН>/getUpdates"
  say "и найдите в ответе \"chat\":{\"id\":-100... — отрицательное число и есть id группы."
  ask TELEGRAM_GROUP_CHAT_ID "id тест-группы (отрицательное число):"
  write_env TELEGRAM_GROUP_CHAT_ID "$TELEGRAM_GROUP_CHAT_ID"
fi

# ── Stage 6: owner's Telegram user id ─────────────────────────────────────
stage "Ваш Telegram id (первый администратор)"
say "Первый администратор тестовой базы сеется ОДИН раз при первом запуске"
say "(ADMIN_TELEGRAM_ID; позже он уже не сеется — server/src/db/seed.ts)."
open_url "https://t.me/userinfobot"
step "Запустите @userinfobot, отправьте /start — пришлёт ваш числовой id."
ask ADMIN_TELEGRAM_ID "Ваш Telegram id (число):" || ADMIN_TELEGRAM_ID=""
if [[ -n "$ADMIN_TELEGRAM_ID" ]]; then
  write_env ADMIN_TELEGRAM_ID "$ADMIN_TELEGRAM_ID"
  ask ADMIN_FIRST_NAME "Имя для карточки администратора (Enter — пропустить):" || ADMIN_FIRST_NAME=""
  if [[ -n "$ADMIN_FIRST_NAME" ]]; then
    write_env ADMIN_FIRST_NAME "$ADMIN_FIRST_NAME"
  fi
fi

# ── Stage 7: test subdomain and DNS ───────────────────────────────────────
stage "Тест-поддомен и DNS-запись"
say "Выберите тест-поддомен второго уровня, например test-disks.example.com."
ask TEST_APP_DOMAIN "Тест-поддомен:"
write_env TEST_APP_DOMAIN "$TEST_APP_DOMAIN"
step "У регистратора DNS создайте A-запись (и AAAA — при желании):"
step "имя: левая часть поддомена → значение: публичный IP этого VPS."
ask VPS_IP "Публичный IP этого VPS (для DNS-записи):"
note "IP нужен только для DNS-записи; в .env он не попадает."
note "Проверить propagation: dig +short $TEST_APP_DOMAIN (может занять время)."
pause "DNS-запись создана. Enter — продолжить"

# ── Stage 8: mini app registration and the pinned group link ──────────────
stage "Mini App тест-бота и закреплённая ссылка в группе"
say "Чек-лист приёмки требует mini app, зарегистрированного для тест-бота"
say "(поток /newapp в @BotFather), и закреплённого сообщения со ссылкой"
say "в тестовой группе (вход участников — из закреплённого сообщения)."
open_url "https://t.me/BotFather"
step "Отправьте @BotFather /newapp и выберите тест-бота."
step "Заполните поля: название «Учет носителей — ТЕСТ», описание,"
step "фото — на выбор; Web App URL: https://$TEST_APP_DOMAIN"
step "Если BotFather спросит короткое имя — укажите, например, app."
if [[ -n "$BOT_USERNAME" ]]; then
  ask APP_SHORT_NAME "Короткое имя (часть <app> ссылки, обычно app):" || APP_SHORT_NAME="app"
  MINI_APP_LINK="https://t.me/${BOT_USERNAME}/${APP_SHORT_NAME:-app}"
else
  say "Скопируйте готовую ссылку на mini app из @BotFather."
  ask MINI_APP_LINK "Ссылка на mini app (https://t.me/...):"
fi
say "Ссылка на mini app: $MINI_APP_LINK"
step "Отправьте эту ссылку в тестовую группу и закрепите сообщение"
step "(«Учет материалов — ТЕСТ» → сообщение → «Закрепить»)."
note "Ссылка откроется после запуска контура: домен должен отвечать по HTTPS."
pause "Mini app зарегистрирован, ссылка отправлена и закреплена. Enter — продолжить"

# ── Stage 9: deployment files and the .env ────────────────────────────────
stage "Файлы развёртывания и .env"
say "Копирую compose-файл и Caddyfile тестового контура в каталог..."
for deployment_file in docker-compose.test.yml Caddyfile.test; do
  if [[ ! -f "$REPO_ROOT/$deployment_file" ]]; then
    warn "не найден $REPO_ROOT/$deployment_file — скопируйте его вручную из репозитория"
    continue
  fi
  if [[ -e "$DEPLOYMENT_DIR/$deployment_file" ]] \
    && ! confirm "$DEPLOYMENT_DIR/$deployment_file уже существует. Перезаписать?"; then
    warn "пропущен: $deployment_file"
    continue
  fi
  cp "$REPO_ROOT/$deployment_file" "$DEPLOYMENT_DIR/$deployment_file"
  printf '  %s✓ скопирован%s %s\n' "$GREEN" "$RESET" "$deployment_file"
done
chmod 600 "$ENV_FILE"
say "Готово. Значения записаны в $ENV_FILE (режим 600)."
say "Запуск тестового контура (отдельный compose-проект, боевой не трогает):"
say "  cd $DEPLOYMENT_DIR"
say "  docker compose -f docker-compose.test.yml -p account-disks-test up -d"
say "Проверка живости: curl https://$TEST_APP_DOMAIN/health"

# ──────────────────────────────────────────────────────────────────────────

finish
}

run_wizard "$@"; exit
