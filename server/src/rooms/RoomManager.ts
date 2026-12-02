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
    const room = new Room(code, this.maxPlayers, mode ?? 'ffa', this);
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