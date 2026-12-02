/**
 * Owns all rooms in this (single) process. Create/join/lookup/cleanup.
 * In-memory only. Periodically sweeps empty rooms past their TTL.
 */
import { ROOM } from '@arena/shared';
import { makeRoomCode } from '../util/ids';
import { Room } from './Room';

export class RoomManager {
  private readonly rooms = new Map<string, Room>();

  constructor(private readonly maxPlayers: number) {
    setInterval(() => this.sweep(), 30_000);
  }

  create(): Room {
    let code = makeRoomCode(ROOM.CODE_LENGTH);
    while (this.rooms.has(code)) code = makeRoomCode(ROOM.CODE_LENGTH);
    const room = new Room(code, this.maxPlayers);
    this.rooms.set(code, room);
    return room;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(code.toUpperCase());
  }

  remove(code: string): void {
    this.rooms.delete(code);
  }

  /** Drop empty rooms that have lingered past the TTL. */
  private sweep(): void {
    const now = Date.now();
    for (const [code, room] of this.rooms) {
      if (
        room.players.size === 0 &&
        room.emptySince !== null &&
        now - room.emptySince > ROOM.EMPTY_ROOM_TTL_MS
      ) {
        this.rooms.delete(code);
      }
    }
  }

  get activeRooms(): IterableIterator<Room> {
    return this.rooms.values();
  }
}
