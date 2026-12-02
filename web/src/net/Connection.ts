/**
 * Thin WebSocket client shared by the laptop client and the phone controller.
 * Handles connect, typed send/receive, auto-reconnect with backoff, and
 * surfaces connection state to the UI. Protocol encode/decode is the single
 * shared contract from @arena/shared.
 */
import { encode, decode, type ClientMessage, type ServerMessage } from '@arena/shared';

export type MessageHandler = (msg: ServerMessage) => void;
export type StateHandler = (state: 'open' | 'closed' | 'reconnecting') => void;

export class Connection {
  private ws: WebSocket | null = null;
  private url: string;
  private shouldRun = false;
  private backoff = 500;
  private onMsg: MessageHandler = () => {};
  private onState: StateHandler = () => {};

  constructor(serverUrl = import.meta.env.VITE_SERVER_URL ?? 'ws://localhost:8080') {
    this.url = serverUrl.replace(/\/$/, '') + '/ws';
  }

  onMessage(h: MessageHandler): this { this.onMsg = h; return this; }
  onStateChange(h: StateHandler): this { this.onState = h; return this; }

  connect(): void {
    this.shouldRun = true;
    this.open();
  }

  private open(): void {
    this.ws = new WebSocket(this.url);
    this.ws.onopen = () => {
      this.backoff = 500;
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

  private scheduleReconnect(): void {
    this.onState('reconnecting');
    setTimeout(() => { if (this.shouldRun) this.open(); }, this.backoff);
    this.backoff = Math.min(this.backoff * 2, 8000); // capped exponential backoff
  }

  send(msg: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(encode(msg));
  }

  close(): void {
    this.shouldRun = false;
    this.ws?.close();
  }
}
