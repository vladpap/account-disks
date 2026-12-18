# Acceptance runbook: Telegram integration (spec #18)

Manual acceptance of the Telegram integration on the test contour. Composed by
the agent per decision #15 (map #8): the checklist is derived from decisions
#3 (rights, administrators, change log), #5 (notifications and the in-stock
view), #7 (duplicates and input behavior) and #12 (data schema), and the user
passes it personally. The production contour stays empty and silent until
acceptance passes; go-live means acceptance done.

Current state: the VPS test contour itself is not provisioned yet — deployment
and CI/CD are their own slice (issue #13). Until it exists, run the local
variant in §3; the checks are identical, only the hosting differs.

Automated coverage already proves most of the behavior (33 test files /
321 tests, no real Telegram and no real time — decision #15). Acceptance
verifies the same behavior on the real contour: real Telegram API, real bot,
real group.

## 1. Test contour prerequisites (decision #15)

- A second Telegram bot via @BotFather for the test contour (manual; never
  reuse the production bot token).
- A test accounting group — the test copy of «Учет материалов Ника Диджитал».
- The bot must be an **administrator** of that group: `getChatMember` only
  works for bots with admin rights in the chat (spec #18, Further Notes).
- Your own Telegram account, which you will add to the test group.
- Your Telegram user id (from @userinfobot or similar): needed for the
  initData construction in §4 until the mini app frontend (spec #19) exists.
- On the VPS (when the deploy slice lands): a test subdomain and a separate
  container with its own `.env`, SQLite file and photo directory — the same
  image, different environment (decision #15).

## 2. Configuration

All variables are read at startup; the process fails fast and names the
missing variable (issue #33). Secrets are never written to logs (decision
#16; redaction is covered by tests and re-checked in §5E).

| Variable               | Value                                                              |
| ---------------------- | ------------------------------------------------------------------ |
| `TELEGRAM_BOT_TOKEN`   | Test bot token from @BotFather                                     |
| `TELEGRAM_GROUP_CHAT_ID` | Test group chat id (numeric, possibly negative, or @username)    |
| `PORT`                 | HTTP port                                                          |
| `DATABASE_PATH`        | SQLite file path                                                   |
| `PHOTO_STORAGE_DIR`    | Root of the `photos/` tree                                         |
| `ADMIN_TELEGRAM_ID`    | Telegram id of the first administrator (decision #3; one-shot seed) |
| `ADMIN_FIRST_NAME`     | Display name of the first administrator                            |

## 3. Start (local variant)

```bash
pnpm install
pnpm --filter @account-disks/server dev        # or: pnpm build && pnpm start
```

Migrations and seeds run automatically on startup. Expected first log lines:
the server listening, then request logs as JSON.

## 4. initData without the mini app (interim, until spec #19)

The mini app signs every session with the bot token; the server verifies the
signature locally (HMAC-SHA-256, decision #10). Until the frontend slice
exists, build a valid `initData` for your own Telegram id with the script
below — the signature verifies against the same test bot token the server
runs with. The `user.id` must be the id of a Telegram account that is (or is
not) a member of the test group, which is what the membership check tests.

```js
// make-init-data.mjs — run: node make-init-data.mjs <botToken> <telegramUserId> [authDateEpochSeconds]
import { createHmac } from 'node:crypto';
const [token, userId, authDateSeconds = String(Math.floor(Date.now() / 1000))] = process.argv.slice(2);
const user = JSON.stringify({ id: Number(userId), first_name: 'Acceptance', username: 'acceptance', language_code: 'ru' });
const fields = { auth_date: authDateSeconds, query_id: '', user };
const dataCheckString = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join('\n');
const secretKey = createHmac('sha256', 'WebAppData').update(token).digest();
const hash = createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
const params = new URLSearchParams(fields);
params.set('hash', hash);
console.log(params.toString());
```

Send it in the `x-telegram-init-data` header. `auth_date` older than 24 hours
is rejected (named constant `INIT_DATA_MAX_AUTH_DATE_AGE_MS`).

## 5. Acceptance checklist

### A. Authentication and membership (decisions #3, #10; spec #18)

- [ ] `GET /health` → 200.
- [ ] `GET /api/media-types` without the header → 401 `unauthenticated`.
- [ ] Forged `hash` → 401 `invalid_init_data`; `auth_date` 25 hours old →
      401 `expired_init_data`.
- [ ] Member (your id, you are in the test group): `GET /api/me` → 200
      `{ telegramUserId, isAdmin: false }`; a `users` row exists (directory).
- [ ] First administrator (`ADMIN_TELEGRAM_ID`): `GET /api/me` →
      `isAdmin: true`; re-entry does not demote (decision #3: the admin list
      belongs to the web interface).
- [ ] Non-member (a real Telegram id that is not in the test group): a
      protected action → 403 `not_a_chat_member`. Per spec #18's order the
      participant is identified and enters the directory, but the action is
      rejected. (An id that does not exist in Telegram at all makes
      `getChatMember` fail as an API error → 503 `membership_check_failed`,
      the fail-closed path of story 13; both outcomes reject the action.)
- [ ] Membership is live, not cached: leave the test group → the next action
      returns 403; rejoin → actions work again.

### B. Notifications (decision #5; spec #18)

- [ ] Intake (`POST /api/receipts` with a photo, multipart) → exactly one
      message in the test group: the photo plus the caption
      «Поступило · проект „X“».
- [ ] Handover (`POST /api/receipts/:id/handover`) → one message
      «Отдано · <тип> проект „X“» referencing the same photo.
- [ ] Own media (`POST /api/receipts/own-media`) → «Отданы свои носители ·
      <тип> проект „X“»; without a photo → the caption alone (decision #7:
      own media photos are optional).
- [ ] Admin actions (card correction, soft delete, restore, project rename)
      produce NO chat messages (decision #5).
- [ ] The bot never answers commands or messages in the group — it is a pure
      sender (decision #5).
- [ ] Old messages are never edited; one event — exactly one message.

### C. Data rules (decisions #7, #12)

- [ ] Project names are unique after normalization (case/whitespace
      insensitive): the same normalized name does not create a second
      project (decision #7).
- [ ] Photo over 10 МБ → 413 `photo_too_large`; not jpeg/png (magic bytes)
      → 400 `photo_unsupported_type`.
- [ ] Dates are today, Europe/Moscow, not editable by participants; a second
      handover mark is rejected (decision #7).
- [ ] `change_log` rows exist for intake and handover, insert-only, with
      author and «было → стало» where applicable (decision #3).
- [ ] `outbox`: one row per event; after delivery `status='sent'` with
      `telegram_message_id` and `sent_at`; `status` and `attempts` are
      visible for the future admin interface (decision #12, story 22):
      `sqlite3 <DATABASE_PATH> "SELECT id, event, status, attempts, telegram_message_id FROM outbox;"`

### D. Delivery guarantees (spec #18, decision #9)

- [ ] Restart safety: create a pending notification while the sender cannot
      deliver (e.g. stop the process right after intake), restart → the
      message is delivered exactly once.
- [ ] Pacing: fire two events back-to-back → the messages arrive at least 1
      second apart (≤1 msg/sec per chat). The 20/minute group bound is
      covered by automation; observing it live requires 21 events.
- [ ] Failure path (advanced, optional): remove the bot's right to post in
      the group and fire events → attempts grow, after 10 the row becomes
      `failed`; the final-non-delivery notice is best-effort (issue #18,
      story 21 caveat). Fully covered by automation
      (`outbox-sender-limits.test.ts`).
- [ ] Telegram unreachable → actions fail closed: 503
      `membership_check_failed`, never a hang (issue #69; verified by the
      post-merge smoke of 17.12.2026 and by `grammy-telegram-client-timeout.test.ts`).

### E. Log hygiene (decision #16)

- [ ] Server logs are JSON lines on stdout.
- [ ] No bot token and no `initData` value anywhere in the logs:
      `grep -c "<token>" <log>` and `grep -c "hash=" <log>` both return 0.

## 6. Result

The user performs the checklist personally and records the outcome. The
production contour stays empty and silent until acceptance passes
(decision #15); go-live means acceptance done. Any failed check becomes an
issue in this repository with the observed behavior and the expected one.