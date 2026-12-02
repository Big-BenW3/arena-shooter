/**
 * Game HUD + overlays. Everything is plain DOM inside #hud (game.html); this
 * module only owns the wiring so main.ts stays about rendering.
 *
 * Readouts: crosshair (static, in HTML), health / ammo / weapon from the latest
 * ack, RTT + link quality (green <60ms, amber <150ms, red beyond), and the
 * countdown / results / session-ended overlays.
 *
 * Feedback: a hitmarker (own hit flag from the snapshot) and a damage vignette
 * (health dropped between acks) plus a low-health pulse. Both are one-shot CSS
 * animations retriggered per event; prefers-reduced-motion swaps the motion for
 * a plain static flash (see game.html).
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

/** Weapon accent colours — match the view-model silhouettes (ViewModel.ts). */
const WEAPON_COLOR: Record<WeaponId, string> = {
  pepper: '#ffd23f',
  thumper: '#ff7a2f',
  longshot: '#4aa3ff',
  hailstorm: '#ff5a52',
  boomer: '#5fbf5f',
};

/** Health at/below which the readout pulses. */
const LOW_HEALTH = 30;

const ENDED_REASON: Record<SessionEndedReason, string> = {
  serverRestart: 'The game server restarted — sessions cannot survive that. Start a new room.',
  roomClosed: 'This room was closed.',
  kicked: 'You were removed from the room.',
  idleTimeout: 'The session timed out from inactivity.',
};

/** Must match the animation durations in game.html. */
const HITMARKER_MS = 240;
const DAMAGE_MS = 460;
const COUNTDOWN_POP_MS = 400;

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
  private readonly hitmarkerEl = $('hitmarker');
  private readonly vignetteEl = $('vignette');
  /** Focus holder for overlays: buttons are real <button>s, so they already work
   *  with Tab/Enter/Space; this additionally MOVES focus to the primary action
   *  when an overlay opens and restores it on close, so a keyboard player never
   *  has to hunt for the button. */
  private lastFocus: HTMLElement | null = null;

  private lastVitals: Vitals | null = null;
  private hitTimer: ReturnType<typeof setTimeout> | null = null;
  private damageTimer: ReturnType<typeof setTimeout> | null = null;

  /** Latest authoritative ack values (null until the first ack). */
  get vitals(): Vitals | null {
    return this.lastVitals;
  }

  setVitals(v: Vitals): void {
    this.lastVitals = v;
    const health = Math.max(0, Math.round(v.health));
    this.healthEl.textContent = String(health);
    this.healthEl.classList.toggle('low', health <= LOW_HEALTH);
    const ammo = Math.max(0, Math.round(v.ammo));
    this.ammoEl.textContent = String(ammo);
    this.ammoEl.classList.toggle('empty', ammo === 0);
    this.weaponEl.textContent = WEAPON_LABEL[v.weapon] ?? v.weapon;
    this.weaponEl.style.setProperty('--wep', WEAPON_COLOR[v.weapon] ?? '#f4efe6');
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

  /* -------------------------------- feedback ------------------------------- */

  /** Your own shot connected (snapshot `flags.hit`). One-shot. */
  hitmarker(): void {
    if (this.hitTimer !== null) clearTimeout(this.hitTimer);
    this.hitTimer = restart(this.hitmarkerEl, HITMARKER_MS);
  }

  /** You took `amount` damage (health dropped between acks). One-shot; a bigger
   *  hit flashes harder. The low-health pulse itself lives in CSS on `.low`. */
  damage(amount: number): void {
    const k = Math.min(1, 0.3 + Math.max(0, amount) / 60);
    this.vignetteEl.style.setProperty('--hurt', k.toFixed(2));
    if (this.damageTimer !== null) clearTimeout(this.damageTimer);
    this.damageTimer = restart(this.vignetteEl, DAMAGE_MS);
  }

  /* ------------------------------- overlays ------------------------------- */

  showCountdown(n: number): void {
    if (n <= 0) {
      this.hideCountdown();
      return;
    }
    if (this.cdNumEl.textContent !== String(n)) {
      this.cdNumEl.textContent = String(n);
      restart(this.cdNumEl, COUNTDOWN_POP_MS);
    }
    this.countdownEl.hidden = false;
  }

  hideCountdown(): void {
    this.countdownEl.hidden = true;
    this.restoreFocus();
  }

  /** Remember the focused element before an overlay steals the screen. */
  private stashFocus(): void {
    if (this.lastFocus === null && document.activeElement instanceof HTMLElement) {
      this.lastFocus = document.activeElement;
    }
  }

  /** Move focus to the overlay's primary action (nothing to do if it is hidden,
   *  and never yank focus back once the user has moved it somewhere else —
   *  overlays are re-rendered from network frames, not just opened once). */
  private focusPrimary(btn: HTMLElement | null, scope?: HTMLElement): void {
    if (!btn || btn.hidden) return;
    if (scope && scope.contains(document.activeElement)) return;
    btn.focus();
  }

  /** Return focus to the page after the last overlay closes. */
  private restoreFocus(): void {
    const prev = this.lastFocus;
    this.lastFocus = null;
    if (prev && prev.isConnected) prev.focus();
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
    this.stashFocus();
    this.focusPrimary(this.rematchBtn, this.resultsEl);
  }

  hideResults(): void {
    this.resultsEl.hidden = true;
    this.restoreFocus();
  }

  onRematch(fn: () => void): void {
    this.rematchBtn.addEventListener('click', fn);
  }

  showEnded(reason: SessionEndedReason, opts: { canRetry: boolean }): void {
    this.endedTitleEl.textContent = 'Session ended';
    this.endedReasonEl.textContent = ENDED_REASON[reason] ?? 'The session ended.';
    this.endedRetryBtn.hidden = !opts.canRetry;
    this.endedEl.hidden = false;
    this.stashFocus();
    this.focusPrimary(this.endedRetryBtn, this.endedEl);
  }

  /** `resume_failed`: the single-flight token is spent, so there is no way back
   *  into this room from this page — offer the lobby. */
  showExpired(): void {
    this.endedTitleEl.textContent = 'Session expired';
    this.endedReasonEl.textContent =
      'This room session is no longer valid. Go back to the lobby to create or join a room.';
    this.endedRetryBtn.hidden = true;
    this.endedEl.hidden = false;
    this.stashFocus();
    // The only way out is the lobby button, which main.ts owns the handler for.
    this.focusPrimary($('ended-lobby'), this.endedEl);
  }

  onRetry(fn: () => void): void {
    this.endedRetryBtn.addEventListener('click', fn);
  }
}

/** Retrigger a one-shot CSS animation on `el`: drop the class, force a reflow so
 *  the browser restarts the animation, then clear the class after `ms`. Returns
 *  the timeout handle (callers clear it when a new event arrives). */
function restart(el: HTMLElement, ms: number): ReturnType<typeof setTimeout> {
  el.classList.remove('on');
  void el.offsetWidth; // reflow: replay the animation from frame 0
  el.classList.add('on');
  return setTimeout(() => el.classList.remove('on'), ms);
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