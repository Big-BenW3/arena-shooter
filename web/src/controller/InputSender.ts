/**
 * Builds and sends InputState at a fixed cadence. Coalesces look deltas and
 * one-shot edges accumulated since the last send so we never flood the socket
 * or build an unbounded backlog (ARCHITECTURE §4). Monotonic seq per send.
 */
import { RATES } from '@arena/shared';
import type { InputState } from '@arena/shared';
import type { Connection } from '../net/Connection';
import type { Joystick } from './Joystick';
import type { LookArea } from './LookArea';
import type { Buttons } from './Buttons';

export class InputSender {
  private seq = 1;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly conn: Connection,
    private readonly stick: Joystick,
    private readonly look: LookArea,
    private readonly buttons: Buttons,
  ) {}

  start() {
    const interval = 1000 / RATES.INPUT_MAX;
    this.timer = setInterval(() => this.flush(), interval);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private flush() {
    const lookDelta = this.look.drain();
    const edges = this.buttons.drainEdges();
    const held = this.buttons.held;
    const move = this.stick.axes;

    // Skip entirely-idle frames to save bandwidth, but always send a frame that
    // carries movement, an active look, held buttons or any one-shot edge.
    const idle =
      move.x === 0 && move.y === 0 &&
      lookDelta.dx === 0 && lookDelta.dy === 0 &&
      !held.fire && !held.sprint && edges.length === 0;
    if (idle) return;

    const input: InputState = {
      seq: this.seq++,
      ts: Date.now(),
      move,
      look: lookDelta,
      held,
      edges,
    };
    this.conn.send({ t: 'input', input });
  }
}
