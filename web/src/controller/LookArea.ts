/**
 * Free-look / aim surface — the open right/main area. Dragging anywhere in it
 * rotates the camera and moves aim (NOT a second joystick). Accumulates look
 * deltas (radians) between input sends; separate H/V sensitivity.
 *
 * Per-pointer bookkeeping: more than one finger can end up owning 'look' (a
 * left-side thumb while the stick is taken, say). Each keeps its own last
 * position, so one finger lifting or landing never teleports another's delta —
 * a single shared lastX/lastY would snap a live drag to the new finger's start
 * point and produce a huge bogus rotation.
 */
import { CONTROLLER, LIMITS } from '@arena/shared';
import type { LookDelta } from '@arena/shared';
import type { PointerSample } from './pointer';

function clamp(v: number, max: number): number {
  return v < -max ? -max : v > max ? max : v;
}

export class LookArea {
  /** Per-pointer last sample, keyed by pointerId. */
  private last = new Map<number, { x: number; y: number }>();
  /** True while at least one look pointer is down. */
  active = false;
  /** Accumulated deltas since last drain(). */
  private accum: LookDelta = { dx: 0, dy: 0 };

  press(p: PointerSample) {
    this.active = true;
    this.last.set(p.id, { x: p.x, y: p.y });
  }

  move(p: PointerSample) {
    if (!this.active) return;
    const prev = this.last.get(p.id);
    // A move for a pointer we never saw a down for (replay after a release)
    // starts a fresh baseline instead of snapping to (0, 0).
    if (!prev) {
      this.last.set(p.id, { x: p.x, y: p.y });
      return;
    }
    const dx = (p.x - prev.x) * CONTROLLER.LOOK_SENS_X;
    const dy = (p.y - prev.y) * CONTROLLER.LOOK_SENS_Y;
    prev.x = p.x;
    prev.y = p.y;
    this.accum.dx += dx;
    this.accum.dy += dy;
  }

  release(p: PointerSample) {
    this.last.delete(p.id);
    if (this.last.size === 0) this.active = false;
  }

  /** Forget everything (socket drop / page hidden) — no phantom rotation. */
  reset() {
    this.last.clear();
    this.active = false;
    this.accum = { dx: 0, dy: 0 };
  }

  /** Take + reset accumulated look delta (coalesced since last send).
   *  Capped per frame so a huge flick can't produce a frame the server's
   *  bounds check rejects; the excess is kept for the next sample rather than
   *  thrown away, so no rotation is lost. */
  drain(): LookDelta {
    const max = LIMITS.LOOK_MAX;
    const dx = clamp(this.accum.dx, max);
    const dy = clamp(this.accum.dy, max);
    this.accum = { dx: this.accum.dx - dx, dy: this.accum.dy - dy };
    return { dx, dy };
  }
}