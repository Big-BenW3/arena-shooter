/**
 * Runtime validator tests. Covers: one valid case per message type (10 types),
 * rejection for every documented bound, JSON round-trip behavior, and the
 * "never throws" guarantee.
 *
 * Two helpers keep the suite readable and keep TS happy (frames flow through
 * the validator's `unknown` parameter, and equality checks compare against an
 * untyped expected value):
 *  - `expectAccepted(raw)` — frame is accepted AND the typed result deep-equals
 *    the JSON-canonical form of the input (the validator rebuilds a clean copy
 *    containing exactly the declared fields).
 *  - `expectAcceptedAs(raw, expected)` — same, but compares against an explicit
 *    expected value (used where extra fields must be dropped).
 */
import { test, expect } from 'bun:test';
import { validateClientMessage, LIMITS } from './validate';

function expectAcceptedAs(raw: unknown, expected: any): void {
  const result = validateClientMessage(raw);
  expect(result).not.toBeNull();
  expect(result).toEqual(expected);
}

function expectAccepted(raw: unknown): void {
  expectAcceptedAs(raw, JSON.parse(JSON.stringify(raw)));
}

/* ------------------------------ Factories -------------------------------- */

const TOKEN_16 = 'abcdef0123456789'; // exactly LIMITS.TOKEN_MIN
const TOKEN_256 = 'a'.repeat(LIMITS.TOKEN_MAX);
const NAME_20 = 'n'.repeat(LIMITS.NAME_MAX);
const NAME_21 = 'n'.repeat(LIMITS.NAME_MAX + 1);
const PLAYER_ID_64 = 'p'.repeat(LIMITS.PLAYER_ID_MAX);

function validCreateRoom() {
  return { t: 'createRoom', name: 'Ana' };
}
function validJoinRoom() {
  return { t: 'joinRoom', roomCode: 'ab12', name: 'Ana' };
}
function validHello() {
  return { t: 'hello', role: 'controller', token: TOKEN_16 };
}
function validRequestPairing() {
  return { t: 'requestPairing' };
}
function validReady() {
  return { t: 'ready', ready: true };
}
function validStartMatch() {
  return { t: 'startMatch' };
}
function validInput() {
  return {
    t: 'input',
    input: {
      seq: 1,
      ts: 1_700_000_000_000,
      move: { x: -0.5, y: 0.25 },
      look: { dx: -1, dy: 1 },
      held: { fire: true, sprint: false },
      edges: ['jump', 'reload', 'switchWeapon', 'ability'],
    },
  };
}
function validPing() {
  return { t: 'ping', ts: 1_700_000_000_000 };
}
function validResume() {
  return {
    t: 'resume',
    role: 'laptop',
    playerId: 'player-1',
    roomCode: 'ab12',
    token: TOKEN_16,
  };
}
function validRematch() {
  return { t: 'rematch' };
}

/** Deep-copy through JSON — the exact path a real inbound frame takes. */
function throughJson(msg: unknown): unknown {
  return JSON.parse(JSON.stringify(msg));
}

/** A valid input message with loose field types, so tests can inject invalid
 *  values (NaN, strings, …) without fighting the compiler. */
type MutableInputMsg = {
  t: string;
  input: {
    seq: unknown;
    ts: unknown;
    move: { x: unknown; y: unknown };
    look: { dx: unknown; dy: unknown };
    held: { fire: unknown; sprint: unknown };
    edges: unknown;
  };
};

function mutableInput(): MutableInputMsg {
  const msg = validInput();
  return { t: msg.t, input: msg.input };
}

/** Copy of `obj` with one key removed (a real frame may simply omit a field). */
function without(obj: Record<string, unknown>, key: string): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...obj };
  delete copy[key];
  return copy;
}

/* ------------------------------- Valid ----------------------------------- */

test('accepts createRoom', () => {
  expectAccepted(validCreateRoom());
});

test('accepts joinRoom with a lowercase room code (case-permissive)', () => {
  expectAccepted(validJoinRoom());
});

test('accepts hello (controller attach)', () => {
  expectAccepted(validHello());
});

test('accepts requestPairing', () => {
  expectAcceptedAs(validRequestPairing(), { t: 'requestPairing' });
});

test('accepts ready = true', () => {
  expectAcceptedAs(validReady(), { t: 'ready', ready: true });
});

test('accepts ready = false', () => {
  expectAcceptedAs({ t: 'ready', ready: false }, { t: 'ready', ready: false });
});

test('accepts startMatch', () => {
  expectAcceptedAs(validStartMatch(), { t: 'startMatch' });
});

test('accepts input with a full payload and 4 distinct edges', () => {
  expectAccepted(validInput());
});

test('accepts ping', () => {
  expectAccepted(validPing());
});

test('accepts resume (laptop)', () => {
  expectAccepted(validResume());
});

test('accepts resume (controller)', () => {
  expectAccepted({ ...validResume(), role: 'controller' });
});

test('accepts rematch', () => {
  expectAcceptedAs(validRematch(), { t: 'rematch' });
});

/* ------------------------- Envelope-level rejections --------------------- */

test('rejects null', () => {
  expect(validateClientMessage(null)).toBeNull();
});

test('rejects undefined', () => {
  expect(validateClientMessage(undefined)).toBeNull();
});

test('rejects an array (even one that looks like a message)', () => {
  expect(validateClientMessage([{ t: 'ping', ts: 0 }])).toBeNull();
  expect(validateClientMessage([validPing()])).toBeNull();
});

test('rejects a string', () => {
  expect(validateClientMessage('{"t":"ping","ts":0}')).toBeNull();
});

test('rejects a number', () => {
  expect(validateClientMessage(42)).toBeNull();
});

test('rejects a missing t', () => {
  expect(validateClientMessage({ ts: 0 })).toBeNull();
});

test('rejects an unknown t', () => {
  expect(validateClientMessage({ t: 'launchMissiles', ts: 0 })).toBeNull();
});

test('rejects a non-string t', () => {
  expect(validateClientMessage({ t: 42 })).toBeNull();
  expect(validateClientMessage({ t: null })).toBeNull();
  expect(validateClientMessage({ t: { ping: true } })).toBeNull();
});

test('rejects JSON.parse("null")', () => {
  expect(validateClientMessage(JSON.parse('null'))).toBeNull();
});

test('ignores unknown extra fields instead of rejecting', () => {
  expectAcceptedAs({ t: 'ping', ts: 5, junk: 'x', n: 1 }, { t: 'ping', ts: 5 });
  const result = validateClientMessage({ t: 'ping', ts: 5, junk: 'x' });
  expect('junk' in (result as object)).toBe(false);
});

test('ignores unknown extra fields on startMatch / rematch', () => {
  expectAcceptedAs({ t: 'startMatch', beNice: false }, { t: 'startMatch' });
  expectAcceptedAs({ t: 'rematch', round: 2 }, { t: 'rematch' });
});

test('accepts a frozen message (validator does not mutate its input)', () => {
  expectAccepted(Object.freeze(throughJson(validInput())));
});

test('never throws on hostile input (getter that throws) and returns null', () => {
  const hostile: Record<string, unknown> = {};
  Object.defineProperty(hostile, 't', {
    get() {
      throw new Error('boom');
    },
  });
  expect(() => validateClientMessage(hostile)).not.toThrow();
  expect(validateClientMessage(hostile)).toBeNull();
});

test('never throws on bad JSON string input and returns null', () => {
  expect(() => validateClientMessage('{bad json')).not.toThrow();
  expect(validateClientMessage('{bad json')).toBeNull();
});

/* ----------------------------- createRoom -------------------------------- */

test('rejects createRoom without a name', () => {
  expect(validateClientMessage({ t: 'createRoom' })).toBeNull();
});

test('rejects createRoom with a non-string name', () => {
  expect(validateClientMessage({ t: 'createRoom', name: 7 })).toBeNull();
  expect(validateClientMessage({ t: 'createRoom', name: null })).toBeNull();
});

test('rejects createRoom with an empty name', () => {
  expect(validateClientMessage({ t: 'createRoom', name: '' })).toBeNull();
});

test('rejects createRoom with a 21-char name', () => {
  expect(validateClientMessage({ t: 'createRoom', name: NAME_21 })).toBeNull();
});

test('accepts createRoom with a 20-char name (upper bound inclusive)', () => {
  expectAccepted({ t: 'createRoom', name: NAME_20 });
});

/* ----------------------------- room modes (v3) ---------------------------- */

test('accepts createRoom with each valid room mode', () => {
  expectAccepted({ t: 'createRoom', name: 'Ana', mode: 'ffa' });
  expectAccepted({ t: 'createRoom', name: 'Ana', mode: 'duel' });
  expectAccepted({ t: 'createRoom', name: 'Ana', mode: 'practice' });
});

test('rejects createRoom with an unknown room mode', () => {
  expect(validateClientMessage({ t: 'createRoom', name: 'Ana', mode: 'solo' })).toBeNull();
  expect(validateClientMessage({ t: 'createRoom', name: 'Ana', mode: 1 })).toBeNull();
  expect(validateClientMessage({ t: 'createRoom', name: 'Ana', mode: null })).toBeNull();
});

test('createRoom without a mode is accepted unchanged (defaults to ffa)', () => {
  expectAcceptedAs({ t: 'createRoom', name: 'Ana' }, { t: 'createRoom', name: 'Ana' });
});

/* ------------------------------ joinRoom --------------------------------- */

test('rejects joinRoom without roomCode', () => {
  expect(validateClientMessage({ t: 'joinRoom', name: 'Ana' })).toBeNull();
});

test('rejects joinRoom without name', () => {
  expect(validateClientMessage({ t: 'joinRoom', roomCode: 'AB12' })).toBeNull();
});

// NOTE: the frozen bounds are 1..8 chars, so a 2-char code like "AB" is VALID.
// (A planning note listed "AB" as a rejection case; the 1..8 bound wins.)
test('accepts joinRoom with a short room code ("AB") inside the 1..8 bound', () => {
  expectAccepted({ t: 'joinRoom', roomCode: 'AB', name: 'Ana' });
});

test('rejects joinRoom with a too-long roomCode (9 chars)', () => {
  expect(
    validateClientMessage({ t: 'joinRoom', roomCode: 'ABCD12345', name: 'Ana' })
  ).toBeNull();
});

test('rejects joinRoom with a roomCode containing invalid characters', () => {
  expect(
    validateClientMessage({ t: 'joinRoom', roomCode: 'AB!@', name: 'Ana' })
  ).toBeNull();
  expect(
    validateClientMessage({ t: 'joinRoom', roomCode: 'AB 12', name: 'Ana' })
  ).toBeNull();
});

test('rejects joinRoom with an empty roomCode', () => {
  expect(
    validateClientMessage({ t: 'joinRoom', roomCode: '', name: 'Ana' })
  ).toBeNull();
});

test('rejects joinRoom with a non-string roomCode', () => {
  expect(
    validateClientMessage({ t: 'joinRoom', roomCode: 1234, name: 'Ana' })
  ).toBeNull();
});

test('accepts joinRoom with an 8-char roomCode (upper bound inclusive)', () => {
  expectAccepted({ t: 'joinRoom', roomCode: 'ABCD1234', name: 'Ana' });
});

/* -------------------------------- hello ---------------------------------- */

test('rejects hello with role "laptop" (controller attach only)', () => {
  expect(
    validateClientMessage({ t: 'hello', role: 'laptop', token: TOKEN_16 })
  ).toBeNull();
});

test('rejects hello without role', () => {
  expect(validateClientMessage({ t: 'hello', token: TOKEN_16 })).toBeNull();
});

test('rejects hello with a 15-char token (below TOKEN_MIN)', () => {
  expect(
    validateClientMessage({ t: 'hello', role: 'controller', token: 'a'.repeat(15) })
  ).toBeNull();
});

test('rejects hello with a 257-char token (above TOKEN_MAX)', () => {
  expect(
    validateClientMessage({ t: 'hello', role: 'controller', token: 'a'.repeat(257) })
  ).toBeNull();
});

test('rejects hello with a non-string token', () => {
  expect(
    validateClientMessage({ t: 'hello', role: 'controller', token: 12345 })
  ).toBeNull();
});

test('accepts hello with 16-char and 256-char tokens (bounds inclusive)', () => {
  expectAccepted({ t: 'hello', role: 'controller', token: TOKEN_16 });
  expectAccepted({ t: 'hello', role: 'controller', token: TOKEN_256 });
});

/* -------------------------------- ready ---------------------------------- */

test('rejects ready without the ready field', () => {
  expect(validateClientMessage({ t: 'ready' })).toBeNull();
});

test('rejects ready = 1 (strict boolean required)', () => {
  expect(validateClientMessage({ t: 'ready', ready: 1 })).toBeNull();
});

test('rejects ready = "true" / null (strict boolean required)', () => {
  expect(validateClientMessage({ t: 'ready', ready: 'true' })).toBeNull();
  expect(validateClientMessage({ t: 'ready', ready: null })).toBeNull();
});

/* -------------------------------- input ---------------------------------- */

test('rejects input without the input field', () => {
  expect(validateClientMessage({ t: 'input' })).toBeNull();
});

test('rejects input with a non-object input field', () => {
  expect(validateClientMessage({ t: 'input', input: 'nope' })).toBeNull();
  expect(validateClientMessage({ t: 'input', input: null })).toBeNull();
  expect(validateClientMessage({ t: 'input', input: [] })).toBeNull();
});

test('rejects input.seq = 0', () => {
  const msg = mutableInput();
  msg.input.seq = 0;
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects input.seq negative', () => {
  const msg = mutableInput();
  msg.input.seq = -1;
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects input.seq non-integer', () => {
  const msg = mutableInput();
  msg.input.seq = 1.5;
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects input.seq above 2^31-1', () => {
  const msg = mutableInput();
  msg.input.seq = 2_147_483_648;
  expect(validateClientMessage(msg)).toBeNull();
});

test('accepts input.seq exactly 2^31-1 (upper bound inclusive)', () => {
  const msg = mutableInput();
  msg.input.seq = 2_147_483_647;
  expectAccepted(msg);
});

test('rejects input.seq = NaN (pre-parsed input can contain NaN)', () => {
  const msg = mutableInput();
  msg.input.seq = NaN;
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects input.seq = Infinity', () => {
  const msg = mutableInput();
  msg.input.seq = Infinity;
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects input.seq as a string', () => {
  const msg = mutableInput();
  msg.input.seq = '1';
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects input.ts negative', () => {
  const msg = mutableInput();
  msg.input.ts = -1;
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects input.ts = NaN / Infinity', () => {
  for (const ts of [NaN, Infinity]) {
    const msg = mutableInput();
    msg.input.ts = ts;
    expect(validateClientMessage(msg)).toBeNull();
  }
});

test('rejects input.ts non-integer (Date.now() scale — integer required)', () => {
  const msg = mutableInput();
  msg.input.ts = 1.5;
  expect(validateClientMessage(msg)).toBeNull();
});

test('accepts input.ts = 0 and a huge integer clock value', () => {
  const zero = mutableInput();
  zero.input.ts = 0;
  expectAccepted(zero);
  const huge = mutableInput();
  huge.input.ts = 8.64e15;
  expectAccepted(huge);
});

test('rejects input without move / look / held / edges', () => {
  for (const field of ['move', 'look', 'held', 'edges'] as const) {
    const msg = mutableInput();
    expect(validateClientMessage({ t: msg.t, input: without(msg.input, field) })).toBeNull();
  }
});

test('rejects move.x = 1.5 (outside [-1, 1])', () => {
  const msg = mutableInput();
  msg.input.move.x = 1.5;
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects move.y = -1.5 (outside [-1, 1])', () => {
  const msg = mutableInput();
  msg.input.move.y = -1.5;
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects move axis = NaN or a string', () => {
  const msg = mutableInput();
  msg.input.move.x = NaN;
  expect(validateClientMessage(msg)).toBeNull();
  const msg2 = mutableInput();
  msg2.input.move.y = '0';
  expect(validateClientMessage(msg2)).toBeNull();
});

test('accepts move axes exactly at ±1 (bounds inclusive)', () => {
  const msg = mutableInput();
  msg.input.move.x = 1;
  msg.input.move.y = -1;
  expectAccepted(msg);
});

test('rejects look.dx = 2.0 (|delta| must be <= 1.0)', () => {
  const msg = mutableInput();
  msg.input.look.dx = 2;
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects look.dy = -1.5 (|delta| must be <= 1.0)', () => {
  const msg = mutableInput();
  msg.input.look.dy = -1.5;
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects look delta = NaN', () => {
  const msg = mutableInput();
  msg.input.look.dx = NaN;
  expect(validateClientMessage(msg)).toBeNull();
});

test('accepts look deltas exactly at ±1.0 (bounds inclusive)', () => {
  const msg = mutableInput();
  msg.input.look.dx = 1;
  msg.input.look.dy = -1;
  expectAccepted(msg);
});

test('rejects held.fire = 1 (strict boolean required)', () => {
  const msg = mutableInput();
  msg.input.held.fire = 1;
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects held.sprint = "down" (strict boolean required)', () => {
  const msg = mutableInput();
  msg.input.held.sprint = 'down';
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects input.held without fire', () => {
  const msg = mutableInput();
  expect(
    validateClientMessage({ t: msg.t, input: { ...msg.input, held: { sprint: false } } })
  ).toBeNull();
});

test('rejects edges containing an unknown action ("grapple")', () => {
  const msg = mutableInput();
  msg.input.edges = ['grapple'];
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects 5 edges (above EDGES_MAX)', () => {
  const msg = mutableInput();
  msg.input.edges = ['jump', 'reload', 'switchWeapon', 'ability', 'jump'];
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects duplicate edges', () => {
  const msg = mutableInput();
  msg.input.edges = ['jump', 'jump'];
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects a non-string edge element', () => {
  const msg = mutableInput();
  msg.input.edges = [42];
  expect(validateClientMessage(msg)).toBeNull();
});

test('rejects edges that are not an array', () => {
  const msg = mutableInput();
  msg.input.edges = 'jump';
  expect(validateClientMessage(msg)).toBeNull();
});

test('accepts exactly 4 distinct edges (EDGES_MAX inclusive)', () => {
  const msg = mutableInput();
  msg.input.edges = ['jump', 'reload', 'switchWeapon', 'ability'];
  expectAccepted(msg);
});

test('accepts an empty edges array', () => {
  const msg = mutableInput();
  msg.input.edges = [];
  expectAccepted(msg);
});

/* -------------------------------- ping ----------------------------------- */

test('rejects ping without ts', () => {
  expect(validateClientMessage({ t: 'ping' })).toBeNull();
});

test('rejects ping.ts negative', () => {
  expect(validateClientMessage({ t: 'ping', ts: -1 })).toBeNull();
});

test('rejects ping.ts = NaN', () => {
  expect(validateClientMessage({ t: 'ping', ts: NaN })).toBeNull();
});

test('rejects ping.ts = Infinity', () => {
  expect(validateClientMessage({ t: 'ping', ts: Infinity })).toBeNull();
});

test('rejects ping.ts as a string or null', () => {
  expect(validateClientMessage({ t: 'ping', ts: '123' })).toBeNull();
  expect(validateClientMessage({ t: 'ping', ts: null })).toBeNull();
});

test('accepts ping.ts = 0 and a huge finite clock value', () => {
  expectAccepted({ t: 'ping', ts: 0 });
  expectAccepted({ t: 'ping', ts: 8.64e15 });
});

test('accepts ping.ts = 1.5 (ping only requires a finite number, unlike input.ts)', () => {
  expectAccepted({ t: 'ping', ts: 1.5 });
});

/* ------------------------------- resume ---------------------------------- */

test('rejects resume without playerId', () => {
  expect(validateClientMessage(without(validResume(), 'playerId'))).toBeNull();
});

test('rejects resume without token', () => {
  expect(validateClientMessage(without(validResume(), 'token'))).toBeNull();
});

test('rejects resume without roomCode', () => {
  expect(validateClientMessage(without(validResume(), 'roomCode'))).toBeNull();
});

test('rejects resume with an unknown role ("spectator")', () => {
  expect(validateClientMessage({ ...validResume(), role: 'spectator' })).toBeNull();
});

test('rejects resume without role', () => {
  expect(validateClientMessage(without(validResume(), 'role'))).toBeNull();
});

test('rejects resume with an empty playerId', () => {
  expect(validateClientMessage({ ...validResume(), playerId: '' })).toBeNull();
});

test('rejects resume with a 65-char playerId (above PLAYER_ID_MAX)', () => {
  expect(
    validateClientMessage({ ...validResume(), playerId: 'p'.repeat(65) })
  ).toBeNull();
});

test('accepts resume with a 64-char playerId (upper bound inclusive)', () => {
  expectAccepted({ ...validResume(), playerId: PLAYER_ID_64 });
});

test('rejects resume with a bad roomCode (same bounds as joinRoom)', () => {
  expect(
    validateClientMessage({ ...validResume(), roomCode: 'AB!!' })
  ).toBeNull();
});

/* --------------------------- JSON round-trips ---------------------------- */

test('every valid message survives a JSON round-trip', () => {
  const messages = [
    validCreateRoom(),
    validJoinRoom(),
    validHello(),
    validRequestPairing(),
    validReady(),
    validStartMatch(),
    validInput(),
    validPing(),
    validResume(),
    validRematch(),
  ];
  for (const msg of messages) {
    expectAccepted(throughJson(msg));
  }
});

test('accepts a message decoded from a raw JSON string', () => {
  expectAccepted(JSON.parse(JSON.stringify(validPing())));
});

test('rejects bad JSON input without throwing', () => {
  expect(validateClientMessage('{bad json')).toBeNull();
});

/* -------------------------------- LIMITS --------------------------------- */

test('LIMITS matches the frozen wire bounds', () => {
  expect(LIMITS.NAME_MIN).toBe(1);
  expect(LIMITS.NAME_MAX).toBe(20);
  expect(LIMITS.ROOM_CODE_MIN).toBe(1);
  expect(LIMITS.ROOM_CODE_MAX).toBe(8);
  expect(LIMITS.ROOM_CODE_PATTERN.test('AB12')).toBe(true);
  expect(LIMITS.ROOM_CODE_PATTERN.test('ab-12')).toBe(false);
  expect(LIMITS.TOKEN_MIN).toBe(16);
  expect(LIMITS.TOKEN_MAX).toBe(256);
  expect(LIMITS.PLAYER_ID_MIN).toBe(1);
  expect(LIMITS.PLAYER_ID_MAX).toBe(64);
  expect(LIMITS.RESUME_ROLES).toEqual(['laptop', 'controller']);
  expect(LIMITS.SEQ_MIN).toBe(1);
  expect(LIMITS.SEQ_MAX).toBe(2_147_483_647);
  expect(LIMITS.INPUT_TS_MIN).toBe(0);
  expect(LIMITS.MOVE_AXIS_MIN).toBe(-1);
  expect(LIMITS.MOVE_AXIS_MAX).toBe(1);
  expect(LIMITS.LOOK_MAX).toBe(1.0);
  expect(LIMITS.EDGES_MAX).toBe(4);
  expect(LIMITS.PING_TS_MIN).toBe(0);
});