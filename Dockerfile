# Production image for the account-disks monorepo (ticket #58, ADR 0001).
#
# One image, one process: the compiled server serves the API, the built
# SPA, and the Telegram outbox sender (server/src/index.ts). Drizzle
# migrations live in server/drizzle and are applied by the server itself
# at startup, so the image needs no separate migration step.
#
# better-sqlite3 is a native module, but version 13 ships prebuilt
# binaries for every supported platform inside the npm package
# (prebuilds/*.node) and selects the matching one at require time by
# platform, architecture, and libc — no compiler toolchain is needed.
# The build and runtime stages share the same Node 22 base image, so the
# binding always matches the runtime; the RUN guards below fail the
# build if the native binding ever stops loading.
#
# No `# syntax=` frontend directive: every instruction here is classic
# Dockerfile syntax handled by the built-in buildkit, and the directive
# would force an external frontend image resolution on every build.

# ---------------------------------------------------------------------------
# Build stage: install workspace dependencies, compile server + web, and
# materialize a production-only dependency tree for the server package.
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS build

# Corepack ships with the Node image; the packageManager field in
# package.json pins pnpm. The prompt-free env keeps the first pnpm
# invocation (which downloads that pinned version) non-interactive
# inside docker build.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

WORKDIR /app

# Manifests first, so dependency installation stays cached while source
# files change. pnpm-workspace.yaml must be copied too: it carries the
# allowBuilds list and the supply-chain exclusions that pnpm 11+/12
# require for a non-interactive install.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY server/package.json ./server/
COPY web/package.json ./web/

RUN pnpm install --frozen-lockfile

# Full source, then the monorepo build: server/dist (tsc) and web/dist
# (vite). Excluded paths (node_modules, dist, data, .env*) are listed in
# .dockerignore and never reach the image.
COPY . .
RUN pnpm -r build

# Production-only flattened dependency tree for the server package
# (pnpm deploy): a self-contained node_modules with production
# dependencies only, copied into the runtime image with symlinks intact.
RUN pnpm deploy --filter=@account-disks/server --prod /deploy

# Guard: the native better-sqlite3 binding must load on this platform
# before anything is shipped.
RUN node -e "require('/deploy/node_modules/better-sqlite3')" \
    && echo "better-sqlite3 binding loads OK"

# ---------------------------------------------------------------------------
# Runtime stage: minimal Node image, compiled artifacts only, unprivileged
# user. The layout mirrors the repository convention
# (<root>/server + <root>/web/dist), so the server's own default SPA_DIR
# resolution also lands correctly; docker-compose.yml additionally pins
# SPA_DIR explicitly.
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production
WORKDIR /app

# Server package: compiled output, drizzle migrations (applied
# automatically at startup), and the production node_modules.
COPY --from=build --chown=node:node /deploy/node_modules ./server/node_modules
COPY --from=build --chown=node:node /deploy/package.json ./server/package.json
COPY --from=build --chown=node:node /deploy/dist ./server/dist
COPY --from=build --chown=node:node /deploy/drizzle ./server/drizzle

# Built SPA, served statically by the same process (ADR 0001).
COPY --from=build --chown=node:node /app/web/dist ./web/dist

# The official node image provides the unprivileged `node` user (uid
# 1000). The bind-mounted data directory must be owned by that uid on
# the host — see docs/deployment.md.
USER node

# Guard: the exact tree that ships must load its native database
# binding as the runtime user (no network and no Telegram calls happen
# at require time).
RUN node -e "require('/app/server/node_modules/better-sqlite3')" \
    && echo "shipped better-sqlite3 binding loads OK"

# Documented port; docker-compose.yml does not publish it — Caddy is
# the only entry point and reaches the app over the compose network.
EXPOSE 3000

# One process serves API + SPA + bot sender (ADR 0001). The server
# applies pending migrations before it starts listening.
CMD ["node", "server/dist/index.js"]