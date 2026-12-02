/**
 * Practice input. The ONLY thing that crosses into the simulation is an
 * `InputState` from '@arena/shared' — exactly the frame a paired phone would
 * send — so the phone path and the keyboard path are interchangeable at the
 * simulation boundary.
 *
 * Which path is REAL today: keyboard + mouse (WASD, pointer-lock mouse look,
 * click to fire, R to reload, 1-5 to switch). The phone path is DEFERRED
 * (Phase C): a phone pairs against the real server in a normal room, so
 * practice-with-phone waits for that. `PhoneControllerInput` reserves the seam
 * and reports honestly that it is not wired; swap it in via `?input=phone`.
 */
import type { InputState, OneShotAction } from '@arena/shared';
import { CONTROLLER } from '@arena/shared';
import { WEAPON_ORDER } from '../../../server/src/game/weapons';

/** Weapon roster in cycle order (mirrors the server's switchWeapon cycle). */
export const WEAPON_CYCLE: readonly string[] = WEAPON_ORDER;

export interface InputSource {
  /** Human-readable label for the HUD. */
  readonly label: string;
  /** Latest sample; drained per simulation tick. */
  sample(nowMs: number): InputState;
  /** Release listeners / pointer lock. */
  dispose(): void;
}

export function createInputSource(
  canvas: HTMLCanvasElement,
  query = location.search,
): InputSource {
  if (new URLSearchParams(query).get('input') === 'phone') {
    return new PhoneControllerInput();
  }
  return new KeyboardMouseInput(canvas);
}

/* ----------------------------- keyboard + mouse ---------------------------- */

/**
 * Laptop-only practice input: WASD to move, pointer-locked mouse to look, click
 * to fire, R to reload, 1-5 to cycle to that weapon, Space to jump.
 *
 * Axis convention is the SERVER's (forward = -z at yaw 0, strafe right = +x), so
 * what the drill teaches is what the match does.
 */
export class KeyboardMouseInput implements InputSource {
  readonly label = 'keyboard + mouse';
  private seq = 1;
  private readonly down = new Set<string>();
  private lookX = 0;
  private lookY = 0;
  private edges: OneShotAction[] = [];
  private pendingCycles = 0;
  private disposed = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('mousemove', this.onMouseMove);
    canvas.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    canvas.addEventListener('contextmenu', preventDefault);
  }

  /** Request pointer lock (called from the canvas click). */
  requestLook(): void {
    if (document.pointerLockElement !== this.canvas) void this.canvas.requestPointerLock();
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;
    const k = e.key.toLowerCase();
    this.down.add(k);
    if (k === ' ') { this.edges.push('jump'); e.preventDefault(); }
    if (k === 'r') this.edges.push('reload');
    const digit = Number(k);
    if (Number.isInteger(digit) && digit >= 1 && digit <= WEAPON_CYCLE.length) {
      // Cycle toward the requested slot — the same way the phone's switch
      // button reaches it, one edge per press. '1' = current weapon (0 steps).
      this.pendingCycles = digit - 1;
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.down.delete(e.key.toLowerCase());
  };

  private onMouseMove = (e: MouseEvent): void => {
    if (document.pointerLockElement !== this.canvas) return;
    this.lookX += e.movementX * CONTROLLER.LOOK_SENS_X;
    this.lookY += e.movementY * CONTROLLER.LOOK_SENS_Y;
  };

  private onMouseDown = (e: MouseEvent): void => {
    if (e.button !== 0) return;
    if (document.pointerLockElement !== this.canvas) {
      this.requestLook(); // first click grabs the pointer, it does not shoot
      return;
    }
    this.down.add('fire');
  };

  private onMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) this.down.delete('fire');
  };

  sample(nowMs: number): InputState {
    const move = {
      x: (this.down.has('d') ? 1 : 0) - (this.down.has('a') ? 1 : 0),
      y: (this.down.has('w') ? 1 : 0) - (this.down.has('s') ? 1 : 0),
    };
    const look = { dx: this.lookX, dy: this.lookY };
    this.lookX = 0;
    this.lookY = 0;

    const edges = this.edges;
    this.edges = [];
    // One-shot switch edges (max 4 per sample; 5 weapons need at most 4 steps).
    while (this.pendingCycles > 0 && edges.filter((e) => e === 'switchWeapon').length < 4) {
      edges.push('switchWeapon');
      this.pendingCycles--;
    }
    if (this.pendingCycles > 4) this.pendingCycles = 0;

    return {
      seq: this.seq++,
      ts: nowMs,
      move,
      look,
      held: { fire: this.down.has('fire'), sprint: this.down.has('shift') },
      edges,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('mouseup', this.onMouseUp);
    this.canvas.removeEventListener('mousedown', this.onMouseDown);
    this.canvas.removeEventListener('contextmenu', preventDefault);
  }
}

function preventDefault(e: Event): void {
  e.preventDefault();
}

/* ------------------------------- phone seam -------------------------------- */

/**
 * DEFERRED (Phase C) — phone-controller practice input.
 *
 * Why it is not wired: the phone controller has no socket to talk to in
 * practice mode. It pairs against the real server inside a normal room
 * (`controller.html?token=…` → `hello` → `input` frames), and that pairing is a
 * Phase C item. Rather than fake it, this class reserves the seam: the
 * simulation only ever sees `InputState`, so when the practice pairing exists
 * we attach it here and this page drives the identical simulation with real
 * phone input.
 */
export class PhoneControllerInput implements InputSource {
  readonly label = 'phone controller (not wired — Phase C)';

  /** Where a future implementation attaches (mirrors real controller frames). */
  private last: InputState = {
    seq: 1,
    ts: 0,
    move: { x: 0, y: 0 },
    look: { dx: 0, dy: 0 },
    held: { fire: false, sprint: false },
    edges: [],
  };

  /** Feed a frame from the (future) practice pairing socket. */
  ingest(frame: InputState): void {
    this.last = frame;
  }

  sample(nowMs: number): InputState {
    // Hand out a copy (nested objects included) and clear the one-shot edges on
    // the pending frame, so an edge can never be applied twice.
    const frame: InputState = {
      seq: this.last.seq,
      ts: nowMs,
      move: { ...this.last.move },
      look: { ...this.last.look },
      held: { ...this.last.held },
      edges: [...this.last.edges],
    };
    this.last = { ...this.last, edges: [] };
    return frame;
  }

  dispose(): void { /* no listeners yet */ }
}