/**
 * Server-authoritative combat. Firing cadence, ammo, reload, hit detection,
 * headshots, damage, deaths and kills are all decided here — never trusted
 * from the client.
 *
 * All weapons are hitscan in v1 (no projectiles): a shot is a single ray from
 * the shooter's eye along (yaw, pitch), tested against the other players'
 * capsules, the practice drill's targets (AABBs) and bot (capsule), and the
 * arena AABBs; the NEAREST hit wins. Practice entities are NOT colliders —
 * they only ever appear as ray candidates, so they can never block movement.
 */
import type { Room } from '../rooms/Room';
import type { Player } from '../rooms/Player';
import type { PracticeDrill } from './practice';
import {
  ARENA_RAY_BOXES,
  EYE_HEIGHT,
  PLAYER_HEIGHT,
  PLAYER_RADIUS,
  rayAABB,
  rayCapsule,
} from './arena';
import { HEADSHOT_MULT, HEADSHOT_Y, RELOAD_MS, WEAPONS, nextWeapon } from './weapons';
import { endMatch } from './match';

/** Unit direction from yaw/pitch. yaw 0 faces -z; positive pitch looks up. */
export function dirFromYawPitch(yaw: number, pitch: number) {
  const cp = Math.cos(pitch);
  return { x: -Math.sin(yaw) * cp, y: Math.sin(pitch), z: -Math.cos(yaw) * cp };
}

export interface RayHit {
  /** Distance along the ray. */
  t: number;
  /** Victim player id, when a player was hit. */
  playerId?: string;
  /** Practice target id, when a target board was hit. */
  targetId?: string;
  /** Practice bot id, when the bot was hit. */
  botId?: string;
  /** World-space hit height (for the headshot test). */
  y: number;
}

/**
 * Nearest hit along a ray: players' capsules, the practice drill's targets and
 * bot, and the arena solids. `ignoreId` is the shooter, who can never shoot
 * themselves (it is also the bot id when the BOT is the one firing, so a bot
 * never hits its own capsule).
 *
 * Nearest-wins is enforced by shrinking `bestT` as candidates are accepted, so
 * a wall in front of a target always answers first — targets can never be hit
 * through geometry.
 */
export function raycast(
  origin: { x: number; y: number; z: number },
  dir: { x: number; y: number; z: number },
  range: number,
  ignoreId: string,
  room: Room,
  opts?: { ignoreDrill?: boolean },
): RayHit | null {
  let best: RayHit | null = null;
  let bestT = range;

  for (const other of room.players.values()) {
    if (other.id === ignoreId || !other.alive) continue;
    const t = rayCapsule(
      origin.x,
      origin.y,
      origin.z,
      dir.x,
      dir.y,
      dir.z,
      other.auth.pos.x,
      other.auth.pos.z,
      other.auth.pos.y,
      other.auth.pos.y + PLAYER_HEIGHT,
      PLAYER_RADIUS,
      bestT,
    );
    if (t < 0) continue;
    bestT = t;
    best = { t, playerId: other.id, y: origin.y + dir.y * t };
  }

  // Practice drill entities: target boards are AABBs, the bot is a capsule.
  // Both are hit-test-only (never colliders), and a destroyed entity is inert.
  const drill: PracticeDrill | null = room.practice;
  // The practice BOT is itself a drill entity: its own shots must ignore the
  // drills (a bot shot never hits its own capsule, and boards must never
  // swallow a bot's line of sight to the player).
  if (drill && !opts?.ignoreDrill) {
    for (const tgt of drill.targets) {
      if (tgt.health <= 0) continue;
      const t = rayAABB(
        origin.x,
        origin.y,
        origin.z,
        dir.x,
        dir.y,
        dir.z,
        tgt.aabb,
        bestT,
      );
      if (t < 0) continue;
      bestT = t;
      best = { t, targetId: tgt.id, y: origin.y + dir.y * t };
    }
    for (const bot of drill.bots) {
      if (bot.id === ignoreId || !bot.alive) continue;
      const t = rayCapsule(
        origin.x,
        origin.y,
        origin.z,
        dir.x,
        dir.y,
        dir.z,
        bot.pos.x,
        bot.pos.z,
        bot.pos.y,
        bot.pos.y + PLAYER_HEIGHT,
        PLAYER_RADIUS,
        bestT,
      );
      if (t < 0) continue;
      bestT = t;
      best = { t, botId: bot.id, y: origin.y + dir.y * t };
    }
  }

  for (const bx of ARENA_RAY_BOXES) {
    const t = rayAABB(
      origin.x,
      origin.y,
      origin.z,
      dir.x,
      dir.y,
      dir.z,
      bx,
      bestT,
    );
    if (t < 0) continue;
    bestT = t;
    best = { t, y: origin.y + dir.y * t };
  }

  return best;
}

/**
 * Apply damage; on death bump the scoreboard and possibly end the match.
 * Also used for the practice bot's shots: `attackerId` is then the bot's id,
 * which is not a player, so `killer` is undefined — the victim still dies and
 * respawns exactly like in a match, but no kill is credited and (correctly for
 * a practice room, which never ends) no match is finished.
 */
export function applyDamage(
  room: Room,
  victim: Player,
  damage: number,
  attackerId: string | null,
): void {
  if (!victim.alive) return;
  victim.auth.health = Math.max(0, victim.auth.health - damage);
  victim.vfx.hit = true; // shows in the snapshot after the hit
  if (victim.auth.health > 0) return;

  victim.alive = false;
  victim.auth.health = 0;
  victim.deaths += 1;
  victim.respawnAt = Date.now() + 3000; // labeled default: 3s respawn

  const killer = attackerId ? room.players.get(attackerId) : undefined;
  if (killer && killer.id !== victim.id) killer.kills += 1;
  if (killer && killer.kills >= room.sim.killLimit) endMatch(room);
}

/**
 * One simulation step of a player's weapon state: reload timer, weapon switch,
 * and firing. `dt` is the fixed timestep — ammo therefore drains at the
 * weapon's cadence, never once per controller message.
 */
export function updateCombat(room: Room, p: Player, dt: number, now: number): void {
  p.fireCooldown = Math.max(0, p.fireCooldown - dt);

  // Reload completion.
  if (p.reloadUntil !== 0 && now >= p.reloadUntil) {
    p.reloadUntil = 0;
    p.ammo[p.auth.weapon] = WEAPONS[p.auth.weapon].mag;
    p.syncAmmo();
  }

  const edges = p.input.edges;

  if (edges.includes('reload') && p.reloadUntil === 0 && p.magAmmo < WEAPONS[p.auth.weapon].mag) {
    p.reloadUntil = now + RELOAD_MS;
  }

  if (edges.includes('switchWeapon')) {
    p.auth.weapon = nextWeapon(p.auth.weapon);
    // Cancel an in-flight reload and the fire delay of the previous weapon.
    p.reloadUntil = 0;
    p.fireCooldown = 0;
    p.syncAmmo();
  }

  if (!p.input.held.fire) return;

  const spec = WEAPONS[p.auth.weapon];
  if (p.reloadUntil !== 0 || p.fireCooldown > 0) return;

  if (p.magAmmo <= 0) {
    // Empty magazine: start a reload instead of firing.
    if (p.reloadUntil === 0) p.reloadUntil = now + RELOAD_MS;
    return;
  }

  // --- FIRE (server cadence) ---
  p.ammo[p.auth.weapon] = p.magAmmo - 1;
  p.syncAmmo();
  p.fireCooldown = spec.interval;
  p.vfx.fired = true; // muzzle flash cue in the next snapshot

  const eye = {
    x: p.auth.pos.x,
    y: p.auth.pos.y + EYE_HEIGHT,
    z: p.auth.pos.z,
  };
  const dir = dirFromYawPitch(p.auth.yaw, p.auth.pitch);
  const hit = raycast(eye, dir, spec.range, p.id, room);
  if (!hit) return; // nothing at all

  // Practice drill: flat weapon damage (no headshot multiplier on boards or
  // the bot — a drill rewards aiming, not hit-zone luck).
  if (hit.targetId) {
    room.practice?.hitTarget(hit.targetId, spec.dmg);
    return;
  }
  if (hit.botId) {
    room.practice?.hitBot(hit.botId, spec.dmg);
    return;
  }
  if (!hit.playerId) return; // hit a wall, the floor, or nothing at all

  const victim = room.players.get(hit.playerId);
  if (!victim) return;
  const headshot = hit.y > HEADSHOT_Y;
  const damage = Math.round(spec.dmg * (headshot ? HEADSHOT_MULT : 1));
  applyDamage(room, victim, damage, p.id);
}