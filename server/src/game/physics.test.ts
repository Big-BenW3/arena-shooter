/**
 * PHYSICS PROOF for the authoritative simulation (bun:test, no sockets, no
 * subprocess). Each test drives `Simulation.step` at the frozen fixed dt and
 * asserts the invariants the live e2e suite relies on:
 *
 *   - a diagonal move into a wall slides along it (no whole-move rejection);
 *   - a corner slides along one wall and stops contained at the other;
 *   - nothing tunnels a 1-thick wall, even with a sub-step-sized burst;
 *   - the player stands exactly on the platform (0.5) and crates (2.0), falls
 *     off edges, and lands snapped to the support height (no sink, no jitter);
 *   - jumps reach the frozen apex height, and a second press never double-jumps;
 *   - two bodies push apart by overlap/2 without trapping each other in walls;
 *   - the shooter can never hit themselves, walls stop shots, the crate gap does not;
 *   - dead players cannot move, fire, or be hit;
 *   - identical inputs give bit-identical results.
 *
 * Also carries the Phase-C headroom benchmark (16 players x 2000 ticks).
 */
import { describe, test, expect } from 'bun:test';
import type { MoveAxes, OneShotAction } from '@arena/shared';
import { Room } from '../rooms/Room';
import { Player } from '../rooms/Player';
import { dirFromYawPitch, raycast } from './combat';
import { fullAmmo, WEAPONS, WEAPON_ORDER } from './weapons';
import {
  EYE_HEIGHT,
  moveAndCollide,
  PLAYER_RADIUS,
  SUBSTEP_LIMIT,
} from './arena';

/* ------------------------------- harness -------------------------------- */

const DT = 1 / 30; // the frozen fixed timestep
const PLATFORM_TOP = 0.5;
const CRATE_TOP = 2;
const WALL_FACE = 19.5;
const FLUSH = WALL_FACE - PLAYER_RADIUS; // 19.1 — closest legal centre to +x
const WALK = 6;
const SPRINT = WALK * 1.6; // 9.6
const JUMP_V = 6.5;
const GRAVITY = 20;

function makeRoom(maxPlayers = 8): Room {
  const room = new Room('PHYS', maxPlayers);
  room.phase = 'live';
  return room;
}

function add(room: Room, id: string): Player {
  const p = new Player(id, id, 'pip');
  room.addPlayer(p);
  return p;
}

function put(p: Player, x: number, y: number, z: number): void {
  p.auth.pos.x = x;
  p.auth.pos.y = y;
  p.auth.pos.z = z;
  p.velY = 0;
  p.onGround = true;
}

function step(room: Room, n = 1): void {
  for (let i = 0; i < n; i++) room.sim.step(DT);
}

/** Set the input the simulation will consume on the next tick. */
function hold(
  p: Player,
  patch: {
    move?: MoveAxes;
    sprint?: boolean;
    fire?: boolean;
    edges?: OneShotAction[];
  } = {},
): void {
  if (patch.move) {
    p.input.move.x = patch.move.x;
    p.input.move.y = patch.move.y;
  }
  if (patch.sprint !== undefined) p.input.held.sprint = patch.sprint;
  if (patch.fire !== undefined) p.input.held.fire = patch.fire;
  if (patch.edges) p.input.edges = patch.edges;
}

/** Yaw that makes "forward" point along +x (used to run at a wall/crate). */
const FACE_PLUS_X = -Math.PI / 2;

/* ------------------------------ wall sliding ----------------------------- */

describe('wall sliding (no whole-move rejection)', () => {
  test('a 45° move into a wall slides along it at full speed, flush, never inside', () => {
    const room = makeRoom();
    const p = add(room, 'slider');
    put(p, 10, 0, 10);
    p.auth.yaw = 0; // forward = -z, right = +x
    hold(p, { move: { x: 1, y: 1 } }); // wish = (+6, -6): into +x wall, along -z

    step(room, 80); // ~2.7 s: reach the wall and settle into the slide

    const before = { ...p.auth.pos };
    hold(p, { move: { x: 1, y: 1 } });
    step(room, 20);
    const alongPerTick = (before.z - p.auth.pos.z) / 20;

    // Flush against the wall — but the -z component was never cancelled.
    expect(p.auth.pos.x).toBeCloseTo(FLUSH, 6);
    expect(p.auth.pos.x).toBeLessThanOrEqual(WALL_FACE);
    expect(p.auth.pos.z).toBeLessThan(before.z - 3); // travelled a long way
    // The along-wall component survived and re-accelerated to walk speed.
    expect(alongPerTick).toBeGreaterThan((WALK * Math.SQRT1_2) / 30 * 0.9);
    expect(alongPerTick).toBeLessThanOrEqual(WALK / 30 + 1e-9);
  });

  test('sprinting parallel to a wall keeps the full sprint speed (grazing)', () => {
    const room = makeRoom();
    const p = add(room, 'grazer');
    put(p, 16, 0, 16);
    p.auth.yaw = 0; // forward = -z: parallel to the +x wall, drifting into it
    hold(p, { move: { x: 0.3, y: 1 }, sprint: true }); // mostly -z, slight +x

    step(room, 40); // contact the wall well before the far walls
    const before = { ...p.auth.pos };
    hold(p, { move: { x: 0.3, y: 1 }, sprint: true });
    step(room, 30);
    const speed = (before.z - p.auth.pos.z) / 30 * 30;

    expect(p.auth.pos.x).toBeCloseTo(FLUSH, 6);
    expect(speed).toBeGreaterThan(SPRINT * 0.95); // no scrubbing on contact
    expect(speed).toBeLessThanOrEqual(SPRINT + 1e-9);
  });

  test('an inside corner slides along one wall then stops contained', () => {
    const room = makeRoom();
    const p = add(room, 'corner');
    put(p, 10, 0, 0);
    p.auth.yaw = 0; // wish = (+6, -3): into the +x wall, drifting toward -z
    hold(p, { move: { x: 1, y: 0.5 } });

    let maxX = -Infinity;
    let minZ = Infinity;
    for (let i = 0; i < 260; i++) {
      hold(p, { move: { x: 1, y: 0.5 } });
      step(room, 1);
      maxX = Math.max(maxX, p.auth.pos.x);
      minZ = Math.min(minZ, p.auth.pos.z);
    }

    // Never escaped the arena…
    expect(maxX).toBeLessThanOrEqual(WALL_FACE + 1e-9);
    expect(minZ).toBeGreaterThanOrEqual(-WALL_FACE - 1e-9);
    // …came to rest wedged in the +x/-z corner…
    expect(p.auth.pos.x).toBeCloseTo(FLUSH, 3);
    expect(p.auth.pos.z).toBeCloseTo(-FLUSH, 3);
    // …and SLID a long way along the +x wall instead of stopping on contact:
    // the wall is reached ~1.5 s in, the corner ~4 s later.
    expect(p.auth.pos.z).toBeLessThan(-12);
  });
});

/* ------------------------------- tunneling ------------------------------- */

describe('tunneling', () => {
  test('200 sprint ticks into the +x wall never cross the inner face', () => {
    const room = makeRoom();
    const p = add(room, 'sprinter');
    put(p, 10, 0, 0);
    p.auth.yaw = FACE_PLUS_X;

    let maxX = -Infinity;
    for (let i = 0; i < 200; i++) {
      hold(p, { move: { x: 0, y: 1 }, sprint: true });
      step(room, 1);
      maxX = Math.max(maxX, p.auth.pos.x);
    }
    expect(maxX).toBeLessThanOrEqual(FLUSH + 1e-6);
    expect(p.auth.pos.x).toBeCloseTo(FLUSH, 6);
  });

  test('200 sprint ticks into crate A stop on its -x face', () => {
    const room = makeRoom();
    const p = add(room, 'crateRunner');
    put(p, -8, 0, -4); // z inside crate A's span [-6,-2]
    p.auth.yaw = FACE_PLUS_X;

    let maxX = -Infinity;
    for (let i = 0; i < 200; i++) {
      hold(p, { move: { x: 0, y: 1 }, sprint: true });
      step(room, 1);
      maxX = Math.max(maxX, p.auth.pos.x);
    }
    expect(maxX).toBeLessThanOrEqual(-6 + PLAYER_RADIUS + 1e-6); // -6.4
    expect(p.auth.pos.x).toBeCloseTo(-6.4, 6);
  });

  test('a displacement beyond SUBSTEP_LIMIT is split so nothing tunnels', () => {
    expect(SUBSTEP_LIMIT).toBeGreaterThan(SPRINT * DT); // normal play never splits
    // 120 u/s = 4.0 u in one tick: a single pass would land the centre deep
    // inside the wall box (19.5..20.5). The split must eject it to the face.
    const pos = { x: 19.4, y: 0, z: 0 };
    const vel = { x: 120, z: 0 };
    expect(moveAndCollide(pos, vel, DT)).toBe(true);
    expect(pos.x).toBeCloseTo(FLUSH, 6);
    expect(vel.x).toBe(0); // into-wall velocity cancelled, not accumulated

    // Starting flush the wall's inner side is simply impassable at any speed.
    const pos2 = { x: 19, y: 0, z: 0 };
    const vel2 = { x: 60, z: 0 };
    moveAndCollide(pos2, vel2, DT);
    expect(pos2.x).toBeLessThanOrEqual(FLUSH + 1e-6);
  });

  test('a huge diagonal burst stays inside the corner walls', () => {
    const pos = { x: 18.5, y: 0, z: 18.5 };
    const vel = { x: 90, z: 90 };
    for (let i = 0; i < 5; i++) moveAndCollide(pos, vel, DT);
    expect(pos.x).toBeLessThanOrEqual(WALL_FACE + 1e-9);
    expect(pos.z).toBeLessThanOrEqual(WALL_FACE + 1e-9);
  });
});

/* --------------------------- standing / falling -------------------------- */

describe('platform, crates, edges', () => {
  test('standing on the platform keeps y exactly 0.5 with no jitter', () => {
    const room = makeRoom();
    const p = add(room, 'platform');
    put(p, 0, PLATFORM_TOP, 0);

    for (let i = 0; i < 30; i++) {
      step(room, 1);
      expect(p.auth.pos.y).toBe(PLATFORM_TOP); // never sinks, never floats
      expect(p.onGround).toBe(true);
    }
  });

  test('standing on crate A keeps y exactly 2.0 with no jitter', () => {
    const room = makeRoom();
    const p = add(room, 'crateTop');
    put(p, -4, CRATE_TOP, -4);

    for (let i = 0; i < 30; i++) {
      step(room, 1);
      expect(p.auth.pos.y).toBe(CRATE_TOP);
      expect(p.onGround).toBe(true);
    }
  });

  test('falling onto the platform lands snapped at 0.5, not the floor', () => {
    const room = makeRoom();
    const p = add(room, 'lander');
    put(p, 0, 3, 0);

    for (let i = 0; i < 60; i++) {
      step(room, 1);
      expect(p.auth.pos.y).toBeGreaterThanOrEqual(PLATFORM_TOP - 1e-9); // no sinking
    }
    expect(p.auth.pos.y).toBe(PLATFORM_TOP);
    expect(p.onGround).toBe(true);
  });

  test('walking off the platform edge falls and lands on the floor (y=0)', () => {
    const room = makeRoom();
    const p = add(room, 'walker');
    put(p, 0, PLATFORM_TOP, 0);
    p.auth.yaw = FACE_PLUS_X; // forward = +x, straight off the +x edge

    let fell = false;
    let minY = Infinity;
    for (let i = 0; i < 60; i++) {
      hold(p, { move: { x: 0, y: 1 } });
      step(room, 1);
      if (p.auth.pos.y < PLATFORM_TOP - 1e-9) fell = true;
      minY = Math.min(minY, p.auth.pos.y);
    }

    expect(fell).toBe(true); // it did not stay glued to the platform
    expect(minY).toBeGreaterThanOrEqual(-1e-9); // never below the floor
    expect(p.auth.pos.y).toBe(0); // landed on the floor
    expect(p.onGround).toBe(true);
    expect(p.auth.pos.x).toBeGreaterThan(3.5); // and off the platform
  });

  test('a player under the platform is pushed out, never swallowed', () => {
    const room = makeRoom();
    const p = add(room, 'swallowed');
    put(p, 0, 0, 0); // centre inside the platform's XZ footprint
    step(room, 1);
    const dist = Math.max(Math.abs(p.auth.pos.x), Math.abs(p.auth.pos.z));
    expect(dist).toBeGreaterThanOrEqual(3 + 1e-6); // ejected sideways, not stuck
    expect(p.auth.pos.y).toBeGreaterThanOrEqual(0);
  });
});

/* -------------------------------- jumping -------------------------------- */

describe('jumping', () => {
  test('a jump reaches the frozen apex (v 6.5 / g 20 => ~1.06)', () => {
    const room = makeRoom();
    const p = add(room, 'jumper');
    put(p, 0, 0, 15);

    hold(p, { edges: ['jump'] });
    step(room, 1);
    expect(p.onGround).toBe(false);
    expect(p.velY).toBeGreaterThan(6);

    let peak = 0;
    for (let i = 0; i < 40; i++) {
      step(room, 1);
      peak = Math.max(peak, p.auth.pos.y);
    }
    // Gravity is applied on the jump tick too, so the naive 0.85 apex is a bug.
    const analytic = (JUMP_V * JUMP_V) / (2 * GRAVITY); // 1.056
    expect(peak).toBeGreaterThan(analytic * 0.95);
    expect(peak).toBeLessThan(analytic * 1.2); // + one tick of discretisation
    expect(p.auth.pos.y).toBe(0); // landed again
    expect(p.onGround).toBe(true);
  });

  test('a second press mid-air never double-jumps', () => {
    const room = makeRoom();
    const p = add(room, 'double');
    put(p, 0, 0, 15);

    hold(p, { edges: ['jump'] });
    step(room, 1);
    for (let i = 0; i < 10; i++) step(room, 1); // past the apex, still airborne
    const beforeSecond = p.auth.pos.y;
    expect(p.onGround).toBe(false);

    hold(p, { edges: ['jump'] }); // pressed again, clearly mid-air
    step(room, 1);
    expect(p.velY).toBeLessThan(0); // still falling: no new impulse

    let peakAfter = -Infinity;
    for (let i = 0; i < 40; i++) {
      step(room, 1);
      peakAfter = Math.max(peakAfter, p.auth.pos.y);
    }
    expect(peakAfter).toBeLessThanOrEqual(beforeSecond + 1e-9);
    expect(p.auth.pos.y).toBe(0);
    expect(p.onGround).toBe(true);
  });

  test('a press just before landing is buffered and fires on touchdown', () => {
    const room = makeRoom();
    const p = add(room, 'buffered');
    put(p, 0, 0, 15);

    hold(p, { edges: ['jump'] });
    step(room, 1);
    for (let i = 0; i < 18; i++) {
      hold(p, { edges: ['jump'] }); // spam the button the whole flight
      step(room, 1);
    }
    // ~19 ticks in: landed (or about to). A press this recent is still buffered.
    for (let i = 0; i < 8; i++) {
      hold(p, { edges: ['jump'] });
      step(room, 1);
    }
    expect(p.velY).toBeGreaterThan(0); // jumped again on touchdown
    expect(p.auth.pos.y).toBeGreaterThan(0.5); // and is climbing again
  });

  test('airborne movement accelerates slower than on the ground', () => {
    const room = makeRoom();
    const ground = add(room, 'groundAccel');
    put(ground, 0, 0, 12);
    const air = add(room, 'airAccel');
    put(air, 0, 4, 12); // spawned high: airborne for the whole measurement

    hold(ground, { move: { x: 0, y: 1 } });
    hold(air, { move: { x: 0, y: 1 } });
    const g0 = ground.auth.pos.z;
    const a0 = air.auth.pos.z;
    step(room, 1);
    const groundGain = Math.abs(ground.auth.pos.z - g0);
    const airGain = Math.abs(air.auth.pos.z - a0);

    expect(air.onGround).toBe(false);
    // Air control is 40% of the ground acceleration: strictly slower cover.
    expect(airGain).toBeLessThan(groundGain);
  });
});

/* ---------------------------- player vs player --------------------------- */

describe('player vs player bodies', () => {
  test('overlapping bodies push apart by overlap/2 and then rest', () => {
    const room = makeRoom();
    const a = add(room, 'a');
    const b = add(room, 'b');
    put(a, 0, 0, 4);
    put(b, 0, 0, 3.6); // centres 0.4 apart, bodies 0.8 wide

    step(room, 1);
    const gap = Math.abs(b.auth.pos.z - a.auth.pos.z);
    expect(gap).toBeCloseTo(PLAYER_RADIUS * 2, 6);
    expect(a.auth.pos.z).toBeCloseTo(4.2, 6);
    expect(b.auth.pos.z).toBeCloseTo(3.4, 6);

    // No jitter at rest: another 30 ticks change nothing.
    step(room, 30);
    expect(a.auth.pos.z).toBeCloseTo(4.2, 9);
    expect(b.auth.pos.z).toBeCloseTo(3.4, 9);
  });

  test('bodies pushed against a wall cannot trap each other inside it', () => {
    const room = makeRoom();
    const a = add(room, 'pusher');
    const b = add(room, 'pushed');
    put(a, 18.8, 0, 5);
    put(b, 19.3, 0, 5); // overlapping the wall already

    // Phase 1: shove b into the wall for a while. b must never end a tick
    // inside the geometry — the push-apart is re-clamped against the world.
    for (let i = 0; i < 30; i++) {
      hold(a, { move: { x: 1, y: 0 } }); // keep shoving +x into the wall
      hold(b, { move: { x: 0, y: 0 } });
      step(room, 1);
      expect(b.auth.pos.x).toBeLessThanOrEqual(FLUSH + 1e-6);
      expect(a.auth.pos.x).toBeLessThan(FLUSH);
    }
    expect(b.auth.pos.x).toBeCloseTo(FLUSH, 6);

    // Phase 2: let go — the pair settles exactly a body width apart and STAYS
    // there (no jitter, no slow creep into the wall).
    const idle = () => {
      hold(a, { move: { x: 0, y: 0 } });
      hold(b, { move: { x: 0, y: 0 } });
    };
    for (let i = 0; i < 30; i++) {
      idle();
      step(room, 1);
    }
    expect(b.auth.pos.x - a.auth.pos.x).toBeCloseTo(PLAYER_RADIUS * 2, 5);
    const settleA = a.auth.pos.x;
    const settleB = b.auth.pos.x;
    for (let i = 0; i < 30; i++) {
      idle();
      step(room, 1);
    }
    expect(a.auth.pos.x).toBeCloseTo(settleA, 9);
    expect(b.auth.pos.x).toBeCloseTo(settleB, 9);
    expect(a.auth.pos.x).toBeLessThan(FLUSH);
  });

  test('perfectly stacked centres separate deterministically', () => {
    const room = makeRoom();
    const a = add(room, 'stack1');
    const b = add(room, 'stack2');
    put(a, 0, 0, 8); // open floor
    put(b, 0, 0, 8);

    step(room, 1);
    expect(b.auth.pos.x - a.auth.pos.x).toBeCloseTo(PLAYER_RADIUS * 2, 9);
    expect(a.auth.pos.z).toBe(8);
    expect(b.auth.pos.z).toBe(8);
  });

  test('a dead body is not solid: living players pass through it', () => {
    const room = makeRoom();
    const corpse = add(room, 'corpse');
    const walker = add(room, 'walker');
    put(corpse, 0, 0, 5);
    corpse.alive = false;
    corpse.auth.health = 0;
    corpse.respawnAt = Date.now() + 60_000;
    put(walker, 0, 0, 8);
    walker.auth.yaw = 0; // forward = -z, straight at the corpse

    for (let i = 0; i < 60; i++) {
      hold(walker, { move: { x: 0, y: 1 } });
      step(room, 1);
    }
    expect(walker.auth.pos.z).toBeLessThan(corpse.auth.pos.z);
    expect(corpse.auth.pos.z).toBe(5); // untouched
  });
});

/* -------------------------------- hitscan -------------------------------- */

describe('hitscan', () => {
  test('the shooter can never hit their own capsule', () => {
    const room = makeRoom();
    const p = add(room, 'loner');
    put(p, 0, 0, 15);
    p.auth.yaw = 0;
    p.auth.pitch = -0.06; // a hair below level: the ray grazes the own capsule

    const eye = { x: p.auth.pos.x, y: p.auth.pos.y + EYE_HEIGHT, z: p.auth.pos.z };
    const dir = dirFromYawPitch(p.auth.yaw, p.auth.pitch);

    // Control: the ray really does cross the capsule when nobody is excluded.
    const selfHit = raycast(eye, dir, 5, 'nobody', room);
    expect(selfHit?.playerId).toBe(p.id);
    expect(selfHit!.t).toBeCloseTo(PLAYER_RADIUS, 2); // exits through the skin

    // The real shot (self excluded) hits nothing at all in that range.
    expect(raycast(eye, dir, 5, p.id, room)).toBeNull();

    // And the trigger really was pulled: ammo drained, no self-damage.
    hold(p, { fire: true });
    step(room, 1);
    expect(p.auth.ammo).toBe(WEAPONS.pepper.mag - 1);
    expect(p.auth.health).toBe(100);
  });

  test('nearest hit wins: a player between the shooter and the wall', () => {
    const room = makeRoom();
    const shooter = add(room, 'shooter');
    const victim = add(room, 'victim');
    put(shooter, 10, 0, 10);
    shooter.auth.yaw = FACE_PLUS_X; // facing +x
    put(victim, 15, 0, 10);

    const eye = { x: 10, y: EYE_HEIGHT, z: 10 };
    const dir = dirFromYawPitch(shooter.auth.yaw, 0);
    const hit = raycast(eye, dir, 100, shooter.id, room)!;
    expect(hit.playerId).toBe(victim.id);
    expect(hit.t).toBeCloseTo(15 - PLAYER_RADIUS - 10, 6); // 4.6, not the wall's 9.5
  });

  test('a wall stops a shot that has nothing behind it', () => {
    const room = makeRoom();
    const p = add(room, 'wallShooter');
    put(p, 10, 0, 10);
    p.auth.yaw = FACE_PLUS_X;

    const hit = raycast(
      { x: 10, y: EYE_HEIGHT, z: 10 },
      dirFromYawPitch(p.auth.yaw, 0),
      100,
      p.id,
      room,
    )!;
    expect(hit.playerId).toBeUndefined();
    expect(hit.t).toBeCloseTo(WALL_FACE - 10, 6); // 9.5
  });

  test('a player flush against a wall is still shootable from the open side', () => {
    const room = makeRoom();
    const shooter = add(room, 'flushedShooter');
    const victim = add(room, 'flushVictim');
    put(shooter, 10, 0, 10);
    shooter.auth.yaw = FACE_PLUS_X;
    put(victim, FLUSH, 0, 10); // pressed against the +x wall

    const hit = raycast(
      { x: 10, y: EYE_HEIGHT, z: 10 },
      dirFromYawPitch(shooter.auth.yaw, 0),
      100,
      shooter.id,
      room,
    )!;
    expect(hit.playerId).toBe(victim.id);
    expect(hit.t).toBeCloseTo(FLUSH - PLAYER_RADIUS - 10, 6); // 8.7
  });

  test('a shooter flush against a wall fires along it without self-blocking', () => {
    const room = makeRoom();
    const shooter = add(room, 'hugger');
    const victim = add(room, 'downTheWall');
    put(shooter, FLUSH, 0, 10); // pressed against the +x wall
    put(victim, FLUSH, 0, -10); // same wall, 20 units down it
    shooter.auth.yaw = 0; // forward = -z: straight along the wall face

    // From the EYE (not the feet): the wall never eats the shot.
    const hit = raycast(
      { x: FLUSH, y: EYE_HEIGHT, z: 10 },
      dirFromYawPitch(0, 0),
      100,
      shooter.id,
      room,
    )!;
    expect(hit.playerId).toBe(victim.id);
    expect(hit.t).toBeCloseTo(20 - PLAYER_RADIUS, 6); // 19.6

    // And the same shot through the real fire path does damage.
    expect(victim.auth.health).toBe(100);
    hold(shooter, { fire: true });
    step(room, 1);
    expect(victim.auth.health).toBeLessThan(100);
    expect(shooter.auth.health).toBe(100); // no self-hit from the wall graze
  });

  test('crate A blocks a shot at a player standing behind it', () => {
    const room = makeRoom();
    const shooter = add(room, 'coverShooter');
    const victim = add(room, 'covered');
    put(shooter, -4, 0, 5); // x=-4 is inside crate A's x span
    shooter.auth.yaw = 0; // forward = -z
    put(victim, -4, 0, -10); // behind crate A (z[-6,-2])

    const hit = raycast(
      { x: -4, y: EYE_HEIGHT, z: 5 },
      dirFromYawPitch(0, 0),
      100,
      shooter.id,
      room,
    )!;
    expect(hit.playerId).toBeUndefined(); // the crate ate the shot
    expect(hit.t).toBeCloseTo(5 - (-2), 6); // 7.0
  });

  test('a shot through the gap between the crates hits nothing', () => {
    const room = makeRoom();
    // Range 12 keeps the ray inside the arena: it must cross the corner gap
    // between crate A (x[-6,-2] z[-6,-2]) and crate B (x[2,6] z[2,6]) cleanly.
    const empty = raycast(
      { x: -4, y: EYE_HEIGHT, z: 4 },
      { x: Math.SQRT1_2, y: 0, z: -Math.SQRT1_2 },
      12,
      'nobody',
      room,
    );
    expect(empty).toBeNull();

    // Not vacuous: the same origin fired straight -z slams into crate A.
    const intoCrate = raycast(
      { x: -4, y: EYE_HEIGHT, z: 4 },
      { x: 0, y: 0, z: -1 },
      12,
      'nobody',
      room,
    )!;
    expect(intoCrate.t).toBeCloseTo(4 - (-2), 6);

    // And a body standing in that gap IS hit through it.
    const victim = add(room, 'inTheGap');
    put(victim, 0, 0, 0); // centre of the gap, on the platform
    const hit = raycast(
      { x: -4, y: EYE_HEIGHT, z: 4 },
      { x: Math.SQRT1_2, y: 0, z: -Math.SQRT1_2 },
      12,
      'nobody',
      room,
    )!;
    expect(hit.playerId).toBe(victim.id);
  });

  test('headshots stay: a flat eye-level hit is x1.5 damage', () => {
    const room = makeRoom();
    const shooter = add(room, 'hsShooter');
    const victim = add(room, 'hsVictim');
    put(shooter, 0, 0, 10);
    shooter.auth.yaw = 0; // forward = -z
    put(victim, 0, 0, -10);

    hold(shooter, { fire: true });
    step(room, 1);
    expect(victim.auth.health).toBe(100 - Math.round(WEAPONS.pepper.dmg * 1.5)); // 82

    // A shot to the chest is flat damage.
    shooter.auth.pitch = -0.06;
    put(victim, 0, 0, -6);
    const hit = raycast(
      { x: 0, y: EYE_HEIGHT, z: 10 },
      dirFromYawPitch(0, -0.06),
      100,
      shooter.id,
      room,
    )!;
    expect(hit.playerId).toBe(victim.id);
    expect(hit.y).toBeLessThan(1.4); // chest height => no multiplier
  });

  test('a player strafing across the aim line gets hit', () => {
    const room = makeRoom();
    const shooter = add(room, 'strafeShooter');
    const mover = add(room, 'mover');
    put(shooter, 0, 0, 10);
    shooter.auth.yaw = 0;
    put(mover, 0.3, 0, -6); // just off the -z axis, sprinting across it

    let hit = false;
    for (let i = 0; i < 12; i++) {
      hold(shooter, { fire: true });
      hold(mover, { move: { x: 1, y: 0 }, sprint: true }); // +x, across the shot
      step(room, 1);
      if (mover.auth.health < 100) hit = true;
    }
    expect(hit).toBe(true);
  });
});

/* ------------------------------ dead players ----------------------------- */

describe('dead players', () => {
  function corpseRoom(): { room: Room; corpse: Player; shooter: Player } {
    const room = makeRoom();
    const corpse = add(room, 'corpse');
    const shooter = add(room, 'shooter');
    corpse.alive = false;
    corpse.auth.health = 0;
    corpse.respawnAt = Date.now() + 60_000; // no respawn during the test
    put(corpse, 0, 0, -5);
    put(shooter, 0, 0, 5);
    shooter.auth.yaw = 0; // forward = -z, straight at the corpse
    return { room, corpse, shooter };
  }

  test('a dead player cannot be hit', () => {
    const { room, corpse, shooter } = corpseRoom();
    const hit = raycast(
      { x: 0, y: EYE_HEIGHT, z: 5 },
      dirFromYawPitch(0, 0),
      100,
      shooter.id,
      room,
    );
    // The corpse is never a hit candidate: only the far wall can answer.
    expect(hit?.playerId).toBeUndefined();

    hold(shooter, { fire: true });
    step(room, 60);
    expect(corpse.auth.health).toBe(0);
    expect(corpse.alive).toBe(false);
  });

  test('a dead player cannot move', () => {
    const { room, corpse } = corpseRoom();
    corpse.auth.yaw = 0;
    for (let i = 0; i < 30; i++) {
      hold(corpse, { move: { x: 0, y: 1 }, sprint: true, edges: ['jump'] });
      step(room, 1);
    }
    expect(corpse.auth.pos.x).toBe(0);
    expect(corpse.auth.pos.y).toBe(0);
    expect(corpse.auth.pos.z).toBe(-5);
  });

  test('a dead player cannot fire', () => {
    const { room, corpse } = corpseRoom();
    hold(corpse, { fire: true });
    step(room, 30);
    expect(corpse.auth.ammo).toBe(WEAPONS.pepper.mag); // nothing drained
    expect(corpse.magAmmo).toBe(WEAPONS.pepper.mag);
  });

  test('a dead player still respawns on the timer', () => {
    const room = makeRoom();
    const corpse = add(room, 'respawner');
    corpse.alive = false;
    corpse.auth.health = 0;
    corpse.respawnAt = Date.now() - 1; // already due
    put(corpse, 3, 0, 3);
    // Input that arrived while dead: queued look/jump/fire.
    hold(corpse, { move: { x: 0, y: 1 }, edges: ['jump'], fire: true });

    step(room, 1);
    expect(corpse.alive).toBe(true);
    expect(corpse.auth.health).toBe(100);
    expect(corpse.auth.pos).not.toEqual({ x: 3, y: 0, z: 3 }); // moved to a spawn
    expect(corpse.auth.pos.y).toBe(0);
    // The queued edge never fired on respawn.
    expect(corpse.onGround).toBe(true);
    expect(corpse.velY).toBe(0);
  });

  test('a respawn starts from rest: no momentum is carried across death', () => {
    const room = makeRoom();
    const p = add(room, 'momentum');
    put(p, 0, 0, 15);
    p.auth.yaw = 0;

    // Run hard at full sprint, then die mid-stride.
    for (let i = 0; i < 20; i++) {
      hold(p, { move: { x: 0, y: 1 }, sprint: true });
      step(room, 1);
    }
    expect(Math.abs(15 - p.auth.pos.z)).toBeGreaterThan(1); // really moving
    p.alive = false;
    p.auth.health = 0;
    p.respawnAt = Date.now() - 1;

    step(room, 1); // respawn happens here
    // Same input still held: the first tick out of the spawn must start from
    // rest (the usual 3-tick ramp), not inherit the pre-death sprint speed.
    const spawnPos = { ...p.auth.pos };
    hold(p, { move: { x: 0, y: 1 }, sprint: true });
    step(room, 1);
    const firstStep = Math.hypot(
      p.auth.pos.x - spawnPos.x,
      p.auth.pos.z - spawnPos.z,
    );
    expect(firstStep).toBeLessThan(0.1);
  });
});

/* ------------------------------ determinism ------------------------------ */

describe('determinism', () => {
  test('two rooms with identical inputs stay bit-identical for 400 ticks', () => {
    const run = (code: string) => {
      const room = makeRoom(4);
      const ps = ['d0', 'd1', 'd2', 'd3'].map((id) => add(room, id));
      ps.forEach((p, i) => put(p, -12 + i * 8, 0, -12 + i * 8));
      for (let t = 0; t < 400; t++) {
        for (const p of ps) {
          const s = Math.sin(t * 0.11 + p.auth.yaw);
          p.input.move.x = s;
          p.input.move.y = Math.cos(t * 0.07 + p.auth.yaw);
          p.input.held.sprint = t % 5 < 2;
          p.input.held.fire = t % 3 === 0;
          p.input.edges = t % 23 === 0 ? ['jump'] : [];
        }
        step(room, 1);
      }
      return ps.map((p) => ({ ...p.auth.pos, yaw: p.auth.yaw, velY: p.velY, hp: p.auth.health }));
    };
    const a = run('DET-A');
    const b = run('DET-B');
    expect(a).toEqual(b);
  });

  test('spawn selection is round-robin, not random', () => {
    const room = makeRoom(8);
    const first = add(room, 's1').auth.pos;
    const second = add(room, 's2').auth.pos;
    const third = add(room, 's3').auth.pos;
    const fourth = add(room, 's4').auth.pos;
    const fifth = add(room, 's5').auth.pos;
    expect([first, second, third, fourth]).toEqual([
      { x: 0, y: 0, z: 15 },
      { x: 15, y: 0, z: 0 },
      { x: 0, y: 0, z: -15 },
      { x: -15, y: 0, z: 0 },
    ]);
    expect(fifth).toEqual(first); // wraps, deterministically
  });
});

/* ------------------------------- benchmark ------------------------------- */

describe('benchmark', () => {
  test('16 players x 2000 ticks of movement + firing', () => {
    const room = makeRoom(16);
    // Keep the match alive for the whole run (the benchmark measures ticks,
    // not the results screen), and keep magazines topped up so the hitscan
    // path stays exercised instead of idling in reload.
    room.sim.matchTimeLeftMs = 600_000;
    (room.sim as { killLimit: number }).killLimit = Number.MAX_SAFE_INTEGER;

    const players: Player[] = [];
    for (let i = 0; i < 16; i++) {
      const p = add(room, `bench${i}`);
      p.auth.yaw = (i * 0.7) % (Math.PI * 2);
      put(p, -16 + (i % 4) * 10.5, 0, -16 + Math.floor(i / 4) * 10.5);
      players.push(p);
    }

    const t0 = performance.now();
    for (let t = 0; t < 2000; t++) {
      if (t % 100 === 0) {
        for (const p of players) {
          p.ammo = fullAmmo();
          p.syncAmmo();
          p.reloadUntil = 0;
        }
      }
      if (t % 250 === 0) {
        for (const [i, p] of players.entries()) {
          p.auth.weapon = WEAPON_ORDER[(t / 250 + i) % WEAPON_ORDER.length]!;
        }
      }
      for (const [i, p] of players.entries()) {
        p.input.move.x = Math.sin(t * 0.05 + i);
        p.input.move.y = Math.cos(t * 0.037 + i * 1.7);
        p.input.held.sprint = (t + i) % 3 === 0;
        p.input.held.fire = i % 2 === 0 || t % 4 === 0;
        p.input.edges = t % 17 === 0 ? ['jump'] : [];
      }
      room.sim.step(DT);
    }
    const msPerTick = (performance.now() - t0) / 2000;

    // eslint-disable-next-line no-console
    console.log(
      `benchmark: 16 players x 2000 ticks -> ${msPerTick.toFixed(3)} ms/tick ` +
        `(${(msPerTick * 30).toFixed(2)} ms of a 33.3 ms budget)`,
    );
    expect(room.sim.tick).toBe(2000);
    expect(Number.isFinite(msPerTick)).toBe(true);
  });
});