/**
 * Server-clock alignment. Snapshot.time is stamped on the SERVER's clock
 * (Date.now() over there), while the renderer runs on the laptop's local
 * Date.now(). Remote interpolation needs both values in one time domain, so we
 * estimate an offset: serverMs ≈ localMs + offset.
 *
 * The estimate has two inputs:
 *  - RTT from the ping/pong echo (half of it is spent before the server even
 *    sees the request), smoothed so one bad sample can't jerk the renderer;
 *  - every snapshot's arrival: at local arrival time `t`, the server clock was
 *    roughly `snapshot.time + rtt/2` (the snapshot was built rtt/2 ago).
 *
 * Offset changes are clamped per sample and smoothed, so remotes never
 * teleport when the estimate jumps (a tab wake, a GC pause, a clock step).
 */

/** Remote entities render this far behind the newest snapshot (ms). */
export const INTERP_BUFFER_MS = 100;

/** Max offset correction applied per snapshot (ms) — keeps motion continuous. */
const MAX_OFFSET_STEP_MS = 15;
/** Above this difference we assume a clock/tab change and re-anchor outright. */
const REANCHOR_THRESHOLD_MS = 500;

export class ClockSync {
  /** serverMs - localMs. */
  private offset = 0;
  private anchored = false;

  /** Smoothed round-trip time (ms), 0 until the first pong. */
  rtt = 0;

  /** Feed an RTT sample (ms) — called when a `pong` comes back. */
  observeRtt(sample: number): void {
    if (!Number.isFinite(sample) || sample < 0) return;
    this.rtt = this.rtt ? this.rtt * 0.8 + sample * 0.2 : sample;
  }

  /** Feed a freshly received snapshot (server clock stamp). */
  observeSnapshot(serverTime: number): void {
    if (!Number.isFinite(serverTime)) return;
    const localNow = Date.now();
    const sample = serverTime + this.rtt / 2 - localNow;
    if (!this.anchored || Math.abs(sample - this.offset) > REANCHOR_THRESHOLD_MS) {
      this.offset = sample;
      this.anchored = true;
      return;
    }
    const step = Math.max(-MAX_OFFSET_STEP_MS, Math.min(MAX_OFFSET_STEP_MS, sample - this.offset));
    this.offset += step;
  }

  /** Current offset estimate (serverMs - localMs). Exposed for the HUD. */
  get offsetMs(): number {
    return this.offset;
  }

  /** The render time for remote interpolation, in the server clock domain. */
  serverNow(): number {
    return Date.now() + this.offset - INTERP_BUFFER_MS;
  }
}