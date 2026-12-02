/**
 * Entry point — the ONE Bun web service deployed to Render.
 * Serves: GET /health (checks + keep-warm) and a WebSocket endpoint at /ws.
 * Owns the RoomManager, PairingService and the single GameLoop.
 */
import { config, isOriginAllowed } from './config';
import { healthResponse } from './http/health';
import { RoomManager } from './rooms/RoomManager';
import { PairingService } from './pairing/PairingService';
import { GameLoop } from './game/GameLoop';
import { handleMessage, type AppContext } from './ws/dispatch';
import type { SocketData, AppSocket } from './ws/socket';
import { randomUUID } from 'node:crypto';

const rooms = new RoomManager(config.maxPlayers);
const pairing = new PairingService(config.pairingTokenTtlMs);

const ctx: AppContext = {
  rooms,
  pairing,
  // The QR encodes the frontend controller page + token. The frontend origin
  // is passed from the laptop via the Origin header at upgrade time, or set
  // explicitly via env in production.
  controllerUrl: (token) => {
    const base = config.allowedOrigins[0] ?? 'http://localhost:5173';
    return `${base}/controller.html?token=${encodeURIComponent(token)}`;
  },
};

const server = Bun.serve<SocketData, undefined>({
  port: config.port,

  fetch(req, srv) {
    const url = new URL(req.url);

    if (url.pathname === '/health') return healthResponse();

    if (url.pathname === '/ws') {
      const origin = req.headers.get('origin');
      if (!isOriginAllowed(origin)) {
        return new Response('Forbidden origin', { status: 403 });
      }
      const ok = srv.upgrade(req, {
        data: {
          connId: randomUUID(),
          role: null,
          playerId: null,
          roomCode: null,
        } satisfies SocketData,
      });
      return ok ? undefined : new Response('WebSocket upgrade failed', { status: 400 });
    }

    return new Response('arena-shooter server', { status: 200 });
  },

  websocket: {
    // Coalesce small frames a little; tune after profiling.
    sendPings: true,
    idleTimeout: 60,

    open(ws: AppSocket) {
      ws.send(JSON.stringify({ t: 'connState', state: 'connected' }));
    },

    message(ws: AppSocket, raw) {
      handleMessage(ctx, ws, typeof raw === 'string' ? raw : raw.toString());
    },

    close(ws: AppSocket) {
      const { roomCode, playerId, role } = ws.data;
      if (!roomCode || !playerId) return;
      const room = rooms.get(roomCode);
      const player = room?.players.get(playerId);
      if (!room || !player) return;

      if (role === 'controller' && player.controller === ws) {
        player.controller = null; // allow clean re-pair
      } else if (role === 'laptop' && player.laptop === ws) {
        player.laptop = null;
        // OPEN DECISION: on laptop drop, remove player after a grace period to
        // support reconnect. MVP: remove immediately.
        room.removePlayer(playerId);
      }
      room.broadcastLobby();
    },
  },
});

new GameLoop(rooms, config.tickRate, config.snapshotRate).start();

console.log(
  `[arena-shooter] listening on :${server.port}  env=${config.nodeEnv}  ` +
    `tick=${config.tickRate}Hz snapshot=${config.snapshotRate}Hz`,
);
