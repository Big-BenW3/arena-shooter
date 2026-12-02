/**
 * Multi-touch pointer routing. Tracks active pointers by pointerId and routes
 * each to exactly one owner (joystick | look | a button) for its whole
 * lifetime, so move + look + button presses never cancel each other
 * (ARCHITECTURE §7). Uses Pointer Events + touch-action:none on the surface.
 *
 * Two invariants make simultaneous controls work:
 *  1. **Ownership is decided once, on pointerdown**, and is sticky for the
 *     life of that pointerId. A look drag that starts on the right and drifts
 *     left keeps looking; a thumb that lands on FIRE never grabs the joystick.
 *  2. **Every exit releases its owner** — pointerup, pointercancel, lost
 *     capture, page hide, window blur, and the caller's explicit releaseAll()
 *     when the socket drops. There is no path that leaves a button held.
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

/** What `attachPointerRouter` hands back. */
export interface PointerRouterHandle {
  /** Release every tracked pointer (blur / pagehide / rotate / socket close). */
  releaseAll(): void;
  /** Detach every listener. */
  detach(): void;
}

export function attachPointerRouter(el: HTMLElement, router: PointerRouter): PointerRouterHandle {
  const owners = new Map<number, Owner>();

  const toSample = (e: PointerEvent): PointerSample => ({ id: e.pointerId, x: e.clientX, y: e.clientY });

  /** Route a single pointer's exit. The FIRST exit wins: pointerup is followed
   *  by lostpointercapture, and pointercancel may arrive instead of either. */
  const release = (id: number) => {
    const owner = owners.get(id);
    if (owner === undefined) return;
    owners.delete(id);
    router.onUp(owner, { id, x: 0, y: 0 });
  };
  const releasePointer = (e: PointerEvent) => release(e.pointerId);

  const down = (e: PointerEvent) => {
    e.preventDefault();
    const p = toSample(e);
    const owner = router.claim(p);
    if (owner === null) return;
    owners.set(e.pointerId, owner);
    // Capture keeps the whole gesture on this element even if the finger slides
    // off it, so the owner is never lost mid-drag. Captures are per-pointerId,
    // so a second touch never steals the first one's.
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* capture is an optimisation; routing works without it */
    }
    router.onDown(owner, p);
  };

  const move = (e: PointerEvent) => {
    const owner = owners.get(e.pointerId);
    if (owner === undefined) return;
    e.preventDefault();
    router.onMove(owner, toSample(e));
  };

  el.addEventListener('pointerdown', down, { passive: false });
  el.addEventListener('pointermove', move, { passive: false });
  el.addEventListener('pointerup', releasePointer, { passive: false });
  el.addEventListener('pointercancel', releasePointer, { passive: false });
  // If the browser takes capture away mid-gesture the pointer would be stranded.
  el.addEventListener('lostpointercapture', releasePointer);

  // Safety: if the page is hidden / loses focus / is being torn down, release
  // everything so no button or movement sticks.
  const releaseAll = () => {
    for (const id of Array.from(owners.keys())) release(id);
  };
  const onVisibility = () => {
    if (document.hidden) releaseAll();
  };

  window.addEventListener('blur', releaseAll);
  window.addEventListener('pagehide', releaseAll);
  document.addEventListener('visibilitychange', onVisibility);

  return {
    releaseAll,
    detach() {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', releasePointer);
      el.removeEventListener('pointercancel', releasePointer);
      el.removeEventListener('lostpointercapture', releasePointer);
      window.removeEventListener('blur', releaseAll);
      window.removeEventListener('pagehide', releaseAll);
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}