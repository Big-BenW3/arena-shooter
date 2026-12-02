/**
 * World snapshot types — what the server broadcasts to laptop clients each
 * snapshot tick. Clients interpolate remote entities between the two most
 * recent snapshots and reconcile their own predicted state against `ack`.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Identifies which character skin / variant to render (cosmetic-only). */
export type CharacterId = 'pip' | 'chonk' | 'bolt' | 'biscuit';

/** Identifies the equipped weapon (drives view model + remote weapon). */
export type WeaponId = 'pepper' | 'thumper' | 'longshot' | 'hailstorm' | 'boomer';

/** What a snapshot entity IS. 'player' is a paired opponent; 'target' is a
 *  practice drill board; 'bot' is the practice sparring bot. */
export type EntityKind = 'player' | 'target' | 'bot';

/** Per-entity state as seen in a snapshot. Kept compact; extend as needed. */
export interface EntityState {
  id: string;
  character: CharacterId;
  pos: Vec3;
  /** Yaw in radians (facing). Pitch is local-only for remotes if not needed. */
  yaw: number;
  weapon: WeaponId;
  health: number;
  /** What this entity is. Optional so older clients keep working; servers
   *  always set it (defaults to 'player'). */
  kind?: EntityKind;
  /** Transient flags for VFX cues (muzzle flash, hit, respawn). */
  flags?: {
    firing?: boolean;
    hit?: boolean;
    dead?: boolean;
  };
}

/** One broadcast frame of the world. */
export interface Snapshot {
  tick: number;
  /** Server time (ms) the snapshot represents — used for interpolation. */
  time: number;
  entities: EntityState[];
}

/**
 * Authoritative state of the *local* player, returned with an `ack` so the
 * client can reconcile its prediction against the input `seq` the server has
 * processed up to.
 */
export interface AuthState {
  /** Last input seq the server has applied for this player. */
  seq: number;
  pos: Vec3;
  yaw: number;
  pitch: number;
  health: number;
  ammo: number;
  weapon: WeaponId;
}

/** Match phase broadcast to all clients. */
export type MatchPhase = 'lobby' | 'countdown' | 'live' | 'results';
