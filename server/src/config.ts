/** Runtime configuration, read from env with safe defaults. */
import { RATES, ROOM } from '@arena/shared';
import { resolve } from 'node:path';

function num(name: string, fallback: number): number {
  const v = process.env[name];
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

/** Env default for the frontend origin embedded in the controller QR URL when
 *  the requesting laptop sent no Origin header. Set this per deployment. */
const CONTROLLER_ORIGIN_FALLBACK =
  process.env.CONTROLLER_ORIGIN ??
  process.env.WEB_ORIGIN ??
  'http://localhost:5173';

export const config = {
  port: num('PORT', 8080),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  /** Allowed browser origins for CORS + WS Origin validation. */
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  /**
   * Origin used to build the controller QR URL when the laptop that asked for
   * pairing did not present an Origin header. The per-request Origin always
   * wins (see dispatch.controllerUrl).
   */
  controllerOrigin: CONTROLLER_ORIGIN_FALLBACK,
  tickRate: num('TICK_RATE', RATES.TICK),
  snapshotRate: num('SNAPSHOT_RATE', RATES.SNAPSHOT),
  maxPlayers: num('MAX_PLAYERS', ROOM.MAX_PLAYERS),
  pairingTokenTtlMs: num('PAIRING_TOKEN_TTL', ROOM.PAIRING_TOKEN_TTL_MS / 1000) * 1000,
  /** Resume-token lifetime (seconds). Labeled default: 15 minutes. */
  resumeTokenTtlMs: num('RESUME_TOKEN_TTL', 15 * 60) * 1000,
  /** How long a dropped laptop keeps its player slot so it can resume (s).
   *  Labeled default: 60s. */
  laptopGraceMs: num('LAPTOP_GRACE', 60) * 1000,
  /** Match length (seconds). Labeled default: 180s. */
  matchDurationMs: num('MATCH_DURATION', 180) * 1000,
  /** First-to-N kills ends the match. Labeled default: 25. */
  killLimit: num('KILL_LIMIT', 25),
  /**
   * Directory of the built frontend served by this same service (the
   * single-service deployment). Defaults to the repo's web/dist; set
   * STATIC_DIR explicitly in the container. When the directory has no build,
   * the root path just answers with the plain server banner.
   */
  staticDir: process.env.STATIC_DIR ?? resolve(import.meta.dir, '../../web/dist'),
} as const;

/**
 * Origin gate. Always allowed:
 *  - dev (any origin, so LAN/tunnel testing just works);
 *  - the SAME host that served the request (single-service deployment — the
 *    page and the socket share one origin, which is the whole point);
 *  - anything explicitly listed in ALLOWED_ORIGINS (split deployment).
 */
export function isOriginAllowed(origin: string | null, requestHost?: string | null): boolean {
  if (config.nodeEnv !== 'production') return true; // permissive in dev
  if (!origin) return false;
  if (config.allowedOrigins.includes(origin)) return true;
  if (requestHost) {
    try {
      const o = new URL(origin);
      if (o.host === requestHost) return true;
    } catch {
      /* malformed origin — fall through to the reject */
    }
  }
  return false;
}

/**
 * Normalise an Origin header into something safe to concatenate into a URL.
 * Anything that is not a bare `http(s)://host[:port]` (no path, no credentials,
 * no whitespace) is rejected, so a hostile header cannot smuggle a different
 * URL — or a JavaScript/CSS payload — into the QR code.
 */
export function normalizeOrigin(origin: string | null | undefined): string | null {
  if (!origin) return null;
  const trimmed = origin.trim();
  if (trimmed === 'null' || trimmed === '') return null; // opaque/sandboxed origin
  if (!/^https?:\/\/[A-Za-z0-9._-]+(?::\d+)?$/.test(trimmed)) return null;
  return trimmed;
}