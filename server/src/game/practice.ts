/**
 * PRACTICE MODE drills (server-authoritative).
 *
 * A practice room is a real room with ONE human player and server-side drills:
 *   - 3 STATIONARY target boards at fixed homes;
 *   - 5 MOVING targets patrolling fixed line segments (ping-pong, no
 *     Math.random — an exact reflection at each bound, so the drill is
 *     bit-deterministic for identical tick sequences);
 *   - 1 BOT opponent that walks toward the player at a reduced speed and fires
 *     at long intervals with reduced damage.
 *
 * Targets and bots are NOT colliders: they are never added to ARENA_BOXES and
 * the player-collision code (arena.ts resolve*) never sees them, so they can
 * never block movement. They ARE hitscan candidates (combat.ts `raycast`).
 *
 * Every drill timer is expressed in PRACTICE SECONDS (a fixed-dt accumulation),
 * never Date.now(), so positions and respawns never depend on wall-clock
 * jitter. The human's own ammo/health/death/respawn keep using the ordinary
 * match paths (combat.ts applyDamage) — dying in practice costs 3 s and the
 * drill simply continues.
 *
 * The match never ends: Simulation.step skips the time limit and no results
 * screen is ever produced for a practice room (see Simulation.ts / match.ts).
 */
import type { AABB } from './arena';
import type { Vec3 } from '@arena/shared';
import type { Room } from '../rooms/Room';
import type { Player } from '../rooms/Player';
import { EYE_HEIGHT, PLAYER_HEIGHT, PLAYER_RADIUS } from './arena';
import { raycast } from './combat';
import { applyDamage } from './combat';

/* ----------------------------- labeled defaults ---------------------------- */

/** Stationary target boards in the drill. */
export const STATIONARY_TARGET_COUNT = 3;
/** Moving (patrolling) targets in the drill. */
export const MOVING_TARGET_COUNT = 5;
/** Sparring bot opponents in the drill. */
export const BOT_COUNT = 1;

/** Target health: the 12-damage pepper rifle needs exactly 3 body shots. */
export const TARGET_HEALTH = 30;
/** Board half-width on x (a 1.6-wide board). */
export const TARGET_HALF_WIDTH = 0.8;
/** Board half-depth on z (a 0.3-thick board). */
export const TARGET_HALF_DEPTH = 0.15;
/** Bottom of the board above the floor. */
export const TARGET_FEET_Y = 0.4;
/** Top of the board: TARGET_FEET_Y + 1.4, so a FLAT eye-level (y=1.6) shot
 *  lands on the board — the opening drill shot needs no aiming. */
export const TARGET_TOP_Y = TARGET_FEET_Y + 1.4;
/** Moving-target patrol speed (u/s). */
export const MOVING_TARGET_SPEED = 3;
/** A destroyed target respawns this many practice-seconds later (keeps the
 *  drill endless). */
export const TARGET_RESPAWN_SECONDS = 2;

/** Bot health — it survives like a player body. */
export const BOT_HEALTH = 100;
/** Bot walk speed toward the player (u/s) — the player walks 6, so the bot
 *  can always back away. */
export const BOT_WALK_SPEED = 3;
/** Seconds between bot shots (a "long interval" — one hit is 5 damage). */
export const BOT_FIRE_INTERVAL = 1.5;
/** Bot shot damage. */
export const BOT_DAMAGE = 5;
/** Bot hitscan range; the arena diagonal is ~56 u, so this is most of it. */
export const BOT_FIRE_RANGE = 40;
/** A destroyed bot respawns this many practice-seconds later. */
export const BOT_RESPAWN_SECONDS = 3;
/** The bot stops this close to the player (never overlaps the capsule). */
const BOT_BODY_DISTANCE = PLAYER_RADIUS * 2;

/** Per-kind render defaults: any valid CharacterId works, these are chosen so
 *  targets/bots read distinctly from the four player skins. */
export const TARGET_CHARACTER = 'bolt' as const;
export const BOT_CHARACTER = 'chonk' as const;
/** EntityState.weapon is required; drill entities carry the rifle skin. */
export const DRILL_WEAPON = 'pepper' as const;

/** Entity ids (stable per drill, so clients can track an entity across ticks). */
export const BOT_ID = 'bot-1';

/* ------------------------------- drill layout ------------------------------ */

/**
 * Stationary board homes (XZ). Kept clear of every arena solid, and #3 sits
 * 7 u straight ahead of the human's spawn (0, 0, 15) facing -z, so the first
 * drill shot needs no aiming at all.
 */
const STATIONARY_HOMES: readonly [number, number][] = [
  [-8, -2],
  [8, -2],
  [0, 8],
];

/**
 * Moving-target patrol segments; each mover ping-pongs along `axis` between
 * `from` and `to` while the other coordinate stays `fixed`. All five are clear
 * of the crates/platform/ramps/building.
 */
const MOVING_PATHS: readonly { axis: 'x' | 'z'; from: number; to: number; fixed: number }[] = [
  { axis: 'x', from: -12, to: -4, fixed: 0 },
  { axis: 'x', from: 4, to: 12, fixed: 0 },
  { axis: 'z', from: -12, to: -4, fixed: 0 },
  { axis: 'z', from: 4, to: 12, fixed: 0 },
  { axis: 'x', from: -6, to: 6, fixed: 10 },
];

/**
 * Bot spawn: (-15, -5) — the diagonal from the human's spawn (0, 15).
 * The straight bot->human corridor is chosen to cross NO arena solid: it passes
 * EAST of the building (its south wall z[4,5] spans x[-18,-9]; the corridor is
 * at x=-7.9 when z=4.5) and between crate A / the platform / the ramps, so the
 * bot's first shots always have line of sight. (-15, 0) sat inside the
 * building's shadow and never landed a shot — the drill died silently.
 */
const BOT_SPAWN = { x: -15, z: -5 };

/* --------------------------------- entities -------------------------------- */

/** One drill target: a hit-testable AABB board. */
export interface PracticeTarget {
  id: string;
  stationary: boolean;
  /** Spawn / respawn point (XZ); movers respawn at their path start. */
  home: { x: number; z: number };
  /** Board centre (y is the board's mid height, derived from the box). */
  pos: Vec3;
  yaw: number;
  health: number;
  /** One-shot hit VFX, consumed by the snapshot builder exactly once. */
  vfxHit: boolean;
  /** Practice-seconds timestamp a destroyed target respawns at. */
  respawnAt: number;
  /** Patrol configuration (moving targets only). */
  patrol: { axis: 'x' | 'z'; from: number; to: number; dir: 1 | -1 } | null;
  /** Current hit box (recomputed whenever the board moves or respawns). */
  aabb: AABB;
}

/** One drill bot: a walking capsule that shoots the player. */
export interface PracticeBot {
  id: string;
  pos: Vec3;
  home: { x: number; z: number };
  yaw: number;
  health: number;
  /** False while destroyed (unhittable, inert, shown dead). */
  alive: boolean;
  vfxHit: boolean;
  vfxFired: boolean;
  /** Practice-seconds timestamp a destroyed bot respawns at. */
  respawnAt: number;
  /** Practice-seconds timestamp the next shot is allowed at. */
  nextFireAt: number;
}

/** Refresh a target's hit box from its current centre. */
function recomputeTargetBox(t: PracticeTarget): void {
  t.pos.y = (TARGET_FEET_Y + TARGET_TOP_Y) / 2;
  t.aabb.min.x = t.pos.x - TARGET_HALF_WIDTH;
  t.aabb.max.x = t.pos.x + TARGET_HALF_WIDTH;
  t.aabb.min.y = TARGET_FEET_Y;
  t.aabb.max.y = TARGET_TOP_Y;
  t.aabb.min.z = t.pos.z - TARGET_HALF_DEPTH;
  t.aabb.max.z = t.pos.z + TARGET_HALF_DEPTH;
}

function makeTarget(
  id: string,
  home: { x: number; z: number },
  patrol: PracticeTarget['patrol'],
): PracticeTarget {
  const t: PracticeTarget = {
    id,
    stationary: patrol === null,
    home: { x: home.x, z: home.z },
    pos: { x: home.x, y: 0, z: home.z },
    yaw: 0,
    health: TARGET_HEALTH,
    vfxHit: false,
    respawnAt: Number.POSITIVE_INFINITY,
    patrol,
    aabb: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
  };
  recomputeTargetBox(t);
  return t;
}

function makeBot(): PracticeBot {
  const home = { x: BOT_SPAWN.x, z: BOT_SPAWN.z };
  return {
    id: BOT_ID,
    pos: { x: home.x, y: 0, z: home.z },
    home,
    yaw: 0,
    health: BOT_HEALTH,
    alive: true,
    vfxHit: false,
    vfxFired: false,
    respawnAt: Number.POSITIVE_INFINITY,
    nextFireAt: BOT_FIRE_INTERVAL,
  };
}

/* --------------------------------- the drill ------------------------------- */

/**
 * One room's practice drill. `step` is called by the Simulation at the fixed
 * tick while the room is live; `hitTarget`/`hitBot` are called by combat.
 */
export class PracticeDrill {
  /** Practice-seconds since the drill was spawned (fixed dt accumulation). */
  elapsed = 0;
  readonly targets: PracticeTarget[];
  readonly bots: PracticeBot[];

  constructor() {
    this.targets = [
      ...STATIONARY_HOMES.map(([x, z], i) =>
        makeTarget(`target-${i + 1}`, { x: x, z: z }, null),
      ),
      ...MOVING_PATHS.map((path, i) => {
        const home =
          path.axis === 'x'
            ? { x: path.from, z: path.fixed }
            : { x: path.fixed, z: path.from };
        return makeTarget(
          `target-${STATIONARY_TARGET_COUNT + i + 1}`,
          home,
          { axis: path.axis, from: path.from, to: path.to, dir: 1 },
        );
      }),
    ];
    this.bots = [makeBot()];
  }

  /** Advance every drill entity by one fixed tick. */
  step(room: Room, dt: number): void {
    this.elapsed += dt;
    const e = this.elapsed;

    /* --- targets: deterministic patrol + respawn timers --- */
    for (const t of this.targets) {
      if (t.health <= 0) {
        if (e >= t.respawnAt) {
          t.health = TARGET_HEALTH;
          t.pos.x = t.home.x;
          t.pos.z = t.home.z;
          if (t.patrol) t.patrol.dir = 1;
          recomputeTargetBox(t);
        }
        continue; // destroyed targets never patrol and are never hittable
      }
      const p = t.patrol;
      if (!p) continue;
      // Move along the patrol axis; reflect EXACTLY at each bound (clamp +
      // flip), so the motion is deterministic and never drifts.
      const along = p.axis === 'x' ? t.pos.x : t.pos.z;
      let next = along + p.dir * MOVING_TARGET_SPEED * dt;
      let dir = p.dir;
      if (next >= p.to) {
        next = p.to;
        dir = -1;
      } else if (next <= p.from) {
        next = p.from;
        dir = 1;
      }
      p.dir = dir;
      if (p.axis === 'x') t.pos.x = next;
      else t.pos.z = next;
      // Face the direction of travel: forward = (-sin yaw, -cos yaw).
      const dx = p.axis === 'x' ? dir : 0;
      const dz = p.axis === 'z' ? dir : 0;
      t.yaw = Math.atan2(-dx, -dz);
      recomputeTargetBox(t);
    }

    /* --- bots: hunt the living player, fire on the labeled interval --- */
    for (const bot of this.bots) {
      if (!bot.alive) {
        if (e >= bot.respawnAt) {
          bot.alive = true;
          bot.health = BOT_HEALTH;
          bot.pos.x = bot.home.x;
          bot.pos.z = bot.home.z;
          bot.nextFireAt = e + BOT_FIRE_INTERVAL;
        }
        continue;
      }
      const player = firstLivingPlayer(room);
      if (!player) {
        bot.vfxFired = false;
        continue;
      }
      const dx = player.auth.pos.x - bot.pos.x;
      const dz = player.auth.pos.z - bot.pos.z;
      const dist = Math.hypot(dx, dz);
      bot.yaw = Math.atan2(-dx / dist, -dz / dist);

      // Walk toward the player, never overlapping the capsule.
      const advance = Math.min(BOT_WALK_SPEED * dt, Math.max(0, dist - BOT_BODY_DISTANCE));
      if (advance > 0) {
        bot.pos.x += (dx / dist) * advance;
        bot.pos.z += (dz / dist) * advance;
      }

      // Fire on the interval: a hitscan ray whose NEAREST hit must be the
      // player (the raycast already resolves walls/crates, so line of sight
      // is implicit). The bot never hits its own capsule (ignoreId).
      if (e >= bot.nextFireAt && dist <= BOT_FIRE_RANGE) {
        bot.nextFireAt = e + BOT_FIRE_INTERVAL;
        const eye = { x: bot.pos.x, y: bot.pos.y + EYE_HEIGHT, z: bot.pos.z };
        const chest = {
          x: player.auth.pos.x,
          y: player.auth.pos.y + 0.9,
          z: player.auth.pos.z,
        };
        const cdx = chest.x - eye.x;
        const cdy = chest.y - eye.y;
        const cdz = chest.z - eye.z;
        const len = Math.hypot(cdx, cdy, cdz);
        if (len > 1e-9) {
          const dir = { x: cdx / len, y: cdy / len, z: cdz / len };
          const hit = raycast(eye, dir, BOT_FIRE_RANGE, bot.id, room, { ignoreDrill: true });
          if (hit?.playerId === player.id) {
            bot.vfxFired = true;
            applyDamage(room, player, BOT_DAMAGE, bot.id);
          }
        }
      }
    }
  }

  /** A shot hit this target. Returns true when the hit landed. */
  hitTarget(id: string, damage: number): boolean {
    const t = this.targets.find((x) => x.id === id);
    if (!t || t.health <= 0) return false; // destroyed targets are inert
    t.health = Math.max(0, t.health - damage);
    t.vfxHit = true; // shows in exactly the snapshot after the hit
    if (t.health <= 0) t.respawnAt = this.elapsed + TARGET_RESPAWN_SECONDS;
    return true;
  }

  /** A shot hit this bot. Returns true when the hit landed. */
  hitBot(id: string, damage: number): boolean {
    const bot = this.bots.find((b) => b.id === id);
    if (!bot || !bot.alive) return false; // destroyed bots are inert
    bot.health = Math.max(0, bot.health - damage);
    bot.vfxHit = true;
    if (bot.health <= 0) {
      bot.alive = false;
      bot.respawnAt = this.elapsed + BOT_RESPAWN_SECONDS;
    }
    return true;
  }
}

/** The bot's mark: the first LIVING human in the room (practice has one). */
function firstLivingPlayer(room: Room): Player | undefined {
  for (const p of room.players.values()) if (p.alive) return p;
  return undefined;
}

/** Move a STATIONARY board's home (test/layout helper): its hit box follows
 *  immediately, so the drill keeps the "box matches pos" invariant. */
export function setStationaryTargetHome(
  t: PracticeTarget,
  x: number,
  z: number,
): void {
  t.home.x = x;
  t.home.z = z;
  t.pos.x = x;
  t.pos.z = z;
  recomputeTargetBox(t);
}

/** Spawn a fresh drill on a practice room (called by `startMatch`). */
export function spawnPracticeDrill(room: Room): void {
  room.practice = new PracticeDrill();
}