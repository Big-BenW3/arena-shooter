/**
 * Per-connection data attached to every WebSocket, plus the WS handler wiring.
 * One browser tab = one socket. A laptop socket and a phone socket for the
 * same player both carry the same `playerId` once pairing completes.
 */
import type { ServerWebSocket } from 'bun';
import type { Role, SessionEndedReason } from '@arena/shared';

export interface SocketData {
  /** Unique per physical connection. */
  connId: string;
  /** 'laptop' | 'controller'. Set at hello/create/join/resume time. */
  role: Role | null;
  /** The player this socket belongs to (set after join/pairing). */
  playerId: string | null;
  /** The room this socket is in. */
  roomCode: string | null;
  /** Origin header captured at upgrade time. Used to build the controller QR
   *  URL for THIS laptop's origin (multi-origin deploys: localhost, Vercel
   *  preview, production domain). Never trusted for anything else. */
  origin: string | null;
}

export type AppSocket = ServerWebSocket<SocketData>;

/** Convenience senders — keep JSON encoding in one place. */
export function send(ws: AppSocket, msg: unknown): void {
  try {
    ws.send(JSON.stringify(msg));
  } catch {
    /* socket closing; ignore */
  }
}

/** Registry of every live socket. Lets a removed room tell its stragglers. */
export class SocketRegistry {
  private readonly sockets = new Set<AppSocket>();

  add(ws: AppSocket): void {
    this.sockets.add(ws);
  }

  remove(ws: AppSocket): void {
    this.sockets.delete(ws);
  }

  get size(): number {
    return this.sockets.size;
  }

  /** `sessionEnded` + close for every live socket still bound to a room code. */
  endRoom(roomCode: string, reason: SessionEndedReason): void {
    const victims = [...this.sockets].filter((ws) => ws.data.roomCode === roomCode);
    for (const ws of victims) {
      send(ws, { t: 'sessionEnded', reason });
      try {
        ws.close();
      } catch {
        /* already closing */
      }
    }
  }
}