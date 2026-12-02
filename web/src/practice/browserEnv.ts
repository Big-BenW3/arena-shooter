/**
 * Browser shim for the server modules practice reuses.
 *
 * `server/src/config.ts` reads `process.env` at module scope, and the browser
 * has no `process`. Vite's production build inlines an empty object there, but
 * the dev server leaves the reference alone — so a minimal stand-in is installed
 * here. This module is imported FIRST by `practice/main.ts`, which guarantees
 * it is evaluated before any server module (ESM evaluates imports in order).
 *
 * Nothing else in the bundled server code touches Node/Bun APIs: Simulation,
 * combat, weapons, arena and match are pure maths + the same @arena/shared
 * types the client already uses.
 */
interface ProcessLike {
  env: Record<string, string | undefined>;
}

const globalWithProcess = globalThis as unknown as { process?: ProcessLike };

globalWithProcess.process ??= { env: {} };