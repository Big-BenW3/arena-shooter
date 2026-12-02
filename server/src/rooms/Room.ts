/**
 * One room: a bag of players with a host, a phase, and an authoritative
 * simulation. In-memory only (MVP) — if the process restarts, the room is gone
 * and clients are told via `sessionEnded`.
 */
import type { LobbyState, MatchPhase, RoomMode, SessionEndedReason } from '@arena/shared';
import { Player } from './Player';
import { Simulation } from '../game/Simulation';
import type { PracticeDrill } from '../game/practice';
import { send } from '../ws/socket';
import { config } from '../config';
import type { RoomManager } from './RoomManager';

/** Labeled default (60s, env LAPTOP_GRACE): how long a dropped laptop keeps its
 *  player slot so it can resume (PROTOCOL: keep the player, show
 *  connected=false, then sweep on expiry). */
export const LAPTOP_GRACE_MS = config.laptopGraceMs;

export class Room {
  readonly code: string;
  readonly maxPlayers: number;
  hostId: string | null = null;
  phase: MatchPhase = 'lobby';
  /** How the room was created ('ffa' | 'duel' | 'practice'). */
  readonly mode: RoomMode;
  readonly players = new Map<string, Player>();
  readonly sim: Simulation;
  /** Practice-only drill (targets + bot). Spawned by `startMatch`; null in
   *  every ffa/duel room, so the snapshot stays compact elsewhere. */
  practice: PracticeDrill | null = null;
  /** Timestamp when the room became empty, for TTL cleanup. */
  emptySince: number | null = null;
  /** Round-robin spawn cursor (shared by initial placement + respawns). */
  spawnCursor = 0;

  constructor(
    code: string,
    maxPlayers: number,
    mode: RoomMode = 'ffa',
    private readonly manager?: RoomManager,
  ) {
    this.code = code;
    this.maxPlayers = maxPlayers;
    this.mode = mode;
    this.sim = new Simulation(this);
  }

  get full(): boolean {
    return this.players.size >= this.maxPlayers;
  }

  addPlayer(p: Player): void {
    if (this.players.size === 0) {
      this.hostId = p.id;
      p.host = true;
    }
    p.placeAtSpawn(this.spawnCursor++);
    this.players.set(p.id, p);
    this.emptySince = null;
  }

  removePlayer(playerId: string): void {
    const p = this.players.get(playerId);
    if (p) this.cancelGrace(p);
    this.players.delete(playerId);
    if (this.hostId === playerId) {
      // Labeled default: promote the next player (by join order) to host.
      const next = this.players.values().next().value as Player | undefined;
      this.hostId = next?.id ?? null;
      if (next) next.host = true;
    }
    if (this.players.size === 0) this.emptySince = Date.now();
  }

  /* ------------------------------ disconnect ------------------------------ */

  /** Start (or restart) the laptop-disconnect grace window for a player. */
  startLaptopGrace(playerId: string): void {
    const p = this.players.get(playerId);
    if (!p) return;
    this.cancelGrace(p);
    p.graceTimer = setTimeout(() => {
      p.graceTimer = null;
      this.expirePlayer(playerId);
    }, LAPTOP_GRACE_MS);
  }

  cancelGrace(p: Player): void {
    if (p.graceTimer !== null) {
      clearTimeout(p.graceTimer);
      p.graceTimer = null;
    }
  }

  /** Grace window expired: the laptop never came back, so the player is swept.
   *  Its controller (still paired, if any) is told the session is over, and its
   *  pairing + resume tokens are revoked so nothing stale can re-bind to it. */
  expirePlayer(playerId: string): void {
    const p = this.players.get(playerId);
    if (!p) return;
    this.endPlayerSockets(p, 'idleTimeout');
    this.manager?.revokePlayer(p.id);
    this.removePlayer(playerId);
    this.broadcastLobby();
  }

  /** Notify + drop every socket currently attached to a player. */
  endPlayerSockets(p: Player, reason: SessionEndedReason): void {
    if (p.laptop) {
      send(p.laptop, { t: 'sessionEnded', reason });
      try {
        p.laptop.close();
      } catch {
        /* already closing */
      }
      p.laptop = null;
    }
    if (p.controller) {
      send(p.controller, { t: 'sessionEnded', reason });
      try {
        p.controller.close();
      } catch {
        /* already closing */
      }
      p.controller = null;
    }
  }

  /* ------------------------------- broadcast ------------------------------ */

  toLobbyState(): LobbyState {
    return {
      roomCode: this.code,
      hostId: this.hostId ?? '',
      maxPlayers: this.maxPlayers,
      players: [...this.players.values()].map((p) => p.toStatus()),
      phase: this.phase,
      mode: this.mode,
    };
  }

  /** Push the current lobby to every connected laptop. */
  broadcastLobby(): void {
    const msg = { t: 'lobby' as const, lobby: this.toLobbyState() };
    for (const p of this.players.values()) {
      if (p.laptop) send(p.laptop, msg);
    }
  }

  /** Send a message to every connected laptop in the room. */
  broadcastLaptops(msg: unknown): void {
    for (const p of this.players.values()) {
      if (p.laptop) send(p.laptop, msg);
    }
  }
}