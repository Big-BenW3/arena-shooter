/**
 * ARENA BLOCKOUT — the frozen gameplay spec as both render geometry and
 * collision AABBs. These numbers are the CONTRACT with the server's world
 * (they are not art direction): floor 40x40 at y=0, four 6-high/1-thick
 * perimeter walls at x=±20 / z=±20, crate AABBs A x[-6,-2] y[0,2] z[-6,-2] and
 * B x[2,6] y[0,2] z[2,6], central platform x[-3,3] y[0,0.5] z[-3,3].
 *
 * Shared by the match renderer (game/) and practice mode (practice/) so the
 * practice colliders can never drift from the live arena.
 */
import * as THREE from 'three';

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
    { min: [2, 0, 2], max: [6, 2, 6] },     // crate B
  ],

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

/** Solid AABBs of the arena: walls first (biggest), then crates + platform. */
export const ARENA_COLLIDERS: readonly AABB[] = [
  // Four perimeter walls, derived from the spec so they can never drift.
  { min: [-ARENA.HALF - ARENA.WALL_T / 2, 0, -ARENA.HALF - ARENA.WALL_T / 2], max: [-ARENA.HALF + ARENA.WALL_T / 2, ARENA.WALL_H, ARENA.HALF + ARENA.WALL_T / 2] },
  { min: [ARENA.HALF - ARENA.WALL_T / 2, 0, -ARENA.HALF - ARENA.WALL_T / 2], max: [ARENA.HALF + ARENA.WALL_T / 2, ARENA.WALL_H, ARENA.HALF + ARENA.WALL_T / 2] },
  { min: [-ARENA.HALF - ARENA.WALL_T / 2, 0, -ARENA.HALF - ARENA.WALL_T / 2], max: [ARENA.HALF + ARENA.WALL_T / 2, ARENA.WALL_H, -ARENA.HALF + ARENA.WALL_T / 2] },
  { min: [-ARENA.HALF - ARENA.WALL_T / 2, 0, ARENA.HALF - ARENA.WALL_T / 2], max: [ARENA.HALF + ARENA.WALL_T / 2, ARENA.WALL_H, ARENA.HALF + ARENA.WALL_T / 2] },
  ARENA.CRATES[0],
  ARENA.CRATES[1],
  ARENA.PLATFORM,
];

/* ------------------------------ Art direction ----------------------------- */

/** Warm toy palette (matches the existing sky/ground colours). */
const PALETTE = {
  sky: 0xffe9c7,
  ground: 0xff8f6b,
  floorAlt: 0xffb28a,
  wall: 0xffd9a8,
  crate: 0xffc63f,
  platform: 0x8fd9c0,
  prop: 0xff5a52,
  propAlt: 0xffe9c7,
};

function checkerTexture(a: string, b: string): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = a;
  g.fillRect(0, 0, 64, 64);
  g.fillStyle = b;
  g.fillRect(0, 0, 32, 32);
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

  const matFor = (c: AABB): THREE.MeshStandardMaterial =>
    c === ARENA.PLATFORM
      ? new THREE.MeshStandardMaterial({ color: PALETTE.platform, roughness: 0.6 })
      : Math.abs(c.max[0]) >= ARENA.HALF || Math.abs(c.max[2]) >= ARENA.HALF
        ? new THREE.MeshStandardMaterial({ color: PALETTE.wall, roughness: 0.8 })
        : new THREE.MeshStandardMaterial({ color: PALETTE.crate, roughness: 0.7 });

  for (const c of ARENA_COLLIDERS) group.add(box(c.min, c.max, matFor(c)));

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