/**
 * Game HUD + overlays. Everything is plain DOM inside #hud (game.html); this
 * module only owns the wiring so main.ts stays about rendering.
 *
 * Readouts: crosshair (static, in HTML), health / ammo / weapon from the latest
 * ack, RTT + link quality (green <60ms, amber <150ms, red beyond), and the
 * countdown / results / session-ended overlays.
 */
import type { ScoreEntry, SessionEndedReason, WeaponId } from '@arena/shared';

const $ = (id: string): HTMLElement => document.getElementById(id)!;

/** RTT thresholds (ms) for the link-quality dot. */
const GOOD_MS = 60;
const OK_MS = 150;

const WEAPON_LABEL: Record<WeaponId, string> = {
  pepper: 'Pepper',
  thumper: 'Thumper',
  longshot: 'Longshot',
  hailstorm: 'Hailstorm',
  boomer: 'Boomer',
};

const ENDED_REASON: Record<SessionEndedReason, string> = {
  serverRestart: 'The game server restarted — sessions cannot survive that. Start a new room.',
  roomClosed: 'This room was closed.',
  kicked: 'You were removed from the room.',
  idleTimeout: 'The session timed out from inactivity.',
};

export interface Vitals {
  health: number;
  ammo: number;
  weapon: WeaponId;
}

export class Hud {
  private readonly healthEl = $('health');
  private readonly ammoEl = $('ammo');
  private readonly weaponEl = $('weapon');
  private readonly rttEl = $('rtt');
  private readonly dotEl = $('net-dot');
  private readonly statusEl = $('status');
  private readonly countdownEl = $('overlay-countdown');
  private readonly cdNumEl = $('cd-n');
  private readonly resultsEl = $('overlay-results');
  private readonly resultsListEl = $('results-list');
  private readonly resultsNoteEl = $('results-note');
  private readonly rematchBtn = $('results-rematch') as HTMLButtonElement;
  private readonly endedEl = $('overlay-ended');
  private readonly endedTitleEl = $('ended-title');
  private readonly endedReasonEl = $('ended-reason');
  private readonly endedRetryBtn = $('ended-retry') as HTMLButtonElement;

  private lastVitals: Vitals | null = null;

  /** Latest authoritative ack values (null until the first ack). */
  get vitals(): Vitals | null {
    return this.lastVitals;
  }

  setVitals(v: Vitals): void {
    this.lastVitals = v;
    this.healthEl.textContent = String(Math.max(0, Math.round(v.health)));
    this.healthEl.classList.toggle('low', v.health <= 30);
    this.ammoEl.textContent = String(Math.max(0, Math.round(v.ammo)));
    this.weaponEl.textContent = WEAPON_LABEL[v.weapon] ?? v.weapon;
  }

  /** Link readout. `null` = no sample yet (still connecting); `stale` = the
   *  socket is down so the last sample is no longer meaningful. */
  setRtt(ms: number | null, stale = false): void {
    if (ms === null || !Number.isFinite(ms)) {
      this.rttEl.textContent = '-- ms';
      this.dotEl.className = 'dot unknown';
      return;
    }
    const shown = Math.round(ms);
    this.rttEl.textContent = stale ? `${shown} ms (lost)` : `${shown} ms`;
    this.dotEl.className =
      `dot ${stale ? 'unknown' : shown < GOOD_MS ? 'good' : shown < OK_MS ? 'ok' : 'bad'}`;
  }

  setStatus(text: string): void {
    this.statusEl.textContent = text;
  }

  /* ------------------------------- overlays ------------------------------- */

  showCountdown(n: number): void {
    if (n <= 0) {
      this.hideCountdown();
      return;
    }
    this.cdNumEl.textContent = String(n);
    this.countdownEl.hidden = false;
  }

  hideCountdown(): void {
    this.countdownEl.hidden = true;
  }

  showResults(scores: ScoreEntry[], opts: { isHost: boolean; localId: string }): void {
    const ranked = [...scores].sort((a, b) => b.score - a.score || b.kills - a.kills);
    this.resultsListEl.replaceChildren(...ranked.map((s, i) => {
      const li = document.createElement('li');
      if (s.playerId === opts.localId) li.className = 'me';
      li.replaceChildren(
        text(`#${i + 1}`),
        text(s.name, 'name'),
        text(`${s.character}`, 'char'),
        text(`${s.kills}/${s.deaths}`, 'kd'),
        text(String(s.score), 'score'),
      );
      return li;
    }));
    this.rematchBtn.hidden = !opts.isHost;
    this.resultsNoteEl.textContent = opts.isHost
      ? 'Start another round?'
      : 'Waiting for the host to start a rematch…';
    this.resultsEl.hidden = false;
  }

  hideResults(): void {
    this.resultsEl.hidden = true;
  }

  onRematch(fn: () => void): void {
    this.rematchBtn.addEventListener('click', fn);
  }

  showEnded(reason: SessionEndedReason, opts: { canRetry: boolean }): void {
    this.endedTitleEl.textContent = 'Session ended';
    this.endedReasonEl.textContent = ENDED_REASON[reason] ?? 'The session ended.';
    this.endedRetryBtn.hidden = !opts.canRetry;
    this.endedEl.hidden = false;
  }

  /** `resume_failed`: the single-flight token is spent, so there is no way back
   *  into this room from this page — offer the lobby. */
  showExpired(): void {
    this.endedTitleEl.textContent = 'Session expired';
    this.endedReasonEl.textContent =
      'This room session is no longer valid. Go back to the lobby to create or join a room.';
    this.endedRetryBtn.hidden = true;
    this.endedEl.hidden = false;
  }

  onRetry(fn: () => void): void {
    this.endedRetryBtn.addEventListener('click', fn);
  }
}

function text(content: string, cls?: string): HTMLElement {
  const el = document.createElement('span');
  // textContent (never innerHTML) — a player name is untrusted input.
  el.textContent = content;
  if (cls) el.className = cls;
  return el;
}

/** Scores arrive as data and go straight into text nodes (`text()` sets
 *  textContent), so nothing is ever parsed as HTML. */