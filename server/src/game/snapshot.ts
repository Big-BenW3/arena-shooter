/**
 * Builds the per-tick snapshot broadcast to laptop clients. Keep it compact —
 * send only what clients need to render + interpolate (ARCHITECTURE §4/§5).
 */
import type { Snapshot, EntityState } from '@arena/shared';
import type { Room } from '../rooms/Room';

export function buildSnapshot(room: Room, tick: number): Snapshot {
  const entities: EntityState[] = [];
  for (const p of room.players.values()) {
    entities.push({
      id: p.id,
      character: p.character,
      pos: p.auth.pos,
      yaw: p.auth.yaw,
      weapon: p.auth.weapon,
      health: p.auth.health,
      flags: {
        dead: p.auth.health <= 0,
      },
    });
  }
  return { tick, time: Date.now(), entities };
}
