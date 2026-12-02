/**
 * Builds the per-tick snapshot broadcast to laptop clients. Keep it compact —
 * send only what clients need to render + interpolate (ARCHITECTURE §4/§5).
 *
 * VFX flags are one-shot: they are emitted for exactly the snapshot AFTER the
 * event and then cleared, so a jump/muzzle flash/hit marker is shown once and
 * never repeated. Clearing happens here because one build == one broadcast.
 */
import type { Snapshot, EntityState } from '@arena/shared';
import type { Room } from '../rooms/Room';

export function buildSnapshot(room: Room, tick: number): Snapshot {
  const entities: EntityState[] = [];
  for (const p of room.players.values()) {
    entities.push({
      id: p.id,
      character: p.character,
      pos: { x: p.auth.pos.x, y: p.auth.pos.y, z: p.auth.pos.z },
      yaw: p.auth.yaw,
      weapon: p.auth.weapon,
      health: p.auth.health,
      flags: {
        firing: p.vfx.fired,
        hit: p.vfx.hit,
        dead: !p.alive || p.auth.health <= 0,
      },
    });
    p.vfx.fired = false;
    p.vfx.hit = false;
  }
  return { tick, time: Date.now(), entities };
}