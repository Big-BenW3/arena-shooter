/**
 * Per-player movement side-state: the horizontal velocity the simulation
 * integrates/steers, plus the two jump-feel timers.
 *
 * The wire `AuthState` is frozen, so this bookkeeping lives in a side table
 * keyed by player id (one table per room's Simulation). Ids that left the room
 * are pruned every tick, so the table can never grow unbounded.
 *
 * Timers are stored in SIMULATION TICKS, not wall-clock milliseconds, so a
 * replayed input sequence produces a bit-identical result (determinism).
 */

const NEVER = Number.NEGATIVE_INFINITY;

export interface MoveState {
  /** Horizontal velocity (units/s). Mutated in place by `moveAndCollide`. */
  vel: { x: number; z: number };
  /** Tick the player was last standing on the ground. Drives coyote time;
   *  NEVER while airborne, and reset to NEVER when a jump consumes it, so a
   *  jump can never chain into a second jump. */
  lastGroundTick: number;
  /** Tick a jump edge was last seen. Drives the jump buffer. */
  jumpBufferTick: number;
}

export class MoveStateTable {
  private readonly states = new Map<string, MoveState>();

  /** Get (or lazily create) the state for a player id. */
  get(id: string): MoveState {
    let s = this.states.get(id);
    if (!s) {
      s = { vel: { x: 0, z: 0 }, lastGroundTick: NEVER, jumpBufferTick: NEVER };
      this.states.set(id, s);
    }
    return s;
  }

  /** Drop ids that are no longer in the room (player swept / room emptied). */
  prune(liveIds: Iterable<string>): void {
    if (this.states.size === 0) return;
    const keep = new Set(liveIds);
    for (const id of [...this.states.keys()]) {
      if (!keep.has(id)) this.states.delete(id);
    }
  }

  /** Forget a player's momentum (respawn / rematch): the next `get` starts
   *  from rest, so a death never carries speed into the new life. */
  reset(id: string): void {
    this.states.delete(id);
  }
}