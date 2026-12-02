/**
 * Laptop networking for the PRACTICE page (a real server room, mode
 * 'practice').
 *
 * It is the two halves of the other two clients glued together:
 *  - like the LOBBY page it can ESTABLISH a session (there may be nothing to
 *    resume — practice.html is opened from the landing page, not from a lobby
 *    that already holds a room), so the greeting frame is
 *    `createRoom {name, mode:'practice'}` when sessionStorage is empty;
 *  - like the GAME client it consumes snapshots + acks, syncs the server clock
 *    (ClockSync from game/, shared so remote interpolation is identical) and
 *    probes the RTT for the HUD readout.
 *
 * Resume stays first-class: a reload of practice.html presents the stored
 * credential and re-binds to the same drill room. A rejected resume (or a dead
 * room) falls back to a fresh `createRoom` on the SAME socket instead of
 * stranding the user on an error screen.
 *
 * PROTOCOL.md is the contract for every frame named here.
 */
import type {
  ServerMessage,
  WelcomeMsg,
  PairingTokenMsg,
  ControllerBoundMsg,
  Snapshot,
  AuthState,
  LobbyState,
  ScoreEntry,
  SessionEndedReason,
  ClientMessage,
  RoomMode,
} from '@arena/shared';
import { Connection } from './Connection';
import { loadCredentials, saveCredentials, clearCredentials, type ResumeCredentials } from './session';
import { ClockSync } from '../game/ClockSync';

/** How often the page pings for the RTT readout (ms). */
const PING_INTERVAL_MS = 2000;

export interface PracticeHandlers {
  /** Bound on this socket (fresh create or an accepted resume). */
  onWelcome?: (m: WelcomeMsg) => void;
  /** Fresh pairing token + QR URL for the phone. */
  onPairing?: (m: PairingTokenMsg) => void;
  /** A phone controller bound to our player. */
  onControllerBound?: (m: ControllerBoundMsg) => void;
  onLobby?: (l: LobbyState) => void;
  onCountdown?: (n: number) => void;
  onSnapshot?: (s: Snapshot) => void;
  onAck?: (a: AuthState) => void;
  onResults?: (scores: ScoreEntry[]) => void;
  onSessionEnded?: (reason: SessionEndedReason) => void;
  /** Recoverable rejection (`resume_failed`, `bad_token`, `room_full`, …). */
  onError?: (code: string, message: string) => void;
  /** Smoothed round-trip time (ms), 0 until the first pong. */
  onRtt?: (ms: number) => void;
  onConnState?: (open: boolean) => void;
}

export interface PracticeOptions {
  /** Display name for the room when we have to create one. */
  name: string;
  /** Room mode created when there is nothing to resume. */
  mode: RoomMode;
}

export class PracticeClient {
  private readonly conn = new Connection();
  private readonly handlers: PracticeHandlers;
  private readonly opts: PracticeOptions;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pingSentAt = 0;
  /** True once a resume was rejected — stop replaying that token. */
  private resumeDead = false;
  private started = false;

  readonly clock = new ClockSync();
  /** Bound playerId (from the latest welcome), '' before that. */
  playerId = '';
  roomCode = '';
  /** True once the server accepted this socket. */
  bound = false;

  constructor(handlers: PracticeHandlers = {}, opts: PracticeOptions) {
    this.handlers = handlers;
    this.opts = opts;
  }

  /** Credentials this page would resume with (null → it creates a room). */
  get credentials(): ResumeCredentials | null {
    return loadCredentials();
  }

  /** Open the socket. The greeting is either the resume handshake (a reload of
   *  this page) or a fresh `createRoom`. */
  start(): void {
    if (this.started) return;
    this.started = true;

    const creds = this.credentials;
    if (creds) {
      this.playerId = creds.playerId;
      this.roomCode = creds.roomCode;
    }

    this.conn
      .setHello(() => this.greeting())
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
  }

  /** The FIRST frame on every socket open. Resume when we hold a live token,
   *  otherwise create the practice room; nothing once the session is known dead
   *  (the page has already sent a fresh `createRoom` on this socket). */
  private greeting(): ClientMessage | null {
    if (this.resumeDead) return null;
    const creds = loadCredentials();
    if (creds) {
      return {
        t: 'resume',
        role: 'laptop',
        playerId: creds.playerId,
        roomCode: creds.roomCode,
        token: creds.resumeToken,
      };
    }
    return { t: 'createRoom', name: this.opts.name, mode: this.opts.mode };
  }

  /** Ask for a fresh pairing token (mints a NEW QR; the old one is single-use). */
  requestPairing(): void {
    this.conn.send({ t: 'requestPairing' });
  }

  /** Host-only: start the drill (the server gates on host + phase + pairing). */
  startDrill(): void {
    this.conn.send({ t: 'startMatch' });
  }

  /** Probe latency; also feeds the clock-offset estimator. */
  ping(): void {
    if (!this.conn.open) return; // a stale probe would fake a huge RTT
    this.pingSentAt = Date.now();
    this.conn.send({ t: 'ping', ts: this.pingSentAt });
  }

  /** Re-arm the resume greeting and reconnect (the overlay's Reconnect). */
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

      case 'pairingToken':
        this.handlers.onPairing?.(m);
        break;

      case 'controllerBound':
        this.handlers.onControllerBound?.(m);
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
        // Surface server-side view of the lifecycle; the socket states already
        // drive the HUD readout.
        break;

      case 'error': {
        // The stored session can never be used again (single-flight token, or
        // the room/player it pointed at is gone): start a fresh room right now
        // on this socket rather than leaving the page stuck.
        if (m.code === 'resume_failed' || m.code === 'gone') this.createFresh();
        this.resumeDead = m.code === 'resume_failed';
        this.handlers.onError?.(m.code, m.message);
        break;
      }

      case 'sessionEnded':
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = null;
        // Stop reconnecting on our own — the page decides what a retry means.
        this.conn.close();
        this.resumeDead = false;
        this.bound = false;
        this.handlers.onSessionEnded?.(m.reason);
        break;
    }
  }

  /** Drop the dead credentials and create a brand new practice room. */
  private createFresh(): void {
    clearCredentials();
    this.resumeDead = false;
    this.bound = false;
    this.conn.send({ t: 'createRoom', name: this.opts.name, mode: this.opts.mode });
  }
}