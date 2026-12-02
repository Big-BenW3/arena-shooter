/**
 * Action buttons: shoot, jump, reload, sprint, switch weapon, optional ability.
 * Held buttons (fire, sprint) report a boolean; one-shot buttons (jump, reload,
 * switch, ability) queue an edge consumed once by the input sender.
 */
import type { OneShotAction, HeldButtons } from '@arena/shared';
import type { PointerSample } from './pointer';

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

  /** Lay buttons out for the given canvas size (bottom-right cluster + sprint). */
  layout(w: number, h: number, withAbility: boolean) {
    const R = 42;
    this.btns = [
      { id: 'fire', label: 'FIRE', x: w - 80, y: h - 90, r: 54, kind: 'held', held: 'fire', color: '#ff5a52', pressed: false },
      { id: 'jump', label: 'JUMP', x: w - 170, y: h - 70, r: R, kind: 'oneshot', edge: 'jump', color: '#2f7acc', pressed: false },
      { id: 'reload', label: 'RELOAD', x: w - 150, y: h - 170, r: R, kind: 'oneshot', edge: 'reload', color: '#ffc02e', pressed: false },
      { id: 'switch', label: 'SWAP', x: w - 60, y: h - 200, r: R, kind: 'oneshot', edge: 'switchWeapon', color: '#8b6bff', pressed: false },
      { id: 'sprint', label: 'SPRINT', x: 110, y: h - 190, r: R, kind: 'held', held: 'sprint', color: '#2e9e5b', pressed: false },
    ];
    if (withAbility) {
      this.btns.push({ id: 'ability', label: 'ABILITY', x: w - 250, y: h - 150, r: R, kind: 'oneshot', edge: 'ability', color: '#ff7a2f', pressed: false });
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
