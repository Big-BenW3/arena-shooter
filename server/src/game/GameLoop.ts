/**
 * Fixed-timestep driver — a true accumulator, not "one variable-dt step per
 * interval".
 *
 * Each wake-up measures the elapsed wall time, adds it to an accumulator and
 * runs as many FIXED `dt = 1/tickRate` steps as fit. Leftover time is carried
 * into the next frame, and catch-up is clamped to MAX_CATCHUP steps so a long
 * GC pause / backgrounded tab can never spawn a burst of hundreds of ticks.
 * Snapshots are decoupled: they are emitted on their own accumulator at
 * `snapshotRate`.
 *
 * One loop for the whole process (single instance, MVP).
 */
import type { RoomManager } from '../rooms/RoomManager';
import { send } from '../ws/socket';

/** Max fixed steps per wake-up (labeled default: ~5). */
const MAX_CATCHUP = 5;
/** Never simulate more than this much wall time in one frame. */
const MAX_FRAME_SECONDS = 0.25;

export class GameLoop {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly rooms: RoomManager,
    private readonly tickRate: number,
    private readonly snapshotRate: number,
  ) {}

  start(): void {
    const dt = 1 / this.tickRate;
    const snapshotEvery = 1 / this.snapshotRate;
    // Poll faster than the tick so the accumulator can jitter-correct; the
    // simulation itself still only ever advances by whole fixed steps.
    const pollMs = Math.max(1, Math.round((dt * 1000) / 2));

    let last = performance.now();
    let acc = 0;
    let snapAcc = 0;

    this.timer = setInterval(() => {
      const now = performance.now();
      let frame = (now - last) / 1000;
      last = now;
      if (frame > MAX_FRAME_SECONDS) frame = MAX_FRAME_SECONDS;

      acc += frame;
      let steps = 0;
      while (acc >= dt && steps < MAX_CATCHUP) {
        for (const room of this.rooms.activeRooms) room.sim.step(dt);
        acc -= dt;
        steps++;
      }
      if (steps === MAX_CATCHUP) acc = 0; // drop the backlog, never spiral

      snapAcc += frame;
      if (snapAcc >= snapshotEvery) {
        snapAcc = 0;
        this.broadcastSnapshots();
      }
    }, pollMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private broadcastSnapshots(): void {
    for (const room of this.rooms.activeRooms) {
      if (room.phase !== 'live') continue;
      const snapshot = room.sim.snapshot();
      const snapMsg = { t: 'snapshot' as const, snapshot };
      for (const p of room.players.values()) {
        if (!p.laptop) continue;
        send(p.laptop, snapMsg);
        // Per-player reconciliation ack (the seq we've processed + auth state).
        send(p.laptop, { t: 'ack' as const, authState: p.auth });
      }
    }
  }
}