/**
 * Fixed virtual joystick (lower-left) — MOVEMENT ONLY, never camera.
 * Fixed base position; thumb clamps to radius; configurable dead zone. Emits
 * normalized axes in [-1, 1].
 *
 * "Fixed-to-touch": the base appears where the thumb lands (inside the safe
 * area), so the player never has to hunt for an invisible stick.
 */
import { CONTROLLER } from '@arena/shared';
import type { MoveAxes } from '@arena/shared';
import type { PointerSample } from './pointer';
import { clampCenter, type Rect } from './safeArea';

/** Base radius range: big enough to hit, small enough for a short screen. */
const MIN_RADIUS = 30;
const MAX_RADIUS = 78;

export class Joystick {
  private baseX = 0;
  private baseY = 0;
  private radius = 70;
  private thumbX = 0;
  private thumbY = 0;
  active = false;
  axes: MoveAxes = { x: 0, y: 0 };

  /** Scale the stick to the current layout. */
  setRadius(r: number) {
    this.radius = Math.min(MAX_RADIUS, Math.max(MIN_RADIUS, r));
  }

  /** Place the base at an explicit point. */
  setBase(x: number, y: number) {
    this.baseX = x;
    this.baseY = y;
    this.thumbX = x;
    this.thumbY = y;
  }

  /** A thumb claimed the stick. `bounds` (the safe area) keeps the whole ring
   *  on-screen, but never moves the base away from where the player touched. */
  press(p: PointerSample, bounds?: Rect) {
    this.active = true;
    if (bounds) {
      this.setBase(
        clampCenter(p.x, bounds, this.radius),
        clampCenter(p.y, bounds, this.radius),
      );
    } else {
      this.setBase(p.x, p.y);
    }
  }

  move(p: PointerSample) {
    if (!this.active) return; // a stray move can't resurrect the stick
    let dx = p.x - this.baseX;
    let dy = p.y - this.baseY;
    const dist = Math.hypot(dx, dy) || 1;
    if (dist > this.radius) { dx = (dx / dist) * this.radius; dy = (dy / dist) * this.radius; }
    this.thumbX = this.baseX + dx;
    this.thumbY = this.baseY + dy;

    let nx = dx / this.radius;
    let ny = -dy / this.radius; // screen y is down; invert so up = forward
    const mag = Math.hypot(nx, ny);
    const dz = CONTROLLER.JOYSTICK_DEAD_ZONE;
    if (mag < dz) { nx = 0; ny = 0; }
    this.axes = { x: nx, y: ny };
  }

  release() {
    this.active = false;
    this.axes = { x: 0, y: 0 };
    this.thumbX = this.baseX;
    this.thumbY = this.baseY;
  }

  /** Draw base + thumb onto the shared canvas. */
  draw(ctx: CanvasRenderingContext2D) {
    if (!this.active) return;
    ctx.save();
    ctx.globalAlpha = 0.5;
    ring(ctx, this.baseX, this.baseY, this.radius, '#fff');
    ctx.globalAlpha = 0.8;
    disc(ctx, this.thumbX, this.thumbY, this.radius * 0.4, '#ff7a2f');
    ctx.restore();
  }
}

function ring(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, c: string) {
  ctx.strokeStyle = c; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
}
function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, c: string) {
  ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
}