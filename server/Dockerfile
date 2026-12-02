# Explicit Bun runtime so the Render deploy is reproducible.
FROM oven/bun:1 AS base
WORKDIR /app

# Install workspace deps. Copy manifests first for layer caching.
COPY package.json bun.lockb* ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY server/package.json ./server/package.json
RUN bun install --production || bun install

# Copy sources.
COPY packages/shared ./packages/shared
COPY server ./server
COPY tsconfig.base.json ./tsconfig.base.json

ENV NODE_ENV=production
# Render provides $PORT at runtime; default for local container runs.
ENV PORT=8080
EXPOSE 8080

# Run the server directly under Bun (no build step required).
WORKDIR /app/server
CMD ["bun", "src/index.ts"]
