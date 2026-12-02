/**
 * Authoritative per-room simulation. The ONLY place positions, collisions,
 * firing, ammo, hits, damage and match results are decided. Clients predict
 * and interpolate but never dictate truth (ARCHITECTURE §4).
 *
 * Stepped by GameLoop at a FIXED timestep — `dt` is always 1/tickRate seconds.
 */
import type { Snapshot } from '@arena/shared';
import type { Room } from '../rooms/Room';
import { updateCombat } from './combat';
import { buildSnapshot } from './snapshot';
import { endMatch, KILL_LIMIT, MATCH_DURATION_MS } from './match';
import { groundHeightAt, resolveHorizontal } from './arena';
import { CONTROLLER } from '@arena/shared';

/* ------------------- frozen movement defaults (Phase A) ------------------- */
const WALK_SPEED = 6; // units/sec
const SPRINT_MULT = 1.6;
const JUMP_VELOCITY = 6.5;
const GRAVITY = 20; // units/sec^2
const PITCH_MIN = CONTROLLER.PITCH_MIN; // ±1.4 rad
const PITCH_MAX = CONTROLLER.PITCH_MAX;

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

export class Simulation {
  tick = 0;
  /** Milliseconds of match time left; only counts down while `live`. */
  matchTimeLeftMs = MATCH_DURATION_MS;
  readonly killLimit = KILL_LIMIT;

  constructor(private readonly room: Room) {}

  /** Advance the world by a FIXED dt seconds. Called by GameLoop only. */
  step(dt: number): void {
    if (this.room.phase !== 'live') return;

    const now = Date.now();
    this.tick++;
    this.matchTimeLeftMs -= dt * 1000;
    if (this.matchTimeLeftMs <= 0) {
      endMatch(this.room);
      return;
    }

    for (const p of this.room.players.values()) {
      if (this.room.phase !== 'live') break; // the match ended mid-tick

      // --- death / respawn ---
      if (!p.alive) {
        // Nothing accumulates while dead: no phantom look spin, no queued edge
        // firing the instant the player comes back.
        p.input.look.dx = 0;
        p.input.look.dy = 0;
        p.input.edges = [];
        if (now >= p.respawnAt) p.respawn(this.room.spawnCursor++);
        continue;
      }

      const inp = p.input;

      // --- look: apply the deltas accumulated from every input message that
      // arrived since the last tick (accumulation, never overwrite) ---
      p.auth.yaw = wrapYaw(p.auth.yaw - inp.look.dx);
      p.auth.pitch = clamp(p.auth.pitch - inp.look.dy, PITCH_MIN, PITCH_MAX);

      // --- movement: joystick axes in the player's local frame ---
      const speed = WALK_SPEED * (inp.held.sprint ? SPRINT_MULT : 1);
      const sin = Math.sin(p.auth.yaw);
      const cos = Math.cos(p.auth.yaw);
      // forward = (-sin, 0, -cos) i.e. -z at yaw 0; right = (cos, 0, -sin).
      const vx = (inp.move.x * cos - inp.move.y * sin) * speed;
      const vz = (-inp.move.x * sin - inp.move.y * cos) * speed;
      p.auth.pos.x += vx * dt;
      p.auth.pos.z += vz * dt;

      // --- collision: analytic push-out, then vertical ground snapping ---
      resolveHorizontal(p.auth.pos);
      const ground = groundHeightAt(p.auth.pos);

      if (inp.edges.includes('jump') && p.onGround) {
        p.velY = JUMP_VELOCITY;
        p.onGround = false;
      }
      p.velY -= GRAVITY * dt;
      p.auth.pos.y += p.velY * dt;
      if (p.auth.pos.y <= ground) {
        p.auth.pos.y = ground; // standing on the platform raises y to 0.5
        p.velY = 0;
        p.onGround = true;
      } else {
        p.onGround = false;
      }

      // --- combat: cadence, ammo, hitscan, damage, deaths ---
      updateCombat(this.room, p, dt, now);

      // Reset per-tick look deltas + one-shot edges: each accumulated edge is
      // applied exactly once, no matter how many input messages it took.
      inp.look.dx = 0;
      inp.look.dy = 0;
      inp.edges = [];

      // Record what seq we've applied for this player's reconciliation ack.
      p.appliedSeq = inp.seq;
      p.auth.seq = inp.seq;
    }
  }

  snapshot(): Snapshot {
    return buildSnapshot(this.room, this.tick);
  }
}