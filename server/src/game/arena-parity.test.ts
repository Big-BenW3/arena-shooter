/**
 * CLIENT/SERVER PARITY PROOF (bun:test, no sockets, no subprocess).
 *
 * The server's arena geometry and the client's render geometry are two INDEPENDENT
 * copies of the same numbers (the client cannot import the server's arena at
 * runtime — practice mode is the only exception and it imports it explicitly).
 * This test imports BOTH modules and asserts they describe the same world, so
 * "the client draws what the server simulates" is proven rather than assumed:
 *
 *   - the full collider lists are equal as SETS (canonical, order-independent
 *     compare of every min/max component);
 *   - the counts match, so nothing can be silently added to one side only;
 *   - the shared scalars (player radius/height, eye height) and the spawn
 *     points match too;
 *   - every box on both sides is a well-formed AABB (min ≤ max, finite numbers)
 *     — a malformed box is how a client ends up rendering a wall the server
 *     does not have (or the reverse).
 *
 * If this test fails, the two arenas have drifted: the client will draw geometry
 * the server does not collide with (players fall through buildings) or collide
 * with geometry nothing draws (invisible walls).
 */
import { describe, test, expect } from 'bun:test';
import {
  ARENA_BOXES,
  ARENA_RAY_BOXES,
  EYE_HEIGHT,
  PLAYER_HEIGHT,
  PLAYER_RADIUS,
  SPAWNS,
} from './arena';
import { ARENA, ARENA_COLLIDERS } from '../../../web/src/game/Arena';

/* ----------------------------- canonical form ----------------------------- */

/** A corner as the server writes it ({x,y,z}) or as the client writes it ([x,y,z]). */
type Corner = { x: number; y: number; z: number } | readonly [number, number, number];
type Box = { min: Corner; max: Corner };

/** Corner -> [x, y, z], whichever representation the module uses. */
function isTuple(c: Corner): c is readonly [number, number, number] {
  return Array.isArray(c);
}
function nums(c: Corner): number[] {
  return isTuple(c) ? [c[0]!, c[1]!, c[2]!] : [c.x, c.y, c.z];
}

/** Stable string key for one box, tolerant of last-bit float noise only. */
function key(bx: Box): string {
  const vals = [...nums(bx.min), ...nums(bx.max)];
  return vals.map((v) => v.toFixed(9)).join(',');
}

/** Sorted canonical keys — the order-independent fingerprint of a collider list. */
function fingerprint(boxes: readonly Box[]): string[] {
  return boxes.map(key).sort();
}

function isWellFormed(bx: Box): boolean {
  const vals = [...nums(bx.min), ...nums(bx.max)];
  if (!vals.every((v) => Number.isFinite(v))) return false;
  const [minX, minY, minZ, maxX, maxY, maxZ] = vals;
  return minX! <= maxX! && minY! <= maxY! && minZ! <= maxZ!;
}

/** Frozen Phase-A solids: 4 perimeter walls + 2 crates + the central platform. */
const FROZEN_COUNT = 7;

/* -------------------------------- parity ---------------------------------- */

describe('arena parity (server arena.ts vs web/src/game/Arena.ts)', () => {
  test('the collider lists are the same set of boxes', () => {
    const server = fingerprint(ARENA_BOXES as readonly Box[]);
    const web = fingerprint(ARENA_COLLIDERS as readonly Box[]);

    // Nothing added, nothing dropped, nothing moved.
    expect(web.length).toBe(server.length);
    expect(web).toEqual(server);
  });

  test('the count is the frozen layout plus every Phase-B addition', () => {
    // 7 frozen + 8 ramp-1 steps + 4 ramp-2 steps + 8 building walls + roof + 20 stairs.
    expect(ARENA_BOXES.length).toBe(FROZEN_COUNT + 8 + 4 + 8 + 1 + 20);
    expect(ARENA_COLLIDERS.length).toBe(ARENA_BOXES.length);
    // The ray list is every solid plus the implicit floor slab.
    expect(ARENA_RAY_BOXES.length).toBe(ARENA_BOXES.length + 1);
  });

  test('every server box has an exactly equal client box (order-independent)', () => {
    const webKeys = new Set(fingerprint(ARENA_COLLIDERS as readonly Box[]));
    for (const bx of ARENA_BOXES) {
      expect(webKeys.has(key(bx as Box))).toBe(true);
    }
    const serverKeys = new Set(fingerprint(ARENA_BOXES as readonly Box[]));
    for (const bx of ARENA_COLLIDERS) {
      expect(serverKeys.has(key(bx as Box))).toBe(true);
    }
  });

  test('every box on both sides is a well-formed AABB', () => {
    for (const bx of [...ARENA_BOXES, ...ARENA_COLLIDERS]) {
      expect(isWellFormed(bx as Box)).toBe(true);
    }
  });

  test('the shared scalars and the spawn points match', () => {
    expect(ARENA.PLAYER_R).toBe(PLAYER_RADIUS);
    expect(ARENA.PLAYER_H).toBe(PLAYER_HEIGHT);
    expect(ARENA.EYE).toBe(EYE_HEIGHT);
    expect(ARENA.SIZE).toBe(40);
    expect(ARENA.HALF).toBe(20);
    expect(ARENA.WALL_H).toBe(6);
    expect(ARENA.WALL_T).toBe(1);

    expect(ARENA.SPAWNS.length as number).toBe(SPAWNS.length as number);
    ARENA.SPAWNS.forEach((s, i) => {
      const server = SPAWNS[i]!;
      expect(s.map(Number)).toEqual([server.pos.x, server.pos.y, server.pos.z]);
    });
  });
});