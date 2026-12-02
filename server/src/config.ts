/** Runtime configuration, read from env with safe defaults. */
import { RATES, ROOM } from '@arena/shared';

function num(name: string, fallback: number): number {
  const v = process.env[name];
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export const config = {
  port: num('PORT', 8080),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  /** Allowed browser origins for CORS + WS Origin validation. */
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  tickRate: num('TICK_RATE', RATES.TICK),
  snapshotRate: num('SNAPSHOT_RATE', RATES.SNAPSHOT),
  maxPlayers: num('MAX_PLAYERS', ROOM.MAX_PLAYERS),
  pairingTokenTtlMs: num('PAIRING_TOKEN_TTL', ROOM.PAIRING_TOKEN_TTL_MS / 1000) * 1000,
} as const;

export function isOriginAllowed(origin: string | null): boolean {
  if (config.nodeEnv !== 'production') return true; // permissive in dev
  if (!origin) return false;
  return config.allowedOrigins.includes(origin);
}
