/**
 * Controller input types. The phone produces an InputState each frame it
 * changes; the server consumes it. Held actions (move/look/auto-fire) are
 * continuous; one-shot actions (jump/reload/switch) are edge events that must
 * not be lost or repeated — hence the explicit one-shot action list.
 */

/** Continuous analog movement from the left joystick, each axis in [-1, 1]. */
export interface MoveAxes {
  /** Strafe: -1 left … +1 right. */
  x: number;
  /** Forward/back: -1 back … +1 forward. */
  y: number;
}

/** Look deltas (radians) accumulated since the last input message, from the
 *  right free-look surface. Applied by the server to yaw/pitch. */
export interface LookDelta {
  /** Yaw delta (horizontal). */
  dx: number;
  /** Pitch delta (vertical). */
  dy: number;
}

/** Continuous button holds (true while pressed). */
export interface HeldButtons {
  fire: boolean;
  sprint: boolean;
}

/** One-shot actions — fired once per press. Sent as a list of edges that
 *  occurred in this input frame so the server applies each exactly once. */
export const ONE_SHOT = ['jump', 'reload', 'switchWeapon', 'ability'] as const;
export type OneShotAction = (typeof ONE_SHOT)[number];

/**
 * A single controller input sample. `seq` is monotonically increasing per
 * connection and is echoed back in `ack` for client-side reconciliation.
 */
export interface InputState {
  /** Monotonic sequence number (ordering + reconciliation). */
  seq: number;
  /** Client timestamp (ms) — for latency measurement, not authority. */
  ts: number;
  move: MoveAxes;
  look: LookDelta;
  held: HeldButtons;
  /** One-shot edges that happened since the previous sample. */
  edges: OneShotAction[];
}

/** Zeroed input, useful as an initial/neutral value and after disconnect. */
export function neutralInput(seq = 0): InputState {
  return {
    seq,
    ts: 0,
    move: { x: 0, y: 0 },
    look: { dx: 0, dy: 0 },
    held: { fire: false, sprint: false },
    edges: [],
  };
}
