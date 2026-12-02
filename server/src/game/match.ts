/**
 * Match lifecycle: countdown, live, results, rematch.
 *
 * Phase rules (server-authoritative, never client-driven):
 *   lobby -> countdown (host `startMatch`) -> live -> results
 *   results -> countdown (host `rematch`) -> live -> …
 *
 * A match ends on the 180s time limit or the first player to 25 kills
 * (labeled defaults; Phase C retunes).
 */
import type { ScoreEntry } from '@arena/shared';
import { ROOM } from '@arena/shared';
import type { Room } from '../rooms/Room';
import { send } from '../ws/socket';
import { config } from '../config';

/** Match length (ms). */
export const MATCH_DURATION_MS = config.matchDurationMs;
/** Kills needed to win. */
export const KILL_LIMIT = config.killLimit;

export function buildScores(room: Room): ScoreEntry[] {
  return [...room.players.values()]
    .map((p) => ({
      playerId: p.id,
      name: p.name,
      character: p.character,
      kills: p.kills,
      deaths: p.deaths,
      // score = kills*100 - deaths*25, floored at 0.
      score: Math.max(0, p.kills * 100 - p.deaths * 25),
    }))
    .sort((a, b) => b.score - a.score || b.kills - a.kills || a.name.localeCompare(b.name));
}

/** Host started (or re-started) a match: reset the clock and count down. */
export function startMatch(room: Room): void {
  room.sim.matchTimeLeftMs = MATCH_DURATION_MS;
  startCountdown(room);
}

/** 5..1 countdown, then go live. */
export function startCountdown(room: Room): void {
  room.phase = 'countdown';
  room.broadcastLobby();
  let n = ROOM.COUNTDOWN_FROM;
  const tick = () => {
    if (room.phase !== 'countdown') return; // cancelled by a reset/rematch
    const msg = { t: 'countdown' as const, n };
    for (const p of room.players.values()) {
      if (p.laptop) send(p.laptop, msg);
      if (p.controller) send(p.controller, msg);
    }
    if (n <= 0) {
      room.phase = 'live';
      room.broadcastLobby();
      return;
    }
    n--;
    setTimeout(tick, 1000);
  };
  tick();
}

/** End the match: results to every laptop, phase 'results'. */
export function endMatch(room: Room): void {
  if (room.phase !== 'live') return;
  room.phase = 'results';
  room.broadcastLaptops({ t: 'results', scores: buildScores(room) });
  room.broadcastLobby();
}

/** Host-only rematch from the results screen: wipe the scoreboard and restart. */
export function rematch(room: Room): void {
  let i = room.spawnCursor;
  for (const p of room.players.values()) {
    p.resetForMatch(i++);
  }
  startMatch(room);
}