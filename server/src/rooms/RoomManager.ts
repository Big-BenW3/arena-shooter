/**
 * Owns all rooms in this (single) process. Create/join/lookup/cleanup.
 * In-memory only. Periodically sweeps empty rooms past their TTL.
 *
 * Also the single place that knows how to revoke a player's credentials
 * (pairing + resume tokens) when that player is swept, so a stale token can
 * never outlive the binding it points at.
 */
import { ROOM, type RoomMode } from '@arena/shared';
import { makeRoomCode } from '../util/ids';
import { Room } from './Room';

/** Labeled defaults (per-mode player caps):
 *   - 'ffa'      -> the configured MAX_PLAYERS (default 8);
 *   - 'duel'     -> a private 1v1 room holds exactly 2 laptops;
 *   - 'practice' -> a solo drill room holds exactly 1 laptop.
 *  A further laptop joining a full room is refused in dispatch.joinRoom with
 *  a mode-specific `room_full` error. */
export const DUEL_MAX_PLAYERS = 2;
export const PRACTICE_MAX_PLAYERS = 1;

export class RoomManager {
  private readonly rooms = new Map<string, Room>();

  constructor(
    private readonly maxPlayers: number,
    private readonly hooks?: {
      /** Revoke every credential minted for a player. */
      revokeForPlayer?: (playerId: string) => void;
      /** A room was deleted (empty past its TTL) — notify stragglers. */
      onRoomRemoved?: (roomCode: string) => void;
    },
  ) {
    setInterval(() => this.sweep(), 30_000);
  }

  create(mode?: RoomMode): Room {
    let code = makeRoomCode(ROOM.CODE_LENGTH);
    while (this.rooms.has(code)) code = makeRoomCode(ROOM.CODE_LENGTH);
    const cap =
      mode === 'duel'
        ? DUEL_MAX_PLAYERS
        : mode === 'practice'
          ? PRACTICE_MAX_PLAYERS
          : this.maxPlayers;
    const room = new Room(code, cap, mode ?? 'ffa', this);
    this.rooms.set(code, room);
    return room;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code.toUpperCase());
  }

  remove(code: string, notify = false): void {
    this.rooms.delete(code.toUpperCase());
    if (notify) this.hooks?.onRoomRemoved?.(code.toUpperCase());
  }

  revokePlayer(playerId: string): void {
    this.hooks?.revokeForPlayer?.(playerId);
  }

  /** Drop empty rooms that have lingered past the TTL. Anything still bound to
   *  a removed room is told `sessionEnded`/`roomClosed` by the onRoomRemoved
   *  hook wired up in index.ts. */
  private sweep(): void {
    const now = Date.now();
    for (const [code, room] of this.rooms) {
      if (
        room.players.size === 0 &&
        room.emptySince !== null &&
        now - room.emptySince > ROOM.EMPTY_ROOM_TTL_MS
      ) {
        this.rooms.delete(code);
        this.hooks?.onRoomRemoved?.(code);
      }
    }
  }

  get activeRooms(): IterableIterator<Room> {
    return this.rooms.values();
  }

  /** Test/inspection helper: number of live rooms. */
  get size(): number {
    return this.rooms.size;
  }
}