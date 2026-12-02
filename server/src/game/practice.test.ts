/**
 * PRACTICE DRILL proof (bun:test, no sockets, no subprocess).
 *
 * Drives the real Simulation at the frozen fixed dt over a practice room and
 * pins every labeled default the e2e suite relies on:
 *   - the drill spawns 3 stationary boards, 5 patrolling boards and 1 bot;
 *   - boards are hit-testable AABBs and the human's opening drill shot
 *     (spawn (0,0,15) straight down -z) lands on the board at (0, 8);
 *   - movers patrol their segment and reverse EXACTLY at the bounds;
 *   - a hit damages a board and raises its one-shot hit flag; a destroyed
 *     board respawns ~2 s later at its spawn with full health;
 *   - the bot walks toward the player, never overlapping the capsule, fires
 *     every 1.5 s for 5 damage, and respawns ~3 s after dying;
 *   - boards and the bot are NOT colliders: standing inside a board's AABB
 *     is never pushed out, walking through one is never blocked, and a board
 *     is never a support;
 *   - a wall in front of a board eats the shot (targets are never hittable
 *     through geometry);
 *   - a practice match never times out and never reaches results;
 *   - identical ticks give bit-identical drill state (no Math.random).
 */
import { describe, test, expect } from 'bun:test';
import { Room } from '../rooms/Room';
import { Player } from '../rooms/Player';
import { dirFromYawPitch, raycast } from './combat';
import { buildSnapshot } from './snapshot';
import {
  BOT_ID,
  BOT_RESPAWN_SECONDS,
  MOVING_TARGET_COUNT,
  MOVING_TARGET_SPEED,
  PracticeDrill,
  STATIONARY_TARGET_COUNT,
  TARGET_FEET_Y,
  TARGET_HALF_DEPTH,
  TARGET_HALF_WIDTH,
  TARGET_HEALTH,
  TARGET_RESPAWN_SECONDS,
  TARGET_TOP_Y,
  setStationaryTargetHome,
  spawnPracticeDrill,
} from './practice';
import { EYE_HEIGHT } from './arena';

const DT = 1 / 30; // the frozen fixed timestep
const WALK = 6;

function makePracticeRoom(): Room {
  const room = new Room('PRAC', 1, 'practice');
  room.phase = 'live';
  spawnPracticeDrill(room);
  return room;
}

function addHuman(room: Room, id = 'human'): Player {
  const p = new Player(id, id, 'pip');
  room.addPlayer(p); // first player -> spawn (0, 0, 15), host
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

/** Hold an input patch for the next `n` ticks (a catch-up burst). */
function holdRun(
  room: Room,
  p: Player,
  n: number,
  patch: { move?: { x: number; y: number }; fire?: boolean } = {},
): void {
  if (patch.move) {
    p.input.move.x = patch.move.x;
    p.input.move.y = patch.move.y;
  }
  if (patch.fire !== undefined) p.input.held.fire = patch.fire;
  step(room, n);
}

const eyeOf = (p: Player) => ({
  x: p.auth.pos.x,
  y: p.auth.pos.y + EYE_HEIGHT,
  z: p.auth.pos.z,
});

/** Yaw that makes the player's forward axis point at (x, z). */
function yawToward(p: Player, x: number, z: number): number {
  const dx = x - p.auth.pos.x;
  const dz = z - p.auth.pos.z;
  return Math.atan2(-dx, -dz);
}

/** Pitch that aims the eye at `targetY` over the horizontal distance to (x, z). */
function pitchToward(p: Player, x: number, z: number, targetY: number): number {
  const horiz = Math.hypot(x - p.auth.pos.x, z - p.auth.pos.z);
  return -Math.atan2(EYE_HEIGHT - targetY, horiz);
}

const drillOf = (room: Room): PracticeDrill => room.practice!;

/* --------------------------------- layout -------------------------------- */

describe('practice drill layout', () => {
  test('the drill spawns 3 stationary boards, 5 movers and 1 bot', () => {
    const room = makePracticeRoom();
    const drill = drillOf(room);
    const stationary = drill.targets.filter((t) => t.stationary);
    expect(stationary.length).toBe(STATIONARY_TARGET_COUNT);
    expect(drill.targets.length).toBe(STATIONARY_TARGET_COUNT + MOVING_TARGET_COUNT);
    expect(drill.bots.length).toBe(1);
    expect(drill.bots[0]!.id).toBe(BOT_ID);
    expect(drill.bots[0]!.health).toBe(100);
    // Every board is a fresh full-health AABB at its documented home.
    for (const t of drill.targets) {
      expect(t.health).toBe(TARGET_HEALTH);
      expect(t.aabb.min.y).toBe(TARGET_FEET_Y);
      expect(t.aabb.max.y).toBe(TARGET_TOP_Y);
      expect(t.aabb.max.x - t.aabb.min.x).toBeCloseTo(TARGET_HALF_WIDTH * 2, 9);
      expect(t.pos.x).toBe(t.home.x);
      expect(t.pos.z).toBe(t.home.z);
    }
  });

  test('the opening drill shot (spawn, flat, down -z) lands on a board', () => {
    const room = makePracticeRoom();
    const p = addHuman(room); // spawn (0, 0, 15), yaw 0 faces -z
    const hit = raycast(eyeOf(p), dirFromYawPitch(0, 0), 100, p.id, room)!;
    expect(hit.targetId).toBe('target-3'); // the stationary board at (0, 8)
    // The ray hits the board's NEAR face: spawn z=15 minus (home z=8 + half-depth).
    expect(hit.t).toBeCloseTo(15 - 8 - TARGET_HALF_DEPTH, 6); // 6.85
  });

  test('snapshot: every entity carries a kind, drill entities after players', () => {
    const room = makePracticeRoom();
    addHuman(room);
    const snap = buildSnapshot(room, 1);
    expect(snap.entities.length).toBe(1 + 8 + 1);
    expect(snap.entities.every((e) => typeof e.kind === 'string')).toBe(true);
    expect(snap.entities.filter((e) => e.kind === 'player').length).toBe(1);
    expect(snap.entities.filter((e) => e.kind === 'target').length).toBe(8);
    expect(snap.entities.filter((e) => e.kind === 'bot').length).toBe(1);
    // An ffa room snapshots exactly as before: players only.
    const ffa = new Room('FFA', 8);
    ffa.phase = 'live';
    ffa.addPlayer(new Player('a', 'a', 'pip'));
    const ffaSnap = buildSnapshot(ffa, 1);
    expect(ffaSnap.entities.length).toBe(1);
    expect(ffaSnap.entities[0]!.kind).toBe('player');
  });
});

/* -------------------------------- targets -------------------------------- */

describe('practice targets', () => {
  test('movers patrol their segment and reverse at the bounds', () => {
    const room = makePracticeRoom();
    const mover = drillOf(room).targets[3]!; // 'target-4': x -12 .. -4 at z = 0
    expect(mover.patrol).not.toBeNull();

    let min = Infinity;
    let max = -Infinity;
    let reversed = false;
    let prev = mover.pos.x;
    let dir = 1;
    for (let i = 0; i < 300; i++) {
      step(room, 1);
      const x = mover.pos.x;
      min = Math.min(min, x);
      max = Math.max(max, x);
      if ((dir === 1 && x < prev) || (dir === -1 && x > prev)) {
        reversed = true;
        dir = -dir;
      }
      prev = x;
    }
    expect(min).toBeCloseTo(-12, 6); // reached the from bound
    expect(max).toBeCloseTo(-4, 6); // reached the to bound
    expect(reversed).toBe(true); // and bounced back
    expect(mover.pos.z).toBeCloseTo(0, 9); // the fixed coordinate never moves
  });

  test('a mover travels at the labeled patrol speed', () => {
    const room = makePracticeRoom();
    const mover = drillOf(room).targets[3]!;
    const x0 = mover.pos.x;
    step(room, 30); // 1 s, well before the first bound is reached
    expect(Math.abs(mover.pos.x - x0)).toBeCloseTo(MOVING_TARGET_SPEED, 6);
  });

  test('a hit damages a board and raises its one-shot hit flag', () => {
    const room = makePracticeRoom();
    const drill = drillOf(room);
    const board = drill.targets[2]!; // stationary board at (0, 8)

    expect(drill.hitTarget(board.id, 12)).toBe(true);
    expect(board.health).toBe(TARGET_HEALTH - 12);
    expect(board.vfxHit).toBe(true);
    drill.hitTarget(board.id, 12);
    expect(board.health).toBe(6);
    drill.hitTarget(board.id, 12);
    expect(board.health).toBe(0); // destroyed

    // The live fire path damages boards too: 3 pepper shots destroy it.
    const room2 = makePracticeRoom();
    const p = addHuman(room2);
    const board2 = drillOf(room2).targets[2]!;
    holdRun(room2, p, 40, { fire: true });
    expect(board2.health).toBe(0);
  });

  test('a destroyed board respawns ~2 s later at its spawn, full health', () => {
    const room = makePracticeRoom();
    const drill = drillOf(room);
    const board = drill.targets[2]!;
    drill.hitTarget(board.id, 999);
    expect(board.health).toBe(0);
    expect(board.respawnAt).toBeCloseTo(TARGET_RESPAWN_SECONDS, 6);

    // While destroyed it is inert: no damage, no hit flag, no patrol.
    expect(drill.hitTarget(board.id, 10)).toBe(false);
    // The one-shot VFX flag is consumed by a snapshot build (one build == one
    // broadcast), exactly like the match path — consume it the same way.
    buildSnapshot(room, 1);
    expect(board.vfxHit).toBe(false);
    step(room, 10); // 0.33 s — still gone
    expect(board.health).toBe(0);
    expect(board.vfxHit).toBe(false);

    step(room, Math.ceil(TARGET_RESPAWN_SECONDS / DT) + 1);
    expect(board.health).toBe(TARGET_HEALTH);
    expect(board.pos.x).toBe(board.home.x);
    expect(board.pos.z).toBe(board.home.z);
  });

  test('a destroyed MOVER respawns at its path start, facing +dir', () => {
    const room = makePracticeRoom();
    const drill = drillOf(room);
    const mover = drill.targets[3]!;
    step(room, 100); // let it travel well past the middle of its segment
    const travelled = mover.pos.x;
    expect(travelled).toBeGreaterThan(-12);
    drill.hitTarget(mover.id, 999);
    step(room, Math.ceil(TARGET_RESPAWN_SECONDS / DT) + 1);
    expect(mover.health).toBe(TARGET_HEALTH);
    expect(mover.pos.x).toBeCloseTo(-12, 9); // path start
    expect(mover.patrol!.dir).toBe(1);
  });

  test('the one-shot hit flag survives exactly one snapshot', () => {
    const room = makePracticeRoom();
    const drill = drillOf(room);
    const board = drill.targets[2]!;
    drill.hitTarget(board.id, 12);
    const hit = buildSnapshot(room, 1).entities.find((e) => e.id === board.id)!;
    expect(hit.flags!.hit).toBe(true);
    // The NEXT build has cleared it (one build == one broadcast).
    const next = buildSnapshot(room, 2).entities.find((e) => e.id === board.id)!;
    expect(next.flags!.hit).toBe(false);
  });
});

/* ---------------------------------- bot ---------------------------------- */

describe('practice bot', () => {
  test('the bot walks toward the player and never overlaps the capsule', () => {
    const room = makePracticeRoom();
    const p = addHuman(room);
    const bot = drillOf(room).bots[0]!;
    const dist0 = Math.hypot(p.auth.pos.x - bot.pos.x, p.auth.pos.z - bot.pos.z);

    step(room, 60); // 2 s at BOT_WALK_SPEED -> exactly 6 u closer
    const dist1 = Math.hypot(p.auth.pos.x - bot.pos.x, p.auth.pos.z - bot.pos.z);
    expect(dist0 - dist1).toBeCloseTo(6, 3);
    // Never inside the player's body (min centre distance = 0.8).
    expect(dist1).toBeGreaterThanOrEqual(0.8 - 1e-9);
    // It approached along both axes of the diagonal corridor.
    expect(bot.pos.x).toBeGreaterThan(bot.home.x);
    expect(bot.pos.z).toBeGreaterThan(bot.home.z);
  });

  test('the bot fires every 1.5 s for 5 damage, like a match death', () => {
    const room = makePracticeRoom();
    const p = addHuman(room);
    expect(p.auth.health).toBe(100);

    step(room, 46); // just past BOT_FIRE_INTERVAL of practice time
    expect(p.auth.health).toBe(100 - 5);
    expect(p.deaths).toBe(0);
    expect(p.alive).toBe(true);

    step(room, 46); // past the second interval
    expect(p.auth.health).toBe(100 - 10);

    // The drill keeps going: the practice match never ends.
    expect(room.phase).toBe('live');
  });

  test('bot damage kills and respawns the player exactly like a match', () => {
    const room = makePracticeRoom();
    const p = addHuman(room);
    p.auth.health = 3;
    step(room, 46); // one 5-damage shot
    expect(p.auth.health).toBe(0);
    expect(p.alive).toBe(false);
    expect(p.deaths).toBe(1);
    // The corpse never moves; the drill runs on.
    const before = { ...p.auth.pos };
    step(room, 30);
    expect(p.auth.pos.x).toBe(before.x);
    expect(room.phase).toBe('live');
    // Respawn on the frozen 3 s player timer (a Date.now deadline: the tick
    // loop never derives positions from it, so the test arms it directly).
    p.respawnAt = Date.now() - 1;
    step(room, 2);
    expect(p.alive).toBe(true);
    expect(p.auth.health).toBe(100);
  });

  test('a destroyed bot is inert, then respawns ~3 s later at home', () => {
    const room = makePracticeRoom();
    const p = addHuman(room);
    const bot = drillOf(room).bots[0]!;

    expect(drillOf(room).hitBot(BOT_ID, 999)).toBe(true);
    expect(bot.health).toBe(0);
    expect(bot.alive).toBe(false);
    // Inert: further hits do nothing, and it cannot be hit by hitscan.
    expect(drillOf(room).hitBot(BOT_ID, 10)).toBe(false);
    p.auth.yaw = yawToward(p, bot.pos.x, bot.pos.z);
    p.auth.pitch = pitchToward(p, bot.pos.x, bot.pos.z, 0.9); // chest
    const shot = raycast(eyeOf(p), dirFromYawPitch(p.auth.yaw, p.auth.pitch), 100, p.id, room)!;
    expect(shot.botId).toBeUndefined();

    step(room, 10); // 0.33 s — still gone
    expect(bot.alive).toBe(false);
    // Step tick-by-tick to the respawn edge: the bot is EXACTLY home on the
    // tick it revives (it only starts hunting on the NEXT tick).
    let guard = 0;
    while (!bot.alive && guard++ < 200) step(room, 1);
    expect(bot.alive).toBe(true);
    expect(bot.health).toBe(100);
    expect(bot.pos.x).toBe(bot.home.x);
    expect(bot.pos.z).toBe(bot.home.z);

    // And the same shot now finds it again.
    p.auth.yaw = yawToward(p, bot.pos.x, bot.pos.z);
    p.auth.pitch = pitchToward(p, bot.pos.x, bot.pos.z, 0.9); // chest
    const shot2 = raycast(eyeOf(p), dirFromYawPitch(p.auth.yaw, p.auth.pitch), 100, p.id, room)!;
    expect(shot2.botId).toBe(BOT_ID);
  });
});

/* ------------------------- not colliders, not supports -------------------- */

describe('drill entities are never colliders', () => {
  test('standing inside a board AABB is never pushed out', () => {
    const room = makePracticeRoom();
    const p = addHuman(room);
    put(p, 0, 0, 8); // the exact centre of the stationary board at (0, 8)
    step(room, 30); // 1 s idle, inside the board's box x[-0.8,0.8] z[7.7,8.3]
    expect(p.auth.pos.x).toBeCloseTo(0, 9);
    expect(p.auth.pos.z).toBeCloseTo(8, 9);
    expect(p.auth.pos.y).toBe(0); // the board is not a support either
  });

  test('walking straight through a board is never blocked', () => {
    const room = makePracticeRoom();
    const p = addHuman(room);
    put(p, 0, 0, 10);
    p.auth.yaw = 0; // forward = -z, straight at the board at (0, 8)
    holdRun(room, p, WALK * 1 * 30, { move: { x: 0, y: 1 } }); // ~1 s of walking
    expect(p.auth.pos.z).toBeLessThan(7.7); // passed fully through the board
    expect(p.auth.pos.x).toBeCloseTo(0, 9); // never nudged sideways
  });

  test('the bot never pushes the player either', () => {
    const room = makePracticeRoom();
    const p = addHuman(room);
    const bot = drillOf(room).bots[0]!;
    // Park the bot right on top of the player: no soft-body push happens.
    bot.pos.x = p.auth.pos.x;
    bot.pos.z = p.auth.pos.z - 0.5;
    const before = { ...p.auth.pos };
    step(room, 5);
    expect(p.auth.pos.x).toBe(before.x);
    expect(p.auth.pos.z).toBe(before.z);
  });
});

/* ------------------------------ hitscan rules ---------------------------- */

describe('hitscan vs drill entities', () => {
  test('a wall in front of a board eats the shot', () => {
    const room = makePracticeRoom();
    const drill = drillOf(room);
    const p = addHuman(room);
    const board = drill.targets[0]!;
    setStationaryTargetHome(board, 0, -4); // just past crate A (x[-6,-2] z[-6,-2])

    put(p, -8, 0, -4);
    p.auth.yaw = -Math.PI / 2; // faces +x, crate A in the way
    const blocked = raycast(eyeOf(p), dirFromYawPitch(p.auth.yaw, 0), 100, p.id, room)!;
    expect(blocked.targetId).toBeUndefined();
    expect(blocked.playerId).toBeUndefined();
    expect(blocked.t).toBeCloseTo(2, 6); // crate A's -x face, not the board's 8

    // Not vacuous: the very same board from the open side IS hit.
    put(p, 5, 0, -4);
    p.auth.yaw = Math.PI / 2; // faces -x
    const open = raycast(eyeOf(p), dirFromYawPitch(p.auth.yaw, 0), 100, p.id, room)!;
    expect(open.targetId).toBe(board.id);
    expect(open.t).toBeCloseTo(5 - TARGET_HALF_WIDTH, 6); // 4.2 — the near face
  });

  test('the nearer of two boards on one ray answers first', () => {
    const room = makePracticeRoom();
    const drill = drillOf(room);
    const p = addHuman(room);
    const near = drill.targets[0]!;
    const far = drill.targets[1]!;
    setStationaryTargetHome(near, 0, -4);
    setStationaryTargetHome(far, 0, -8);
    put(p, 0, 0, 0); // raycast-only: the position is never collision-stepped
    p.auth.yaw = 0; // forward = -z, straight down both boards' axis
    const hit = raycast(eyeOf(p), dirFromYawPitch(0, 0), 100, p.id, room)!;
    expect(hit.targetId).toBe(near.id);
    expect(hit.t).toBeCloseTo(4 - TARGET_HALF_DEPTH, 6); // 3.85, not the far board's 7.85
  });

  test('a player shot can hit the bot capsule', () => {
    const room = makePracticeRoom();
    const p = addHuman(room);
    const bot = drillOf(room).bots[0]!;
    // Park the bot on the player's +x corridor: from the spawn (0,15) toward
    // (4,15) crosses no drill board and no arena solid, and the bot's own walk
    // keeps it ON that segment (it closes to BODY_DISTANCE and stops), so the
    // live fire path below keeps hitting it.
    bot.pos.x = p.auth.pos.x + 4;
    bot.pos.z = p.auth.pos.z;
    p.auth.yaw = yawToward(p, bot.pos.x, bot.pos.z);
    p.auth.pitch = pitchToward(p, bot.pos.x, bot.pos.z, 0.9); // chest height
    const hit = raycast(eyeOf(p), dirFromYawPitch(p.auth.yaw, p.auth.pitch), 100, p.id, room)!;
    expect(hit.botId).toBe(BOT_ID);
    // And the live fire path damages it like a body.
    holdRun(room, p, 10, { fire: true });
    expect(bot.health).toBeLessThan(100);
    expect(bot.vfxHit).toBe(true);
  });
});

/* ------------------------------- lifecycle ------------------------------- */

describe('practice match lifecycle', () => {
  test('a practice match never times out and never reaches results', () => {
    const room = makePracticeRoom();
    addHuman(room);
    room.sim.matchTimeLeftMs = 0.05; // less than a single fixed tick
    step(room, 5); // 0.167 s — an ffa room would already be at results
    expect(room.phase).toBe('live');
    expect(drillOf(room).targets.length).toBe(8);
  });

  test('identical ticks give bit-identical drill state', () => {
    const a = makePracticeRoom();
    const b = makePracticeRoom();
    const pa = addHuman(a, 'same');
    const pb = addHuman(b, 'same');
    put(pa, 3, 0, 3);
    put(pb, 3, 0, 3);

    for (let i = 0; i < 240; i++) {
      pa.input.move.x = i % 2;
      pa.input.move.y = 1;
      pb.input.move.x = i % 2;
      pb.input.move.y = 1;
      a.sim.step(DT);
      b.sim.step(DT);
    }

    const snapOf = (room: Room) =>
      JSON.stringify(buildSnapshot(room, 1).entities.map((e) => [e.id, e.pos, e.yaw, e.health]));
    expect(snapOf(a)).toBe(snapOf(b));
  });
});