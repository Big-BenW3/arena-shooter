/**
 * Weapon table — server authority. FROZEN Phase-A defaults (labeled defaults
 * from the orchestrator; Phase C retunes). All weapons are hitscan in v1 (no
 * projectiles), so the only thing that matters here is the fire cadence, the
 * magazine, the damage and the range.
 */
import type { WeaponId } from '@arena/shared';

export interface WeaponSpec {
  id: WeaponId;
  /** Rounds per magazine. */
  mag: number;
  /** Minimum seconds between shots. */
  interval: number;
  /** Body-shot damage. */
  dmg: number;
  /** Max hitscan distance (units). */
  range: number;
}

export const WEAPONS = {
  pepper: { id: 'pepper', mag: 30, interval: 0.1, dmg: 12, range: 100 },
  thumper: { id: 'thumper', mag: 8, interval: 0.9, dmg: 45, range: 60 },
  longshot: { id: 'longshot', mag: 12, interval: 0.7, dmg: 30, range: 200 },
  hailstorm: { id: 'hailstorm', mag: 40, interval: 0.06, dmg: 7, range: 45 },
  boomer: { id: 'boomer', mag: 5, interval: 1.2, dmg: 60, range: 40 },
} satisfies Record<WeaponId, WeaponSpec>;

/** switchWeapon cycles this order. */
export const WEAPON_ORDER: readonly WeaponId[] = [
  'pepper',
  'thumper',
  'longshot',
  'hailstorm',
  'boomer',
];

export const MAX_HEALTH = 100;

/** Reload duration (ms) — a simple timer that refills the magazine. */
export const RELOAD_MS = 1200;

/** A hit above this height (feet-relative) is a headshot. */
export const HEADSHOT_Y = 1.4;
export const HEADSHOT_MULT = 1.5;

/** Every weapon starts with a full magazine. */
export function fullAmmo(): Record<WeaponId, number> {
  return {
    pepper: WEAPONS.pepper.mag,
    thumper: WEAPONS.thumper.mag,
    longshot: WEAPONS.longshot.mag,
    hailstorm: WEAPONS.hailstorm.mag,
    boomer: WEAPONS.boomer.mag,
  };
}

/** Cycle to the next weapon in WEAPON_ORDER. */
export function nextWeapon(current: WeaponId): WeaponId {
  const i = WEAPON_ORDER.indexOf(current);
  return WEAPON_ORDER[(i + 1) % WEAPON_ORDER.length]!;
}