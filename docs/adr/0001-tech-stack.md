# Technology stack for the media tracking system

The system is implemented by an AI agent for ~10 users on a single 2–4 GB VPS, and the UI must be Astryx (React 19+). We chose a single-language TypeScript stack end to end: Node.js 22 LTS + Fastify backend (one process serving the API, the built SPA, and the Telegram bot on long polling), SQLite in WAL mode with Drizzle ORM, grammY for the bot, one Vite + React 19 + Astryx SPA, pnpm workspaces (`server/`, `web/`, `shared/`), and Docker Compose with Caddy on the VPS, deployed by GitHub Actions. One language removes context switching for the agent, one database file keeps backups trivial, and one SPA serves both participant and admin interfaces.

## Considered Options

- **Express instead of Fastify**: more famous, but aging; Fastify is lighter with built-in schema validation.
- **Python + FastAPI instead of Node**: rejected because the frontend forces TypeScript anyway; a second language buys nothing at this scale.
- **Next.js as fullstack**: SSR is not needed; the mini app is a static SPA and the bot is a separate long-running process regardless.
- **PostgreSQL instead of SQLite**: a separate service to administer and dump-backup; SQLite WAL comfortably serves ~10 users with rare writes, and the database is one file (backups to the firm's RAID servers stay a file copy). Migration path exists if we ever hit limits.
- **Prisma instead of Drizzle**: more famous but heavier, with its own schema DSL and client generation; Drizzle is TypeScript-first with the least magic.
- **Telegraf / node-telegram-bot-api instead of grammY**: grammY is TypeScript-first, actively maintained, and has first-class long polling.
- **Two frontends (mini app + web CRM as separate builds)**: interfaces overlap heavily; one SPA with server-side role checks avoids duplicated code and a second deploy.
- **Bare Node + systemd instead of Docker Compose**: lighter overhead, but the environment is assembled by hand on a clean VPS — fragile for automated deploys.

## Consequences

- SQLite allows one writer at a time; with dozens of writes per day this is a non-issue, but any future concurrency feature must respect it or migrate to PostgreSQL.
- A single process couples API availability with the bot loop; Docker's restart policy covers crashes, and the process can be split into `api` and `bot` containers from the same image if that ever matters.