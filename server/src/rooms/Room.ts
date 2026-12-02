/**
 * One room: a bag of players with a host, a phase, and an authoritative
 * simulation. In-memory only (MVP) — if the process restarts, the room is gone
 * and clients are told via `sessionEnded`.
 */
import type { LobbyState, MatchPhase } from '@arena/shared';
import { Player } from './Player';
import { Simulation } from '../game/Simulation';
import { send } from '../ws/socket';

export class Room {
  readonly code: string;
  readonly maxPlayers: number;
  hostId: string | null = null;
  phase: MatchPhase = 'lobby';
  readonly players = new Map<string, Player>();
  readonly sim: Simulation;
  /** Timestamp when the room became empty, for TTL cleanup. */
  emptySince: number | null = null;

  constructor(code: string, maxPlayers: number) {
    this.code = code;
    this.maxPlayers = maxPlayers;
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
    this.players.set(p.id, p);
    this.emptySince = null;
  }

  removePlayer(playerId: string): void {
    this.players.delete(playerId);
    if (this.hostId === playerId) {
      // OPEN DECISION: host transfer. Default: promote the next player.
      const next = this.players.values().next().value as Player | undefined;
      this.hostId = next?.id ?? null;
      if (next) next.host = true;
    }
    if (this.players.size === 0) this.emptySince = Date.now();
  }

  toLobbyState(): LobbyState {
    return {
      roomCode: this.code,
      hostId: this.hostId ?? '',
      maxPlayers: this.maxPlayers,
      players: [...this.players.values()].map((p) => p.toStatus()),
      phase: this.phase,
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
