/**
 * Parses and routes every inbound client message. All room/pairing mutations
 * funnel through here. Keep authority checks explicit (host-only actions,
 * controller binding decided server-side).
 *
 * ENTRY GATE (frozen): every frame is parsed, then shape/bounds-validated by
 * `validateClientMessage` from '@arena/shared', which never throws.
 *   - unparseable JSON      -> error 'bad_json'
 *   - shape/bounds-invalid  -> error 'bad_message'
 * A frame that fails the gate never mutates any state.
 */
import type { ClientMessage, CharacterId, OneShotAction, Role } from '@arena/shared';
import { RATES, validateClientMessage } from '@arena/shared';
import type { RoomManager } from '../rooms/RoomManager';
import type { PairingService } from '../pairing/PairingService';
import type { ResumeTokenService } from '../pairing/ResumeTokenService';
import type { ResumeBinding } from '../pairing/ResumeTokenService';
import { Player } from '../rooms/Player';
import { makePlayerId } from '../util/ids';
import { send, type AppSocket } from './socket';
import { normalizeOrigin } from '../config';
import { startMatch, rematch } from '../game/match';

export interface AppContext {
  rooms: RoomManager;
  pairing: PairingService;
  resume: ResumeTokenService;
  /**
   * Build the controller URL embedded in the QR for a given token. Built from
   * the REQUESTING laptop's Origin header (captured at upgrade into ws.data) so
   * multi-origin deploys each QR the right domain; falls back to the env
   * default (config.controllerOrigin) when no Origin is presented.
   */
  controllerUrl: (token: string, origin?: string | null) => string;
}

const ROSTER: CharacterId[] = ['pip', 'chonk', 'bolt', 'biscuit'];

/** Flood guard on controller input (labeled default: generous, well above
 *  RATES.INPUT_MAX so a burst of legit samples is never dropped). */
const INPUT_FLOOD_PER_SEC = 4 * RATES.INPUT_MAX;

/** Per-socket input counters for the flood guard (keyed by connection id). */
const inputBuckets = new Map<string, { n: number; resetAt: number }>();

export function handleMessage(ctx: AppContext, ws: AppSocket, raw: string): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return send(ws, { t: 'error', code: 'bad_json', message: 'Frame was not valid JSON' });
  }
  const msg = validateClientMessage(parsed);
  if (!msg) {
    return send(ws, {
      t: 'error',
      code: 'bad_message',
      message: 'Frame failed validation (unknown type, missing or out-of-range field)',
    });
  }
  route(ctx, ws, msg);
}

function route(ctx: AppContext, ws: AppSocket, msg: ClientMessage): void {
  switch (msg.t) {
    /* ------------------------------- laptops ------------------------------ */

    case 'createRoom': {
      if (!requireLaptopOrFresh(ws)) return;
      detach(ctx, ws);
      // `mode` is optional on the wire; omitted = 'ffa'. The per-mode player
      // cap (ffa 8 / duel 2 / practice 1) is decided by RoomManager.create.
      const room = ctx.rooms.create(msg.mode ?? 'ffa');
      const player = newPlayer(room.players.size, msg.name);
      player.origin = ws.data.origin;
      room.addPlayer(player);
      bind(ws, 'laptop', player.id, room.code);
      player.laptop = ws;
      welcome(ctx, ws, 'laptop', player, room.code);
      room.broadcastLobby();
      break;
    }

    case 'joinRoom': {
      if (!requireLaptopOrFresh(ws)) return;
      const room = ctx.rooms.get(msg.roomCode);
      if (!room) return send(ws, { t: 'error', code: 'no_room', message: 'Room not found' });
      if (room.full) {
        return send(ws, { t: 'error', code: 'room_full', message: 'Room is full' });
      }
      detach(ctx, ws);
      const player = newPlayer(room.players.size, msg.name);
      player.origin = ws.data.origin;
      room.addPlayer(player);
      bind(ws, 'laptop', player.id, room.code);
      player.laptop = ws;
      welcome(ctx, ws, 'laptop', player, room.code);
      room.broadcastLobby();
      break;
    }

    case 'requestPairing': {
      if (!requireLaptop(ws)) return;
      const { room, player } = resolve(ctx, ws);
      if (!room || !player) return;
      const { token, expiresIn } = ctx.pairing.issue(player.id, room.code);
      send(ws, {
        t: 'pairingToken',
        token,
        controllerUrl: ctx.controllerUrl(token, player.origin ?? ws.data.origin),
        expiresIn,
      });
      break;
    }

    /* ------------------------------- pairing ------------------------------ */

    case 'hello': {
      // Phone attaching via a pairing token. The SERVER alone decides which
      // player this socket may drive — the phone cannot name a playerId.
      if (ws.data.role !== null) {
        return send(ws, {
          t: 'error',
          code: 'bad_role',
          message: 'This socket is already bound; send `resume` instead',
        });
      }
      const binding = ctx.pairing.consume(msg.token); // single-use: burned here
      if (!binding) {
        // Unknown, expired, already-consumed or revoked token.
        return send(ws, {
          t: 'error',
          code: 'bad_token',
          message: 'Invalid or expired pairing code',
        });
      }
      const room = ctx.rooms.get(binding.roomCode);
      const player = room?.players.get(binding.playerId);
      if (!room || !player) {
        return send(ws, { t: 'error', code: 'gone', message: 'Session no longer exists' });
      }
      // Take over from any phone that still holds the pairing.
      if (player.controller && player.controller !== ws) {
        send(player.controller, { t: 'sessionEnded', reason: 'kicked' });
        closeQuietly(player.controller);
        player.controller = null;
      }
      bind(ws, 'controller', player.id, room.code);
      player.controller = ws;
      welcome(ctx, ws, 'controller', player, room.code);
      // Tell the laptop its controller is bound.
      if (player.laptop) send(player.laptop, { t: 'controllerBound', playerId: player.id });
      send(ws, { t: 'connState', state: 'paired' });
      room.broadcastLobby();
      break;
    }

    /* ------------------------------- resume ------------------------------- */

    case 'resume': {
      rebind(ctx, ws, msg.role, msg.playerId, msg.roomCode, msg.token);
      break;
    }

    /* ------------------------------- lobby -------------------------------- */

    case 'ready': {
      if (!requireLaptop(ws)) return;
      const { room, player } = resolve(ctx, ws);
      if (!room || !player) return;
      player.ready = msg.ready;
      room.broadcastLobby();
      break;
    }

    case 'startMatch': {
      if (!requireLaptop(ws)) return;
      const { room, player } = resolve(ctx, ws);
      if (!room || !player) return;
      if (room.hostId !== player.id) {
        return send(ws, { t: 'error', code: 'not_host', message: 'Only the host can start' });
      }
      if (room.phase !== 'lobby') {
        return send(ws, {
          t: 'error',
          code: 'not_host',
          message: 'A match is already starting or running',
        });
      }
      // ARCHITECTURE §6: no match begins for a player expected to use a phone
      // until their controller is paired (or they opted into alternate input).
      // LABELED DEFAULT (open decision): the `altInput` opt-in flag does not
      // exist yet — Phase C may add a per-player opt-in message. Until then the
      // gate is absolute and the lobby shows exactly who is waiting.
      const unpaired = [...room.players.values()].filter((p) => !p.controllerPaired);
      if (unpaired.length > 0) {
        const names = unpaired.map((p) => p.name).join(', ');
        return send(ws, {
          t: 'error',
          code: 'unpaired',
          message: `Waiting for a phone to pair: ${names}`,
        });
      }
      startMatch(room);
      break;
    }

    case 'rematch': {
      if (!requireLaptop(ws)) return;
      const { room, player } = resolve(ctx, ws);
      if (!room || !player) return;
      if (room.hostId !== player.id) {
        return send(ws, {
          t: 'error',
          code: 'not_host',
          message: 'Only the host can request a rematch',
        });
      }
      if (room.phase !== 'results') {
        return send(ws, {
          t: 'error',
          code: 'not_host',
          message: 'Rematch is only available on the results screen',
        });
      }
      rematch(room);
      break;
    }

    /* ------------------------------- input -------------------------------- */

    case 'input': {
      const { player } = resolve(ctx, ws);
      if (!player) return;
      // ONLY the player's own controller socket may drive them. A laptop socket
      // (or an unbound one, e.g. a phone that failed to pair) is ignored.
      if (ws.data.role !== 'controller') return;
      if (!player.controller || player.controller !== ws) return;

      // Flood guard: never let a hostile socket flood the merge queue.
      const bucket = inputBuckets.get(ws.data.connId);
      const now = Date.now();
      if (bucket && now < bucket.resetAt) {
        if (bucket.n >= INPUT_FLOOD_PER_SEC) return;
        bucket.n++;
      } else {
        inputBuckets.set(ws.data.connId, { n: 1, resetAt: now + 1000 });
      }

      // Drop stale/out-of-order samples (seq is monotonic per connection).
      if (msg.input.seq <= player.input.seq) return;

      // MERGE (not overwrite): accumulate look deltas and edges, keep the
      // latest held/move. The simulation applies every accumulated edge
      // exactly once on its next fixed step, then clears them — so an edge is
      // applied once even if it arrived split across several input messages
      // inside one tick.
      player.input = {
        ...msg.input,
        look: {
          dx: clampAccum(player.input.look.dx + msg.input.look.dx),
          dy: clampAccum(player.input.look.dy + msg.input.look.dy),
        },
        edges: mergeEdges(player.input.edges, msg.input.edges),
      };
      break;
    }

    case 'ping':
      send(ws, { t: 'pong', ts: msg.ts });
      break;
  }
}

/**
 * Re-bind this socket to an existing player using a resume token. Single-flight
 * and rotating: the presented token is burned here, and the resulting welcome
 * carries a brand new one (the old one is dead from this moment on).
 */
function rebind(
  ctx: AppContext,
  ws: AppSocket,
  role: Role,
  playerId: string,
  roomCode: string,
  token: string,
): void {
  // Normalise the room code the same way RoomManager stores it.
  const code = roomCode.toUpperCase();

  const binding: ResumeBinding | null = ctx.resume.consume(token, role, playerId, code);
  if (!binding) {
    return send(ws, {
      t: 'error',
      code: 'resume_failed',
      message: 'Resume token unknown, expired, or already used — create/join again',
    });
  }

  const room = ctx.rooms.get(binding.roomCode);
  const player = room?.players.get(binding.playerId);
  if (!room || !player) {
    return send(ws, { t: 'error', code: 'gone', message: 'That player no longer exists' });
  }

  // A resumed laptop cancels its grace window.
  if (binding.role === 'laptop') room.cancelGrace(player);

  // This socket may already hold another player (e.g. a fresh tab that first
  // created a room): release that slot before taking the new one.
  detach(ctx, ws);

  bind(ws, binding.role, player.id, room.code);
  if (binding.role === 'laptop') {
    if (player.laptop && player.laptop !== ws) {
      send(player.laptop, { t: 'sessionEnded', reason: 'kicked' });
      closeQuietly(player.laptop);
    }
    player.laptop = ws;
  } else {
    if (player.controller && player.controller !== ws) {
      send(player.controller, { t: 'sessionEnded', reason: 'kicked' });
      closeQuietly(player.controller);
    }
    player.controller = ws;
  }

  welcome(ctx, ws, binding.role, player, room.code);
  if (binding.role === 'controller') {
    if (player.laptop) send(player.laptop, { t: 'controllerBound', playerId: player.id });
    send(ws, { t: 'connState', state: 'paired' });
  }
  room.broadcastLobby();
}

/** Send `welcome` with a freshly minted (rotated) resume token. */
function welcome(
  ctx: AppContext,
  ws: AppSocket,
  role: Role,
  player: Player,
  roomCode: string,
): void {
  const resumeToken = ctx.resume.issue(player.id, roomCode, role);
  send(ws, { t: 'welcome', playerId: player.id, roomCode, role, resumeToken });
}

/** Append one-shot edges, capped so a long queue cannot grow unbounded while
 *  the room is not live (countdown / results) before being applied. */
function mergeEdges(
  pending: readonly OneShotAction[],
  incoming: readonly OneShotAction[],
): OneShotAction[] {
  const MAX_PENDING = 16;
  const out = [...pending, ...incoming];
  return out.length > MAX_PENDING ? out.slice(out.length - MAX_PENDING) : out;
}

/** Cap accumulated look delta (radians) per tick so a queue of samples can
 *  never spin the player a full turn in one step (a full turn is ~6.28 rad). */
function clampAccum(v: number): number {
  const MAX_LOOK_ACCUM = 4;
  return v < -MAX_LOOK_ACCUM ? -MAX_LOOK_ACCUM : v > MAX_LOOK_ACCUM ? MAX_LOOK_ACCUM : v;
}

/** Drop the per-connection input flood bucket (called on socket close). */
export function forgetConnection(connId: string): void {
  inputBuckets.delete(connId);
}

function newPlayer(index: number, name: string): Player {
  const character = ROSTER[index % ROSTER.length]!;
  return new Player(makePlayerId(), (name || 'Player').slice(0, 20), character);
}

function bind(ws: AppSocket, role: Role, playerId: string, roomCode: string): void {
  ws.data.role = role;
  ws.data.playerId = playerId;
  ws.data.roomCode = roomCode;
}

/** Release whatever player this socket currently holds. A released laptop slot
 *  enters the grace window (the tab may be navigating, not leaving); a released
 *  controller can be re-paired or resumed immediately. */
function detach(ctx: AppContext, ws: AppSocket): void {
  const { roomCode, playerId, role } = ws.data;
  if (!roomCode || !playerId || !role) return;
  const room = ctx.rooms.get(roomCode);
  const player = room?.players.get(playerId);
  if (!player) return;
  if (role === 'laptop' && player.laptop === ws) {
    player.laptop = null;
    room?.startLaptopGrace(playerId);
  }
  if (role === 'controller' && player.controller === ws) player.controller = null;
  ws.data.role = null;
  ws.data.playerId = null;
  ws.data.roomCode = null;
}

function resolve(ctx: AppContext, ws: AppSocket) {
  const room = ws.data.roomCode ? ctx.rooms.get(ws.data.roomCode) : undefined;
  const player = room && ws.data.playerId ? room.players.get(ws.data.playerId) : undefined;
  return { room, player };
}

/** `requestPairing` / `ready` / `startMatch` / `rematch` are laptop-only. */
function requireLaptop(ws: AppSocket): boolean {
  if (ws.data.role === 'laptop') return true;
  if (ws.data.role === null) {
    send(ws, {
      t: 'error',
      code: 'not_bound',
      message: 'This socket is not bound to a player yet',
    });
    return false;
  }
  send(ws, {
    t: 'error',
    code: 'bad_role',
    message: 'This action is only allowed from the laptop client',
  });
  return false;
}

/**
 * `createRoom` / `joinRoom` are the actions that ESTABLISH a laptop binding, so
 * they are accepted from a fresh socket (and from an already-bound laptop
 * socket, whose old slot is released first). A controller socket may not create
 * or join anything.
 */
function requireLaptopOrFresh(ws: AppSocket): boolean {
  if (ws.data.role === 'laptop' || ws.data.role === null) return true;
  send(ws, {
    t: 'error',
    code: 'bad_role',
    message: 'A controller cannot create or join a room',
  });
  return false;
}

function closeQuietly(ws: AppSocket): void {
  try {
    ws.close();
  } catch {
    /* already closing */
  }
}