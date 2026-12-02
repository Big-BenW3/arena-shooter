/**
 * Arena geometry + analytic collision.
 *
 * FROZEN Phase-A layout (labeled defaults from the orchestrator — Phase C
 * retunes, do not change unilaterally):
 *   - floor 40x40 at y=0, centred on the origin;
 *   - 4 perimeter walls, height 6, thickness 1, centred on x=±20 and z=±20;
 *   - cover crate A  x[-6,-2] y[0,2] z[-6,-2];
 *   - cover crate B  x[ 2, 6] y[0,2] z[ 2, 6];
 *   - central platform x[-3,3] y[0,0.5] z[-3,3].
 *
 * PHASE-B additions (collision/geometry agent — the numbers below are mirrored 1:1
 * by the client's web/src/game/Arena.ts and proven equal by
 * server/src/game/arena-parity.test.ts):
 *   - RAMP 1 (floor -> crate A top): 8 stacked AABB steps, 1.0 deep (z),
 *     0.25 rise, width 2.0 (x[-6,-4]), ascending toward +z from z=-14 to z=-6,
 *     the top step's y=2.0 face flush with crate A's -z face;
 *   - RAMP 2 (floor -> central platform): 4 stacked AABB steps, 0.75 deep (z),
 *     0.125 rise, width 6.0 (x[-3,3]), ascending toward +z from z=-6 to z=-3,
 *     the top step's 0.5 face flush with the platform's -z face;
 *   - BUILDING: two-room structure, footprint x[-18,-9] z[4,12] (outer faces),
 *     walls height 4 / thickness 1, walkable roof AABB y[4,4.3] over the whole
 *     footprint, three 2.0-wide doorways, and 20 exterior stairs (0.215 rise,
 *     0.5 deep, x[-18.5,-15.5]) from the floor to the roof.
 *
 * The collider system is AABB-ONLY: ramps and stairs are stacks of boxes, never
 * sloped colliders. A step is walkable because of STEP_HEIGHT below.
 *
 * The player is a vertical capsule approximated as an XZ circle of radius
 * PLAYER_RADIUS whose feet sit at `pos.y` and whose head is at
 * `pos.y + PLAYER_HEIGHT`. Collision is fully analytic (no physics engine):
 *   1. horizontal penetration against every AABB whose Y range overlaps the
 *      capsule is resolved by pushing the circle out along the closest normal
 *      (`resolveHorizontal`). Only the blocked component of the motion is
 *      cancelled — the component along the surface survives, so grazing a wall
 *      or a corner slides instead of stopping dead (`moveAndCollide` also clips
 *      the into-surface part of the velocity, so momentum never grinds into a
 *      wall). A box whose top is at most STEP_HEIGHT above the feet is a STEP,
 *      not a wall: it does not block horizontally, the ground snap climbs it;
 *   2. the feet are then snapped onto the highest supporting AABB top under the
 *      capsule (max(0, …)), which is what makes the platform, the ramps, the
 *      stairs and the roof raise the player.
 */
import type { Vec3 } from '@arena/shared';

/** Axis-aligned box. `min`/`max` are inclusive corners. */
export interface AABB {
  min: Vec3;
  max: Vec3;
}

export const PLAYER_RADIUS = 0.4;
export const PLAYER_HEIGHT = 1.8;
export const EYE_HEIGHT = 1.6;

/** Half-extent of the floor: the arena spans [-20, 20] on x and z. */
export const ARENA_HALF = 20;
export const WALL_HEIGHT = 6;
export const WALL_THICKNESS = 1;

const WALL_INNER = ARENA_HALF - WALL_THICKNESS / 2; // 19.5 — playable boundary
const WALL_SPAN = ARENA_HALF + WALL_THICKNESS; // 21 — box extent on the other axis

/**
 * How far the capsule may overhang a supporting edge before it stops being
 * supported. Also keeps a capsule pinned flush against a wall from being
 * "supported" by that wall's 6-high top (which would teleport the player up).
 */
const SUPPORT_INSET = 0.15;

const EPS = 1e-6;

function box(
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): AABB {
  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
  };
}

/* ----------------------------- Phase-B geometry --------------------------- */

/**
 * RAMP 1 (floor -> crate A's top). 8 stacked AABB steps, each 1.0 deep (z) and
 * 0.25 high, width 2.0 spanning x from -6 to -4, ascending toward +z from z=-14
 * (floor) to z=-6 (top). Step k (k = 1 = bottom) occupies
 * z[-14 + k - 1, -14 + k] with top y = 0.25 k, so the top step's y=2.0 face is
 * flush with crate A's -z face: walking +z off it steps straight onto the crate.
 * Approach from -x: the bottom step's 0.25 top is the first thing met walking
 * +x. The whole stack lies SOUTH of the crate (z ≤ -6) so no step is embedded
 * in crate A's footprint — a buried step would fight the crate's push-out and
 * wedge climbers against it.
 */
export const RAMP1_STEPS: readonly AABB[] = Array.from({ length: 8 }, (_, i) =>
  box(-6, 0, -14 + i * 1, -4, 0.25 * (i + 1), -14 + (i + 1)),
);

/**
 * RAMP 2 (floor -> the central platform). 4 stacked AABB steps, each 0.75 deep
 * (z) and 0.125 high, width 6.0 centred on x=0, ascending toward +z from z=-6
 * (floor) to z=-3 (top); the top step's 0.5 face is flush with the platform's
 * -z face, so walking +z off it steps onto the platform. Step k (k = 1 = bottom)
 * occupies z[-6 + 0.75(k-1), -6 + 0.75k] with top y = 0.125 k.
 */
export const RAMP2_STEPS: readonly AABB[] = Array.from({ length: 4 }, (_, i) =>
  box(-3, 0, -6 + 0.75 * i, 3, 0.125 * (i + 1), -6 + 0.75 * (i + 1)),
);

/**
 * BUILDING — two rooms, walkable roof, roof stairs. Outer footprint
 * x[-18,-9] z[4,12] (clear of the frozen crates/platform/ramps and of all four
 * spawn points); walls height 4, thickness 1; roof AABB y[4,4.3] spanning the
 * footprint, so the roof itself is the highest support under a standing player.
 * Doorway gaps are 2.0 wide (the capsule is 0.8 across, so no gap can wedge).
 */
const BUILD_X0 = -18; // outer west face
const BUILD_X1 = -9; // outer east face
const BUILD_Z0 = 4; // outer south face
const BUILD_Z1 = 12; // outer north face
const BUILD_WALL_H = 4;
const BUILD_WALL_T = 1;
/** Roof slab: sits on the walls' top face and is the walkable roof surface. */
export const ROOF_MIN_Y = BUILD_WALL_H;
export const ROOF_MAX_Y = 4.3;

/** West wall (x=-18) with the z[8,10] doorway into the north room. */
const WEST_WALL: readonly AABB[] = [
  box(BUILD_X0, 0, BUILD_Z0, BUILD_X0 + BUILD_WALL_T, BUILD_WALL_H, 8),
  box(BUILD_X0, 0, 10, BUILD_X0 + BUILD_WALL_T, BUILD_WALL_H, BUILD_Z1),
];
/** East wall (x=-10), solid. */
const EAST_WALL: readonly AABB[] = [
  box(BUILD_X1 - BUILD_WALL_T, 0, BUILD_Z0, BUILD_X1, BUILD_WALL_H, BUILD_Z1),
];
/** North wall (z=12), solid. */
const NORTH_WALL: readonly AABB[] = [
  box(BUILD_X0, 0, BUILD_Z1 - BUILD_WALL_T, BUILD_X1, BUILD_WALL_H, BUILD_Z1),
];
/** South wall (z=4) with the x[-13,-11] doorway into the south room. */
const SOUTH_WALL: readonly AABB[] = [
  box(BUILD_X0, 0, BUILD_Z0, -13, BUILD_WALL_H, BUILD_Z0 + BUILD_WALL_T),
  box(-11, 0, BUILD_Z0, BUILD_X1, BUILD_WALL_H, BUILD_Z0 + BUILD_WALL_T),
];
/** Interior divider (z[7,8]) with the x[-13,-11] doorway between the rooms. */
const DIVIDER: readonly AABB[] = [
  box(-17, 0, 7, -13, BUILD_WALL_H, 8),
  box(-11, 0, 7, -10, BUILD_WALL_H, 8),
];

/** Every solid wall of the building (perimeter + divider). */
export const BUILDING_WALLS: readonly AABB[] = [
  ...WEST_WALL,
  ...EAST_WALL,
  ...NORTH_WALL,
  ...SOUTH_WALL,
  ...DIVIDER,
];

/** Walkable roof slab over the whole footprint (top face at y=4.3). */
export const ROOF: AABB = box(
  BUILD_X0,
  ROOF_MIN_Y,
  BUILD_Z0,
  BUILD_X1,
  ROOF_MAX_Y,
  BUILD_Z1,
);

/**
 * ROOF STAIRS: 20 stacked AABB steps from the floor up to the roof, 3.0 wide
 * (x[-18.5,-15.5]), 0.5 deep (z) and (ROOF_MAX_Y / 20 = 0.215) rise each,
 * ascending toward +z from z=-6 (bottom) to the building's south face at z=4,
 * whose top step's y=4.3 face is flush with the roof. Step k (k = 1 = top)
 * occupies z[4 - 0.5k, 4 - 0.5(k-1)] with top y = ROOF_MAX_Y - (ROOF_MAX_Y / 20)(k-1).
 *
 * The stack keeps clear of the south doorway gap (x[-13,-11]) so ground-level
 * players can still walk in through the door, of the (-15,0,0) spawn, and of the
 * x=-19.5 wall-hug line (a capsule flush against the perimeter wall is not
 * supported by, or blocked by, the stairs).
 */
export const STAIR_COUNT = 20;
export const STAIR_RISE = ROOF_MAX_Y / STAIR_COUNT;
export const STAIR_DEPTH = 0.5;
export const STAIR_STEPS: readonly AABB[] = Array.from(
  { length: STAIR_COUNT },
  (_, i) =>
    box(
      -18.5,
      0,
      4 - STAIR_DEPTH * (i + 1),
      -15.5,
      ROOF_MAX_Y - STAIR_RISE * i,
      4 - STAIR_DEPTH * i,
    ),
);

/**
 * Solids the player collides with horizontally and can stand on: the four
 * perimeter walls, the two cover crates, the central platform, the two ramps,
 * the building walls, its roof and the roof stairs. The floor is implicit
 * (y = 0) and is NOT in this list — it is only a raycast target, see
 * `ARENA_RAY_BOXES`.
 *
 * The first seven entries are the FROZEN Phase-A solids and keep their indices
 * (crate A at 4, the central platform at 6) — server/src/test/arena.test.ts
 * pins them. Everything after index 6 is Phase-B geometry.
 */
export const ARENA_BOXES: readonly AABB[] = [
  // --- perimeter walls (height 6, thickness 1) ---
  box(-WALL_SPAN, 0, -WALL_SPAN, -WALL_INNER, WALL_HEIGHT, WALL_SPAN), // x = -20
  box(WALL_INNER, 0, -WALL_SPAN, WALL_SPAN, WALL_HEIGHT, WALL_SPAN), // x = +20
  box(-WALL_SPAN, 0, -WALL_SPAN, WALL_SPAN, WALL_HEIGHT, -WALL_INNER), // z = -20
  box(-WALL_SPAN, 0, WALL_INNER, WALL_SPAN, WALL_HEIGHT, WALL_SPAN), // z = +20
  // --- cover crates ---
  box(-6, 0, -6, -2, 2, -2), // crate A
  box(2, 0, 2, 6, 2, 6), // crate B
  // --- central platform (standing on it raises y to 0.5) ---
  box(-3, 0, -3, 3, 0.5, 3),
  // --- Phase-B: ramps, building, roof, stairs ---
  ...RAMP1_STEPS,
  ...RAMP2_STEPS,
  ...BUILDING_WALLS,
  ROOF,
  ...STAIR_STEPS,
];

/** Floor slab — raycast target only, so bullets do not fly through the ground. */
const FLOOR_BOX: AABB = box(-ARENA_HALF, -4, -ARENA_HALF, ARENA_HALF, 0, ARENA_HALF);

/** Everything a hitscan ray can hit (solids + the floor slab). */
export const ARENA_RAY_BOXES: readonly AABB[] = [...ARENA_BOXES, FLOOR_BOX];

/** Spawn points, round-robin. yaw 0 faces -z (toward the arena centre). */
export interface SpawnPoint {
  pos: Vec3;
  yaw: number;
}

export const SPAWNS: readonly SpawnPoint[] = [
  { pos: { x: 0, y: 0, z: 15 }, yaw: 0 },
  { pos: { x: 15, y: 0, z: 0 }, yaw: Math.PI / 2 },
  { pos: { x: 0, y: 0, z: -15 }, yaw: Math.PI },
  { pos: { x: -15, y: 0, z: 0 }, yaw: -Math.PI / 2 },
];

/** Round-robin spawn lookup (negative-safe). */
export function spawnAt(index: number): SpawnPoint {
  const n = SPAWNS.length;
  return SPAWNS[((index % n) + n) % n]!;
}

/**
 * STEP-UP ALLOWANCE (the "stepped ground" rule).
 *
 * The largest rise the horizontal push-out will NOT block: a box whose top is at
 * most STEP_HEIGHT above the player's feet is treated as ground rather than as
 * a wall — the feet snap onto it (step 2 of the collision contract) instead of
 * the move being rejected. This is what makes the stacked-AABB ramps, the
 * building stairs and the roof walkable; without it every 0.25-high step would
 * be an impassable 1-unit wall and nothing could be climbed.
 *
 * Frozen ramps rise 0.25 (ramp 1) / 0.215 (roof stairs) / 0.125 (ramp 2) per
 * step — all below it, and all below the ~0.32 u a 30 Hz sprint tick covers, so
 * a step is always climbed in the tick that reaches it. The 0.5 platform and the
 * 2.0 crates are far above it and still need a jump.
 */
export const STEP_HEIGHT = 0.3;

/** True when the capsule's vertical span overlaps the box's Y range. A capsule
 *  resting exactly on a box top (feet == max.y) does NOT overlap. */
function overlapsY(bx: AABB, feetY: number): boolean {
  return feetY < bx.max.y - EPS && feetY + PLAYER_HEIGHT > bx.min.y + EPS;
}

/**
 * True when the box acts as a WALL for a capsule whose feet are at `feetY`: it
 * overlaps the capsule vertically AND its top is more than STEP_HEIGHT above
 * the feet. Shallower boxes are steps the ground snap climbs (see STEP_HEIGHT).
 */
function blocksHorizontally(bx: AABB, feetY: number): boolean {
  if (!overlapsY(bx, feetY)) return false;
  return bx.max.y - feetY > STEP_HEIGHT + EPS;
}

/** Closest point on the box's XZ rectangle to (x, z), plus the offset from it. */
function closestXZ(
  bx: AABB,
  x: number,
  z: number,
): { cx: number; cz: number; dx: number; dz: number; dist2: number } {
  const cx = x < bx.min.x ? bx.min.x : x > bx.max.x ? bx.max.x : x;
  const cz = z < bx.min.z ? bx.min.z : z > bx.max.z ? bx.max.z : z;
  const dx = x - cx;
  const dz = z - cz;
  return { cx, cz, dx, dz, dist2: dx * dx + dz * dz };
}

/**
 * Result of a horizontal push-out. `pos` is mutated in place; the normal is the
 * unit direction of the LAST applied push (0,0 when nothing was pushed), so the
 * caller can also cancel the into-surface part of a velocity (wall sliding).
 */
export interface PushOut {
  pushed: boolean;
  nx: number;
  nz: number;
}

/**
 * Push the player circle out of every solid it currently penetrates. Mutates
 * `pos` in place. `pos.y` is the capsule's feet height. Runs two passes so that
 * inside corners (where two walls meet) converge instead of fighting.
 *
 * Only boxes that BLOCK horizontally are visited (see `blocksHorizontally`):
 * shallow boxes are steps, not walls, so the ramps/stairs are climbable instead
 * of being rejected. Perimeter walls, crates, the platform and every building
 * wall are taller than STEP_HEIGHT and still push out as before.
 *
 * Deterministic: boxes are visited in `ARENA_BOXES` order, twice.
 *
 * Containment guarantee: `moveAndCollide` advances the circle in slices of at
 * most SUBSTEP_LIMIT (0.5 u), far below the >1.9 u of displacement a single
 * pass would need to tunnel a 1-thick wall, so a step can never skip past a
 * solid — every penetration is resolved and the arena stays closed.
 */
export function resolveHorizontalOut(pos: Vec3): PushOut {
  let pushed = false;
  let nx = 0;
  let nz = 0;
  const r2 = PLAYER_RADIUS * PLAYER_RADIUS;
  for (let pass = 0; pass < 2; pass++) {
    for (const bx of ARENA_BOXES) {
      if (!blocksHorizontally(bx, pos.y)) continue;
      const near = closestXZ(bx, pos.x, pos.z);
      if (near.dist2 >= r2) continue;
      pushed = true;
      if (near.dist2 < EPS) {
        // Centre is inside the box (should not happen) — eject along the
        // shallowest axis so the player never gets stuck inside geometry.
        const toMinX = pos.x - bx.min.x;
        const toMaxX = bx.max.x - pos.x;
        const toMinZ = pos.z - bx.min.z;
        const toMaxZ = bx.max.z - pos.z;
        const min = Math.min(toMinX, toMaxX, toMinZ, toMaxZ);
        if (min === toMinX) {
          pos.x = bx.min.x - PLAYER_RADIUS;
          nx = -1;
          nz = 0;
        } else if (min === toMaxX) {
          pos.x = bx.max.x + PLAYER_RADIUS;
          nx = 1;
          nz = 0;
        } else if (min === toMinZ) {
          pos.z = bx.min.z - PLAYER_RADIUS;
          nx = 0;
          nz = -1;
        } else {
          pos.z = bx.max.z + PLAYER_RADIUS;
          nx = 0;
          nz = 1;
        }
        continue;
      }
      const d = Math.sqrt(near.dist2);
      const ux = near.dx / d;
      const uz = near.dz / d;
      pos.x = near.cx + ux * PLAYER_RADIUS;
      pos.z = near.cz + uz * PLAYER_RADIUS;
      nx = ux;
      nz = uz;
    }
  }
  return { pushed, nx, nz };
}

/** Push-out convenience wrapper (does anything overlap?). See above. */
export function resolveHorizontal(pos: Vec3): boolean {
  return resolveHorizontalOut(pos).pushed;
}

/**
 * Labeled default: the largest horizontal displacement resolved in one
 * collision pass. A sprint step is ~0.32 u (9.6 u/s at the frozen 30 Hz tick),
 * comfortably below this — the split only ever fires as a safety net for a
 * future speed buff or a coarser tick.
 */
export const SUBSTEP_LIMIT = 0.5;

/** Hard cap on sub-moves per step so a pathological velocity cannot spin. */
const MAX_SUBSTEPS = 8;

/**
 * Advance `pos` by `vel * dt`, resolving world collision per slice and sliding
 * along whatever it hit: the position is pushed out of the solid and the
 * into-surface component of `vel` is cancelled in place, so only the motion
 * along the surface survives (per-axis resolution and velocity projection
 * coincide for these axis-aligned boxes).
 *
 * Returns true when the move was blocked by geometry.
 */
export function moveAndCollide(
  pos: Vec3,
  vel: { x: number; z: number },
  dt: number,
): boolean {
  const dx = vel.x * dt;
  const dz = vel.z * dt;
  const dist = Math.hypot(dx, dz);
  if (dist <= SUBSTEP_LIMIT) return slice(pos, vel, dx, dz);
  const steps = Math.min(MAX_SUBSTEPS, Math.ceil(dist / SUBSTEP_LIMIT));
  let blocked = false;
  for (let i = 0; i < steps; i++) {
    if (slice(pos, vel, dx / steps, dz / steps)) blocked = true;
  }
  return blocked;
}

/** One collision pass: move, push out, cancel the into-surface velocity. */
function slice(pos: Vec3, vel: { x: number; z: number }, dx: number, dz: number): boolean {
  pos.x += dx;
  pos.z += dz;
  const out = resolveHorizontalOut(pos);
  if (!out.pushed) return false;
  const vn = vel.x * out.nx + vel.z * out.nz;
  if (vn < 0) {
    // Project the velocity onto the wall plane: drop the into-surface part.
    vel.x -= vn * out.nx;
    vel.z -= vn * out.nz;
  }
  return true;
}

/**
 * Highest surface under the capsule: max(0, any AABB top under the player's XZ).
 * Uses an inset so a capsule hugging a wall is not lifted onto the wall's top,
 * and so a capsule only counts as supported while meaningfully over the box.
 *
 * This is the raw VERTICAL PROBE (it ignores how far above the feet the box is)
 * and it is what the frozen Phase-A tests pin. The simulation must NOT snap
 * with it: under a roof it would teleport a player standing on the building's
 * floor up onto the roof. `supportHeightAt` below is the steppable version.
 */
export function groundHeightAt(pos: Vec3): number {
  const supportReach = PLAYER_RADIUS - SUPPORT_INSET;
  const reach2 = supportReach * supportReach;
  let ground = 0;
  for (const bx of ARENA_BOXES) {
    if (bx.max.y <= 0) continue;
    const near = closestXZ(bx, pos.x, pos.z);
    if (near.dist2 > reach2) continue;
    if (bx.max.y > ground) ground = bx.max.y;
  }
  return ground;
}

/**
 * Highest STANDABLE surface under the capsule — the function the simulation
 * snaps with. Same as `groundHeightAt` (highest AABB top under the XZ circle)
 * except that a box whose top is MORE than STEP_HEIGHT above the feet is not a
 * support: it is above the player (the roof over a room, a crate over a player
 * standing beside it, the platform over its own floor) and the ground snap must
 * never lift the player up through it. Boxes below the feet still qualify, so
 * falling onto the platform / the roof / a step still lands correctly.
 */
export function supportHeightAt(pos: Vec3): number {
  const supportReach = PLAYER_RADIUS - SUPPORT_INSET;
  const reach2 = supportReach * supportReach;
  let ground = 0;
  for (const bx of ARENA_BOXES) {
    if (bx.max.y <= 0) continue;
    if (bx.max.y > pos.y + STEP_HEIGHT + EPS) continue; // above the feet
    const near = closestXZ(bx, pos.x, pos.z);
    if (near.dist2 > reach2) continue;
    if (bx.max.y > ground) ground = bx.max.y;
  }
  return ground;
}

/** Ray vs AABB (slab method). Returns the entry distance, or -1 for a miss. */
export function rayAABB(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  bx: AABB,
  maxT: number,
): number {
  let tmin = 0;
  let tmax = maxT;
  const o = [ox, oy, oz];
  const d = [dx, dy, dz];
  const lo = [bx.min.x, bx.min.y, bx.min.z];
  const hi = [bx.max.x, bx.max.y, bx.max.z];
  for (let i = 0; i < 3; i++) {
    const oi = o[i]!;
    const di = d[i]!;
    if (Math.abs(di) < 1e-9) {
      if (oi < lo[i]! || oi > hi[i]!) return -1;
      continue;
    }
    const inv = 1 / di;
    let t1 = (lo[i]! - oi) * inv;
    let t2 = (hi[i]! - oi) * inv;
    if (t1 > t2) {
      const swap = t1;
      t1 = t2;
      t2 = swap;
    }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  return tmin;
}

/**
 * Ray vs vertical capsule (radius r, feet `y0`, head `y1`). Returns the entry
 * distance, or -1 for a miss. Treats the capsule as an infinite cylinder first
 * and then clips to its vertical span (a standard, cheap approximation).
 */
export function rayCapsule(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  cx: number,
  cz: number,
  y0: number,
  y1: number,
  r: number,
  maxT: number,
): number {
  const fx = ox - cx;
  const fz = oz - cz;
  const a = dx * dx + dz * dz;
  if (a < 1e-12) {
    // Ray is vertical: it can only clip the capsule from above/below.
    if (fx * fx + fz * fz > r * r) return -1;
    if (Math.abs(dy) < 1e-9) return -1;
    const t = dy > 0 ? (y0 - oy) / dy : (y1 - oy) / dy;
    return t >= 0 && t <= maxT ? t : -1;
  }
  const b = 2 * (fx * dx + fz * dz);
  const c = fx * fx + fz * fz - r * r;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return -1;
  const sq = Math.sqrt(disc);
  let t = (-b - sq) / (2 * a);
  if (t < 0) t = (-b + sq) / (2 * a);
  if (t < 0 || t > maxT) return -1;
  const y = oy + dy * t;
  if (y < y0 || y > y1) return -1;
  return t;
}