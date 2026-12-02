/**
 * Unit proof for the frozen Phase-A geometry + hitscan math (no sockets, no
 * subprocess). These are the invariants the live e2e suite leans on: the arena
 * contains the player, the platform actually raises them, walls never become
 * "floor", and the headshot threshold is 1.4.
 */
import { describe, test, expect } from 'bun:test';
import type { WeaponId } from '@arena/shared';
import {
  ARENA_BOXES,
  ARENA_HALF,
  ARENA_RAY_BOXES,
  EYE_HEIGHT,
  PLAYER_HEIGHT,
  PLAYER_RADIUS,
  SPAWNS,
  groundHeightAt,
  rayAABB,
  rayCapsule,
  resolveHorizontal,
  spawnAt,
} from '../game/arena';
import { fullAmmo, nextWeapon, WEAPONS, WEAPON_ORDER } from '../game/weapons';
import { dirFromYawPitch } from '../game/combat';

const feet = (x: number, y: number, z: number) => ({ x, y, z });
const FLOOR_BOX = { min: { x: -20, y: -4, z: -20 }, max: { x: 20, y: 0, z: 20 } };

describe('arena geometry', () => {
  test('the frozen layout is exactly as specified', () => {
    expect(ARENA_HALF).toBe(20);
    expect(PLAYER_RADIUS).toBe(0.4);
    expect(PLAYER_HEIGHT).toBe(1.8);
    expect(EYE_HEIGHT).toBe(1.6);
    // 4 walls + 2 crates + platform, then the Phase-B additions (8 ramp-1
    // steps + 4 ramp-2 steps + 8 building walls + roof + 20 roof stairs).
    expect(ARENA_BOXES.length).toBe(48);
    const platform = ARENA_BOXES[6]!;
    expect(platform.min).toEqual({ x: -3, y: 0, z: -3 });
    expect(platform.max).toEqual({ x: 3, y: 0.5, z: 3 });
    const crateA = ARENA_BOXES[4]!;
    expect(crateA.min).toEqual({ x: -6, y: 0, z: -6 });
    expect(crateA.max).toEqual({ x: -2, y: 2, z: -2 });
    // The floor slab is a raycast target only (every solid + the floor).
    expect(ARENA_RAY_BOXES.length).toBe(49);
  });

  test('spawns are the four corners facing the centre, round-robin', () => {
    expect(SPAWNS.map((s) => [s.pos.x, s.pos.z, s.pos.y])).toEqual([
      [0, 15, 0],
      [15, 0, 0],
      [0, -15, 0],
      [-15, 0, 0],
    ]);
    // yaw 0 faces -z; spawn 1 faces -x; spawn 2 faces +z; spawn 3 faces +x.
    const dirs = SPAWNS.map((s) => dirFromYawPitch(s.yaw, 0));
    expect(Math.round(dirs[0]!.z)).toBe(-1);
    expect(Math.round(dirs[1]!.x)).toBe(-1);
    expect(Math.round(dirs[2]!.z)).toBe(1);
    expect(Math.round(dirs[3]!.x)).toBe(1);
    expect(spawnAt(4)).toBe(SPAWNS[0]!);
    expect(spawnAt(-1)).toBe(SPAWNS[3]!);
  });

  test('the platform raises the player and the floor does not', () => {
    expect(groundHeightAt(feet(0, 0, 0))).toBe(0.5); // platform centre
    expect(groundHeightAt(feet(3.2, 0, 0))).toBe(0.5); // overhanging its +x edge
    expect(groundHeightAt(feet(3.4, 0, 0))).toBe(0); // past the overhang
    expect(groundHeightAt(feet(10, 0, 10))).toBe(0); // open floor
    expect(groundHeightAt(feet(0, 0, 15))).toBe(0); // spawn point
  });

  test('a capsule flush against a wall is NOT lifted onto the wall top', () => {
    // 19.1 is the closest the capsule centre may get to the x=+20 wall.
    expect(groundHeightAt(feet(19.1, 0, 0))).toBe(0);
    expect(groundHeightAt(feet(-19.1, 0, 0))).toBe(0);
    expect(groundHeightAt(feet(0, 0, 19.1))).toBe(0);
    expect(groundHeightAt(feet(0, 0, -19.1))).toBe(0);
  });

  test('stepping into a wall or a crate is pushed back out', () => {
    // 19.0 -> 19.6 crosses the wall's inner face: back to 19.1.
    const wall = feet(19.0, 0, 0);
    wall.x += 0.6;
    expect(resolveHorizontal(wall)).toBe(true);
    expect(wall.x).toBeCloseTo(19.1, 5);

    // Crate A spans x[-6,-2] z[-6,-2]; approaching along -z stops at z=-1.6.
    const crate = feet(-4, 0, -1.5);
    crate.z -= 0.6;
    expect(resolveHorizontal(crate)).toBe(true);
    expect(crate.z).toBeCloseTo(-1.6, 5);
    expect(crate.x).toBeCloseTo(-4, 5);
  });

  test('standing on the platform is not pushed out of it', () => {
    const onTop = feet(0, 0.5, 0);
    // The capsule's Y span no longer overlaps the platform, so nothing moves.
    expect(resolveHorizontal(onTop)).toBe(false);
    expect(onTop.x).toBe(0);
    expect(onTop.z).toBe(0);
  });
});

describe('hitscan', () => {
  const straight = dirFromYawPitch(0, 0); // (0, 0, -1) — spawn 1's facing

  test('a capsule straight down the axis is entered at its near surface', () => {
    const t = rayCapsule(
      0, EYE_HEIGHT, 15,
      straight.x, straight.y, straight.z,
      0, -15, 0, PLAYER_HEIGHT, PLAYER_RADIUS, 100,
    );
    // 30 units away, minus the 0.4 capsule radius.
    expect(t).toBeCloseTo(29.6, 5);
  });

  test('eye-height hits are headshots, lower hits are not', () => {
    const head = rayCapsule(
      0, EYE_HEIGHT, 15,
      straight.x, straight.y, straight.z,
      0, -15, 0, PLAYER_HEIGHT, PLAYER_RADIUS, 100,
    )!;
    const headY = EYE_HEIGHT + straight.y * head;
    expect(headY).toBeCloseTo(1.6, 5);
    expect(headY > 1.4).toBe(true); // pepper: 12 * 1.5 = 18

    const body = rayCapsule(
      0, 1.0, 15,
      straight.x, straight.y, straight.z,
      0, -15, 0, PLAYER_HEIGHT, PLAYER_RADIUS, 100,
    )!;
    const bodyY = 1.0 + straight.y * body;
    expect(bodyY).toBeCloseTo(1.0, 5);
    expect(bodyY > 1.4).toBe(false); // flat 12
  });

  test('capsules off the axis and beyond range are missed', () => {
    // 2 units to the side: outside the 0.4 radius.
    const off = rayCapsule(
      0, EYE_HEIGHT, 15,
      straight.x, straight.y, straight.z,
      2, -15, 0, PLAYER_HEIGHT, PLAYER_RADIUS, 100,
    );
    expect(off).toBe(-1);
    // In range but out of the weapon's range budget.
    const far = rayCapsule(
      0, EYE_HEIGHT, 15,
      straight.x, straight.y, straight.z,
      0, -15, 0, PLAYER_HEIGHT, PLAYER_RADIUS, 5,
    );
    expect(far).toBe(-1);
  });

  test('the floor slab stops bullets', () => {
    const down = { x: 0, y: -1, z: 0 };
    expect(
      rayAABB(0, EYE_HEIGHT, 15, down.x, down.y, down.z, FLOOR_BOX, 100),
    ).toBeCloseTo(EYE_HEIGHT, 5);
    expect(ARENA_RAY_BOXES).toContainEqual(FLOOR_BOX);
  });
});

describe('weapon table (frozen defaults)', () => {
  test('every weapon matches the brief', () => {
    expect(WEAPONS.pepper).toMatchObject({ mag: 30, interval: 0.1, dmg: 12, range: 100 });
    expect(WEAPONS.thumper).toMatchObject({ mag: 8, interval: 0.9, dmg: 45, range: 60 });
    expect(WEAPONS.longshot).toMatchObject({ mag: 12, interval: 0.7, dmg: 30, range: 200 });
    expect(WEAPONS.hailstorm).toMatchObject({ mag: 40, interval: 0.06, dmg: 7, range: 45 });
    expect(WEAPONS.boomer).toMatchObject({ mag: 5, interval: 1.2, dmg: 60, range: 40 });
  });

  test('switchWeapon cycles the documented order', () => {
    let w: WeaponId = 'pepper';
    const seen: WeaponId[] = [w];
    for (let i = 0; i < WEAPON_ORDER.length; i++) {
      w = nextWeapon(w);
      seen.push(w);
    }
    expect(seen).toEqual(['pepper', 'thumper', 'longshot', 'hailstorm', 'boomer', 'pepper']);
  });

  test('every magazine starts full', () => {
    const ammo = fullAmmo();
    for (const id of WEAPON_ORDER) expect(ammo[id]).toBe(WEAPONS[id].mag);
  });
});