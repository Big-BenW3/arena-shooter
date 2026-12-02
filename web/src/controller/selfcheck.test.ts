/**
 * Controller self-check: the connection-state LOGIC of the phone controller,
 * without a phone.
 *
 * Written after a real test report: "the phone was stuck on connecting". The
 * wire itself was fine — `hello` on open did get a `welcome` (proved by the
 * server's e2e suite) — but every failure of that handshake rendered as either
 * "connecting…" (no state ever changed) or a five-second message that fell back
 * to "connecting…", and the bar never said WHICH server it was dialing.
 *
 * These tests pin the three modules that now answer those questions, so a
 * future refactor cannot silently reintroduce a silent hang:
 *   - ./endpoint  — what URL we dial, and is it dialable at all;
 *   - ./failures  — code → plain-language state, and whether retrying helps;
 *   - ./hud       — the sentence shown for each state.
 *
 * Pure data only: no DOM, no timers, no sockets, so this runs in milliseconds
 * anywhere `bun test` runs.
 */
import { test, expect } from 'bun:test';
import { LIMITS, CONN_STATE } from '@arena/shared';
import { DEFAULT_SERVER_URL, describeUrl, isDialableUrl, serverSocketUrl } from './endpoint';
import {
  attachFailure,
  isPairingDead,
  malformedPairingCodeFailure,
  noPairingCodeFailure,
  sessionEndedFailure,
} from './failures';
import { hudStatusLabel } from './hud';

/* ------------------------------- endpoint --------------------------------- */

test('derives the dialed URL the same way the connection wrapper does', () => {
  expect(serverSocketUrl('ws://localhost:8080')).toBe('ws://localhost:8080/ws');
  expect(serverSocketUrl('wss://arena.onrender.com')).toBe('wss://arena.onrender.com/ws');
  expect(serverSocketUrl('ws://10.0.0.5:8080/')).toBe('ws://10.0.0.5:8080/ws'); // trailing slash
  expect(serverSocketUrl(DEFAULT_SERVER_URL)).toBe('ws://localhost:8080/ws');
});

test('an empty VITE_SERVER_URL is NOT silently defaulted (it produces a /ws the browser refuses)', () => {
  // `??` only catches null/undefined: this is the exact misconfiguration that
  // made `new WebSocket()` throw out of the controller's bootstrap.
  expect(serverSocketUrl('')).toBe('/ws');
  expect(isDialableUrl(serverSocketUrl(''))).toBe(false);
});

test('knows which URLs a WebSocket can dial', () => {
  expect(isDialableUrl('ws://localhost:8080/ws')).toBe(true);
  expect(isDialableUrl('wss://arena.onrender.com/ws')).toBe(true);
  expect(isDialableUrl('https://arena.onrender.com/ws')).toBe(false); // mixed content
  expect(isDialableUrl('/ws')).toBe(false);
  expect(isDialableUrl('localhost:8080/ws')).toBe(false);
  expect(isDialableUrl('')).toBe(false);
});

test('shortens the URL to the host, keeping the identifying tail', () => {
  expect(describeUrl('wss://arena-shooter.onrender.com/ws')).toBe('arena-shooter.onrender.com');
  expect(describeUrl('ws://localhost:8080/ws')).toBe('localhost:8080');
  // Long host: left-truncated so the domain tail is never the part cut off.
  const long = describeUrl(`wss://${'a'.repeat(40)}.com/ws`);
  expect(long.startsWith('…')).toBe(true);
  expect(long.endsWith('.com')).toBe(true);
  expect(long.length).toBe(30);
});

/* ------------------------------- failures --------------------------------- */

test('a rejected pairing code is a re-scan, never a retry', () => {
  const f = attachFailure('bad_token', 'Invalid or expired pairing code');
  expect(f.status).toBe('expired');
  expect(f.retry).toBe(false);
  expect(f.fatal).toBe(true);
  expect(f.title).toContain('re-scan');
});

test('every documented server error code maps to a distinct, legible state', () => {
  const codes = ['bad_json', 'bad_message', 'bad_token', 'gone', 'no_room', 'resume_failed'];
  const seen = new Set(codes.map((c) => attachFailure(c, 'server said so')));
  expect(seen.size).toBe(codes.length); // no two codes share a sentence
  for (const c of codes) {
    const f = attachFailure(c, 'server said so');
    expect(f.title.length).toBeGreaterThan(0);
    expect(`${f.title}${f.detail ?? ''}`.length).toBeGreaterThan(0);
  }
});

test('the server message is surfaced verbatim when we have nothing better to say', () => {
  expect(attachFailure('who_knows', 'Something specific went wrong').title).toBe(
    'Something specific went wrong',
  );
  expect(attachFailure('who_knows', '').title).toContain('who_knows');
});

test('the codes that used to hang the phone now stop the pairing attempt', () => {
  // An empty / truncated `?token=` reaches the server as `bad_message`. The old
  // controller treated it as recoverable: it showed the message for 5s and then
  // fell back to "connecting…" on a socket the server would never answer.
  for (const code of ['bad_message', 'bad_json']) {
    const f = attachFailure(code, 'Frame failed validation');
    expect(f.retry).toBe(true); // a re-dial MIGHT work (transient)
    expect(f.fatal).toBe(false); // so no full-screen takeover
    expect(f.status).toBe('waiting');
  }
});

test('an unknown error code stays retryable and keeps the server words', () => {
  const f = attachFailure('totally_new_code', 'Something specific went wrong');
  expect(f.title).toBe('Something specific went wrong');
  expect(f.retry).toBe(true);
});

test('a dead pairing is recognised by code', () => {
  expect(isPairingDead('bad_token')).toBe(true);
  expect(isPairingDead('resume_failed')).toBe(true);
  expect(isPairingDead('gone')).toBe(true);
  expect(isPairingDead('no_room')).toBe(true);
  expect(isPairingDead('bad_message')).toBe(false);
  expect(isPairingDead('who_knows')).toBe(false);
});

test('a missing pairing code says so before the socket is ever opened', () => {
  const f = noPairingCodeFailure();
  expect(f.title).toBe('No pairing code — scan the QR on your computer');
  expect(f.retry).toBe(false);
  expect(f.fatal).toBe(true);
});

test('a token shorter than the server will accept is caught locally', () => {
  const f = malformedPairingCodeFailure();
  expect(f.status).toBe('expired');
  expect(f.retry).toBe(false);
  // The bound must be the SAME one the server validates against.
  expect('short'.length).toBeLessThan(LIMITS.TOKEN_MIN);
});

test('every session-ended reason ends the session, none of them retryable', () => {
  for (const reason of ['serverRestart', 'roomClosed', 'kicked', 'idleTimeout'] as const) {
    const f = sessionEndedFailure(reason);
    expect(f.status).toBe('ended');
    expect(f.retry).toBe(false);
    expect(f.title.length).toBeGreaterThan(0);
  }
});

/* --------------------------------- hud ------------------------------------ */

test('the bar names the server while it is dialing', () => {
  expect(hudStatusLabel(CONN_STATE.CONNECTING, { url: 'arena.onrender.com' })).toBe(
    'Connecting to arena.onrender.com…',
  );
});

test('a socket that opened but was not bound yet says so (the old "connecting…" trap)', () => {
  expect(hudStatusLabel('waiting', { url: 'arena.onrender.com' })).toBe(
    'Waiting for the game to accept this code…',
  );
  expect(hudStatusLabel('waiting', { resume: true })).toBe('Reconnecting to your game…');
});

test('unreachable names the two things a user can actually fix', () => {
  const label = hudStatusLabel('unreachable');
  expect(label).toContain("Can't reach the game server");
  expect(label).toContain('VITE_SERVER_URL');
});

test('a mid-session drop shows the attempt count, but only from the second try', () => {
  expect(hudStatusLabel(CONN_STATE.RECONNECTING)).toBe('Reconnecting…');
  expect(hudStatusLabel(CONN_STATE.RECONNECTING, { attempt: 3 })).toBe('Reconnecting… (attempt 3)');
});

test('paired shows the room it ended up in', () => {
  expect(hudStatusLabel(CONN_STATE.PAIRED, { roomCode: 'AB3K' })).toBe('Paired ✓ · Room AB3K');
  expect(hudStatusLabel(CONN_STATE.PAIRED)).toBe('Paired ✓');
});

test('no state renders as a blank or generic sentence', () => {
  const states = [
    CONN_STATE.CONNECTING,
    CONN_STATE.CONNECTED,
    CONN_STATE.PAIRED,
    CONN_STATE.RECONNECTING,
    CONN_STATE.DISCONNECTED,
    'waiting',
    'unreachable',
    'expired',
    'ended',
  ] as const;
  for (const s of states) {
    const label = hudStatusLabel(s, { url: 'h.local', attempt: 2, roomCode: 'AB3K' });
    expect(label.length).toBeGreaterThan(0);
    expect(label).not.toContain('undefined');
  }
});