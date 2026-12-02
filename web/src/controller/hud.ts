/**
 * Controller HUD: the status pill, the big match-start countdown, and the
 * fatal overlay ("pairing is dead, re-scan the QR").
 *
 * All three are DOM elements in controller.html so they can use CSS
 * `env(safe-area-inset-*)` and stay clear of the notch / home indicator — the
 * canvas only draws the joystick and buttons.
 */
import { CONN_STATE, type ConnStateValue } from '@arena/shared';

/** Everything the pill can say. `fatal`/`ended` are controller-local states. */
export type HudStatus = ConnStateValue | 'ended' | 'fatal';

const LABELS: Record<HudStatus, string> = {
  [CONN_STATE.CONNECTING]: 'connecting…',
  [CONN_STATE.CONNECTED]: 'connected',
  [CONN_STATE.PAIRED]: 'paired ✓',
  [CONN_STATE.RECONNECTING]: 'reconnecting…',
  [CONN_STATE.DISCONNECTED]: 'disconnected',
  ended: 'session ended',
  fatal: '',
};

/** How long a soft (recoverable) server error stays on the pill. */
const SOFT_ERROR_MS = 5000;

export class Hud {
  private status: HudStatus = CONN_STATE.CONNECTING;
  private softTimer: ReturnType<typeof setTimeout> | null = null;
  private countTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly connEl: HTMLElement,
    private readonly countEl: HTMLElement,
    private readonly fatalEl: HTMLElement,
  ) {}

  get isPaired(): boolean {
    return this.status === CONN_STATE.PAIRED;
  }

  get isFatal(): boolean {
    return this.status === 'fatal' || this.status === 'ended';
  }

  /** Move to a connection state. */
  set(status: HudStatus, detail = ''): void {
    this.status = status;
    this.clearSoftTimer();
    this.connEl.textContent = detail ? `${LABELS[status]} (${detail})` : LABELS[status];
    this.connEl.dataset.state = status;
  }

  /** Apply a server-sent `connState` without clobbering a live pairing. */
  setFrom(state: ConnStateValue): void {
    if (this.isPaired || this.isFatal) return;
    this.set(state);
  }

  /** Recoverable error: show the message, keep the connection. */
  soft(message: string): void {
    if (this.isFatal) return;
    this.clearSoftTimer();
    this.connEl.textContent = message;
    this.softTimer = setTimeout(() => {
      this.softTimer = null;
      if (!this.isFatal) this.set(this.status);
    }, SOFT_ERROR_MS);
  }

  /** Unrecoverable: take over the screen with the reason. */
  fatal(main: string, detail = ''): void {
    this.status = 'fatal';
    this.clearSoftTimer();
    this.clearCountTimer();
    this.connEl.textContent = main;
    this.connEl.dataset.state = 'fatal';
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

  private clearCountTimer(): void {
    if (this.countTimer !== null) clearTimeout(this.countTimer);
    this.countTimer = null;
  }

  private clearSoftTimer(): void {
    if (this.softTimer !== null) clearTimeout(this.softTimer);
    this.softTimer = null;
  }
}