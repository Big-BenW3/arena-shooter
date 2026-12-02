/**
 * ARENA BLOCKOUT — the frozen gameplay spec as both render geometry and
 * collision AABBs. These numbers are the CONTRACT with the server's world
 * (they are not art direction): floor 40x40 at y=0, four 6-high/1-thick
 * perimeter walls at x=±20 / z=±20, crate AABBs A x[-6,-2] y[0,2] z[-6,-2] and
 * B x[2,6] y[0,2] z[2,6], central platform x[-3,3] y[0,0.5] z[-3,3], plus the
 * Phase-B stepped geometry: two stacked-AABB ramps and one two-room building
 * with a walkable roof and roof stairs.
 *
 * Shared by the match renderer (game/) and practice mode (practice/) so the
 * practice colliders can never drift from the live arena.
 *
 * PARITY: every number here is written out a SECOND time, independently, in
 * the server's server/src/game/arena.ts, and server/src/game/arena-parity.test.ts
 * asserts the two collider lists are the same set of boxes (order-independent).
 * `ARENA_COLLIDERS` is the pure list that test compares; `buildArena` renders
 * from the same list, so the meshes can never disagree with the colliders.
 */
import * as THREE from 'three';

/** Axis-aligned box. `min`/`max` are inclusive [x, y, z] corners. */
export interface AABB {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export const ARENA = {
  /** Floor edge length (units). The floor is centered on the origin. */
  SIZE: 40,
  /** Half the floor edge length — wall center distance. */
  HALF: 20,
  /** Perimeter wall height / thickness. */
  WALL_H: 6,
  WALL_T: 1,
  /** Eye height of the first-person camera. */
  EYE: 1.6,
  /** Player capsule radius / total height (remote meshes are capsules with
   *  feet at pos.y, i.e. their center sits at pos.y + PLAYER_H / 2). */
  PLAYER_R: 0.4,
  PLAYER_H: 1.8,

  CRATES: [
    { min: [-6, 0, -6], max: [-2, 2, -2] }, // crate A
    { min: [2, 0, 2], max: [6, 2, 6] }, // crate B
  ] as readonly AABB[],

  PLATFORM: { min: [-3, 0, -3], max: [3, 0.5, 3] },

  /** Spawn points (feet position) in roster order. */
  SPAWNS: [
    [0, 0, 15],
    [15, 0, 0],
    [0, 0, -15],
    [-15, 0, 0],
  ],
} as const;

/** Inward playable bounds (inside the wall thickness) — used to clamp the
 *  practice player (the server owns clamping in live matches). */
export const ARENA_BOUND = ARENA.HALF - ARENA.WALL_T / 2; // 19.5

/* ------------------------- geometry (server mirrors) ---------------------- */

function b(
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): AABB {
  return {
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ],
  };
}

/** Perimeter wall dimensions, mirroring server/src/game/arena.ts exactly:
 *  inner face at HALF - T/2 (19.5, the playable bound) and the box running out
 *  to HALF + T (21) on the transverse axis so the four corner boxes overlap and
 *  the ring is closed. */
const WALL_INNER = ARENA.HALF - ARENA.WALL_T / 2; // 19.5
const WALL_SPAN = ARENA.HALF + ARENA.WALL_T; // 21

/** Four perimeter walls, derived from the spec so they can never drift. */
const PERIMETER_WALLS: readonly AABB[] = [
  b(-WALL_SPAN, 0, -WALL_SPAN, -WALL_INNER, ARENA.WALL_H, WALL_SPAN),
  b(WALL_INNER, 0, -WALL_SPAN, WALL_SPAN, ARENA.WALL_H, WALL_SPAN),
  b(-WALL_SPAN, 0, -WALL_SPAN, WALL_SPAN, ARENA.WALL_H, -WALL_INNER),
  b(-WALL_SPAN, 0, WALL_INNER, WALL_SPAN, ARENA.WALL_H, WALL_SPAN),
];

/** Ramp 1 — floor to crate A's top: 8 stacked steps, 1.0 deep (z), 0.25 rise,
 *  x[-6,-4], ascending toward +z from z=-14 to z=-6 (flush with crate A's -z
 *  face). Approach from -x. */
const RAMP1_STEPS: readonly AABB[] = Array.from({ length: 8 }, (_, i) =>
  b(-6, 0, -14 + i * 1, -4, 0.25 * (i + 1), -14 + (i + 1)),
);

/** Ramp 2 — floor to the central platform: 4 stacked steps, 0.75 deep (z),
 *  0.125 rise, x[-3,3] centered on x=0, ascending toward +z from z=-6 to z=-3
 *  (flush with the platform's -z face). */
const RAMP2_STEPS: readonly AABB[] = Array.from({ length: 4 }, (_, i) =>
  b(-3, 0, -6 + 0.75 * i, 3, 0.125 * (i + 1), -6 + 0.75 * (i + 1)),
);

/** Building footprint (outer faces) + wall height/thickness + roof slab. */
const BUILD_X0 = -18;
const BUILD_X1 = -9;
const BUILD_Z0 = 4;
const BUILD_Z1 = 12;
const BUILD_WALL_H = 4;
const BUILD_WALL_T = 1;
const ROOF_MIN_Y = BUILD_WALL_H;
const ROOF_MAX_Y = 4.3;

/** West wall (x=-18) with the z[8,10] doorway. */
const WEST_WALL: readonly AABB[] = [
  b(BUILD_X0, 0, BUILD_Z0, BUILD_X0 + BUILD_WALL_T, BUILD_WALL_H, 8),
  b(BUILD_X0, 0, 10, BUILD_X0 + BUILD_WALL_T, BUILD_WALL_H, BUILD_Z1),
];
/** East wall (x=-10), solid. */
const EAST_WALL: readonly AABB[] = [
  b(BUILD_X1 - BUILD_WALL_T, 0, BUILD_Z0, BUILD_X1, BUILD_WALL_H, BUILD_Z1),
];
/** North wall (z=12), solid. */
const NORTH_WALL: readonly AABB[] = [
  b(BUILD_X0, 0, BUILD_Z1 - BUILD_WALL_T, BUILD_X1, BUILD_WALL_H, BUILD_Z1),
];
/** South wall (z=4) with the x[-13,-11] doorway. */
const SOUTH_WALL: readonly AABB[] = [
  b(BUILD_X0, 0, BUILD_Z0, -13, BUILD_WALL_H, BUILD_Z0 + BUILD_WALL_T),
  b(-11, 0, BUILD_Z0, BUILD_X1, BUILD_WALL_H, BUILD_Z0 + BUILD_WALL_T),
];
/** Interior divider (z[7,8]) with the x[-13,-11] doorway. */
const DIVIDER: readonly AABB[] = [
  b(-17, 0, 7, -13, BUILD_WALL_H, 8),
  b(-11, 0, 7, -10, BUILD_WALL_H, 8),
];

const BUILDING_WALLS: readonly AABB[] = [
  ...WEST_WALL,
  ...EAST_WALL,
  ...NORTH_WALL,
  ...SOUTH_WALL,
  ...DIVIDER,
];

/** Walkable roof slab over the whole footprint (top face at y=4.3). */
const ROOF: AABB = b(BUILD_X0, ROOF_MIN_Y, BUILD_Z0, BUILD_X1, ROOF_MAX_Y, BUILD_Z1);

/** Roof stairs: 20 stacked steps, 0.5 deep (z) x (4.3 / 20 = 0.215) rise,
 *  x[-18.5,-15.5], ascending toward +z from z=-6 up to the building's south
 *  face (z=4). Keeps clear of the south doorway gap (x[-13,-11]), of the
 *  (-15,0,0) spawn and of the x=-19.5 wall-hug line. */
const STAIR_COUNT = 20;
const STAIR_RISE = ROOF_MAX_Y / STAIR_COUNT;
const STAIR_DEPTH = 0.5;
const STAIR_STEPS: readonly AABB[] = Array.from({ length: STAIR_COUNT }, (_, i) =>
  b(-18.5, 0, 4 - STAIR_DEPTH * (i + 1), -15.5, ROOF_MAX_Y - STAIR_RISE * i, 4 - STAIR_DEPTH * i),
);

/** What each collider is, so the renderer can material it (the colliders
 *  themselves stay pure {min,max} numbers — the parity test compares those). */
export type ArenaPartKind = 'perimeter' | 'crate' | 'platform' | 'ramp' | 'building' | 'roof' | 'stair';

export interface ArenaPart {
  readonly kind: ArenaPartKind;
  readonly box: AABB;
}

/** Labeled geometry in the SAME order as the server's `ARENA_BOXES`. */
export const ARENA_PARTS: readonly ArenaPart[] = [
  ...PERIMETER_WALLS.map((box_) => ({ kind: 'perimeter' as const, box: box_ })),
  { kind: 'crate', box: ARENA.CRATES[0]! },
  { kind: 'crate', box: ARENA.CRATES[1]! },
  { kind: 'platform', box: ARENA.PLATFORM },
  ...RAMP1_STEPS.map((box_) => ({ kind: 'ramp' as const, box: box_ })),
  ...RAMP2_STEPS.map((box_) => ({ kind: 'ramp' as const, box: box_ })),
  ...BUILDING_WALLS.map((box_) => ({ kind: 'building' as const, box: box_ })),
  { kind: 'roof', box: ROOF },
  ...STAIR_STEPS.map((box_) => ({ kind: 'stair' as const, box: box_ })),
];

/** Solid AABBs of the arena — the pure collider list (parity contract). */
export const ARENA_COLLIDERS: readonly AABB[] = ARENA_PARTS.map((p) => p.box);

/* ------------------------------ Art direction ----------------------------- */

/** Warm toy palette (matches the existing sky/ground colours). */
const PALETTE = {
  sky: 0xffe9c7,
  ground: 0xff8f6b,
  floorAlt: 0xffb28a,
  wall: 0xffd9a8,
  crate: 0xffc63f,
  platform: 0x8fd9c0,
  ramp: 0xffab5e,
  building: 0xffc4a3,
  roof: 0xe08a6d,
  prop: 0xff5a52,
  propAlt: 0xffe9c7,
};

/** Collider kind -> material colour (ramps and stairs share one tone). */
const KIND_COLOR: Record<ArenaPartKind, number> = {
  perimeter: PALETTE.wall,
  crate: PALETTE.crate,
  platform: PALETTE.platform,
  ramp: PALETTE.ramp,
  building: PALETTE.building,
  roof: PALETTE.roof,
  stair: PALETTE.ramp,
};

function checkerTexture(a: string, b: string): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = a;
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = b;
  g.fillRect(0, 32, 32, 32);
  g.fillRect(32, 32, 32, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(ARENA.SIZE / 2, ARENA.SIZE / 2); // 2-unit checker squares
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function box(
  min: readonly [number, number, number],
  max: readonly [number, number, number],
  mat: THREE.Material,
): THREE.Mesh {
  const geo = new THREE.BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
  mesh.name = 'arena';
  return mesh;
}

/**
 * Build the blockout arena into a group. Plain flat-warm materials, no shadow
 * maps (perf): hemisphere + directional light already carries the read.
 */
export function buildArena(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'arena';

  // Floor: 40x40 checker rug at y=0.
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(ARENA.SIZE, ARENA.SIZE).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: checkerTexture('#ff8f6b', '#ffb28a'), roughness: 0.95 }),
  );
  floor.name = 'arena';
  group.add(floor);

  const matFor = (kind: ArenaPartKind): THREE.MeshStandardMaterial =>
    new THREE.MeshStandardMaterial({
      color: KIND_COLOR[kind],
      roughness: kind === 'platform' || kind === 'roof' ? 0.6 : 0.8,
    });

  // Every collider gets a mesh — what you see is exactly what you collide with.
  for (const part of ARENA_PARTS) group.add(box(part.box.min, part.box.max, matFor(part.kind)));

  // A few decorative toy props (static, cheap, no perf cost worth measuring).
  const propMat = new THREE.MeshStandardMaterial({ color: PALETTE.prop, roughness: 0.6 });
  const propAltMat = new THREE.MeshStandardMaterial({ color: PALETTE.propAlt, roughness: 0.6 });
  const props: Array<[THREE.BufferGeometry, THREE.Material, number, number, number]> = [
    [new THREE.ConeGeometry(0.8, 1.6, 12), propMat, -13, 0.8, 13],
    [new THREE.SphereGeometry(0.9, 16, 12), propAltMat, 13, 0.9, -13],
    [new THREE.IcosahedronGeometry(0.9, 0), propMat, 0, 1.4, -17],
  ];
  for (const [geo, mat, x, y, z] of props) {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.name = 'arena';
    group.add(m);
  }

  return group;
}