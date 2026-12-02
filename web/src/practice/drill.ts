/**
 * Practice drill scoreboard (HUD side).
 *
 * Every number here is derived from the SERVER's snapshot flags, never from a
 * local guess: a `kind:'target'` entity whose one-shot `flags.hit` edge fires in
 * this frame is a confirmed hit (server-authoritative), and a board whose
 * `health` drops to 0 is a board downed. Respawned boards simply become
 * hittable again.
 */
const $ = (id: string): HTMLElement => document.getElementById(id)!;

/** Points per drill event (labeled defaults — a drill is a scoreboard, not a
 *  match, so the numbers can be tuned freely). */
const POINTS_HIT = 100;
const POINTS_DOWN = 250;

export class DrillPanel {
  private readonly scoreEl = $('drill-score');
  private readonly hitsEl = $('drill-hits');
  private readonly downEl = $('drill-down');

  private score = 0;
  private hits = 0;
  private down = 0;

  /** A confirmed target hit. */
  addHit(): void {
    this.hits += 1;
    this.score += POINTS_HIT;
    this.render();
  }

  /** A board was destroyed (it respawns ~2 s later). */
  addDown(): void {
    this.down += 1;
    this.score += POINTS_DOWN;
    this.render();
  }

  private render(): void {
    this.scoreEl.textContent = String(this.score);
    this.hitsEl.textContent = `${this.hits} ${this.hits === 1 ? 'hit' : 'hits'}`;
    this.downEl.textContent = `${this.down} down`;
  }
}