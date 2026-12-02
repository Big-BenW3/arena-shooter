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
 * The player is a vertical capsule approximated as an XZ circle of radius
 * PLAYER_RADIUS whose feet sit at `pos.y` and whose head is at
 * `pos.y + PLAYER_HEIGHT`. Collision is fully analytic (no physics engine):
 *   1. horizontal penetration against every AABB whose Y range overlaps the
 *      capsule is resolved by pushing the circle out along the closest normal
 *      (`resolveHorizontal`). Only the blocked component of the motion is
 *      cancelled — the component along the surface survives, so grazing a wall
 *      or a corner slides instead of stopping dead (`moveAndCollide` also clips
 *      the into-surface part of the velocity, so momentum never grinds into a
 *      wall);
 *   2. the feet are then snapped onto the highest supporting AABB top under the
 *      capsule (max(0, …)), which is what makes the platform raise the player.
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

/**
 * Solids the player collides with horizontally and can stand on: the four
 * perimeter walls, the two cover crates and the central platform. The floor is
 * implicit (y = 0) and is NOT in this list — it is only a raycast target, see
 * `ARENA_RAY_BOXES`.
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

/** True when the capsule's vertical span overlaps the box's Y range. A capsule
 *  resting exactly on a box top (feet == max.y) does NOT overlap. */
function overlapsY(bx: AABB, feetY: number): boolean {
  return feetY < bx.max.y - EPS && feetY + PLAYER_HEIGHT > bx.min.y + EPS;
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
      if (!overlapsY(bx, pos.y)) continue;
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