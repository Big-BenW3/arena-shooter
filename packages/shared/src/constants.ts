/**
 * Shared constants — the single source of tunable numbers used by BOTH the
 * server (Render) and the browser clients (Vercel). Keep gameplay/netcode
 * magic numbers here so the two sides never drift apart.
 */

/** Networking / simulation rates (Hz). Starting targets — tune after testing. */
export const RATES = {
  /** Authoritative server simulation ticks per second. */
  TICK: 30,
  /** Snapshots broadcast to laptop clients per second. */
  SNAPSHOT: 20,
  /** Max controller input updates per second while input is changing. */
  INPUT_MAX: 60,
  /** Target local render FPS on the laptop. */
  RENDER_FPS: 60,
} as const;

/** Derived timing helpers. */
export const TICK_MS = 1000 / RATES.TICK;
export const SNAPSHOT_MS = 1000 / RATES.SNAPSHOT;

/** Controller tuning defaults (overridable per user in settings later). */
export const CONTROLLER = {
  /** Joystick dead zone as a fraction of its radius (0..1). */
  JOYSTICK_DEAD_ZONE: 0.15,
  /** Look sensitivity, radians of yaw per CSS pixel of horizontal drag. */
  LOOK_SENS_X: 0.0045,
  /** Look sensitivity, radians of pitch per CSS pixel of vertical drag. */
  LOOK_SENS_Y: 0.0040,
  /** Pitch clamp (radians) so the camera can't flip over. */
  PITCH_MIN: -1.4,
  PITCH_MAX: 1.4,
} as const;

/** Room / session defaults. Several of these are OPEN PRODUCT DECISIONS
 *  (see ARCHITECTURE §6) — these values are labeled defaults, not mandates. */
export const ROOM = {
  /** Default max players per room. */
  MAX_PLAYERS: 8,
  /** Room code length (characters). */
  CODE_LENGTH: 4,
  /** How long a room with no connected players lingers before cleanup (ms). */
  EMPTY_ROOM_TTL_MS: 60_000,
  /** Pairing token lifetime (ms). Short-lived + single-use. */
  PAIRING_TOKEN_TTL_MS: 120_000,
  /** Countdown length before a match starts. */
  COUNTDOWN_FROM: 5,
} as const;

/** Connection lifecycle states shown in the UI. */
export const CONN_STATE = {
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  PAIRED: 'paired',
  RECONNECTING: 'reconnecting',
  DISCONNECTED: 'disconnected',
} as const;
export type ConnStateValue = (typeof CONN_STATE)[keyof typeof CONN_STATE];

/** Protocol version — bump on any breaking wire change. */
export const PROTOCOL_VERSION = 1;
