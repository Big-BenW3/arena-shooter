/**
 * Practice imports the server's authoritative simulation across the workspace
 * boundary (`practice/PracticeSim.ts` → `server/src/game/Simulation`). That
 * chain type-resolves `Room`/`Player`, which type-import the Bun WebSocket
 * types from `server/src/ws/socket.ts`.
 *
 * The web workspace only includes `vite/client` types, so the `bun` module is
 * unknown here. This reference line adds it for the web typecheck WITHOUT
 * touching web/tsconfig.json (owned elsewhere) and without changing any
 * runtime behaviour — it is types only, and `bun-types` resolves from the
 * monorepo root node_modules.
 */
/// <reference types="bun-types" />