/**
 * Action buttons: shoot, jump, reload, sprint, switch weapon, optional ability.
 * Held buttons (fire, sprint) report a boolean; one-shot buttons (jump, reload,
 * switch, ability) queue an edge consumed once by the input sender.
 */
import type { OneShotAction, HeldButtons } from '@arena/shared';
import type { PointerSample } from './pointer';
import { clampCenter, type Rect } from './safeArea';

/** Extra clearance beyond the inset, so no button edge kisses the notch, the
 *  home indicator or a rounded corner. */
const PAD = 10;

interface Btn {
  id: string;
  label: string;
  x: number; y: number; r: number;
  kind: 'held' | 'oneshot';
  held?: keyof HeldButtons;
  edge?: OneShotAction;
  color: string;
  pressed: boolean;
}

export class Buttons {
  private btns: Btn[] = [];
  private edges: OneShotAction[] = [];

  /** Lay buttons out inside `rect` — the safe area, NOT the raw viewport, so a
   *  bottom-right cluster can't end up under the home indicator and a left-side
   *  button can't hide behind a landscape notch. Each centre is clamped so the
   *  whole circle (radius + PAD) stays inside the rect. */
  layout(rect: Rect, withAbility: boolean) {
    const { x, y, w, h } = rect;
    const R = 42;
    /** Ideal centre in rect-local coords, pulled back inside if insets eat it. */
    const at = (bx: number, by: number, r: number) => ({
      x: clampCenter(x + bx, rect, r + PAD),
      y: clampCenter(y + by, rect, r + PAD),
    });
    this.btns = [
      { id: 'fire', label: 'FIRE', ...at(w - 80, h - 90, 54), r: 54, kind: 'held', held: 'fire', color: '#ff5a52', pressed: false },
      { id: 'jump', label: 'JUMP', ...at(w - 170, h - 70, R), r: R, kind: 'oneshot', edge: 'jump', color: '#2f7acc', pressed: false },
      { id: 'reload', label: 'RELOAD', ...at(w - 150, h - 170, R), r: R, kind: 'oneshot', edge: 'reload', color: '#ffc02e', pressed: false },
      { id: 'switch', label: 'SWAP', ...at(w - 60, h - 200, R), r: R, kind: 'oneshot', edge: 'switchWeapon', color: '#8b6bff', pressed: false },
      { id: 'sprint', label: 'SPRINT', ...at(110, h - 190, R), r: R, kind: 'held', held: 'sprint', color: '#2e9e5b', pressed: false },
    ];
    if (withAbility) {
      this.btns.push({ id: 'ability', label: 'ABILITY', ...at(w - 250, h - 150, R), r: R, kind: 'oneshot', edge: 'ability', color: '#ff7a2f', pressed: false });
    }
  }

  /** Return the button id at a point, or null. */
  hit(p: PointerSample): string | null {
    for (const b of this.btns) {
      if (Math.hypot(p.x - b.x, p.y - b.y) <= b.r) return b.id;
    }
    return null;
  }

  press(id: string) {
    const b = this.btns.find((x) => x.id === id);
    if (!b) return;
    b.pressed = true;
    if (b.kind === 'oneshot' && b.edge) this.edges.push(b.edge);
  }

  release(id: string) {
    const b = this.btns.find((x) => x.id === id);
    if (b) b.pressed = false;
  }

  get held(): HeldButtons {
    const h: HeldButtons = { fire: false, sprint: false };
    for (const b of this.btns) if (b.kind === 'held' && b.held && b.pressed) h[b.held] = true;
    return h;
  }

  /** Take + clear queued one-shot edges. */
  drainEdges(): OneShotAction[] {
    const e = this.edges;
    this.edges = [];
    return e;
  }

  draw(ctx: CanvasRenderingContext2D) {
    for (const b of this.btns) {
      ctx.save();
      ctx.globalAlpha = b.pressed ? 0.95 : 0.55;
      ctx.fillStyle = b.color;
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1; ctx.fillStyle = '#fff'; ctx.font = 'bold 12px system-ui';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(b.label, b.x, b.y);
      ctx.restore();
    }
  }
}
