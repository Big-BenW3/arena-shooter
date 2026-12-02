/**
 * A player identity within a room. Holds its two sockets (laptop game client
 * + phone controller), the latest controller input, and its authoritative
 * state owned by the simulation.
 *
 * Everything below `connected` is server-owned runtime state: no client ever
 * writes these values, they only arrive on the wire through `auth` /
 * `snapshot` / `ack`.
 */
import type {
  AuthState,
  CharacterId,
  InputState,
  PlayerStatus,
  WeaponId,
} from '@arena/shared';
import { neutralInput } from '@arena/shared';
import type { AppSocket } from '../ws/socket';
import { spawnAt } from '../game/arena';
import { fullAmmo, MAX_HEALTH, WEAPONS } from '../game/weapons';

export class Player {
  readonly id: string;
  name: string;
  character: CharacterId;
  host = false;
  ready = false;

  /** Laptop game-client socket (renders the game). */
  laptop: AppSocket | null = null;
  /** Phone controller socket (sends input). */
  controller: AppSocket | null = null;

  /** Origin header of the socket that created/joined this player — used to
   *  build the controller QR URL for THAT laptop's deployment origin. */
  origin: string | null = null;

  /** Most recently received controller input (applied by the simulation). */
  input: InputState = neutralInput();
  /** Highest input seq the simulation has applied. */
  appliedSeq = 0;

  /** Authoritative, server-owned state mirrored to the client in `ack`. */
  auth: AuthState;

  /* ------------------------- match / combat state ------------------------ */

  kills = 0;
  deaths = 0;
  /** False between death and respawn. */
  alive = true;
  /** Server time (ms) at which a dead player respawns. */
  respawnAt = 0;
  /** Vertical velocity (units/s). */
  velY = 0;
  /** True while standing on a surface (jump is edge-gated on this). */
  onGround = true;
  /** Per-weapon magazine contents, so switching never launders ammo. */
  ammo: Record<WeaponId, number> = fullAmmo();
  /** Seconds until the next shot is allowed. */
  fireCooldown = 0;
  /** Server time (ms) a reload completes at; 0 = not reloading. */
  reloadUntil = 0;
  /** One-shot VFX cues, consumed by the snapshot builder (exactly once). */
  vfx = { fired: false, hit: false };

  /** Pending 60s laptop-disconnect grace timer, if any. */
  graceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(id: string, name: string, character: CharacterId) {
    this.id = id;
    this.name = name;
    this.character = character;
    this.auth = {
      seq: 0,
      pos: { x: 0, y: 0, z: 0 },
      yaw: 0,
      pitch: 0,
      health: MAX_HEALTH,
      ammo: WEAPONS.pepper.mag,
      weapon: 'pepper',
    };
  }

  get connected(): boolean {
    return this.laptop !== null;
  }
  get controllerPaired(): boolean {
    return this.controller !== null;
  }

  /** Ammo of the currently equipped weapon (kept in sync with `auth.ammo`). */
  get magAmmo(): number {
    return this.ammo[this.auth.weapon];
  }

  syncAmmo(): void {
    this.auth.ammo = this.magAmmo;
  }

  /** Round-robin spawn placement (also used for respawns). */
  placeAtSpawn(index: number): void {
    const s = spawnAt(index);
    this.auth.pos.x = s.pos.x;
    this.auth.pos.y = s.pos.y;
    this.auth.pos.z = s.pos.z;
    this.auth.yaw = s.yaw;
    this.auth.pitch = 0;
    this.velY = 0;
    this.onGround = true;
  }

  /** Full reset used by `rematch`: scores, health, ammo, weapon, position and
   *  any queued input. */
  resetForMatch(spawnIndex: number): void {
    this.kills = 0;
    this.deaths = 0;
    this.ready = false;
    this.alive = true;
    this.respawnAt = 0;
    this.auth.health = MAX_HEALTH;
    this.auth.weapon = 'pepper';
    this.ammo = fullAmmo();
    this.syncAmmo();
    this.auth.seq = 0;
    this.auth.pitch = 0;
    this.appliedSeq = 0;
    this.fireCooldown = 0;
    this.reloadUntil = 0;
    this.vfx = { fired: false, hit: false };
    this.input = neutralInput();
    this.placeAtSpawn(spawnIndex);
  }

  /** Respawn after the 3s timer: fresh health, full magazines (labeled default:
   *  dying costs a life, not your ammo), next round-robin spawn point. The
   *  equipped weapon is kept, so a death never launders ammo across weapons. */
  respawn(spawnIndex: number): void {
    this.alive = true;
    this.respawnAt = 0;
    this.auth.health = MAX_HEALTH;
    this.ammo = fullAmmo();
    this.syncAmmo();
    this.fireCooldown = 0;
    this.reloadUntil = 0;
    this.velY = 0;
    this.onGround = true;
    this.placeAtSpawn(spawnIndex);
  }

  toStatus(): PlayerStatus {
    return {
      playerId: this.id,
      name: this.name,
      character: this.character,
      connected: this.connected,
      controllerPaired: this.controllerPaired,
      ready: this.ready,
      host: this.host,
    };
  }
}