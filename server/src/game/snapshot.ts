/**
 * Builds the per-tick snapshot broadcast to laptop clients. Keep it compact —
 * send only what clients need to render + interpolate (ARCHITECTURE §4/§5).
 *
 * VFX flags are one-shot: they are emitted for exactly the snapshot AFTER the
 * event and then cleared, so a jump/muzzle flash/hit marker is shown once and
 * never repeated. Clearing happens here because one build == one broadcast.
 *
 * Every entity carries `kind` ('player' | 'target' | 'bot'). Practice drill
 * entities (targets + bot) are appended AFTER the players and only exist in
 * practice rooms — everywhere else the snapshot is exactly as compact as
 * before, because `room.practice` is null.
 */
import type { Snapshot, EntityState } from '@arena/shared';
import type { Room } from '../rooms/Room';
import { BOT_CHARACTER, DRILL_WEAPON, TARGET_CHARACTER } from './practice';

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
      kind: 'player',
      flags: {
        firing: p.vfx.fired,
        hit: p.vfx.hit,
        dead: !p.alive || p.auth.health <= 0,
      },
    });
    p.vfx.fired = false;
    p.vfx.hit = false;
  }

  const drill = room.practice;
  if (drill) {
    for (const t of drill.targets) {
      entities.push({
        id: t.id,
        character: TARGET_CHARACTER,
        pos: { x: t.pos.x, y: t.pos.y, z: t.pos.z },
        yaw: t.yaw,
        weapon: DRILL_WEAPON,
        health: t.health,
        kind: 'target',
        // A destroyed board stays in the world (shown dead) until it
        // respawns ~2s later at its spawn — the drill reads as endless.
        flags: { hit: t.vfxHit, dead: t.health <= 0 },
      });
      t.vfxHit = false;
    }
    for (const bot of drill.bots) {
      entities.push({
        id: bot.id,
        character: BOT_CHARACTER,
        pos: { x: bot.pos.x, y: bot.pos.y, z: bot.pos.z },
        yaw: bot.yaw,
        weapon: DRILL_WEAPON,
        health: bot.health,
        kind: 'bot',
        flags: { firing: bot.vfxFired, hit: bot.vfxHit, dead: !bot.alive },
      });
      bot.vfxHit = false;
      bot.vfxFired = false;
    }
  }

  return { tick, time: Date.now(), entities };
}