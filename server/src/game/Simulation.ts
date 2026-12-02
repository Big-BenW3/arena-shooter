/**
 * Authoritative per-room simulation. The ONLY place positions, collisions,
 * firing, ammo, hits, damage and match results are decided. Clients predict
 * and interpolate but never dictate truth (ARCHITECTURE §4).
 *
 * Stepped by GameLoop at a FIXED timestep — `dt` is always 1/tickRate seconds.
 * Every fixed step is identical for identical inputs (no Math.random, no
 * wall-clock inside the movement/physics math; Date.now() is only used for
 * respawn/reload deadlines that the tick loop never derives positions from).
 *
 * Per-tick order:
 *   1. dead players stand still (no move, no fire, not hittable) until respawn;
 *   2. movement for every living player: look, steer, jump, integrate
 *      horizontally (sub-stepped, wall-sliding), gravity + ground snap;
 *   3. practice drills step (practice rooms only): moving targets patrol,
 *      the bot walks and fires, destroyed entities respawn on timers;
 *   4. soft body collision between living players (push apart by overlap/2,
 *      then re-clamp against the world so a push can never trap a body);
 *   5. combat for every living player (cadence, ammo, hitscan, damage).
 */
import type { Snapshot } from '@arena/shared';
import type { Room } from '../rooms/Room';
import type { Player } from '../rooms/Player';
import { updateCombat } from './combat';
import { buildSnapshot } from './snapshot';
import { endMatch, KILL_LIMIT, MATCH_DURATION_MS } from './match';
import {
  moveAndCollide,
  PLAYER_RADIUS,
  resolveHorizontal,
  supportHeightAt,
} from './arena';
import { MoveStateTable } from './moveState';
import { CONTROLLER } from '@arena/shared';

/* ------------------- frozen movement defaults (Phase A) ------------------- */
const WALK_SPEED = 6; // units/sec
const SPRINT_MULT = 1.6;
const JUMP_VELOCITY = 6.5;
const GRAVITY = 20; // units/sec^2
const PITCH_MIN = CONTROLLER.PITCH_MIN; // ±1.4 rad
const PITCH_MAX = CONTROLLER.PITCH_MAX;

/* ---------------- labeled feel defaults (Phase C retunes) ---------------- */
/** Ground acceleration (u/s^2): walk speed is reached in 0.10 s (3 ticks), so
 *  stopping and turning on the ground still feel immediate. */
const GROUND_ACCEL = 60;
/** Fraction of the ground acceleration usable mid-air (Quake-style air accel:
 *  only accelerates ALONG the wish direction, never brakes existing momentum). */
const AIR_CONTROL = 0.4;
/** Jump still fires this many ticks (~133 ms) after walking off an edge. */
const COYOTE_TICKS = 4;
/** A jump press is remembered this long (~167 ms) and fires on landing. */
const JUMP_BUFFER_TICKS = 5;
/** Minimum centre-to-centre distance between two player bodies. */
const BODY_DISTANCE = PLAYER_RADIUS * 2;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Keep yaw in (-pi, pi] so clients never interpolate the long way round. */
function wrapYaw(yaw: number): number {
  let y = yaw;
  while (y <= -Math.PI) y += Math.PI * 2;
  while (y > Math.PI) y -= Math.PI * 2;
  return y;
}

/** Steer `vel` toward (wishX, wishZ) by at most `maxDelta` of speed change. */
function steer(
  st: { vel: { x: number; z: number } },
  wishX: number,
  wishZ: number,
  maxDelta: number,
): void {
  const dx = wishX - st.vel.x;
  const dz = wishZ - st.vel.z;
  const d = Math.hypot(dx, dz);
  if (d === 0) return;
  if (d <= maxDelta) {
    st.vel.x = wishX;
    st.vel.z = wishZ;
    return;
  }
  const k = maxDelta / d;
  st.vel.x += dx * k;
  st.vel.z += dz * k;
}

export class Simulation {
  tick = 0;
  /** Milliseconds of match time left; only counts down while `live`. */
  matchTimeLeftMs = MATCH_DURATION_MS;
  readonly killLimit = KILL_LIMIT;
  /** Horizontal velocity + jump timers per player (see moveState.ts). */
  private readonly moves = new MoveStateTable();

  constructor(private readonly room: Room) {}

  /** Advance the world by a FIXED dt seconds. Called by GameLoop only. */
  step(dt: number): void {
    if (this.room.phase !== 'live') return;

    const now = Date.now();
    this.tick++;
    // PRACTICE: no time limit and no results — the drill runs until the laptop
    // leaves (the room is swept when its last player goes).
    if (this.room.mode !== 'practice') {
      this.matchTimeLeftMs -= dt * 1000;
      if (this.matchTimeLeftMs <= 0) {
        endMatch(this.room);
        return;
      }
    }

    this.moves.prune([...this.room.players.keys()]);

    /* ---- pass 1: movement for every living player ---- */
    for (const p of this.room.players.values()) {
      if (this.room.phase !== 'live') break; // the match ended mid-tick

      // --- death / respawn: a dead body never moves, turns or queues input ---
      if (!p.alive) {
        // Nothing accumulates while dead: no phantom look spin, no queued edge
        // firing the instant the player comes back.
        p.input.look.dx = 0;
        p.input.look.dy = 0;
        p.input.edges = [];
        if (now >= p.respawnAt) {
          p.respawn(this.room.spawnCursor++);
          this.moves.reset(p.id); // spawn from rest, no carried momentum
        }
        continue;
      }

      this.movePlayer(p, dt);
    }
    if (this.room.phase !== 'live') return;

    /* ---- practice drills: targets patrol, the bot hunts (tick-time driven).
     * Runs before player combat so a shot always resolves against this tick's
     * target/bot positions. Targets and bots are NEVER colliders, so this can
     * never move or block a player. ---- */
    this.room.practice?.step(this.room, dt);

    /* ---- soft body collision: players push apart, never into geometry ---- */
    resolvePlayers(this.room);

    /* ---- pass 2: combat for every living player ---- */
    for (const p of this.room.players.values()) {
      if (this.room.phase !== 'live') break; // the match ended mid-tick
      if (!p.alive) continue; // died to an earlier player's shot this tick

      updateCombat(this.room, p, dt, now);
    }

    // Reset per-tick look deltas + one-shot edges: each accumulated edge is
    // applied exactly once, no matter how many input messages it took.
    for (const p of this.room.players.values()) {
      if (!p.alive) continue;
      p.input.look.dx = 0;
      p.input.look.dy = 0;
      p.input.edges = [];
      p.appliedSeq = p.input.seq;
      p.auth.seq = p.input.seq;
    }
  }

  /** One fixed step of a living player's movement + collision. */
  private movePlayer(p: Player, dt: number): void {
    const inp = p.input;
    const st = this.moves.get(p.id);

    // --- look: apply the deltas accumulated from every input message that
    // arrived since the last tick (accumulation, never overwrite) ---
    p.auth.yaw = wrapYaw(p.auth.yaw - inp.look.dx);
    p.auth.pitch = clamp(p.auth.pitch - inp.look.dy, PITCH_MIN, PITCH_MAX);

    // --- wish velocity: joystick axes in the player's local frame ---
    const speed = WALK_SPEED * (inp.held.sprint ? SPRINT_MULT : 1);
    const sin = Math.sin(p.auth.yaw);
    const cos = Math.cos(p.auth.yaw);
    // forward = (-sin, 0, -cos) i.e. -z at yaw 0; right = (cos, 0, -sin).
    let wishX = 0;
    let wishZ = 0;
    if (inp.move.x !== 0 || inp.move.y !== 0) {
      wishX = (inp.move.x * cos - inp.move.y * sin) * speed;
      wishZ = (-inp.move.x * sin - inp.move.y * cos) * speed;
    }

    // Grounded, coyote grace included. `lastGroundTick` is NEVER (and so is the
    // coyote window) right after a jump — that is what blocks double jumps.
    const grounded = p.onGround || this.tick - st.lastGroundTick <= COYOTE_TICKS;

    if (grounded) {
      steer(st, wishX, wishZ, GROUND_ACCEL * dt);
    } else if (wishX !== 0 || wishZ !== 0) {
      // Air control: accelerate only along the wish direction, up to the same
      // top speed. Existing momentum is never braked.
      const len = Math.hypot(wishX, wishZ);
      const ux = wishX / len;
      const uz = wishZ / len;
      const along = st.vel.x * ux + st.vel.z * uz;
      const add = Math.min(speed - along, AIR_CONTROL * GROUND_ACCEL * dt);
      if (add > 0) {
        st.vel.x += ux * add;
        st.vel.z += uz * add;
      }
    }

    // --- jump: buffered press, coyote grace, single jump only ---
    let jumping = false;
    if (inp.edges.includes('jump')) st.jumpBufferTick = this.tick;
    if (this.tick - st.jumpBufferTick <= JUMP_BUFFER_TICKS && grounded && p.velY <= 0) {
      st.jumpBufferTick = Number.NEGATIVE_INFINITY; // consume the press
      st.lastGroundTick = Number.NEGATIVE_INFINITY; // consume the coyote window
      jumping = true;
      p.onGround = false;
    }

    // --- integrate horizontally: sub-stepped, slides along walls/corners and
    // cancels only the into-surface part of the velocity ---
    moveAndCollide(p.auth.pos, st.vel, dt);

    // --- vertical: gravity, then the jump overrides it (so the apex really is
    // JUMP_VELOCITY^2 / 2g), then snap onto the highest support under the
    // capsule so the player never sinks, floats or jitters ---
    // `supportHeightAt`, not `groundHeightAt`: under the building's roof the
    // raw probe would lift a player standing on the room's floor up onto the
    // roof. Only a box within STEP_HEIGHT of the feet is a support, which is
    // also what makes the stacked-AABB ramps and stairs climbable.
    const ground = supportHeightAt(p.auth.pos);
    p.velY -= GRAVITY * dt;
    if (jumping) p.velY = JUMP_VELOCITY;
    p.auth.pos.y += p.velY * dt;
    if (p.auth.pos.y <= ground) {
      p.auth.pos.y = ground; // standing on the platform raises y to 0.5
      p.velY = 0;
      p.onGround = true;
      st.lastGroundTick = this.tick;
    } else {
      p.onGround = false;
    }
  }

  snapshot(): Snapshot {
    return buildSnapshot(this.room, this.tick);
  }
}

/**
 * Soft body collision between LIVING players. Overlapping XZ capsules push
 * apart by half the overlap each; every push is followed by a world clamp so a
 * body can never be shoved inside geometry. Resting contact (exactly touching,
 * or overlap of zero) produces no push at all, so two idle players do not
 * jitter. Dead bodies are not solid — nothing collides with them.
 *
 * Deterministic: room insertion order, pairs visited once (i, j) with i < j.
 */
function resolvePlayers(room: Room): void {
  const bodies = [...room.players.values()].filter((p) => p.alive);
  for (let i = 0; i < bodies.length; i++) {
    const a = bodies[i]!;
    for (let j = i + 1; j < bodies.length; j++) {
      const b = bodies[j]!;
      const dx = b.auth.pos.x - a.auth.pos.x;
      const dz = b.auth.pos.z - a.auth.pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 >= BODY_DISTANCE * BODY_DISTANCE) continue; // apart or touching
      let nx: number;
      let nz: number;
      let d: number;
      if (d2 < 1e-12) {
        // Perfectly stacked centres: separate along a fixed axis so the result
        // stays deterministic instead of depending on map order.
        nx = 1;
        nz = 0;
        d = 0;
      } else {
        d = Math.sqrt(d2);
        nx = dx / d;
        nz = dz / d;
      }
      const push = (BODY_DISTANCE - d) / 2;
      a.auth.pos.x -= nx * push;
      a.auth.pos.z -= nz * push;
      b.auth.pos.x += nx * push;
      b.auth.pos.z += nz * push;
      // Re-clamp both bodies: a push must never trap anyone inside a wall.
      resolveHorizontal(a.auth.pos);
      resolveHorizontal(b.auth.pos);
    }
  }
}