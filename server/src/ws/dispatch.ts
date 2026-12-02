/**
 * Parses and routes every inbound client message. All room/pairing mutations
 * funnel through here. Keep authority checks explicit (host-only actions,
 * controller binding decided server-side).
 */
import type { ClientMessage, CharacterId } from '@arena/shared';
import { ROOM } from '@arena/shared';
import type { RoomManager } from '../rooms/RoomManager';
import type { PairingService } from '../pairing/PairingService';
import { Player } from '../rooms/Player';
import { makePlayerId } from '../util/ids';
import { send, type AppSocket } from './socket';
import { config } from '../config';

export interface AppContext {
  rooms: RoomManager;
  pairing: PairingService;
  /** Build the controller URL embedded in the QR for a given token. */
  controllerUrl: (token: string) => string;
}

const ROSTER: CharacterId[] = ['pip', 'chonk', 'bolt', 'biscuit'];

export function handleMessage(ctx: AppContext, ws: AppSocket, raw: string): void {
  let msg: ClientMessage;
  try {
    msg = JSON.parse(raw) as ClientMessage;
  } catch {
    return send(ws, { t: 'error', code: 'bad_json', message: 'Invalid message' });
  }

  switch (msg.t) {
    case 'createRoom': {
      const room = ctx.rooms.create();
      const player = newPlayer(room.players.size, msg.name);
      room.addPlayer(player);
      bind(ws, 'laptop', player.id, room.code);
      player.laptop = ws;
      send(ws, { t: 'welcome', playerId: player.id, roomCode: room.code, role: 'laptop' });
      room.broadcastLobby();
      break;
    }

    case 'joinRoom': {
      const room = ctx.rooms.get(msg.roomCode);
      if (!room) return send(ws, { t: 'error', code: 'no_room', message: 'Room not found' });
      if (room.full) return send(ws, { t: 'error', code: 'room_full', message: 'Room is full' });
      const player = newPlayer(room.players.size, msg.name);
      room.addPlayer(player);
      bind(ws, 'laptop', player.id, room.code);
      player.laptop = ws;
      send(ws, { t: 'welcome', playerId: player.id, roomCode: room.code, role: 'laptop' });
      room.broadcastLobby();
      break;
    }

    case 'requestPairing': {
      const { room, player } = resolve(ctx, ws);
      if (!room || !player) return;
      const { token, expiresIn } = ctx.pairing.issue(player.id, room.code);
      send(ws, {
        t: 'pairingToken',
        token,
        controllerUrl: ctx.controllerUrl(token),
        expiresIn,
      });
      break;
    }

    case 'hello': {
      // Phone attaching via a pairing token. The SERVER decides the binding.
      const binding = ctx.pairing.consume(msg.token);
      if (!binding) {
        return send(ws, { t: 'error', code: 'bad_token', message: 'Invalid or expired pairing code' });
      }
      const room = ctx.rooms.get(binding.roomCode);
      const player = room?.players.get(binding.playerId);
      if (!room || !player) {
        return send(ws, { t: 'error', code: 'gone', message: 'Session no longer exists' });
      }
      bind(ws, 'controller', player.id, room.code);
      player.controller = ws;
      send(ws, { t: 'welcome', playerId: player.id, roomCode: room.code, role: 'controller' });
      // Tell the laptop its controller is bound.
      if (player.laptop) send(player.laptop, { t: 'controllerBound', playerId: player.id });
      room.broadcastLobby();
      break;
    }

    case 'ready': {
      const { room, player } = resolve(ctx, ws);
      if (!room || !player) return;
      player.ready = msg.ready;
      room.broadcastLobby();
      break;
    }

    case 'startMatch': {
      const { room, player } = resolve(ctx, ws);
      if (!room || !player) return;
      if (room.hostId !== player.id) {
        return send(ws, { t: 'error', code: 'not_host', message: 'Only the host can start' });
      }
      startCountdown(room);
      break;
    }

    case 'input': {
      const { player } = resolve(ctx, ws);
      if (!player) return;
      // Only accept input from the player's OWN controller socket.
      if (ws.data.role !== 'controller') return;
      // Drop stale/out-of-order inputs.
      if (msg.input.seq <= player.input.seq) return;
      // Merge: accumulate look deltas, keep latest held/move, append edges.
      player.input = {
        ...msg.input,
        look: {
          dx: player.input.look.dx + msg.input.look.dx,
          dy: player.input.look.dy + msg.input.look.dy,
        },
        edges: [...player.input.edges, ...msg.input.edges],
      };
      break;
    }

    case 'ping':
      send(ws, { t: 'pong', ts: msg.ts });
      break;
  }
}

function newPlayer(index: number, name: string): Player {
  const character = ROSTER[index % ROSTER.length]!;
  return new Player(makePlayerId(), (name || 'Player').slice(0, 20), character);
}

function bind(ws: AppSocket, role: 'laptop' | 'controller', playerId: string, roomCode: string): void {
  ws.data.role = role;
  ws.data.playerId = playerId;
  ws.data.roomCode = roomCode;
}

function resolve(ctx: AppContext, ws: AppSocket) {
  const room = ws.data.roomCode ? ctx.rooms.get(ws.data.roomCode) : undefined;
  const player = room && ws.data.playerId ? room.players.get(ws.data.playerId) : undefined;
  return { room, player };
}

/** Simple 5..1 countdown then go live. */
function startCountdown(room: import('../rooms/Room').Room): void {
  room.phase = 'countdown';
  let n = ROOM.COUNTDOWN_FROM;
  const tick = () => {
    const msg = { t: 'countdown' as const, n };
    for (const p of room.players.values()) {
      if (p.laptop) send(p.laptop, msg);
      if (p.controller) send(p.controller, msg);
    }
    if (n <= 0) {
      room.phase = 'live';
      room.broadcastLobby();
      return;
    }
    n--;
    setTimeout(tick, 1000);
  };
  tick();
}

export { config };
