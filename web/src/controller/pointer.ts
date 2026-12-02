/**
 * Multi-touch pointer routing. Tracks active pointers by pointerId and routes
 * each to exactly one owner (joystick | look | a button) for its whole
 * lifetime, so move + look + button presses never cancel each other
 * (ARCHITECTURE §7). Uses Pointer Events + touch-action:none on the surface.
 */
export interface PointerSample {
  id: number;
  x: number;
  y: number;
}

export type Owner = 'joystick' | 'look' | string; // button ids are strings

export interface PointerRouter {
  /** Decide who owns a freshly-pressed pointer. */
  claim(p: PointerSample): Owner | null;
  onDown(owner: Owner, p: PointerSample): void;
  onMove(owner: Owner, p: PointerSample): void;
  onUp(owner: Owner, p: PointerSample): void;
}

export function attachPointerRouter(el: HTMLElement, router: PointerRouter): () => void {
  const owners = new Map<number, Owner>();

  const toSample = (e: PointerEvent): PointerSample => ({ id: e.pointerId, x: e.clientX, y: e.clientY });

  const down = (e: PointerEvent) => {
    e.preventDefault();
    const p = toSample(e);
    const owner = router.claim(p);
    if (owner === null) return;
    owners.set(e.pointerId, owner);
    el.setPointerCapture?.(e.pointerId);
    router.onDown(owner, p);
  };
  const move = (e: PointerEvent) => {
    const owner = owners.get(e.pointerId);
    if (owner === undefined) return;
    e.preventDefault();
    router.onMove(owner, toSample(e));
  };
  const up = (e: PointerEvent) => {
    const owner = owners.get(e.pointerId);
    if (owner === undefined) return;
    owners.delete(e.pointerId);
    router.onUp(owner, toSample(e));
  };

  el.addEventListener('pointerdown', down, { passive: false });
  el.addEventListener('pointermove', move, { passive: false });
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  // Safety: if the page is hidden / loses focus, release everything so no
  // button or movement sticks.
  const releaseAll = () => {
    for (const [id, owner] of owners) router.onUp(owner, { id, x: 0, y: 0 });
    owners.clear();
  };
  window.addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); });

  return () => {
    el.removeEventListener('pointerdown', down);
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
    window.removeEventListener('blur', releaseAll);
  };
}
