/**
 * Runtime validator for inbound CLIENT → SERVER WebSocket frames.
 *
 * WS input is untrusted (a phone or a laptop tab can send anything, and it may
 * arrive as a pre-parsed object as well as from `JSON.parse`). This module
 * shape- and bounds-checks every frame and returns the typed `ClientMessage`
 * — or `null` for anything malformed. It NEVER throws: the whole dispatch is
 * wrapped in `try/catch`, so a hostile object (e.g. a throwing getter) is
 * rejected just like any other bad frame.
 *
 * Used by:
 *  - the Bun server, as the entry gate for every inbound socket message;
 *  - both browser clients, as a guard rail before they hand a frame to local
 *    state / a send path.
 *
 * Rules of thumb encoded below:
 *  - Unknown extra fields are IGNORED (accepted, and dropped from the result —
 *    the returned object contains exactly the fields the wire contract
 *    declares).
 *  - Numbers must be finite. `JSON.parse` never produces NaN/Infinity, but a
 *    pre-parsed object can, so `Number.isFinite` is checked explicitly.
 *  - Booleans are strict: `1`, `0`, `'true'`, `null` are NOT booleans.
 *  - Strings are length-checked in Unicode code points (a surrogate pair
 *    counts as one character), so emoji names behave sanely.
 */
import type { ClientMessage } from './protocol';
import type { InputState, OneShotAction } from './input';
import type { RoomMode } from './rooms';
import { ONE_SHOT } from './input';

/** Valid room modes (mirrors `RoomMode` in './rooms'; kept as data so the
 *  validator stays runtime-only). */
const ROOM_MODES: readonly RoomMode[] = ['ffa', 'duel', 'practice'];

/* -------------------------------- Limits --------------------------------- */
/** Bounds are exported so tests and both runtimes can reference them. */
export const LIMITS = {
  /** Display name length (inclusive), counted in code points. */
  NAME_MIN: 1,
  NAME_MAX: 20,

  /** Room code: 1..8 chars matching `ROOM_CODE_PATTERN`. The server normalizes
   *  case, so the validator stays PERMISSIVE on case (upper or lower both
   *  pass) and only enforces the character alphabet + length. */
  ROOM_CODE_MIN: 1,
  ROOM_CODE_MAX: 8,
  ROOM_CODE_PATTERN: /^[A-Za-z0-9]+$/,

  /** Pairing / resume token length (inclusive). Tokens are minted server-side
   *  (hex UUIDs today); the bound is wide to allow future formats. */
  TOKEN_MIN: 16,
  TOKEN_MAX: 256,

  /** `resume` playerId length (inclusive). */
  PLAYER_ID_MIN: 1,
  PLAYER_ID_MAX: 64,

  /** Roles accepted by `resume` (mirrors `Role` in './rooms'). */
  RESUME_ROLES: ['laptop', 'controller'] as const,

  /** `input.seq` — monotonic per-connection counter, 1..int32 max. Rejects
   *  0 and negatives (seq must be a real, positive tick counter). */
  SEQ_MIN: 1,
  SEQ_MAX: 2_147_483_647,

  /** `input.ts` — client clock (ms) at capture time (`Date.now()` scale):
   *  an integer >= 0, no upper bound (clocks drift; the server never trusts
   *  it for authority). */
  INPUT_TS_MIN: 0,

  /** `input.move.x` / `.y` — joystick axes, inclusive [-1, 1]. */
  MOVE_AXIS_MIN: -1,
  MOVE_AXIS_MAX: 1,

  /** `input.look.dx` / `.dy` — radians accumulated per sample. Absolute value
   *  <= 1.0 (a full radian per input frame is already hyperactive). */
  LOOK_MAX: 1.0,

  /** `input.edges` — at most this many one-shot actions per sample, and no
   *  duplicates (an edge is by definition a single press). */
  EDGES_MAX: 4,

  /** `ping.ts` — client clock (ms). Finite and >= 0. */
  PING_TS_MIN: 0,
} as const;

/** One-shot action names, in a Set for O(1) membership checks. */
const EDGE_SET: ReadonlySet<string> = new Set<string>(ONE_SHOT);

/* ------------------------------- Helpers --------------------------------- */

type Plain = Record<string, unknown>;

/** Plain object only: not null, not an array, not a primitive, not a function. */
function isRecord(value: unknown): value is Plain {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Code-point length (surrogate pairs count as one character). */
function charLen(s: string): number {
  return Array.from(s).length;
}

/** String with a code-point length inside [min, max] (inclusive). */
function isStringBetween(value: unknown, min: number, max: number): value is string {
  return typeof value === 'string' && charLen(value) >= min && charLen(value) <= max;
}

/** Finite number (rejects NaN, Infinity, -Infinity and non-numbers). */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Finite integer inside [min, max] (inclusive). */
function isIntegerBetween(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

/** Joystick axis: finite number in [-1, 1]. */
function isMoveAxis(value: unknown): value is number {
  return (
    isFiniteNumber(value) && value >= LIMITS.MOVE_AXIS_MIN && value <= LIMITS.MOVE_AXIS_MAX
  );
}

/** Look delta: finite number with |value| <= LOOK_MAX. */
function isLookDelta(value: unknown): value is number {
  return isFiniteNumber(value) && Math.abs(value) <= LIMITS.LOOK_MAX;
}

/** Room code: string, length-bounded, alphabet-bounded (case-permissive). */
function isRoomCode(value: unknown): value is string {
  return (
    isStringBetween(value, LIMITS.ROOM_CODE_MIN, LIMITS.ROOM_CODE_MAX) &&
    LIMITS.ROOM_CODE_PATTERN.test(value)
  );
}

/** Pairing / resume token: string, length-bounded. */
function isToken(value: unknown): value is string {
  return isStringBetween(value, LIMITS.TOKEN_MIN, LIMITS.TOKEN_MAX);
}

/** One-shot edge list: array, <= EDGES_MAX entries, each a known action, no
 *  duplicates. Returns the typed list, or null if malformed. */
function validateEdges(value: unknown): OneShotAction[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length > LIMITS.EDGES_MAX) return null;
  const seen = new Set<string>();
  const out: OneShotAction[] = [];
  for (const edge of value) {
    if (typeof edge !== 'string' || !EDGE_SET.has(edge)) return null;
    if (seen.has(edge)) return null;
    seen.add(edge);
    out.push(edge as OneShotAction);
  }
  return out;
}

/** `input` payload — the only nested, non-trivial message body. */
function validateInputState(value: unknown): InputState | null {
  if (!isRecord(value)) return null;

  const { seq, ts, move, look, held, edges } = value;

  if (!isIntegerBetween(seq, LIMITS.SEQ_MIN, LIMITS.SEQ_MAX)) return null;
  if (!isFiniteNumber(ts) || !Number.isInteger(ts) || ts < LIMITS.INPUT_TS_MIN) {
    return null;
  }

  if (!isRecord(move)) return null;
  const moveX = move.x;
  const moveY = move.y;
  if (!isMoveAxis(moveX) || !isMoveAxis(moveY)) return null;

  if (!isRecord(look)) return null;
  const lookDx = look.dx;
  const lookDy = look.dy;
  if (!isLookDelta(lookDx) || !isLookDelta(lookDy)) return null;

  if (!isRecord(held)) return null;
  const fire = held.fire;
  const sprint = held.sprint;
  // Strict booleans: reject truthy non-booleans (1, 'true', …).
  if (typeof fire !== 'boolean' || typeof sprint !== 'boolean') return null;

  const validEdges = validateEdges(edges);
  if (validEdges === null) return null;

  return {
    seq,
    ts,
    move: { x: moveX, y: moveY },
    look: { dx: lookDx, dy: lookDy },
    held: { fire, sprint },
    edges: validEdges,
  };
}

/**
 * Single cast point. Every object produced below is, by construction,
 * structurally exactly a `ClientMessage`; this cast keeps the module decoupled
 * from the union's literal ordering (and lets `resume`/`rematch` be accepted
 * the moment they exist in the union).
 */
function finish(msg: object): ClientMessage {
  return msg as ClientMessage;
}

/* ------------------------------ Validator -------------------------------- */

/**
 * Parse + shape/bounds-validate an inbound frame. Returns the typed message,
 * or `null` for anything malformed (never throws).
 *
 * Rejects: null, arrays, strings, missing/unknown `t`, missing required
 * fields, wrong-typed fields and out-of-range values. Unknown extra fields
 * are ignored (and dropped from the returned message).
 */
export function validateClientMessage(raw: unknown): ClientMessage | null {
  try {
    if (!isRecord(raw)) return null;

    switch (raw.t) {
      case 'createRoom': {
        const name = raw.name;
        if (!isStringBetween(name, LIMITS.NAME_MIN, LIMITS.NAME_MAX)) return null;
        // Optional room mode; omitted = 'ffa'. Must be a valid RoomMode when present.
        let mode: RoomMode | undefined;
        if (raw.mode !== undefined) {
          if (typeof raw.mode !== 'string' || !ROOM_MODES.includes(raw.mode as RoomMode)) return null;
          mode = raw.mode as RoomMode;
        }
        return mode === undefined
          ? finish({ t: 'createRoom', name })
          : finish({ t: 'createRoom', name, mode });
      }

      case 'joinRoom': {
        const roomCode = raw.roomCode;
        const name = raw.name;
        if (!isRoomCode(roomCode)) return null;
        if (!isStringBetween(name, LIMITS.NAME_MIN, LIMITS.NAME_MAX)) return null;
        return finish({ t: 'joinRoom', roomCode, name });
      }

      case 'hello': {
        // Controller attach only; laptops never send `hello`.
        const role = raw.role;
        const token = raw.token;
        if (role !== 'controller') return null;
        if (!isToken(token)) return null;
        return finish({ t: 'hello', role, token });
      }

      case 'requestPairing':
        return finish({ t: 'requestPairing' });

      case 'ready': {
        const ready = raw.ready;
        if (typeof ready !== 'boolean') return null;
        return finish({ t: 'ready', ready });
      }

      case 'startMatch':
        return finish({ t: 'startMatch' });

      case 'input': {
        const input = validateInputState(raw.input);
        if (input === null) return null;
        return finish({ t: 'input', input });
      }

      case 'ping': {
        const ts = raw.ts;
        if (!isFiniteNumber(ts) || ts < LIMITS.PING_TS_MIN) return null;
        return finish({ t: 'ping', ts });
      }

      case 'resume': {
        const { role, playerId, roomCode, token } = raw;
        if (role !== 'laptop' && role !== 'controller') return null;
        if (!isStringBetween(playerId, LIMITS.PLAYER_ID_MIN, LIMITS.PLAYER_ID_MAX)) {
          return null;
        }
        if (!isRoomCode(roomCode)) return null;
        if (!isToken(token)) return null;
        return finish({ t: 'resume', role, playerId, roomCode, token });
      }

      case 'rematch':
        return finish({ t: 'rematch' });

      default:
        // Missing `t`, non-string `t`, or an unknown discriminator.
        return null;
    }
  } catch {
    // Hostile input (e.g. a getter that throws) is simply invalid.
    return null;
  }
}