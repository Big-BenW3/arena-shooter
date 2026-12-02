/**
 * Builds and sends InputState at a fixed cadence (fixed-rate, never faster than
 * `RATES.INPUT_MAX`). Coalesces look deltas and one-shot edges accumulated
 * since the last send so we never flood the socket or build an unbounded
 * backlog (ARCHITECTURE §4).
 *
 * `seq` is created ONCE when this sender is constructed and is NEVER reset —
 * not on `stop()`/`start()`, not after a reconnect. The server drops frames
 * whose `seq` is <= the last one it applied, so restarting at 1 would make the
 * whole next reconnect unusable (the player appears frozen while the phone
 * looks dead). A reconnect must therefore keep counting upward, which it does
 * because the counter lives outside the timer this class owns.
 */
import { RATES } from '@arena/shared';
import type { InputState } from '@arena/shared';
import type { Connection } from '../net/Connection';
import type { Joystick } from './Joystick';
import type { LookArea } from './LookArea';
import type { Buttons } from './Buttons';

/** Where to send frames. A provider (not a fixed reference) because the phone
 *  dials a BRAND NEW connection every time the user hits RETRY, and a sender
 *  holding the retired one would keep pumping into a dead socket. */
export type ConnectionProvider = () => Connection;

export class InputSender {
  private seq = 1;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** True when the last frame we actually SENT carried any activity. The idle
   *  skip must never swallow the release edge: after activity stops we emit
   *  exactly ONE all-neutral frame so the server's merged input decays back to
   *  rest. Without it the last held/move state latches on the server forever
   *  (fire released with no other input → stuck auto-fire; stick stranded
   *  after a button re-layout). Reset on stop() so a re-pair after a drop also
   *  clears whatever held state survived on the server. */
  private lastSentActive = false;

  constructor(
    private readonly conn: ConnectionProvider,
    private readonly stick: Joystick,
    private readonly look: LookArea,
    private readonly buttons: Buttons,
  ) {}

  /** Begin pumping input. Idempotent: a second `welcome` (resume after a drop)
   *  must not stack a second timer on the first one. */
  start() {
    if (this.timer) return;
    const interval = 1000 / RATES.INPUT_MAX;
    this.timer = setInterval(() => this.flush(), interval);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.lastSentActive = false;
  }

  private flush() {
    const lookDelta = this.look.drain();
    const edges = this.buttons.drainEdges();
    const held = this.buttons.held;
    const move = this.stick.axes;

    // Skip entirely-idle frames to save bandwidth, but always send a frame that
    // carries movement, an active look, held buttons or any one-shot edge —
    // AND always send the single all-neutral frame that follows the last
    // active one, so nothing latches on the server.
    const idle =
      move.x === 0 && move.y === 0 &&
      lookDelta.dx === 0 && lookDelta.dy === 0 &&
      !held.fire && !held.sprint && edges.length === 0;
    if (idle && !this.lastSentActive) return;
    this.lastSentActive = !idle;

    const input: InputState = {
      seq: this.seq++,
      ts: Date.now(),
      move,
      look: lookDelta,
      held,
      edges,
    };
    // The provider always returns the LIVE connection; a retired one would
    // silently swallow every frame while the phone thought it was playing.
    this.conn().send({ t: 'input', input });
  }
}
