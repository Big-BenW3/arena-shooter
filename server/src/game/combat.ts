/**
 * Server-authoritative combat. Firing cadence, ammo, reload, hit detection
 * and damage are decided here — never trusted from the client.
 * Skeleton: ammo/reload/one-shot handling wired; hitscan raycast is TODO.
 */
import type { InputState } from '@arena/shared';
import type { Room } from '../rooms/Room';
import type { Player } from '../rooms/Player';

const MAG_SIZE = 30;
const FIRE_INTERVAL = 0.1; // seconds between shots (10/s) — per-weapon later
const DAMAGE = 12;

// Per-player transient timers kept off the wire.
const fireCooldown = new WeakMap<Player, number>();

export function applyFire(room: Room, p: Player, inp: InputState, dt: number): void {
  // one-shot: reload
  if (inp.edges.includes('reload')) {
    p.auth.ammo = MAG_SIZE;
  }
  // one-shot: switch weapon (cosmetic/stat swap — table lookup later)
  if (inp.edges.includes('switchWeapon')) {
    // TODO: cycle p.auth.weapon through the equipped set.
  }

  let cd = (fireCooldown.get(p) ?? 0) - dt;

  if (inp.held.fire && cd <= 0 && p.auth.ammo > 0) {
    p.auth.ammo--;
    cd = FIRE_INTERVAL;

    // TODO: raycast from p.auth.pos along (yaw,pitch) against other players'
    // colliders using Rapier. On hit, apply DAMAGE to the victim's auth.health,
    // handle death -> respawn, and flag the victim for a hit VFX in snapshot.
    void room;
    void DAMAGE;
  }

  fireCooldown.set(p, Math.max(0, cd));
}
