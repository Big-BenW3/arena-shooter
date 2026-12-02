# Explicit Bun runtime so the Render deploy is reproducible.
# Alpine base: the server is pure Bun + workspace TypeScript (no native
# modules in its runtime import graph), so the image pulls and cold-starts
# in a fraction of the time of the Debian-based oven/bun image.
# The tag is digest-pinned on purpose: a rebuild of this file is reproducible.
# Bump it deliberately (docker build + test) when you want a newer Bun.
FROM oven/bun:1-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b AS base
WORKDIR /app

# Install workspace deps. Copy manifests first for layer caching.
# The repo lockfile is `bun.lock` (text); `bun.lockb` is the legacy binary
# form and is matched too so this keeps working if the repo ever has it.
# The lockfile MUST be present: without it `bun install` fails outright with
# `Workspace not found "web"`, because the root package.json declares a `web`
# workspace that this build context intentionally omits (web/ deploys to
# Vercel, not into this image). With the lockfile present Bun simply skips
# that missing workspace.
COPY package.json bun.lock bun.lockb* ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY server/package.json ./server/package.json
# --production: the root/server devDependencies (typescript, bun-types) are
# typecheck-only. Bun runs the server's TypeScript directly, so nothing in
# the runtime import graph needs them (imports are relative, `node:crypto`,
# Bun builtins and `@arena/shared` only).
# --frozen-lockfile keeps the install reproducible; the fallback tolerates a
# lockfile that drifted from a manifest during development so a Render build
# never hard-fails on lock drift alone.
RUN bun install --production --frozen-lockfile || bun install --production

# Copy sources.
COPY packages/shared ./packages/shared
COPY server ./server
COPY tsconfig.base.json ./tsconfig.base.json

ENV NODE_ENV=production
# Render provides $PORT at runtime; the default is only for local container runs.
ENV PORT=8080
EXPOSE 8080

# Run the server directly under Bun (no build step required).
WORKDIR /app/server
CMD ["bun", "src/index.ts"]