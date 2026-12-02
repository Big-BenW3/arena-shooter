/**
 * Laptop game-client networking. Subscribes to snapshots + acks and forwards
 * them to the renderer. NOTE: navigating lobby → game opens a fresh socket, so
 * a real build carries a short-lived resume token to re-bind to the same
 * playerId. That resume handshake is a documented TODO; here we expose the
 * intake the renderer needs.
 */
import type { ServerMessage, Snapshot, AuthState } from '@arena/shared';
import { Connection } from '../net/Connection';

export class NetClient {
  private conn = new Connection();
  onSnapshot: (s: Snapshot) => void = () => {};
  onAck: (a: AuthState) => void = () => {};
  onState: (s: string) => void = () => {};

  start() {
    this.conn.onStateChange((s) => this.onState(s)).onMessage((m: ServerMessage) => {
      switch (m.t) {
        case 'snapshot': this.onSnapshot(m.snapshot); break;
        case 'ack': this.onAck(m.authState); break;
        case 'sessionEnded': this.onState('ended'); break;
      }
      // TODO: on first open, send a resume message with the stored playerId +
      // reconnect token (set in the lobby) so this socket re-binds correctly.
    });
    this.conn.connect();
  }

  ping() { this.conn.send({ t: 'ping', ts: Date.now() }); }
}
