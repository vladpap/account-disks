# Acceptance checklist: admin web CRM (spec #20)

Manual acceptance of the admin web CRM on the test contour. Composed by
the implementing agent per spec #20's Testing Decisions (decision #15, map
#8): the checklist is derived from decisions #3 (rights, administrators,
change log), #5 (notifications and the in-stock view), #7 (duplicates and
input behavior), #12 (data schema), #14 (backup mark), #15 (test contour),
#16 (secrets and logging), #17 (backend core), #18 (Telegram integration)
and #19 (mini app shell), and covers every user story of spec #20 — see the
audit table in §7. The user passes it personally. The production contour
stays empty and silent until acceptance passes; go-live means acceptance
done (decision #15).

Terminology follows `GLOSSARY.md` throughout: «поступление», «отдача»,
«именование», «заметка поступления», «заметка отдачи», «в наличии»,
«отдан заказчику», «свои носители», «участник», «администратор», «проект»,
«носитель», «журнал изменений». Forbidden vocabulary («приёмка», «продажа»,
«лог», «аудит», «модератор», «на складе») must never appear in the UI.
Russian UI strings are quoted verbatim as the code shows them
(`web/src/admin/`), not paraphrased.

Current state: the VPS test contour itself is not provisioned yet — the
production stack and VPS setup are tickets #58–#62, and the test contour
(container, subdomain, second bot) is ticket #66, all in spec #21. Until
it exists, only local/API-side checks are possible (§5 K covers the
API-level role checks that run against a local server); the admin UI needs
the real contour, because the mini app runs inside Telegram with
`initData` and there is no login outside it (same as
`docs/acceptance-mini-app-contour.md` §1).

Automated coverage already proves most of the behavior on the review-fixed
branch tip `fd00041`: server — 37 test files / 362 tests; web — 48 test
files / 377 tests (verified by the full typecheck+test run at that tip).
HTTP-API integration tests on temporary SQLite, unit tests for the pure
display seams — no real Telegram, no real time — decision #15.
Acceptance verifies the same behavior through the real interface: real
Telegram, real bot, real group, real webview, real files on disk.

## 1. Test contour prerequisites (decision #15)

The same prerequisites as `docs/acceptance-telegram-contour.md` §1–§2 and
`docs/acceptance-mini-app-contour.md` §1, restated for the admin CRM:

- A second Telegram bot via @BotFather for the test contour (manual; never
  reuse the production bot token).
- The mini app registered for that test bot in @BotFather (the `/newapp`
  flow), with the app URL pointing at the test subdomain's HTTPS address —
  the admin enters through the same `t.me/<bot>/<app>` link as the
  participant; there is no separate admin login (ticket #48).
- A test accounting group — the test copy of «Учет материалов Ника
  Диджитал».
- The bot must be an **administrator** of that group (`getChatMember` only
  works for bots with admin rights; spec #18, Further Notes).
- Your own Telegram account, added to the test group, and set as the first
  administrator of the contour: the server seeds the first administrator
  from `ADMIN_TELEGRAM_ID` (§2); the CRM's «Администраторы» screen changes
  the composition afterwards only through its own API (ticket #55).
- A second Telegram account (a colleague's, or a second test account) that
  is a member of the test group but NOT an administrator — needed for the
  role checks in §5 K (a participant must never see the admin section and
  must be refused by the API).
- On the VPS (when the contour slice lands): a test subdomain (HTTPS) and
  a separate container with its own `.env`, SQLite file and photo
  directory — the same image, different environment (decision #15).
- The pinned message in the test group carrying the `t.me/<bot>/<app>`
  link (the shared entry point).
- Network note: every action calls the Telegram API; the contour container
  must reach `api.telegram.org`. On the local variant the developer
  machine needs the VPN on, otherwise the API black-holes the calls and a
  healthy system looks broken (global environment convention).

## 2. Configuration

All variables are read at startup; the process fails fast and names the
missing variable. Secrets are never written to logs (decision #16). The
server reads `process.env` directly (no dotenv): export the variables in
the shell, or start with `node --env-file=.env`. The table is the
mini-app checklist's table — the CRM adds no variable of its own; the
backup mark is read from a file in the data directory (§5 J).

| Variable                 | Value                                                              |
| ------------------------ | ------------------------------------------------------------------ |
| `TELEGRAM_BOT_TOKEN`     | Test bot token from @BotFather (secret, never logged)              |
| `TELEGRAM_GROUP_CHAT_ID` | Test group chat id (numeric, possibly negative, or @username)      |
| `PORT`                   | HTTP port (default 3000)                                           |
| `DATABASE_PATH`          | SQLite file path (default `data/disks.db`)                         |
| `PHOTO_STORAGE_DIR`      | Root of the `photos/` tree (default `data/photos`) — §5 I checks the old photo file is deleted here |
| `ADMIN_TELEGRAM_ID`      | Telegram id of the first administrator (decision #3; one-shot seed) — set this to YOUR id on the contour |
| `ADMIN_FIRST_NAME`       | Display name of the first administrator                            |
| `SPA_DIR`                | Built SPA directory (default `web/dist` next to `server/`); when the build is missing the server warns «No built SPA found; serving the API only.» and keeps serving the API |

## 3. Start

### Local variant

```bash
pnpm install
pnpm --filter @account-disks/web build      # the server serves web/dist by default
pnpm --filter @account-disks/server dev     # or: pnpm build && pnpm --filter @account-disks/server start
```

Migrations and seeds run automatically on startup (media types «диск»,
«LTO-кассета», «HDCAM-кассета», «DVD»; the first administrator from
`ADMIN_TELEGRAM_ID`). Opening `http://localhost:3000` in an ordinary
browser must show the pinned «откройте в Telegram» state — the correct
behavior outside Telegram, not a defect. The UI checks below (§5 A–J)
require the contour, because the admin section runs inside Telegram with
`initData`; the API-side role checks (§5 K) can run against the local
server with constructed `initData` headers (precedent runbook
`docs/acceptance-telegram-contour.md` §4).

### Contour variant

The test container runs the same image with the test `.env` (second bot
token, test group id, its own `DATABASE_PATH` and `PHOTO_STORAGE_DIR`)
behind the test subdomain (decision #15; ticket #66). The built SPA ships
in the image or via `SPA_DIR`.

## 4. Admin entry (how the administrator opens the CRM)

1. The admin enters through the SAME `t.me/<bot>/<app>` link as every
   participant (pinned message of the test group). The session gate runs
   `GET /api/me` once per launch; the captured payload carries the
   `isAdmin` flag (ticket #48: the role for page hiding comes from the
   initData check response — there is no separate admin mechanism).
2. The main screen header shows the «CRM» button (secondary, size `sm`)
   ONLY when `isAdmin` is true (`web/src/screens/main-screen.tsx`).
   A participant's header has no such button.
3. Tapping «CRM» navigates to `/admin`. The app shell registers the admin
   section under `/admin/*` only for administrators; for a participant a
   deep link `/admin/...` redirects back to `/` (`app-shell.tsx`,
   `canOpenAdminSection`). This is HIDING, never protection: every admin
   endpoint enforces the role server-side (`requireAdmin`, ADR 0001) —
   §5 K verifies the API refusal.
4. The admin landing at `/admin` shows the heading «CRM» with the
   description «Инструменты администратора», the «Вернуться в приложение»
   button, and five navigation rows: «Реестр карточек» («Все карточки,
   включая удалённые»), «Журнал изменений» («История действий по всем
   карточкам»), «Справочники» («Проекты и типы носителей»),
   «Администраторы» («Выдача и отзыв прав»), «Системный статус» («Дата
   бэкапа и статусы уведомлений»). Any other `/admin/...` path (a stale
   deep link) returns to the landing.

## 5. Acceptance checklist

Each item lists the steps, the expected result, and the story/decision it
verifies. Run them in order; later sections assume the data state their
steps create. Items marked «contour» need the real contour; items marked
«API» can run locally with constructed `initData` headers (precedent
runbook §4).

### A. Entry and navigation (ticket #48; decisions #3, #19)

- [ ] **A1. The «CRM» button is admin-only (ticket #48).** Steps: open the
      mini app with the admin account; then with the participant account.
      Expected: the admin's main-screen header carries the «CRM» button;
      the participant's header has NO «CRM» button — a participant never
      sees the admin section.
- [ ] **A2. Navigation into every CRM screen (ticket #48).** Steps: tap
      «CRM»; open each of the five landing rows in turn. Expected: each
      row opens its screen with the heading matching the row label;
      «Вернуться в приложение» goes back to the participant main screen;
      a hand-made stale `/admin/...` path returns to the landing, never
      dead-ends.
- [ ] **A3. A participant is redirected from `/admin/*` (ticket #48;
      decision #3).** Steps: with the participant account, hand-navigate
      to `<contour>/admin` and to `<contour>/admin/receipts`. Expected:
      the participant lands back on the main screen (redirect, not an
      error page); no admin content renders at any point.
- [ ] **A4. The API is the real guard (ticket #48; ADR 0001; decision
      #3).** Steps (API, precedent runbook §4): with the PARTICIPANT's
      `initData` header (`x-telegram-init-data`), curl each admin
      endpoint: `GET /api/change-log`, `GET /api/admins`,
      `PATCH /api/receipts/:id`, `DELETE /api/receipts/:id`,
      `POST /api/receipts/:id/restore`, `POST /api/receipts/:id/photo`,
      `PATCH /api/projects/:id`, `POST /api/media-types`,
      `PATCH /api/media-types/:id`, `GET /api/system-status/notifications`,
      `GET /api/system-status/backup`. Expected: EVERY one answers 403
      with code `forbidden` (401 `unauthenticated` without the header).
      Hiding the pages is not the protection; the refusal is.

### B. Card registry (stories 1–2; ticket #49; decisions #3, #17)

- [ ] **B1. The full registry, deleted cards marked (story 1; ticket
      #49; decision #3).** Steps: open «Реестр карточек» (subheading
      «Все карточки, включая удалённые»). Expected: dense rows (a List,
      not Cards — the Astryx rule), one per card: photo thumbnail, the
      label line (the «именование» when present, otherwise «<тип> ·
      <количество> шт.»), the meta line «<проект> · <тип> · <количество>
      шт. · поступление: <дата> · отдача: <дата> · автор: <имя>» (missing
      dates show «—»), and the marker «Удалён» on soft-deleted cards.
      Deleted cards are visible HERE ONLY — never in the participant mini
      app (§5 K).
- [ ] **B2. Search (story 2; ticket #49).** Steps: type a fragment of a
      project name into the search field (placeholder «Проект или
      именование»), then a fragment of an «именование». Expected: the list
      narrows immediately; matching ignores case, extra whitespace, and
      ё/е (the same normalization as the mini-app search).
- [ ] **B3. Filters: project and both dates (story 2; ticket #49).**
      Steps: use the «Проект» selector (placeholder «Все проекты» = no
      filter) and the date fields «Поступление с», «Поступление по»,
      «Отдача с», «Отдача по» (bounds inclusive, 'YYYY-MM-DD'). Expected:
      the filters combine with the search as one AND; while any filter is
      active a «Сбросить фильтры» button appears (in the filter row and in
      the filtered-empty state); pressing it clears the search and the
      bounds.
- [ ] **B4. Empty and loading states (ticket #49).** Steps: observe the
      screen while loading, with no cards at all, and with a filter that
      matches nothing. Expected: loading shows skeleton rows; the empty
      registry says «Карточек пока нет» / «Карточки появляются здесь при
      первом поступлении или сдаче своих носителей.»; a filtered-out list
      says «Ничего не найдено» / «По запросу и фильтрам нет совпадений.
      Измените запрос или сбросьте фильтры.» with «Сбросить фильтры».

### C. Card screen: fields and history (story 3; tickets #50, #53; decision #3)

- [ ] **C1. All fields of one card (story 3; ticket #50).** Steps: tap a
      registry row (or follow a journal row's link). Expected: the card
      screen titled with the именование (or «<тип> · <количество> шт.»),
      the status line «В наличии» / «Отдан заказчику» derived from the
      dates (glossary terms, never «на складе» / «продан»), and the full
      field list: «Фото», «Тип носителя», «Количество», «Проект»,
      «Именование», «Заметка поступления», «Дата поступления», «Автор
      поступления», «Дата отдачи», «Автор отдачи», «Заметка отдачи»,
      «Статус». A field the card does not have (own media has no intake;
      a live card has no handover) shows «—». The header carries «К
      реестру карточек»; a stale deep link to a missing card shows «Карточка
      не найдена».
- [ ] **C2. The card's change journal (stories 3, 10; ticket #50;
      GLOSSARY «журнал изменений»).** Steps: inspect the «Журнал
      изменений» section on the card screen. Expected: one row per action
      — time and author on the meta line «автор: <имя> · DD.MM.YYYY HH:MM»
      (Europe/Moscow), the action label per row: «Создана карточка»,
      «Отдана заказчику», «Исправление», «Удалена», «Восстановлена»,
      «Заменено фото»; for corrections the field label and the «Было: <X>
      → Стало: <Y>» line. Never «лог», never «аудит».
- [ ] **C3. A deleted card stays marked on its own screen (ticket #50).**
      Steps: open a deleted card (after §5 E). Expected: the «Удалён»
      marker next to the status line, the same wording as the registry
      marker; the actions switch to «Восстановить» (§5 E).

### D. Correction form (stories 4–6; ticket #51; decisions #3, #7)

- [ ] **D1. Every field is correctable, dates included (story 4; ticket
      #51; decisions #3, #7).** Steps: on a card screen tap «Исправить»;
      in the sheet «Исправление карточки» change several fields at once —
      «Тип носителя», «Количество», «Проект», «Именование», «Дата
      поступления», «Заметка поступления», «Дата отдачи», «Заметка
      отдачи» — and save. Expected: every field edits, including both
      dates; «Сохранить» saves and the «Запись сохранена» toast appears;
      the card and its journal refresh immediately without a manual
      reload.
- [ ] **D2. One journal row per changed field (story 5; ticket #51).**
      Steps: after D1, inspect the card's journal. Expected: exactly one
      «Исправление» row per changed field, each with its «Было: … → Стало:
      …» values, the author (you) and the time; fields you left untouched
      produce NO row. The chat produces nothing: admin actions emit no
      chat messages (decision #5 — verified in the test group).
- [ ] **D3. Editing someone else's card needs no approvals (story 6;
      ticket #51).** Steps: correct a card recorded by the participant
      account (§5 K setup) — change one field and save. Expected: the
      save goes through in seconds; no confirmation-of-authority step
      exists anywhere; the journal row's author is you, not the original
      author.
- [ ] **D4. Validation errors are human (ticket #51; decision #7).**
      Steps: (a) try to save with no field changed; (b) type an invalid
      date; (c) set «Количество» to 0; (d) disconnect the network and
      save. Expected: (a) «Укажите хотя бы одно поле для исправления»;
      (b) «Дата поступления: укажите дату в формате ГГГГ-ММ-ДД» (or the
      «Дата отдачи» twin); (c) «Количество должно быть не меньше 1»; (d)
      «Не удалось сохранить исправления — повторите попытку» (or «Сбой
      сети»-class human copy). Never the server's English text.

### E. Soft delete and restore (stories 7–9; ticket #52; decision #3)

- [ ] **E1. Delete requires confirmation (story 7; ticket #52).** Steps:
      on a live card tap «Удалить». Expected: a confirmation dialog
      «Удалить карточку?» with the description «Карточка «<title>» будет
      удалена. Данные карточки сохраняются — её можно восстановить позже,
      а запись об удалении попадёт в журнал изменений.»; cancelling keeps
      the card; confirming soft-deletes it, the «Карточка удалена» toast
      appears, and the card immediately carries the «Удалён» marker in the
      registry and on its screen (§5 C3).
- [ ] **E2. Restore returns the card to the registry (story 8; ticket
      #52).** Steps: on the deleted card tap «Восстановить»; confirm the
      dialog «Восстановить карточку?» («Карточка «<title>» вернётся в
      реестр. Запись о восстановлении попадёт в журнал изменений.»).
      Expected: the «Карточка восстановлена» toast; the «Удалён» marker
      disappears; the card is back to its normal state and its actions.
- [ ] **E3. Both actions land in the card's history (story 9; ticket
      #52).** Steps: inspect the journal after E1 and E2. Expected: a row
      «Удалена» and a row «Восстановлена», each with author (you) and
      time. A stale-state error is human too: deleting an already deleted
      card (e.g. from a second stale tab) answers «Эта карточка уже
      удалена — обновите экран и повторите попытку»; restoring a live one
      answers «Эта карточка не удалена — восстанавливать её не нужно,
      обновите экран».

### F. Global change journal (stories 10–11; ticket #53; decision #3)

- [ ] **F1. The global journal shows every action (story 11; ticket
      #53).** Steps: open «Журнал изменений» (subheading «История действий
      по всем карточкам»). Expected: rows for ALL cards across the whole
      system — time, author, action, «Было: … → Стало: …» for corrections;
      newest first; each row links to its card screen
      (`/admin/receipts/:receiptId`). The empty journal says «Журнал
      изменений пуст» / «Здесь появятся все действия по карточкам:
      создание, отдача, исправления, удаление и восстановление.»
- [ ] **F2. The journal is read-only (story 11; ticket #53).** Steps:
      look for any edit/delete affordance on journal rows. Expected:
      none — the screen is strictly read-only; the journal itself is
      immutable (GLOSSARY «журнал изменений»).
- [ ] **F3. Participants are refused the journal by the API (story 11;
      decision #3).** Steps (API): with the PARTICIPANT's `initData`
      header, `GET /api/change-log`. Expected: 403 `forbidden` — not
      merely hidden (already covered by A4; re-check here because the
      global journal is the decision-#3 headline case). Also with the
      participant: `GET /api/receipts/:id` for a DELETED card → 404
      `receipt_not_found` (a deleted card stays invisible to participants
      at every level; existence is not leaked).

### G. Reference data (stories 12–14; ticket #54; decisions #7, #12)

- [ ] **G1. Project rename cascades, with a warning (story 14; ticket
      #54; decision #7).** Steps: open «Справочники» (subheading «Проекты
      и типы носителей»); on a project row tap «Переименовать»; type a new
      name; confirm. Expected: BEFORE saving, the dialog «Переименование
      проекта» warns: «Новое название — «<X>». Оно сразу заменит старое
      название во всех карточках проекта «<Y>».» (the screen also states
      «Новое название применится ко всем карточкам проекта сразу.»);
      after saving, EVERY card of the project shows the new name in the
      registry, on the card screens, and in the journal's reference
      values; the project rename writes NO journal row (the change log
      covers cards only); the list refreshes immediately. An empty name
      is refused inline («Введите название»); a name duplicating an
      existing project after normalization (case/whitespace/ё) answers
      «Проект с таким названием уже существует — измените название».
- [ ] **G2. Add a media type (story 12; ticket #54; decision #12).**
      Steps: in «Типы носителей» tap «Добавить тип носителя»; enter a
      name; save. Expected: the new type appears in the list immediately
      and is selectable in intake forms afterwards (check via the
      participant mini app or `GET /api/media-types`). A duplicate after
      normalization answers «Тип носителя с таким названием уже
      существует — измените название»; an empty name — «Введите
      название».
- [ ] **G3. Rename a media type (story 13; ticket #54).** Steps: on a
      type row tap «Переименовать»; save a new name. Expected: the sheet
      states «Новое название применится ко всем карточкам этого типа
      носителя.»; after saving every card of that type shows the new name.
- [ ] **G4. There is NO type deletion (decision #12; ticket #54).**
      Steps: inspect the «Типы носителей» section. Expected: no delete
      affordance exists anywhere (cards reference the type by id); the
      seeded types «диск», «LTO-кассета», «HDCAM-кассета», «DVD» are
      present. Project creation is NOT here either — projects are created
      by participants at intake (ticket #54); the screen only renames.

### H. Administrators (stories 15–17; ticket #55; decisions #3, #15, #16)

- [ ] **H1. Grant rights to a participant (story 15; ticket #55;
      decision #3).** Steps: open «Администраторы» (subheading «Выдача и
      отзыв прав»); in «Выдать права» fill «Telegram ID» (the
      participant's id from §1) and «Имя»; tap «Выдать права». Expected:
      the «Права администратора выданы» toast; the participant appears in
      «Список администраторов» immediately; the list refreshes without a
      reload. Field rules are human: an empty «Имя» — «Проверьте поле
      «Имя» — оно не может быть пустым»; a non-positive/non-integer
      «Telegram ID» — «Проверьте поле «Telegram ID» — оно должно быть
      положительным целым числом»; an unknown user on revoke — «Участник
      не найден — проверьте идентификатор и повторите попытку».
- [ ] **H2. Revoke rights with confirmation (story 16; ticket #55).**
      Steps: on the granted administrator's row tap «Отозвать права»;
      confirm the dialog «Отозвать права администратора?» («У участника
      «<имя>» (Telegram ID <id>) будут отозваны права администратора.»).
      Expected: the «Права администратора отозваны» toast; the row
      disappears from the list; the revoked account loses admin
      visibility (no «CRM» button on their next launch) and gets 403 from
      the admin API (§5 K pattern). A stale revoke answers «Этот участник
      уже не администратор — обновите список и повторите попытку».
- [ ] **H3. The last administrator cannot be revoked (story 17; ticket
      #55; spec #20 Further Notes).** Steps: as the ONLY remaining
      administrator (revoke the second one first if H1/H2 created it),
      try «Отозвать права» on your own row. Expected: the API refuses and
      the screen shows the human line «Нельзя отозвать права у последнего
      администратора — в системе должен остаться хотя бы один
      администратор» — the system always keeps at least one administrator.
- [ ] **H4. Non-administrators are refused by the API (ticket #55;
      decision #3).** Steps (API): with the PARTICIPANT's `initData`
      header, `GET /api/admins`, `POST /api/admins`,
      `DELETE /api/admins/:telegramUserId`. Expected: 403 `forbidden` on
      all three (covered by A4; restated because rights management is the
      decision-#3 core).

### I. Photo replacement (stories 18–19; ticket #56; decision #12)

- [ ] **I1. Replace the photo; the old file leaves the disk (story 18;
      ticket #56; decision #12).** Steps (contour — the disk check needs
      shell access to the container): on a card screen tap «Заменить
      фото»; the sheet states «Новый снимок заменит текущий фото карточки;
      старый файл удалится с диска.» (for a card without a photo: «У
      карточки пока нет фото — новый снимок станет его фото.»); attach a
      new JPEG/PNG (via «Сделать снимок» or «Новое фото») and save.
      Expected: the «Фото заменено» toast; the new photo shows on the card
      screen; in `PHOTO_STORAGE_DIR/photos/<year-month>/` the OLD uuid
      file is GONE and only the new file remains (server/src/routes/
      receipts-photo.ts removes the old file after the commit — verify on
      the contour's real disk).
- [ ] **I2. The replacement lands in the history (story 19; ticket
      #56).** Steps: inspect the card's journal. Expected: a row «Заменено
      фото» with author (you) and time.
- [ ] **I3. Photo errors are human (ticket #56; decision #7).** Steps:
      try to replace with (a) no file chosen; (b) a file over 10 МБ; (c) a
      non-JPEG/PNG file; (d) a network failure. Expected: (a) «Выберите
      фото — оно обязательно для замены»; (b) «Фото больше 10 МБ —
      выберите файл поменьше или снимите новый»; (c) «Формат не
      поддерживается: нужны файлы JPEG или PNG»; (d) «Не удалось заменить
      фото — повторите попытку». Never the server's English text.

### J. System status (stories 20–21; tickets #57, #68; decisions #14, #16, #18)

- [ ] **J1. The backup mark — honest «бэкапов не было» until the backup
      job exists (story 20; ticket #68; decision #14).** Steps: open
      «Системный статус» (subheading «Уведомления в чат: pending / sent /
      failed»); read the «backup от <дата>» block above the table.
      Expected NOW: «бэкапов не было» — the honest no-backups state, NOT
      an error banner. This is the expected normal state until the backup
      job (ticket #63, spec #21) starts writing the mark. The marker-file
      convention (server/src/domain/backup-mark.ts): the backup job writes
      a file `last-backup.txt` directly inside the data directory
      (production: `dirname(DATABASE_PATH)`), one line — the UTC ISO 8601
      instant of the last successful backup (e.g. `2026-12-18T01:30:00.000Z`,
      surrounding whitespace tolerated); a missing file, an unreadable
      file, or content outside that format all answer null → «бэкапов не
      было», never an error. Once a mark exists, the screen shows «backup
      от DD.MM.YYYY HH:MM» (re-zoned to Europe/Moscow, the same formatter
      as the journal). CRM never writes this file — the backup job owns
      the write.
- [ ] **J2. Outbox statuses: failed visible immediately (story 21; ticket
      #57; decisions #16, #18).** Steps: record an intake (participant
      mini app) so a notification is queued; watch the table. Expected:
      one row per chat notification with the columns «Статус» (a
      StatusDot plus the domain word — untranslated: `pending` / `sent` /
      `failed`), «Попытки» (attempt count), «Событие» (the decision-#5 /
      GLOSSARY wording: «Поступление», «Отдача», «Свои носители»),
      «Карточка» (a link ««<проект>» · <тип>» opening the card screen).
      Ordering puts delivery problems first: `failed` rows before
      `pending`, `pending` before `sent` — an administrator sees
      undelivered notifications immediately. The empty state says
      «Уведомлений пока нет».
- [ ] **J3. The screen is read-only — no retry from the CRM (ticket
      #57; spec #20 Out of Scope).** Steps: inspect the screen and a
      `failed` row. Expected: NO retry/repeat affordance anywhere — the
      status is visible, delivery is the sender's merit (#18); a manual
      notification retry is explicitly out of scope. A load failure shows
      the banner «Не удалось загрузить данные» with the mapped message
      («Не удалось загрузить системный статус — повторите попытку») and a
      «Повторить» button that refetches (retry of the LOAD, not of a
      notification).

### K. Role checks as visible outcomes (decision #3; ADR 0001)

The API-level refusals are the protection; the UI hiding is cosmetic.
Verify with a participant session via the API (curl with the
participant's `x-telegram-init-data` header, constructed per the precedent
runbook `docs/acceptance-telegram-contour.md` §4, or captured from the
participant's real mini app session):

- [ ] **K1. Deleted cards are 404 for participants (decision #3).**
      `GET /api/receipts/:id` for a soft-deleted card (created in §5 E) →
      404 `receipt_not_found`, the same answer as a missing card —
      existence is not leaked; the card never appears in the participant's
      `GET /api/receipts` list either.
- [ ] **K2. The global journal is 403 for participants (decision
      #3).** `GET /api/change-log` → 403 `forbidden` (restates F3).
- [ ] **K3. Every admin endpoint refuses a participant (ticket #48).**
      The full A4 list → 403 `forbidden` on each; without any header →
      401 `unauthenticated`.
- [ ] **K4. The participant's mini app keeps working (no regressions from
      the CRM slice).** With the participant account: intake, handover,
      own media all save as before; no admin content leaks into the
      participant's screens.

## 6. Out of scope — do not test here (spec #20 Out of Scope)

- No manual retry of undelivered notifications from the CRM (the `failed`
  status is visible; delivery is the sender's merit — #18).
- No backup job: the marker file `last-backup.txt` is written by spec
  #21's backup ticket (#63), not by the CRM; «бэкапов не было» is the
  expected state until then (§5 J1).
- No deployment, CI/CD, or contour-setup steps in this checklist (the
  contour is its own slice, spec #21, tickets #58–#62, #66).
- The participant mini app itself (spec #19 — its own checklist) and the
  backend core / Telegram integration (specs #17, #18 — their own
  runbooks); this checklist covers the admin layer on top of them.

## 7. Story coverage (audit table)

Every user story of spec #20 maps to at least one checklist item:

| Story | Theme (spec #20)                                | Items              | Decisions          |
| ----- | ----------------------------------------------- | ------------------ | ------------------ |
| 1     | full registry incl. deleted, marked              | B1                 | #3, #17            |
| 2     | search and filters (project, both dates)         | B2, B3             | #17                |
| 3     | open a card: all fields and its history          | C1, C2             | #3, #17            |
| 4     | correct any field incl. dates                    | D1                 | #3, #7             |
| 5     | one journal row «было → стало» per field         | D2 (also C2)       | #3, #17            |
| 6     | correcting someone else's card, no approvals     | D3                 | #3                 |
| 7     | soft delete with confirmation                    | E1                 | #3                 |
| 8     | restore a deleted card                           | E2                 | #3                 |
| 9     | delete/restore in the card history               | E3 (also C2)       | #3                 |
| 10    | per-card journal: time, author, action, «было → стало» | C2          | GLOSSARY, #17      |
| 11    | global journal, admin-only                       | F1, F2, F3         | #3                 |
| 12    | add a media type                                 | G2                 | #12                |
| 13    | rename a media type                              | G3                 | #12                |
| 14    | rename a project, cascading with a warning       | G1                 | #7, #12            |
| 15    | grant administrator rights                       | H1                 | #3, #15            |
| 16    | revoke administrator rights                      | H2                 | #3, #16            |
| 17    | at least one administrator always remains        | H3                 | (spec #20 proposal)|
| 18    | replace photo; old file deleted from disk        | I1                 | #12                |
| 19    | `photo_replaced` in the card history             | I2                 | #12                |
| 20    | last successful backup date visible              | J1                 | #14                |
| 21    | outbox statuses pending/sent/failed, attempts    | J2, J3             | #16, #18           |

Result: 21/21 stories covered. Entry and navigation (ticket #48, the
admin section itself) is covered by §5 A and §4; the role checks that make
decision #3 real are §5 K.

## 8. Result and defect handling

The user performs the checklist personally and records the outcome of each
item. The production contour stays empty and silent until acceptance
passes (decision #15); go-live means acceptance done.

Any failed check becomes an issue in this repository
(vladpap/account-disks) with the observed behavior and the expected one:
fix it in a follow-up slice or register it as an issue — an unregistered
failed check blocks the acceptance verdict. After fixes, re-run the
affected items and the items that depend on them (the table in §7 shows
the dependencies; e.g. a registry defect invalidates B1–B4 and the parts
of C, E, I that read registry state).