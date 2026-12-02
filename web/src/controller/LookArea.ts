/**
 * Free-look / aim surface — the open right/main area. Dragging anywhere in it
 * rotates the camera and moves aim (NOT a second joystick). Accumulates look
 * deltas (radians) between input sends; separate H/V sensitivity.
 */
import { CONTROLLER } from '@arena/shared';
import type { LookDelta } from '@arena/shared';
import type { PointerSample } from './pointer';

export class LookArea {
  private lastX = 0;
  private lastY = 0;
  active = false;
  /** Accumulated deltas since last drain(). */
  private accum: LookDelta = { dx: 0, dy: 0 };

  press(p: PointerSample) {
    this.active = true;
    this.lastX = p.x;
    this.lastY = p.y;
  }

  move(p: PointerSample) {
    const dx = (p.x - this.lastX) * CONTROLLER.LOOK_SENS_X;
    const dy = (p.y - this.lastY) * CONTROLLER.LOOK_SENS_Y;
    this.lastX = p.x;
    this.lastY = p.y;
    this.accum.dx += dx;
    this.accum.dy += dy;
  }

  release() {
    this.active = false;
  }

  /** Take + reset accumulated look delta (coalesced since last send). */
  drain(): LookDelta {
    const out = this.accum;
    this.accum = { dx: 0, dy: 0 };
    return out;
  }
}
