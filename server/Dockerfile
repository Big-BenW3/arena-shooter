# SINGLE-SERVICE deployment image for Render.
# One container serves BOTH the built frontend (web/dist) and the WebSocket
# game server, so laptop and phone share one origin — no Vercel wiring, no
# build-time server URL. The split deployment (web -> Vercel, server -> Render)
# still works unchanged; this image is simply the "everything on Render" mode.
FROM oven/bun:1-alpine AS base
WORKDIR /app

# ---- stage 1: build the frontend + install the server's runtime deps ----
FROM base AS build
COPY package.json bun.lock bun.lockb* ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json
RUN bun install --frozen-lockfile || bun install

# Build the static frontend (vite multi-page -> web/dist). The client derives
# the socket URL from the page's own origin, so NO build-time env is needed.
COPY packages/shared ./packages/shared
COPY tsconfig.base.json ./tsconfig.base.json
COPY web ./web
RUN bun run --cwd web build

# ---- stage 2: runtime (server + shared + the built pages) ----
FROM base AS runtime
COPY package.json bun.lock bun.lockb* ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY server/package.json ./server/package.json
# Production install only (typescript/bun-types are compile-time-only; Bun runs
# the TS server directly, and the runtime graph imports neither).
RUN bun install --production || bun install

COPY packages/shared ./packages/shared
COPY server ./server
COPY --from=build /app/web/dist ./web/dist

ENV NODE_ENV=production
ENV STATIC_DIR=/app/web/dist
# Render provides $PORT at runtime; default for local container runs.
ENV PORT=8080
EXPOSE 8080

WORKDIR /app/server
CMD ["bun", "src/index.ts"]