/**
 * Fixed-timestep driver. Steps every live room's simulation at the tick rate
 * and broadcasts snapshots (+ per-player acks) at the snapshot rate. One loop
 * for the whole process (single instance, MVP).
 */
import type { RoomManager } from '../rooms/RoomManager';
import { send } from '../ws/socket';

export class GameLoop {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastSnapshotAt = 0;

  constructor(
    private readonly rooms: RoomManager,
    private readonly tickRate: number,
    private readonly snapshotRate: number,
  ) {}

  start(): void {
    const tickMs = 1000 / this.tickRate;
    const snapshotMs = 1000 / this.snapshotRate;
    let last = performance.now();

    this.timer = setInterval(() => {
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;

      for (const room of this.rooms.activeRooms) {
        room.sim.step(dt);
      }

      if (now - this.lastSnapshotAt >= snapshotMs) {
        this.lastSnapshotAt = now;
        this.broadcastSnapshots();
      }
    }, tickMs);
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
