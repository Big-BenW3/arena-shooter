/**
 * Per-connection data attached to every WebSocket, plus the WS handler wiring.
 * One browser tab = one socket. A laptop socket and a phone socket for the
 * same player both carry the same `playerId` once pairing completes.
 */
import type { ServerWebSocket } from 'bun';
import type { Role } from '@arena/shared';

export interface SocketData {
  /** Unique per physical connection. */
  connId: string;
  /** 'laptop' | 'controller'. Set at hello/create/join time. */
  role: Role | null;
  /** The player this socket belongs to (set after join/pairing). */
  playerId: string | null;
  /** The room this socket is in. */
  roomCode: string | null;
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
