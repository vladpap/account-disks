# Acceptance checklist: participant mini app (spec #19)

Manual acceptance of the participant mini app on the test contour. Composed
by the agent per ticket #47 and decision #15 (map #8): the checklist is
derived from decisions #3 (rights, administrators, change log), #5
(notifications and the in-stock view), #7 (duplicates and input behavior),
#12 (data schema), #15 (test contour), #17 (backend core) and #18
(Telegram integration), and covers every user story of spec #19 — see the
audit table in §6. The user passes it personally. The production contour
stays empty and silent until acceptance passes; go-live means acceptance
done (decision #15).

Terminology follows `GLOSSARY.md` throughout: «поступление», «именование»,
«заметка поступления», «заметка отдачи», «в наличии», «отдан заказчику»,
«свои носители», «участник», «администратор», «проект», «носитель». Russian
UI strings are quoted verbatim as the app shows them.

Current state: the VPS test contour itself is not provisioned yet — the
deployment and contour slices are their own tickets (#58–#62 production
stack and VPS setup, #66 test contour: container, subdomain, second bot).
Until it exists, the local variant in §3 covers what can run locally; note
that the mini app only works inside Telegram (no `initData` outside), so
the UI checks below need the real contour with its HTTPS test subdomain.
The API-side acceptance of the Telegram integration
(`docs/acceptance-telegram-contour.md` §5) stays valid on the same contour
and is complementary: this checklist covers the mini app layer on top of it.

Automated coverage already proves most of the behavior (56 test files /
531 tests: HTTP-API integration tests on temporary SQLite in `server/`,
unit tests for the pure logic — formatting, filtering, error mapping,
schema mirrors — across both packages; no real Telegram, no real time —
decision #15). Acceptance verifies the same behavior through the real
interface: real Telegram, real bot, real group, real webview.

## 1. Test contour prerequisites (decision #15)

The same prerequisites as `docs/acceptance-telegram-contour.md` §1–§2,
restated for the mini app:

- A second Telegram bot via @BotFather for the test contour (manual; never
  reuse the production bot token).
- The mini app registered for that test bot in @BotFather (the `/newapp`
  flow), with the app URL pointing at the test subdomain's HTTPS address —
  the direct link `t.me/<bot>/<app>` must open it. Web-app buttons in
  groups do not work; the entry is the link from the pinned message
  (decision #10, spec #18 Further Notes).
- A test accounting group — the test copy of «Учет материалов Ника
  Диджитал».
- The bot must be an **administrator** of that group: `getChatMember` only
  works for bots with admin rights in the chat (spec #18, Further Notes).
- Your own Telegram account, added to the test group (membership is
  checked live per action, decision #10).
- On the VPS (when the contour slice lands): a test subdomain and a
  separate container with its own `.env`, SQLite file and photo directory —
  the same image, different environment (decision #15).
- The pinned message in the test group carrying the `t.me/<bot>/<app>`
  link (spec #19 story 1; the mini app entry point).
- Network note: every action calls the Telegram API (`getChatMember` at
  launch and per action, outbox delivery afterwards). The contour container
  must reach `api.telegram.org`; on the local variant the developer
  machine needs the VPN on, otherwise the API black-holes the calls and a
  healthy system looks broken (see the global environment convention).
  A failed membership check is fail-closed: 503 `membership_check_failed`,
  never a hang (spec #18 story 13).

## 2. Configuration

All variables are read at startup; the process fails fast and names the
missing variable. Secrets are never written to logs (decision #16). The
server reads `process.env` directly (no dotenv): export the variables in
the shell, or start with `node --env-file=.env`.

| Variable                 | Value                                                              |
| ------------------------ | ------------------------------------------------------------------ |
| `TELEGRAM_BOT_TOKEN`     | Test bot token from @BotFather (secret, never logged)              |
| `TELEGRAM_GROUP_CHAT_ID` | Test group chat id (numeric, possibly negative, or @username)      |
| `PORT`                   | HTTP port (default 3000)                                           |
| `DATABASE_PATH`          | SQLite file path (default `data/disks.db`)                         |
| `PHOTO_STORAGE_DIR`      | Root of the `photos/` tree (default `data/photos`)                 |
| `ADMIN_TELEGRAM_ID`      | Telegram id of the first administrator (decision #3; one-shot seed) |
| `ADMIN_FIRST_NAME`       | Display name of the first administrator                            |
| `SPA_DIR`                | Built mini app directory (default `web/dist` next to `server/`); when the build is missing the server warns «No built SPA found; serving the API only.» and keeps serving the API |

## 3. Start

### Local variant

```bash
pnpm install
pnpm --filter @account-disks/web build      # the server serves web/dist by default
pnpm --filter @account-disks/server dev     # or: pnpm build && pnpm --filter @account-disks/server start
```

Migrations and seeds run automatically on startup (media types «диск»,
«LTO-кассета», «HDCAM-кассета», «DVD»; the first administrator). Expected
first log lines: the server listening, then request logs as JSON.

Opening `http://localhost:3000` in an ordinary browser must show the
pinned «откройте в Telegram» state (check A3) — that is the correct
behavior outside Telegram, not a defect. The full UI checks (§5 B–G)
require the contour, because the mini app runs inside Telegram with
`initData`.

### Contour variant

The test container runs the same image with the test `.env` (second bot
token, test group id, its own `DATABASE_PATH` and `PHOTO_STORAGE_DIR`)
behind the test subdomain (decision #15; ticket #66). The built SPA ships
in the image or via `SPA_DIR`.

## 4. Mini app entry (how the participant opens it)

1. In the test group, open the pinned message and tap the `t.me/<bot>/<app>`
   link (story 1; decision #4: the mini app is the main participant
   interface, entered from the pinned message).
2. Telegram opens the web app; the SDK exposes `initData` — the session
   credential. The client forwards it verbatim on every request
   (`x-telegram-init-data` header); it never parses, stores, or logs it
   (decision #16). The server verifies the HMAC-SHA-256 signature and the
   `auth_date` freshness (24 h), upserts the participant into the directory
   (`users`), and checks group membership live via `getChatMember`
   (decisions #10, #18).
3. The session gate runs `GET /api/me` once per launch (spinner
   «Проверка доступа»), then hands over to the app shell — no login form,
   no password (story 2).

The four failure states and their semantics (spec #18, `auth-state.ts`):

| Server answer                      | Condition                        | UI state                                            |
| ---------------------------------- | -------------------------------- | --------------------------------------------------- |
| no `initData` (opened outside Telegram) | plain browser or preview   | «откройте в Telegram» (no request is sent)          |
| 403 `not_a_chat_member`            | standing: not a member of the chat | «доступ запрещён», no retry (retrying cannot change membership) |
| 401 `expired_init_data` / `invalid_init_data` / `unauthenticated` | session stale or unreadable | «Сессия истекла» + re-open path (a fresh `initData` arrives only with a new launch) |
| 503 `membership_check_failed`      | transient: membership check failed, fail closed | «Сервис временно недоступен» + retry; never shown as «доступ запрещён» |

## 5. Acceptance checklist

Each item lists the steps, the expected result, and the story/decision it
verifies. Run them in order; D–F assume the data state their steps create.

### A. Entry and identification (stories 1–3; decisions #4, #10, #18)

- [ ] **A1. One-tap entry from the pinned link (story 1; decision #4).**
      Steps: open the mini app via the `t.me/<bot>/<app>` link in the
      pinned message of the test group. Expected: the session check runs
      once («Проверка доступа»), then the main screen appears with the
      summary and the project list — the registry in one tap, no login
      screen, no registration.
- [ ] **A2. Automatic identification (story 2; decisions #10, #18).**
      Steps: complete any action (e.g. a test intake, §D). Expected: no
      credential is ever asked for; the action is attributed to your
      Telegram account (the card row shows «автор: <your name>», §C2).
- [ ] **A3. Opened outside Telegram (story 3; spec #19 Implementation).**
      Steps: open the contour URL in an ordinary browser (no Telegram).
      Expected: the pinned «откройте в Telegram» state with the line
      «Mini app работает внутри Telegram. Откройте её по ссылке из
      закреплённого сообщения в чате учёта.»; no API request is sent (check
      the server logs — no `/api/me` entry for this page load).
- [ ] **A4. Access forbidden (story 3; decision #10; spec #18 story 4).**
      Steps: open the mini app with a Telegram account that is NOT in the
      test group. Expected: «доступ запрещён» with the line «Доступ к mini
      app есть только у участников чата учёта. Обратитесь к администратору,
      чтобы вас добавили.» and NO retry button (the condition is standing).
      Membership is live: leave the test group → the next launch or action
      is rejected; rejoin → everything works again (no cached membership).
- [ ] **A5. Session expired and transient failure (story 3; decision #10;
      spec #18 stories 11, 13).** Steps: (a) wait until the launch `initData`
      is more than 24 hours old and re-check (or simulate via the API with a
      stale `auth_date`, precedent runbook §4); (b) observe the fail-closed
      path when the membership check itself fails (e.g. Telegram
      unreachable — VPN off on the local variant). Expected: (a) «Сессия
      истекла» with «Откройте mini app заново по ссылке из закреплённого
      сообщения — при открытии сессии обновится.» and a «Попробовать снова»
      button that reloads (a fresh launch brings a fresh `initData`);
      (b) «Сервис временно недоступен» with «Не удалось проверить доступ:
      временная неполадка при проверке чата. Попробуйте ещё раз.» and a
      «Повторить» button — the transient state must never render as
      «доступ запрещён».

### B. Main screen (stories 4–10; decisions #4, #5)

- [ ] **B1. The summary line, verbatim (story 4; decision #5).** Steps:
      open the main screen. Expected: under the heading «Проекты» the line
      «В наличии: N поступлений · M проектов» with the whole-registry
      counter values (N = «в наличии» receipts, M = projects having such a
      receipt). The line is pinned verbatim by decision #5: the word forms
      never change with the number («В наличии: 1 поступлений · 1 проектов»
      is correct, not a defect).
- [ ] **B2. The summary refreshes after every action (story 5; decision
      #5).** Steps: record an intake (§D), a handover (§E) and own media
      (§F); after each save, watch the summary. Expected: the line updates
      immediately after the «Запись сохранена» toast, without a manual
      reload. Own media never enters the counter (own-media cards are born
      «отдан заказчику»); a handover decreases N and may decrease M.
- [ ] **B3. Project rows (story 6; decision #4).** Steps: look at the list.
      Expected: one row per project with the project name, its receipt
      count in Russian plural agreement («1 поступление», «2 поступления»,
      «5 поступлений»), and a thumbnail of the project's photo; a row tap
      opens the project screen. A project qualifies for the current segment
      when it has at least one card in that state; projects without such a
      card are hidden from the segment.
- [ ] **B4. The segment control (story 7; GLOSSARY terms).** Steps: switch
      «В наличии» ↔ «Отдан заказчику» (the control is labelled «Сегмент
      поступлений»). Expected: only the projects with cards in the selected
      state are listed; the labels are the glossary terms «В наличии» /
      «Отдан заказчику» — the prototype's «в работе / архив» must never
      appear.
- [ ] **B5. Search by project name and by именование (story 8; decision
      #5).** Steps: type a fragment of a project name into the search field
      (placeholder «Проект или именование»); then a fragment of an
      «именование» recorded on a card. Expected: the list narrows
      immediately (filtering is client-side, no reload); matching ignores
      case, extra whitespace, and ё/е. The summary line (B1) never changes
      while the list narrows — it is filter-independent.
- [ ] **B6. Naming search shows where the carrier was found (story 9).**
      Steps: search an «именование» that exists on a card. Expected: the
      matching project's row description switches to «Найдено: …» with the
      matched именование (up to three listed, then «и ещё N»); tapping the
      row jumps to that project, where the card is visible.
- [ ] **B7. Date filters (story 10; decision #5).** Steps: set the four
      date fields «Поступление с», «Поступление по», «Отдача с», «Отдача
      по» (bounds inclusive, business dates 'YYYY-MM-DD'). Expected: the
      list narrows to cards within the ranges, combined with the search and
      the segment as one AND; while any filter is active a «Сбросить
      фильтры» button appears (in the filter row and in the empty state);
      pressing it clears the search and the date bounds (the segment stays).

### C. Project screen (stories 11–14; decisions #4, #5, #7, #71)

- [ ] **C1. Open a project and see all its cards (story 11).** Steps: tap a
      project row. Expected: the project screen with the «Назад» button and
      the project name as the heading; the list shows the project's cards
      (newest first). A hand-made or stale deep link with a bad id returns
      to the main screen; a valid id whose project is missing shows
      «Проект не найден» / «Откройте проект из списка проектов.»
- [ ] **C2. Card fields (story 12; decision #7 dates; issue #71 author
      names).** Steps: inspect a card row. Expected, all on one row without
      extra transitions: the photo (thumbnail, fetched through the session);
      the title — the «именование» when present, otherwise «<тип> ·
      <количество> шт.»; the meta line with the type and quantity (when the
      title is the именование), the intake date as 'YYYY-MM-DD' (the server
      business date, Europe/Moscow, shown as written), «автор: <имя>», and
      for a handed-over card «отдан <дата>»; the note lines «Заметка
      поступления: …» and «Заметка отдачи: …» when present. No forbidden
      vocabulary («приём», «примечание», «продажа», «отгрузка»).
- [ ] **C3. The «Отдать» button (story 13; decision #7).** Steps: look at
      «в наличии» cards and at handed-over cards. Expected: only «в наличии»
      cards (intake date present, handover date absent) carry the «Отдать»
      button; own-media cards and handed-over cards never show it.
- [ ] **C4. The segment works inside the project (story 14).** Steps: switch
      the segment on the project screen. Expected: «В наличии» lists the
      cards with an intake date and no handover date; «Отдан заказчику»
      lists the cards with a handover date, including «свои носители» (born
      handed over). Empty segments say why: «В этом сегменте карточек нет»
      with the segment's description; an empty project says «В проекте пока
      нет карточек» / «Здесь появятся карточки поступлений и своих носителей
      проекта.»

### D. Intake (stories 15–20; decisions #4, #5, #7)

- [ ] **D1. The sheet opens over the current screen (story 15; decision
      #4).** Steps: on the main screen tap the floating panel button
      «Поступление». Expected: the bottom sheet «Поступление» opens OVER
      the current screen (never a separate page); closing it (Escape) leaves
      the screen intact. The sheet protects entered data: scrim clicks and
      swipes do not close it (purpose="form").
- [ ] **D2. The project pre-fills from the open project (story 16).**
      Steps: open «Поступление» from a project screen; then from the main
      screen. Expected: from the project screen the «Проект» field is
      pre-filled with that project; from the main screen it starts empty
      («Выберите проект»).
- [ ] **D3. The type comes from the справочник (story 17; decision #12).**
      Steps: open the «Тип носителя» selector. Expected: exactly the seeded
      types — «диск», «LTO-кассета», «HDCAM-кассета», «DVD»; free text is
      not accepted (the selector has no custom entry).
- [ ] **D4. Create a project in the form (story 18).** Steps: choose
      «Новый проект…» in the «Проект» selector, type a new name, fill the
      rest, save. Expected: the intake saves and the new project appears in
      the registry and in the selector afterwards. An empty name is refused
      inline («Введите название проекта»).
- [ ] **D5. The photo is mandatory — capture or upload (story 19; decision
      #7).** Steps: (a) tap «Сделать снимок» on a phone — the camera opens
      (capture attribute); (b) choose a file via «Фото» («Выбрать файл»);
      (c) try to save without any photo. Expected: (a) and (b) both attach
      the photo, previewed with a remove action; (c) is refused inline with
      «Прикрепите фото — оно обязательно при поступлении». The field
      description reads «Снимок или файл с устройства, до 10 МБ, JPEG или
      PNG»; a file over 10 МБ is refused before the request («Фото больше
      10 МБ — выберите файл поменьше или снимите новый»), a non-jpeg/png
      file too («Формат не поддерживается: нужны файлы JPEG или PNG») —
      the client mirrors the server rules for UX; the server stays the
      source of truth.
- [ ] **D6. Optional именование and заметка (story 20).** Steps: save an
      intake with «Именование» and «Заметка поступления» empty, then one
      with both filled. Expected: both saves succeed; the filled fields
      appear on the card row (§C2). «Количество» is required and ≥ 1
      («Количество должно быть не меньше 1», default 1). The sheet states
      «Дата и автор проставляются автоматически.» — no date input exists.
- [ ] **D7. Intake errors are human (story 25; decision #7).** Steps: (a)
      create a project whose name duplicates an existing one after
      normalization (case/whitespace); (b) disconnect the network (or stop
      the server) and try to save. Expected: (a) «Проект с таким названием
      уже существует — выберите его в списке проектов» (project names are
      unique after normalization, decision #7); (b) «Сбой сети — проверьте
      подключение и повторите попытку». Never the server's English text,
      never a promise of chat delivery.

### E. Handover (stories 21–23; decisions #5, #7)

- [ ] **E1. The handover sheet with the brief card (story 21; decision
      #4).** Steps: on a project screen tap «Отдать» on a «в наличии» card.
      Expected: the bottom sheet «Отдача» opens over the project screen
      with the brief read-only card — the photo, the title line, the meta
      line, and «Проект: <name>» — so the participant confirms WHAT is
      going out; the «Заметка отдачи» field is optional; «Сохранить»
      records the handover.
- [ ] **E2. The partial-handover hint (story 22; decision #7).** Steps:
      read the sheet; record a partial handover by describing it in the
      заметка отдачи. Expected: the on-the-spot hint «Если отдача частичная,
      опишите её в заметке отдачи — количество носителей не меняется.»;
      after the save the card quantity is unchanged and the card was NOT
      split into records; the note line «Заметка отдачи: …» shows on the
      row (§C2).
- [ ] **E3. The date is automatic and non-editable (story 23; decision
      #7).** Steps: inspect the sheet, then the card after the save.
      Expected: the sheet contains NO date input and shows no concrete date
      value — only the line «Дата отдачи проставляется автоматически и не
      редактируется.»; after the save the card's meta line shows «отдан
      <дата>» equal to today's Europe/Moscow date (the server stamps
      `todayInMoscow()`; the client never re-zones or restyles dates).
- [ ] **E4. Re-marking is impossible (decision #7; spec #17 story 7).** Steps: after the handover, look at the card; then try the
      stale path (e.g. a second handover posted while the list was stale —
      via the API with the same session, precedent runbook §4). Expected:
      the card moves to the «Отдан заказчику» segment immediately (story 5)
      and its «Отдать» button disappears; the server rejects a second mark
      with 409, which the UI phrases «Карточка уже отдана заказчику —
      повторная отметка отдачи невозможна» (or «Отдача недоступна для этой
      карточки — отметка отдачи проставляется только для поступлений в
      наличии» for `handover_not_allowed`).

### F. Own media (story 24; decisions #4, #6, #7)

- [ ] **F1. The short form and the card born handed over (story 24;
      decisions #4, #6).** Steps: tap the floating panel button «Свои
      носители» (from the main screen and from a project screen). Expected:
      the bottom sheet «Свои носители» opens over the current screen with
      the SHORT field set: «Фото» (OPTIONAL — «По желанию: снимок или файл
      с устройства, до 10 МБ, JPEG или PNG»; saving without a photo
      succeeds, decision #7), «Проект» (REQUIRED, from existing projects
      ONLY — the selector has no «Новый проект…» option; pre-filled when
      opened from a project screen), «Тип носителя» (REQUIRED, справочник),
      «Количество» (REQUIRED, ≥ 1), «Заметка отдачи» (optional). There is
      NO «Именование» field (own media never fills naming). The sheet states
      «Карточка сохраняется сразу «отдан заказчику» — дата и автор
      проставляются автоматически.» After the save: the «Запись сохранена»
      toast; the card appears ONLY in the «Отдан заказчику» segment (never
      «в наличии»); the summary line (B1) does not change; the card row
      shows the handover author as «автор: …» and «отдан <today>».

### G. Errors and states (stories 25–27; decisions #5, #18)

- [ ] **G1. Human text for every rejection (story 25; spec #19
      Implementation).** Steps: trigger the rejections of D5, D7, E4, and a
      network failure on each sheet. Expected: every rejection is human
      Russian text in a banner or an inline field status — the Russian copy
      of the intake/handover/own-media error modules
      (`web/src/intake/intake-errors.ts`,
      `web/src/handover/handover-errors.ts`,
      `web/src/own-media/own-media-errors.ts`); the server's English
      envelope text never renders; session/auth failures mid-fill say
      «Сессия истекла — откройте мини-приложение заново из Telegram»,
      «Доступ запрещён» or «Временный сбой — повторите попытку позже».
- [ ] **G2. Empty and loading states (story 26).** Steps: observe both
      screens while loading, empty, and failed. Expected: loading shows
      skeleton rows (5 on the main screen, 4 on the project screen) and the
      «Проверка доступа» spinner at launch; empty states say what is empty
      and what comes next — main: «Проектов пока нет» / «Проекты появляются
      здесь вместе с первым поступлением.», «Ничего не найдено» / «По
      запросу и фильтрам нет совпадений. Измените запрос или сбросьте
      фильтры.» (+ «Сбросить фильтры»), «В этом сегменте проектов нет»;
      project: the C1/C4 copies; a failed load shows the error banner
      «Не удалось загрузить данные» / «Проверьте соединение и повторите
      попытку.» with «Повторить» (the retry refetches). The interface never
      looks broken in any of these states.
- [ ] **G3. Save confirmation without chat promises (story 27; decision
      #18; spec #19 Implementation).** Steps: complete each of the three
      actions and read the confirmation; then look at the test group.
      Expected: after every save the «Запись сохранена» toast appears and
      the sheet closes; the UI NEVER promises delivery to the chat — the
      outbox is asynchronous and its delivery is not tracked in the mini
      app (decision #18). The chat messages themselves (one per event:
      «Поступило · проект „X“», «Отдано · <тип> проект „X“», «Отданы свои
      носители · <тип> проект „X“») appear in the test group asynchronously
      — verify them per the precedent runbook §5B, not as a UI promise.
- [ ] **G4. The production contour stays empty and silent (decision
      #15).** Steps: confirm before starting that the production contour
      (production bot token, production group) receives nothing from this
      run: the test container's `.env` carries the TEST bot token and the
      TEST group id only. Expected: no message ever reaches the production
      group; the production contour stays empty and silent until this
      acceptance passes.

## 6. Story coverage (audit table)

Every user story of spec #19 maps to at least one checklist item:

| Story | Theme (spec #19)                          | Items       | Decisions                  |
| ----- | ----------------------------------------- | ----------- | -------------------------- |
| 1     | open via the pinned link, registry in a tap | A1        | #4                         |
| 2     | automatic identification, no password      | A2          | #10, #18                   |
| 3     | understandable outside-Telegram / forbidden states | A3, A4, A5 | #10, #18         |
| 4     | summary «В наличии: N поступлений · M проектов» | B1    | #5                         |
| 5     | summary refreshes after every action       | B2 (E4, F1 per action) | #5           |
| 6     | project list: name, count, thumbnails      | B3          | #4                         |
| 7     | segment «В наличии / Отдан заказчику»      | B4          | #4 (GLOSSARY)              |
| 8     | search by project name and именование      | B5          | #5                         |
| 9     | naming search shows the project, jump      | B6          | #5                         |
| 10    | date filters (intake and handover)         | B7          | #5                         |
| 11    | open a project, see all its cards          | C1          | #4                         |
| 12    | card: photo, type, quantity, date, author, именование, notes | C2 | #7, #71     |
| 13    | «Отдать» button on the card                | C3          | #7                         |
| 14    | segment works inside the project           | C4          | #4                         |
| 15    | intake sheet over the current screen       | D1          | #4                         |
| 16    | project auto-fills from the open project   | D2 (also F1) | #4                        |
| 17    | type from the справочник                   | D3          | #12                        |
| 18    | create a project in the intake form        | D4          | #12                        |
| 19    | mandatory photo: capture or upload         | D5          | #7                         |
| 20    | optional именование and заметка            | D6          | #7                         |
| 21    | handover sheet with brief card and note    | E1          | #4, #7                     |
| 22    | partial handover described in the note     | E2          | #7                         |
| 23    | handover date automatic, non-editable      | E3, E4      | #7                         |
| 24    | «свои носители» short form, born handed over | F1        | #4, #6, #7                 |
| 25    | human text for rejected actions            | D7, E4, G1  | #7, #18                    |
| 26    | empty and loading states                   | G2 (also C1, C4) | —                      |
| 27    | save confirmation after every action       | G3 (also D1–F1) | #5, #18                |

Result: 27/27 stories covered.

## 7. Result and defect handling

The user performs the checklist personally and records the outcome of each
item. The production contour stays empty and silent until acceptance
passes (decision #15); go-live means acceptance done.

Any failed check becomes an issue in this repository with the observed
behavior and the expected one (ticket #47 acceptance criterion 4): fix it
in a follow-up slice or register it as an issue — an unregistered failed
check blocks the acceptance verdict. After fixes, re-run the affected items
and the items that depend on them (the table in §6 shows the dependencies).