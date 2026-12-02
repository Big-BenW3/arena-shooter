/**
 * Thin WebSocket client shared by the laptop client and the phone controller.
 * Handles connect, typed send/receive, auto-reconnect with backoff, and
 * surfaces connection state to the UI. Protocol encode/decode is the single
 * shared contract from @arena/shared.
 *
 * Resume support: the laptop page (lobby.html → game.html) opens a BRAND NEW
 * socket on every navigation, so the first frame on every open must be the
 * `resume` handshake — before anything else, or the server sees an anonymous
 * socket and the binding is lost. `setHello()` registers that frame; it is
 * replayed on every open (including auto-reconnects) until the page swaps it
 * for something else (a fresh `resume` after token rotation, or `null` once the
 * session is known dead).
 */
import { encode, decode, type ClientMessage, type ServerMessage } from '@arena/shared';

export type MessageHandler = (msg: ServerMessage) => void;
export type StateHandler = (state: 'open' | 'closed' | 'reconnecting') => void;

/** Builds the frame that must be the FIRST message on every socket open.
 *  Returns null to send nothing (e.g. after a `resume_failed`). */
export type HelloProvider = () => ClientMessage | null;

/** Cap on frames buffered while the socket is down (they are dropped oldest
 *  first) so a long outage can never build an unbounded replay backlog. */
const MAX_QUEUE = 64;

export class Connection {
  private ws: WebSocket | null = null;
  private url: string;
  private shouldRun = false;
  private backoff = 500;
  private queue: ClientMessage[] = [];
  private hello: HelloProvider | null = null;
  private onMsg: MessageHandler = () => {};
  private onState: StateHandler = () => {};

  constructor(serverUrl = import.meta.env.VITE_SERVER_URL ?? 'ws://localhost:8080') {
    this.url = serverUrl.replace(/\/$/, '') + '/ws';
  }

  onMessage(h: MessageHandler): this { this.onMsg = h; return this; }
  onStateChange(h: StateHandler): this { this.onState = h; return this; }

  /** Register the frame sent first on every open. Pass null to clear it. */
  setHello(p: HelloProvider | null): this { this.hello = p; return this; }

  /** True while the socket is open. */
  get open(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect(): void {
    this.shouldRun = true;
    this.openSocket();
  }

  private openSocket(): void {
    this.ws = new WebSocket(this.url);
    this.ws.onopen = () => {
      this.backoff = 500;
      this.flushQueue();
      this.onState('open');
    };
    this.ws.onmessage = (ev) => {
      try { this.onMsg(decode<ServerMessage>(ev.data as string)); } catch { /* ignore */ }
    };
    this.ws.onclose = () => {
      this.onState('closed');
      if (this.shouldRun) this.scheduleReconnect();
    };
    this.ws.onerror = () => this.ws?.close();
  }

  /** Send the greeting frame, then everything buffered while offline. */
  private flushQueue(): void {
    const first = this.hello ? this.hello() : null;
    if (first) this.dispatch(first);
    const pending = this.queue;
    this.queue = [];
    for (const msg of pending) this.dispatch(msg);
  }

  private dispatch(msg: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(encode(msg));
  }

  private scheduleReconnect(): void {
    this.onState('reconnecting');
    setTimeout(() => { if (this.shouldRun) this.openSocket(); }, this.backoff);
    this.backoff = Math.min(this.backoff * 2, 8000); // capped exponential backoff
  }

  send(msg: ClientMessage): void {
    if (this.open) {
      this.dispatch(msg);
      return;
    }
    // Offline: keep the frame (a stale probe is worse than none, so pings drop).
    if (msg.t === 'ping') return;
    if (this.queue.length >= MAX_QUEUE) this.queue.shift();
    this.queue.push(msg);
  }

  /** Close and stop auto-reconnecting. */
  close(): void {
    this.shouldRun = false;
    this.queue = [];
    this.ws?.close();
  }
}