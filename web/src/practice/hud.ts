/**
 * Practice HUD. Plain DOM inside #hud (practice.html).
 */
import type { WeaponId } from '@arena/shared';
import type { InputSource } from './input';

const $ = (id: string): HTMLElement => document.getElementById(id)!;

const WEAPON_LABEL: Record<WeaponId, string> = {
  pepper: 'Pepper',
  thumper: 'Thumper',
  longshot: 'Longshot',
  hailstorm: 'Hailstorm',
  boomer: 'Boomer',
};

export class PracticeHud {
  private readonly scoreEl = $('score');
  private readonly hitsEl = $('hits');
  private readonly ammoEl = $('ammo');
  private readonly weaponEl = $('weapon');
  private readonly modeEl = $('mode');
  private readonly hitmarkEl = $('hitmark');
  private hitTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(source: InputSource) {
    this.modeEl.textContent = source.label;
  }

  setScore(score: number, hits: number, shots: number): void {
    this.scoreEl.textContent = String(score);
    const acc = shots > 0 ? Math.round((hits / shots) * 100) : 0;
    this.hitsEl.textContent = `${hits}/${shots} · ${acc}%`;
  }

  setWeapon(weapon: WeaponId): void {
    this.weaponEl.textContent = WEAPON_LABEL[weapon] ?? weapon;
  }

  setAmmo(ammo: number, reloading: boolean): void {
    this.ammoEl.textContent = reloading ? `reloading… ${ammo}` : String(ammo);
    this.ammoEl.classList.toggle('low', ammo <= 6);
  }

  /** Crosshair flash on a confirmed hit. */
  flashHit(): void {
    this.hitmarkEl.classList.add('on');
    if (this.hitTimer) clearTimeout(this.hitTimer);
    this.hitTimer = setTimeout(() => this.hitmarkEl.classList.remove('on'), 160);
  }
}