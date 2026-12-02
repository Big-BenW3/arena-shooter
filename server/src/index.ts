/**
 * Entry point — the ONE Bun web service deployed to Render.
 * Serves: GET /health (checks + keep-warm) and a WebSocket endpoint at /ws.
 * Owns the RoomManager, PairingService, ResumeTokenService and the GameLoop.
 */
import { config, isOriginAllowed, normalizeOrigin } from './config';
import { healthResponse } from './http/health';
import { StaticFiles } from './http/static';
import { RoomManager } from './rooms/RoomManager';
import { PairingService } from './pairing/PairingService';
import { ResumeTokenService } from './pairing/ResumeTokenService';
import { GameLoop } from './game/GameLoop';
import { handleMessage, forgetConnection, type AppContext } from './ws/dispatch';
import { SocketRegistry, send, type SocketData, type AppSocket } from './ws/socket';
import { randomUUID } from 'node:crypto';

const registry = new SocketRegistry();

/** The built frontend, served by this same service (single-service deploy).
 *  No-op locally until `bun run --cwd web build` has produced web/dist. */
const staticFiles = new StaticFiles(config.staticDir);
if (staticFiles.enabled) {
  console.log(`[arena-shooter] serving the built frontend from ${config.staticDir}`);
}

const pairing = new PairingService(config.pairingTokenTtlMs);
const resume = new ResumeTokenService(config.resumeTokenTtlMs);

const rooms = new RoomManager(config.maxPlayers, {
  // A swept player loses every credential it ever held.
  revokeForPlayer: (playerId) => {
    pairing.revokeForPlayer(playerId);
    resume.revokeAll(playerId);
  },
  // A room deleted past its empty TTL: anything still bound to it is done.
  onRoomRemoved: (roomCode) => registry.endRoom(roomCode, 'roomClosed'),
});

const ctx: AppContext = {
  rooms,
  pairing,
  resume,
  // The QR encodes the frontend controller page + token. Built from the
  // REQUESTING laptop's Origin header (captured at upgrade) so every deployment
  // QRs its own domain; falls back to the env default (CONTROLLER_ORIGIN).
  controllerUrl: (token, origin) => {
    const base = normalizeOrigin(origin) ?? config.controllerOrigin;
    return `${base}/controller.html?token=${encodeURIComponent(token)}`;
  },
};

const server = Bun.serve<SocketData>({
  port: config.port,

  fetch(req, srv) {
    const url = new URL(req.url);

    if (url.pathname === '/health') return healthResponse();

    if (url.pathname === '/ws') {
      const origin = req.headers.get('origin');
      // Same-origin (single-service) and dev are both allowed; see
      // config.isOriginAllowed for the full gate.
      if (!isOriginAllowed(origin, url.host)) {
        return new Response('Forbidden origin', { status: 403 });
      }
      const ok = srv.upgrade(req, {
        data: {
          connId: randomUUID(),
          role: null,
          playerId: null,
          roomCode: null,
          // Captured here so `requestPairing` can QR THIS laptop's origin.
          origin: normalizeOrigin(origin),
        } satisfies SocketData,
      });
      return ok ? undefined : new Response('WebSocket upgrade failed', { status: 400 });
    }

    // Everything else is the built frontend (single-service deployment), so a
    // phone can open the exact same URL the laptop used.
    if (url.pathname !== '/health') {
      const page = staticFiles.respond(url.pathname, req.method);
      if (page) return page;
    }

    return new Response('arena-shooter server', { status: 200 });
  },

  websocket: {
    // Coalesce small frames a little; tune after profiling.
    sendPings: true,
    idleTimeout: 60,

    open(ws: AppSocket) {
      registry.add(ws);
      send(ws, { t: 'connState', state: 'connected' });
    },

    message(ws: AppSocket, raw) {
      handleMessage(ctx, ws, typeof raw === 'string' ? raw : raw.toString());
    },

    close(ws: AppSocket) {
      registry.remove(ws);
      forgetConnection(ws.data.connId);
      const { roomCode, playerId, role } = ws.data;
      if (!roomCode || !playerId || !role) return;
      const room = rooms.get(roomCode);
      const player = room?.players.get(playerId);
      if (!room || !player) return;

      if (role === 'controller' && player.controller === ws) {
        // Phone drop: unbind immediately, allow a clean re-pair or a resume.
        player.controller = null;
        room.broadcastLobby();
      } else if (role === 'laptop' && player.laptop === ws) {
        // Laptop drop: keep the slot for the grace window so the tab can
        // resume (page navigation, tunnel restart, phone-side sleep). The lobby
        // shows connected=false in the meantime.
        player.laptop = null;
        room.startLaptopGrace(playerId);
        room.broadcastLobby();
      }
    },
  },
});

new GameLoop(rooms, config.tickRate, config.snapshotRate).start();

console.log(
  `[arena-shooter] listening on :${server.port}  env=${config.nodeEnv}  ` +
    `tick=${config.tickRate}Hz snapshot=${config.snapshotRate}Hz  ` +
    `grace=${config.laptopGraceMs}ms match=${config.matchDurationMs}ms ` +
    `killLimit=${config.killLimit}`,
);