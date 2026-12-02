/**
 * Safe-area geometry for the phone controller.
 *
 * The page runs with `viewport-fit=cover` (see controller.html), so the layout
 * viewport is the *whole* screen — including the strips under the notch, the
 * rounded corners and the home indicator. Every control must live inside the
 * rectangle those insets leave, otherwise a button sits where a thumb or a
 * system gesture lives.
 *
 * `env(safe-area-inset-*)` only exists inside CSS, so we read the resolved
 * values back out of a hidden probe element rather than hard-coding per-device
 * numbers. On anything without a cutout (desktop, most Android browsers) the
 * insets compute to 0 and the rect is simply the full viewport.
 */

/** Insets in CSS pixels, measured from each viewport edge. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** The usable rectangle, in viewport coordinates (what pointer events report). */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

let probe: HTMLDivElement | null = null;

function getProbe(): HTMLDivElement {
  if (probe) return probe;
  const el = document.createElement('div');
  el.setAttribute('aria-hidden', 'true');
  // A zero-size, invisible box whose padding IS the safe area. `getComputedStyle`
  // hands the resolved pixel values back; browsers without env() (or without a
  // cutout, thanks to the `0px` fallbacks) report 0.
  el.style.cssText =
    'position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;' +
    'box-sizing:border-box;' +
    'padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px)' +
    ' env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px);';
  document.body.appendChild(el);
  probe = el;
  return probe;
}

/** Read the current safe-area insets (call again after rotate/resize). */
export function readInsets(): Insets {
  const cs = getComputedStyle(getProbe());
  const px = (v: string) => Math.max(0, parseFloat(v) || 0);
  return {
    top: px(cs.paddingTop),
    right: px(cs.paddingRight),
    bottom: px(cs.paddingBottom),
    left: px(cs.paddingLeft),
  };
}

/** The usable rect for the given viewport size (defaults to the live one). */
export function safeRect(viewportW = window.innerWidth, viewportH = window.innerHeight): Rect {
  const i = readInsets();
  const w = Math.max(0, viewportW - i.left - i.right);
  const h = Math.max(0, viewportH - i.top - i.bottom);
  return { x: i.left, y: i.top, w, h };
}

/** Keep a circle centre so the whole circle stays inside a rect. A rect
 *  narrower than the diameter pins to its centre instead of inverting. */
export function clampCenter(v: number, rect: Rect, r: number): number {
  const lo = rect.x + Math.min(r, rect.w / 2);
  const hi = rect.x + Math.max(rect.w - r, rect.w / 2);
  return Math.min(hi, Math.max(lo, v));
}