/**
 * Laptop game-client networking. Owns the socket, the resume handshake, clock
 * sync and the RTT probe, and turns server frames into the events the renderer
 * needs.
 *
 * Lifecycle (see PROTOCOL.md "Resume flow"):
 *  1. The lobby page stored `resumeToken` / `playerId` / `roomCode` in
 *     sessionStorage on its `welcome`.
 *  2. This page opens a fresh socket and sends `resume` {role:'laptop', ...}
 *     as the FIRST frame — Connection.setHello guarantees it.
 *  3. The reply `welcome` re-binds the socket to the same player and carries a
 *     NEW resumeToken, which we adopt + persist + re-register as the next
 *     greeting (rotation). Any later socket (reconnect included) resumes again.
 *  4. `error` 'resume_failed' means the token is consumed/dead: stop replaying
 *     it and surface the session-expired UI (back to lobby).
 *  5. `sessionEnded` means this room is over for now: stop auto-reconnecting
 *     (the page decides what a retry means), KEEP the credentials so the
 *     "Reconnect" button can genuinely attempt one more resume, and show the
 *     ended UI. A room can outlive a dropped socket; a server restart cannot,
 *     and that retry is answered by another sessionEnded / an error.
 */
import type {
  ServerMessage,
  WelcomeMsg,
  Snapshot,
  AuthState,
  LobbyState,
  ScoreEntry,
  SessionEndedReason,
  ClientMessage,
} from '@arena/shared';
import { Connection } from '../net/Connection';
import { loadCredentials, saveCredentials, type ResumeCredentials } from '../net/session';
import { ClockSync } from './ClockSync';

/** How often the laptop pings for the RTT readout (ms). */
const PING_INTERVAL_MS = 2000;

export interface NetHandlers {
  onSnapshot?: (s: Snapshot) => void;
  onAck?: (a: AuthState) => void;
  /** First successful bind on this socket (resume accepted). */
  onWelcome?: (m: WelcomeMsg) => void;
  onLobby?: (l: LobbyState) => void;
  onCountdown?: (n: number) => void;
  onResults?: (scores: ScoreEntry[]) => void;
  onSessionEnded?: (reason: SessionEndedReason) => void;
  /** Recoverable rejection. `resume_failed` is reported here. */
  onError?: (code: string, message: string) => void;
  /** Smoothed round-trip time (ms), 0 until the first pong. */
  onRtt?: (ms: number) => void;
  onConnState?: (open: boolean) => void;
}

export class NetClient {
  private readonly conn = new Connection();
  private readonly handlers: NetHandlers;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pingSentAt = 0;
  /** True once a resume was rejected — the greeting stops replaying. */
  private resumeDead = false;

  readonly clock = new ClockSync();
  /** Bound playerId (from the latest welcome), '' before that. */
  playerId = '';
  roomCode = '';
  /** True when this socket was accepted by the server (resume honoured). */
  bound = false;

  constructor(handlers: NetHandlers = {}) {
    this.handlers = handlers;
  }

  /** Credentials this page will try to resume with (null → nothing to resume). */
  get credentials(): ResumeCredentials | null {
    return loadCredentials();
  }

  /**
   * Open the socket with the resume handshake as the first frame. Returns false
   * when there is no stored session — the caller shows the expired UI instead.
   */
  start(): boolean {
    const creds = this.credentials;
    if (!creds) return false;

    this.playerId = creds.playerId;
    this.roomCode = creds.roomCode;

    this.conn
      .setHello((): ClientMessage | null =>
        this.resumeDead
          ? null
          : {
              t: 'resume',
              role: 'laptop',
              playerId: creds.playerId,
              roomCode: creds.roomCode,
              token: loadCredentials()?.resumeToken ?? creds.resumeToken,
            })
      .onMessage((m: ServerMessage) => this.handle(m))
      .onStateChange((s) => {
        if (s === 'open') {
          this.bound = false;
          this.pingSentAt = Date.now();
          this.ping();
          this.handlers.onConnState?.(true);
        } else {
          this.handlers.onConnState?.(false);
        }
      });

    this.conn.connect();
    this.pingTimer = setInterval(() => this.ping(), PING_INTERVAL_MS);
    return true;
  }

  /** Probe latency; also feeds the clock-offset estimator. */
  ping(): void {
    if (!this.conn.open) return; // a stale probe would fake a huge RTT
    this.pingSentAt = Date.now();
    this.conn.send({ t: 'ping', ts: this.pingSentAt });
  }

  /** Host-only, from the results screen (server enforces host + phase). */
  rematch(): void {
    this.conn.send({ t: 'rematch' });
  }

  /** Re-arm the resume greeting and reconnect (the "Reconnect" button). Returns
   *  false when there is nothing left to resume — the caller then sends the user
   *  back to the lobby. */
  retryResume(): boolean {
    const creds = loadCredentials();
    if (!creds) return false;
    this.resumeDead = false;
    this.bound = false;
    this.conn.close();
    this.conn.connect();
    if (!this.pingTimer) this.pingTimer = setInterval(() => this.ping(), PING_INTERVAL_MS);
    return true;
  }

  stop(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
    this.conn.close();
  }

  private handle(m: ServerMessage): void {
    switch (m.t) {
      case 'welcome':
        this.bound = true;
        this.playerId = m.playerId;
        this.roomCode = m.roomCode;
        if (m.role !== 'controller') {
          // Rotate: persist the fresh token and make it the next greeting.
          saveCredentials({ resumeToken: m.resumeToken, playerId: m.playerId, roomCode: m.roomCode });
          this.resumeDead = false;
        }
        this.handlers.onWelcome?.(m);
        break;

      case 'snapshot':
        // Clock alignment uses the arrival time + RTT, never raw local time.
        this.clock.observeSnapshot(m.snapshot.time);
        this.handlers.onSnapshot?.(m.snapshot);
        break;

      case 'ack':
        this.handlers.onAck?.(m.authState);
        break;

      case 'lobby':
        this.handlers.onLobby?.(m.lobby);
        break;

      case 'countdown':
        this.handlers.onCountdown?.(m.n);
        break;

      case 'results':
        this.handlers.onResults?.(m.scores);
        break;

      case 'pong': {
        if (this.pingSentAt > 0) {
          this.clock.observeRtt(Date.now() - this.pingSentAt);
          this.handlers.onRtt?.(this.clock.rtt);
        }
        break;
      }

      case 'connState':
        // Surface server-side view of the lifecycle next to the socket states.
        break;

      case 'error':
        if (m.code === 'resume_failed') {
          // Single-flight: the token is gone, replaying it can only fail.
          this.resumeDead = true;
        }
        this.handlers.onError?.(m.code, m.message);
        break;

      case 'sessionEnded':
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = null;
        // Stop reconnecting on our own — the page decides what a retry means.
        this.conn.close();
        // Credentials are KEPT so the "Reconnect" button can genuinely attempt
        // a resume (a room can outlive a dropped socket). PROTOCOL's server
        // restart makes the tokens dead; that retry is answered by another
        // sessionEnded / internal error and the user lands back in the lobby.
        this.resumeDead = false;
        this.bound = false;
        this.handlers.onSessionEnded?.(m.reason);
        break;
    }
  }
}