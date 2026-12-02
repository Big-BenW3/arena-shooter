/**
 * KEYBOARD + MOUSE FALLBACK CONTROLLER for the practice page.
 *
 * The practice drill is PHONE-FIRST: the same QR the lobby shows pairs a real
 * phone, and that phone drives the player. This module is the documented
 * fallback for someone with no phone to hand — and it is implemented the way
 * the real phone is: a SECOND socket in the `controller` role, attached with
 * the room's own pairing token (`hello`), feeding `InputState` frames at the
 * same cadence the phone uses (RATES.INPUT_MAX).
 *
 * It is not a local input hack: the laptop socket never gains input rights
 * (dispatch.input ignores a laptop socket), so every shot, every step and every
 * jump is still decided by the SERVER, exactly as it is with a phone. The
 * server holds one controller slot per player, so enabling the fallback takes
 * the slot over from a paired phone (which then gets `sessionEnded`/`kicked`)
 * and vice versa — the UI says so before it happens.
 *
 * Look: pointer lock on click (Esc releases, as the browser dictates); the
 * sensitivities are the phone's own CONTROLLER constants, and a drag with any
 * mouse button works when pointer lock is unavailable.
 */
import { RATES, CONTROLLER } from '@arena/shared';
import type { ClientMessage, ServerMessage, InputState, OneShotAction } from '@arena/shared';
import { Connection } from '../net/Connection';

/** Lifecycle label reported to the page. */
export type KeyboardState = 'off' | 'connecting' | 'on' | 'lost';

export interface KeyboardHandlers {
  onState?: (s: KeyboardState, detail?: string) => void;
}

/** Keys counted as held movement, with their axis contribution. */
const MOVE_KEYS: Record<string, [x: number, y: number]> = {
  KeyW: [0, 1], ArrowUp: [0, 1],
  KeyS: [0, -1], ArrowDown: [0, -1],
  KeyA: [-1, 0], ArrowLeft: [-1, 0],
  KeyD: [1, 0], ArrowRight: [1, 0],
};

/** Keys prevented from scrolling the page while the drill is live. */
const SWALLOW = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export class KeyboardController {
  private conn: Connection | null = null;
  private pairingToken = '';
  /** Resume credentials held in MEMORY only (this page's laptop session owns
   *  sessionStorage; mixing the two would poison one of them). */
  private creds: { resumeToken: string; playerId: string; roomCode: string } | null = null;
  /** True once the page is leaving: nothing may be re-attached. */
  private retired = false;

  private timer: ReturnType<typeof setInterval> | null = null;
  private seq = 1;
  /** One neutral frame is always emitted after the last active one, so nothing
   *  latches on the server (the same rule as controller/InputSender.ts). */
  private lastSentActive = false;

  /* ---- derived input state ---- */
  private heldKeys = new Set<string>();
  private mouseHeld = false;
  private dragging = false;
  private accDx = 0;
  private accDy = 0;
  private edges: OneShotAction[] = [];
  private listenersOn = false;
  /** True once the server bound this socket to our player as a controller. */
  private bound = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly handlers: KeyboardHandlers = {},
  ) {}

  /** Lifecycle label for the UI. */
  get state(): KeyboardState {
    if (this.retired) return 'off';
    if (this.conn === null) return 'off';
    return this.bound ? 'on' : 'connecting';
  }

  /**
   * Attach: open a controller-role socket with the room's pairing token. The
   * token is single-use — a second call after a `bad_token` will not work, so
   * the page mints a new one (requestPairing) before retrying. A previous
   * attachment (a phone that took over, a dropped socket) is torn down first,
   * so the button can always be pressed again.
   */
  attach(pairingToken: string): void {
    if (this.retired) return;
    this.teardown();
    this.pairingToken = pairingToken;
    this.bound = false;
    this.installListeners();

    const conn = new Connection();
    this.conn = conn;
    conn
      .setHello(() => this.greeting())
      .onMessage((m: ServerMessage) => this.handle(m))
      .onStateChange((s) => {
        if (s === 'open') {
          this.handlers.onState?.(this.state);
        } else {
          this.bound = false;
          this.releaseAll();
          this.handlers.onState?.(this.state);
        }
      });
    this.handlers.onState?.('connecting');
    try {
      conn.connect();
    } catch {
      this.teardown();
      this.handlers.onState?.('lost', 'could not open the controller socket');
    }
  }

  /** Close the socket, drop every held key and stop pumping input for good. */
  stop(): void {
    this.retired = true;
    this.teardown();
  }

  /** Drop the socket + pump + listeners without retiring the instance. */
  private teardown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.lastSentActive = false;
    this.releaseAll();
    const conn = this.conn;
    if (conn) {
      conn.setHello(null);
      conn.close();
      conn.onMessage(() => {});
      conn.onStateChange(() => {});
    }
    this.conn = null;
    this.bound = false;
    this.removeListeners();
  }

  /* ------------------------------ connection ------------------------------ */

  /** The frame that must be FIRST on every open: resume once bound, otherwise
   *  `hello` with the QR's single-use pairing token. */
  private greeting(): ClientMessage | null {
    if (this.retired) return null;
    const c = this.creds;
    if (c) {
      return {
        t: 'resume',
        role: 'controller',
        playerId: c.playerId,
        roomCode: c.roomCode,
        token: c.resumeToken,
      };
    }
    if (this.pairingToken) return { t: 'hello', role: 'controller', token: this.pairingToken };
    return null;
  }

  private handle(m: ServerMessage): void {
    switch (m.t) {
      case 'welcome':
        if (m.role !== 'controller') {
          // Defensive: a non-controller welcome means we were never paired.
          this.lost('this socket is not a controller');
          return;
        }
        this.creds = {
          resumeToken: m.resumeToken,
          playerId: m.playerId,
          roomCode: m.roomCode,
        };
        this.bound = true;
        if (!this.timer) this.timer = setInterval(() => this.flush(), 1000 / RATES.INPUT_MAX);
        this.handlers.onState?.('on');
        break;

      case 'connState':
        // 'paired' is already implied by the welcome; nothing else to render.
        break;

      case 'sessionEnded':
        // A real phone scanned the code and took the controller slot.
        this.lost(m.reason === 'kicked' ? 'a phone paired and took over' : 'the session ended');
        break;

      case 'error':
        if (m.code === 'bad_token' || m.code === 'gone') this.lost(m.message);
        break;

      default:
        break;
    }
  }

  /** The pairing is gone (a phone took over, the token was spent, the session
   *  ended). Stop pumping, drop the socket, say why — the instance stays
   *  usable so the button can attach again with a fresh token. */
  private lost(detail: string): void {
    if (this.retired) return;
    this.teardown();
    this.handlers.onState?.('lost', detail);
  }

  /* -------------------------------- input --------------------------------- */

  private installListeners(): void {
    if (this.listenersOn) return;
    this.listenersOn = true;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    this.canvas.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('pointerlockchange', this.onLockChange);
  }

  private removeListeners(): void {
    if (!this.listenersOn) return;
    this.listenersOn = false;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.canvas.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    document.removeEventListener('pointerlockchange', this.onLockChange);
  }

  /** Drop every held key/button and clear the pending look delta. */
  private releaseAll(): void {
    this.heldKeys.clear();
    this.mouseHeld = false;
    this.dragging = false;
    this.accDx = 0;
    this.accDy = 0;
    this.edges = [];
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (!this.bound || this.retired) return;
    if (e.target instanceof HTMLElement) {
      const tag = e.target.tagName;
      // Never steal keys from a focused control (buttons, inputs).
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
    }
    if (SWALLOW.has(e.key)) e.preventDefault();
    if (this.heldKeys.has(e.code)) return; // auto-repeat carries no new edge
    this.heldKeys.add(e.code);
    if (e.code === 'Space') this.edges.push('jump');
    if (e.code === 'KeyR') this.edges.push('reload');
    if (e.code === 'KeyQ') this.edges.push('switchWeapon');
    if (e.code.startsWith('Digit')) this.edges.push('switchWeapon');
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.heldKeys.delete(e.code);
  };

  private onBlur = (): void => {
    // Losing the window mid-keypress must never leave a key held on the server.
    this.releaseAll();
  };

  private onMouseDown = (e: MouseEvent): void => {
    if (!this.bound || this.retired) return;
    this.dragging = true;
    if (e.button === 0) this.mouseHeld = true;
    if (document.pointerLockElement !== this.canvas) {
      // Pointer lock is the mouse-look affordance; a denied request (iframe,
      // permissions policy) falls back to drag-look automatically.
      try {
        void this.canvas.requestPointerLock?.();
      } catch {
        /* ignore: drag-look still works */
      }
    }
  };

  private onMouseUp = (e: MouseEvent): void => {
    this.dragging = false;
    if (e.button === 0) this.mouseHeld = false;
  };

  private get locked(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  private onLockChange = (): void => {
    if (!this.locked) this.dragging = false;
  };

  private onMouseMove = (e: MouseEvent): void => {
    if (!this.bound || this.retired) return;
    if (!this.locked && !this.dragging) return;
    this.accDx += e.movementX * CONTROLLER.LOOK_SENS_X;
    this.accDy += e.movementY * CONTROLLER.LOOK_SENS_Y;
  };

  /** Build + send one input frame at the phone's cadence. */
  private flush(): void {
    let mx = 0;
    let my = 0;
    for (const code of this.heldKeys) {
      const axis = MOVE_KEYS[code];
      if (!axis) continue;
      mx += axis[0];
      my += axis[1];
    }
    const len = Math.hypot(mx, my);
    const move = len > 1 ? { x: mx / len, y: my / len } : { x: mx, y: my };
    const sprint = this.heldKeys.has('ShiftLeft') || this.heldKeys.has('ShiftRight');
    const held = { fire: this.mouseHeld, sprint };
    const edges = this.edges;
    this.edges = [];
    const look = { dx: this.accDx, dy: this.accDy };
    this.accDx = 0;
    this.accDy = 0;

    // Idle frames are skipped for bandwidth, but the single neutral frame after
    // the last active one is always sent so nothing latches on the server.
    const idle =
      move.x === 0 && move.y === 0 && look.dx === 0 && look.dy === 0 &&
      !held.fire && !held.sprint && edges.length === 0;
    if (idle && !this.lastSentActive) return;
    this.lastSentActive = !idle;

    const input: InputState = { seq: this.seq++, ts: Date.now(), move, look, held, edges };
    this.conn?.send({ t: 'input', input });
  }
}