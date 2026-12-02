/**
 * Controller HUD: the connection DIAGNOSTIC BAR, the big match-start countdown,
 * and the fatal overlay ("pairing is dead, re-scan the QR").
 *
 * All three are DOM elements in controller.html so they can use CSS
 * `env(safe-area-inset-*)` and stay clear of the notch / home indicator — the
 * canvas only draws the joystick and buttons.
 *
 * The bar exists because of a real bug report: a phone that sat on
 * "connecting…" with no way to tell WHY. A single word cannot distinguish
 * "your Wi-Fi is down" from "the QR code expired" from "the server URL is
 * wrong", so every state now carries plain-language text, the URL it is
 * dialing, and — wherever a retry could actually help — a RETRY button.
 */
import { CONN_STATE, type ConnStateValue } from '@arena/shared';
import type { Failure } from './failures';

/** Every state the bar can show. `connecting`/`connected`/`paired`/
 *  `reconnecting`/`disconnected` are the protocol's own values; the rest are
 *  controller-local states that the protocol has no word for. */
export type HudStatus =
  | ConnStateValue
  | 'waiting' // socket is open, greeting sent, no `welcome` yet
  | 'unreachable' // the socket never opened: no route to the server
  | 'expired' // pairing code is dead — re-scan
  | 'ended' // the session is over
  | 'fatal'; // unrecoverable, full-screen

/** What the bar renders alongside a status. */
export interface HudContext {
  /** Short form of the dialed URL (`describeUrl`). */
  url?: string;
  /** 1-based attempt number (dials made so far). */
  attempt?: number;
  /** Room code, once bound. */
  roomCode?: string;
  /** Extra line: a server message or a next-step hint. */
  detail?: string;
  /** True while we are re-attaching to a game we were already in. */
  resume?: boolean;
}

/** How long a soft (recoverable) server error stays on the bar. */
const SOFT_ERROR_MS = 5000;

/** Headline per status. Function of context, because the useful part of
 *  "connecting" is WHICH server it is connecting to. Exported for the
 *  selfcheck suite: this table IS the legibility of every stuck state. */
export function hudStatusLabel(status: HudStatus, c: HudContext = {}): string {
  switch (status) {
    case CONN_STATE.CONNECTING:
      return c.url ? `Connecting to ${c.url}…` : 'Connecting…';
    case CONN_STATE.CONNECTED:
      return 'Connected — pairing…';
    case CONN_STATE.PAIRED:
      return `Paired ✓${c.roomCode ? ` · Room ${c.roomCode}` : ''}`;
    case CONN_STATE.RECONNECTING:
      return c.attempt && c.attempt > 1 ? `Reconnecting… (attempt ${c.attempt})` : 'Reconnecting…';
    case CONN_STATE.DISCONNECTED:
      return 'Disconnected';
    case 'waiting':
      return c.resume ? 'Reconnecting to your game…' : 'Waiting for the game to accept this code…';
    case 'unreachable':
      return "Can't reach the game server — check Wi-Fi / VITE_SERVER_URL";
    case 'expired':
      return 'Pairing code expired — re-scan the QR';
    case 'ended':
      return 'Session ended';
    case 'fatal':
      return '';
  }
}

/** The small line under the headline: which server, how many tries. */
function subline(c: HudContext): string {
  const parts: string[] = [];
  if (c.url) parts.push(c.url);
  if (c.attempt && c.attempt > 1) parts.push(`attempt ${c.attempt}`);
  return parts.join(' · ');
}

/** States where re-dialing is worth offering. A dead pairing is not one of
 *  them: the only fix is a new QR, so the bar says that instead. */
const RETRYABLE: ReadonlySet<HudStatus> = new Set<HudStatus>([
  CONN_STATE.CONNECTING,
  CONN_STATE.CONNECTED,
  'waiting',
  CONN_STATE.RECONNECTING,
  CONN_STATE.DISCONNECTED,
  'unreachable',
]);

export class Hud {
  private status: HudStatus = CONN_STATE.CONNECTING;
  private ctx: HudContext = {};
  private softTimer: ReturnType<typeof setTimeout> | null = null;
  private countTimer: ReturnType<typeof setTimeout> | null = null;
  private retryCb: (() => void) | null = null;

  /** Wire the bar up to the markup in controller.html. */
  static attach(): Hud {
    const $ = (id: string) => document.getElementById(id);
    const bar = $('conn')!;
    const text = $('conn-text')!;
    const urlEl = $('conn-url')!;
    const detailEl = $('conn-detail')!;
    const retry = $('conn-retry') as HTMLButtonElement;
    const countEl = $('count')!;
    const fatalEl = $('fatal')!;
    return new Hud(bar, text, urlEl, detailEl, retry, countEl, fatalEl);
  }

  constructor(
    private readonly bar: HTMLElement,
    private readonly textEl: HTMLElement,
    private readonly urlEl: HTMLElement,
    private readonly detailEl: HTMLElement,
    private readonly retryEl: HTMLButtonElement,
    private readonly countEl: HTMLElement,
    private readonly fatalEl: HTMLElement,
  ) {
    this.retryEl.addEventListener('click', () => this.retryCb?.());
  }

  /** Register the RETRY handler (re-dial the server). */
  onRetry(cb: () => void): this {
    this.retryCb = cb;
    return this;
  }

  get isPaired(): boolean {
    return this.status === CONN_STATE.PAIRED;
  }

  get isFatal(): boolean {
    return this.status === 'fatal' || this.status === 'ended';
  }

  /** Move to a connection state. */
  set(status: HudStatus, ctx: HudContext = {}): void {
    this.status = status;
    this.ctx = ctx;
    this.clearSoftTimer();
    this.render();
  }

  /** Same state, new context (the URL or the attempt count changed). */
  update(ctx: HudContext = {}): void {
    this.ctx = { ...this.ctx, ...ctx };
    this.render();
  }

  /** Apply a server-sent `connState` without clobbering a live pairing or a
   *  dead pairing. */
  setFrom(state: ConnStateValue): void {
    if (this.isPaired || this.isFatal) return;
    this.set(state, this.ctx);
  }

  /** Recoverable error (we keep the pairing): show the server's words for a
   *  few seconds, then fall back to the live status. */
  soft(message: string): void {
    if (this.isFatal) return;
    this.clearSoftTimer();
    const keep = { ...this.ctx, detail: message };
    this.render(keep);
    this.softTimer = setTimeout(() => {
      this.softTimer = null;
      if (!this.isFatal) this.render();
    }, SOFT_ERROR_MS);
  }

  /** Unrecoverable: take over the screen with the reason. */
  fatal(main: string, detail = ''): void {
    this.status = 'fatal';
    this.clearSoftTimer();
    this.clearCountTimer();
    this.textEl.textContent = main;
    this.urlEl.hidden = true;
    this.detailEl.hidden = true;
    this.bar.dataset.state = 'fatal';
    this.retryEl.hidden = true;
    this.fatalEl.replaceChildren();
    if (detail) {
      const small = document.createElement('small');
      small.textContent = detail;
      this.fatalEl.append(main, small);
    } else {
      this.fatalEl.textContent = main;
    }
    this.fatalEl.hidden = false;
  }

  /** Render a mapped `Failure` (see ./failures) — bar text plus overlay when it
   *  is unrecoverable. */
  failure(f: Failure, ctx: HudContext = {}): void {
    this.ctx = { ...this.ctx, ...ctx };
    if (f.fatal) {
      this.status = f.status;
      this.fatal(f.title, f.detail);
      return;
    }
    this.set(f.status, { ...this.ctx, detail: f.detail ?? this.ctx.detail });
  }

  /** Big match-start number. */
  countdown(n: number): void {
    this.clearCountTimer();
    if (!Number.isFinite(n) || n <= 0) {
      this.clearCountdown();
      return;
    }
    this.countEl.textContent = String(Math.ceil(n));
    this.countEl.hidden = false;
    // The server stops sending once it hits 1 ("live" follows immediately), so
    // retire the number on our own clock instead of leaving it on the pad.
    this.countTimer = setTimeout(() => this.clearCountdown(), 1200);
  }

  clearCountdown(): void {
    this.clearCountTimer();
    this.countEl.hidden = true;
    this.countEl.textContent = '';
  }

  /** Paint the bar for the current status + context. */
  private render(override?: HudContext): void {
    const c = override ?? this.ctx;
    this.textEl.textContent = hudStatusLabel(this.status, c);
    const sub = subline(c);
    this.urlEl.textContent = sub;
    this.urlEl.hidden = sub.length === 0;
    this.detailEl.textContent = c.detail ?? '';
    this.detailEl.hidden = (c.detail ?? '').length === 0;
    this.bar.dataset.state = this.status;
    // RETRY only where it can help.
    this.retryEl.hidden = !RETRYABLE.has(this.status);
  }

  private clearCountTimer(): void {
    if (this.countTimer !== null) clearTimeout(this.countTimer);
    this.countTimer = null;
  }

  private clearSoftTimer(): void {
    if (this.softTimer !== null) clearTimeout(this.softTimer);
    this.softTimer = null;
  }
}