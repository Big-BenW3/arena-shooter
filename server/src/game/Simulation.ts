/**
 * Authoritative per-room simulation. The ONLY place positions, collisions,
 * firing, ammo, hits, damage and match results are decided. Clients predict
 * and interpolate but never dictate truth (ARCHITECTURE §4).
 *
 * This is a skeleton: movement integration + hooks are in place; real collision
 * and Rapier physics are marked TODO. Keep the fixed-timestep contract.
 */
import type { Snapshot } from '@arena/shared';
import type { Room } from '../rooms/Room';
import { applyFire } from './combat';
import { buildSnapshot } from './snapshot';

const MOVE_SPEED = 6; // units/sec (walk)
const SPRINT_MULT = 1.6;

export class Simulation {
  tick = 0;

  constructor(private readonly room: Room) {}

  /** Advance the world by dt seconds. Called by GameLoop at a fixed rate. */
  step(dt: number): void {
    if (this.room.phase !== 'live') return;
    this.tick++;

    for (const p of this.room.players.values()) {
      const inp = p.input;

      // --- look: apply accumulated deltas to yaw/pitch ---
      p.auth.yaw -= inp.look.dx;
      p.auth.pitch = clamp(p.auth.pitch - inp.look.dy, -1.4, 1.4);

      // --- movement: joystick axes relative to facing ---
      const speed = MOVE_SPEED * (inp.held.sprint ? SPRINT_MULT : 1);
      const sin = Math.sin(p.auth.yaw);
      const cos = Math.cos(p.auth.yaw);
      const mx = inp.move.x;
      const my = inp.move.y;
      // forward is -z in a typical right-handed setup; adjust to your renderer.
      p.auth.pos.x += (mx * cos + my * sin) * speed * dt;
      p.auth.pos.z += (my * cos - mx * sin) * speed * dt;

      // TODO: collision against arena geometry (Rapier). Clamp pos here.
      // TODO: jump + gravity on p.auth.pos.y using a one-shot 'jump' edge.

      // --- combat ---
      applyFire(this.room, p, inp, dt);

      // Reset per-frame look delta + one-shot edges once applied.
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

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
