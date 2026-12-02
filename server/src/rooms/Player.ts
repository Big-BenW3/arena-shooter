/**
 * A player identity within a room. Holds its two sockets (laptop game client
 * + phone controller), the latest controller input, and its authoritative
 * state owned by the simulation.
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

  /** Most recently received controller input (applied by the simulation). */
  input: InputState = neutralInput();
  /** Highest input seq the simulation has applied. */
  appliedSeq = 0;

  /** Authoritative, server-owned state. */
  auth: AuthState;

  constructor(id: string, name: string, character: CharacterId) {
    this.id = id;
    this.name = name;
    this.character = character;
    this.auth = {
      seq: 0,
      pos: { x: 0, y: 0, z: 0 },
      yaw: 0,
      pitch: 0,
      health: 100,
      ammo: 30,
      weapon: 'pepper' as WeaponId,
    };
  }

  get connected(): boolean {
    return this.laptop !== null;
  }
  get controllerPaired(): boolean {
    return this.controller !== null;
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
