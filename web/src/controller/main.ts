/**
 * Phone controller bootstrap.
 *
 * Lifecycle, in order:
 *  1. Read the safe area (notch / home indicator aware) and lay out every
 *     control inside it — nothing may live under a system gesture strip.
 *  2. Attach the multi-touch pointer router. Ownership of a pointer is decided
 *     once, on pointerdown, and is sticky for that pointerId, so move + look +
 *     fire/jump/reload/sprint all work from independent fingers at once.
 *  3. Open the socket and ATTACH: `resume` if this tab already holds resume
 *     credentials, otherwise `hello` with the single-use pairing token from
 *     the QR URL.
 *  4. Only once `welcome` has bound us to a player do we start pumping input.
 *     A dropped socket stops the pump, releases every held control and shows
 *     `reconnecting…`; the next open resumes (the pairing token is gone).
 */
import { CONN_STATE, type ClientMessage } from '@arena/shared';
import { Connection } from '../net/Connection';
import {
  attachPointerRouter,
  type PointerRouter,
  type PointerRouterHandle,
  type PointerSample,
} from './pointer';
import { Joystick } from './Joystick';
import { LookArea } from './LookArea';
import { Buttons } from './Buttons';
import { InputSender } from './InputSender';
import { Hud } from './hud';
import { safeRect, type Rect } from './safeArea';
import {
  clearCredentials,
  loadCredentials,
  saveCredentials,
  type ResumeCredentials,
} from './session';

const canvas = document.getElementById('pad') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const connEl = document.getElementById('conn')!;
const countEl = document.getElementById('count')!;
const fatalEl = document.getElementById('fatal')!;
const hud = new Hud(connEl, countEl, fatalEl);

const WITH_ABILITY = false; // enable if the approved design uses abilities

const stick = new Joystick();
const look = new LookArea();
const buttons = new Buttons();

/** Viewport size in CSS pixels. */
let viewW = window.innerWidth;
let viewH = window.innerHeight;
/** The usable rect (viewport coords, insets already removed). Every control,
 *  and every routing decision, is expressed in this — never raw innerWidth. */
let safe: Rect = { x: 0, y: 0, w: viewW, h: viewH };

function resize() {
  viewW = window.innerWidth;
  viewH = window.innerHeight;
  canvas.width = Math.round(viewW * devicePixelRatio);
  canvas.height = Math.round(viewH * devicePixelRatio);
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);

  // Insets differ between portrait and landscape (a notch on the short edge),
  // so re-read them on every resize instead of caching once.
  safe = safeRect(viewW, viewH);

  // Layout inside the safe rect, clamped so no circle crosses an inset.
  buttons.layout(safe, WITH_ABILITY);
  stick.setRadius(Math.max(40, Math.min(70, Math.min(safe.w, safe.h) * 0.17)));

  // The layout moved under held thumbs; drop a stale base so a finger can't
  // drive an off-screen stick.
  if (stick.active) stick.release();
}

window.addEventListener('resize', resize);
// Rotation invalidates the insets AND settles the viewport a moment later, so
// measure now and again shortly after.
window.addEventListener('orientationchange', () => {
  resize();
  setTimeout(resize, 250);
});
resize();

// --- multi-touch routing -----------------------------------------------------
// Buttons win over the stick; the stick claims at most ONE pointer; everything
// else in the safe area is free-look. `safe.x / safe.w` are the boundary, not
// innerWidth, so a touch that lands in a notch strip can't be misread.
const router: PointerRouter = {
  claim(p: PointerSample): string | null {
    const btn = buttons.hit(p);
    if (btn) return btn; // a thumb on a button never also grabs the stick
    // One stick at a time: the left 40% of the safe area claims it first, and
    // anything else — including a second left-side thumb — is free-look.
    if (p.x < safe.x + safe.w * 0.4 && !stick.active) return 'joystick';
    return 'look';
  },
  onDown(owner, p) {
    if (owner === 'joystick') stick.press(p, safe);
    else if (owner === 'look') look.press(p);
    else buttons.press(owner);
  },
  onMove(owner, p) {
    if (owner === 'joystick') stick.move(p);
    else if (owner === 'look') look.move(p);
  },
  // `p` is the router's release sample: the pointerId is real (the coords are
  // zeroed), which is all a release needs to drop the right finger.
  onUp(owner, p) {
    if (owner === 'joystick') stick.release();
    else if (owner === 'look') look.release(p);
    else buttons.release(owner);
  },
};

const handle: PointerRouterHandle = attachPointerRouter(canvas, router);

// --- connection + pairing ----------------------------------------------------

/** Pairing token from the QR URL: single-use, `hello` only, never replayable. */
const pairingToken = new URLSearchParams(location.search).get('token') ?? '';

/** Resume credentials minted by the last `welcome` on this tab. */
let creds: ResumeCredentials | null = loadCredentials();
/** True once any welcome has bound this tab — tells an old code from a used one. */
let everPaired = false;
/** True once pairing is unrecoverable: no more reconnects, no HUD churn. */
let terminal = false;

const conn = new Connection();
const sender = new InputSender(conn, stick, look, buttons);

/** Drop every held control and stop pumping input. Runs on socket close and on
 *  any terminal state, so a dead connection can never leave FIRE held, the
 *  stick stuck, or a queued look delta waiting to rotate the camera. */
function releaseInput() {
  sender.stop(); // stop() leaves `seq` alone — it must keep climbing
  handle.releaseAll();
  look.reset();
  hud.clearCountdown();
}

/** Rejections that make this pairing unrecoverable: the pairing token is
 *  single-use and the resume token is single-flight, so no retry can succeed. */
const PAIRING_DEAD = new Set(['resume_failed', 'gone', 'no_room', 'bad_token']);

/** Terminal state: stop reconnecting, release everything, say why on screen. */
function shutDown(label: string, detail: string, fatal: boolean) {
  terminal = true;
  conn.setHello(null); // nothing left to attach with
  releaseInput();
  clearCredentials(); // replaying a consumed token can only fail
  conn.close(); // a dead pairing must not retry forever
  if (fatal) hud.fatal(label, detail);
  else hud.set('ended', detail);
}

/**
 * The frame that must be FIRST on every socket open.
 *
 *  - We hold credentials → `resume`. The pairing token was consumed by the
 *    first hello and cannot be replayed, so this is the only way back in.
 *  - No credentials yet → `hello` with the QR pairing token. If the socket
 *    died before the server processed it, this retry is what saves us; if the
 *    server did consume it, the reply is `bad_token` and we fail loudly rather
 *    than hanging.
 *  - Terminal → nothing.
 *
 * `creds` is read at call time, so the rotated token from the latest welcome is
 * always what the next open presents.
 */
function attach(): ClientMessage | null {
  if (terminal) return null;
  if (creds) {
    return {
      t: 'resume',
      role: 'controller',
      playerId: creds.playerId,
      roomCode: creds.roomCode,
      token: creds.resumeToken,
    };
  }
  return { t: 'hello', role: 'controller', token: pairingToken };
}

conn.setHello(attach).onStateChange((s) => {
  if (s === 'open') {
    if (terminal) return;
    // The greeting frame went out with the open; we are bound once `welcome`
    // arrives, so the pill stays on 'connecting…' until then.
    hud.set(CONN_STATE.CONNECTING);
    return;
  }

  if (s === 'closed') {
    // The socket is gone the instant we hear about it.
    releaseInput();
    if (!terminal) hud.set(CONN_STATE.RECONNECTING);
    return;
  }

  // 'reconnecting' — Connection is backing off and will open again.
  if (!terminal) hud.set(CONN_STATE.RECONNECTING);
});

conn.onMessage((msg) => {
  switch (msg.t) {
    case 'welcome': {
      if (msg.role !== 'controller') {
        // A welcome for another role on this socket means the server never
        // paired us; storing it would poison every later resume.
        hud.soft('pairing rejected');
        break;
      }
      // `welcome` mints a fresh single-flight resume token on EVERY attach, so
      // always rotate the stored credentials (the old token is now spent).
      saveCredentials({
        resumeToken: msg.resumeToken,
        playerId: msg.playerId,
        roomCode: msg.roomCode,
      });
      // Read it back: a welcome without a usable resumeToken (an older server)
      // leaves creds null, so the next open falls back to hello instead of
      // presenting garbage.
      creds = loadCredentials();
      everPaired = true;
      hud.set(CONN_STATE.PAIRED);
      // Input starts only once we are bound to a player.
      sender.start();
      break;
    }
    case 'connState':
      hud.setFrom(msg.state); // never clobbers a live pairing or a fatal state
      break;
    case 'countdown':
      hud.countdown(msg.n);
      break;
    case 'sessionEnded':
      // The match/session is over — the phone's job ends with it.
      shutDown(msg.reason, '', false);
      break;
    case 'error':
      if (PAIRING_DEAD.has(msg.code)) {
        if (msg.code === 'bad_token' && !everPaired) {
          // The QR was never honoured (too old, or already scanned once).
          shutDown('pairing code invalid or expired — re-scan the QR', msg.message, true);
        } else {
          shutDown('session expired — re-scan the QR', msg.message, true);
        }
      } else {
        hud.soft(msg.message); // unknown code: show it, keep the pairing
      }
      break;
    case 'pong':
      // Liveness probe reply; nothing to render.
      break;
  }
});

conn.connect();

// --- HUD render loop (visual feedback only; input is sent on its own cadence) ---
function frame() {
  ctx.clearRect(0, 0, viewW, viewH);
  stick.draw(ctx);
  buttons.draw(ctx);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Last line of defence: if the process is going away, make sure nothing stays
// held. pointer.ts already releases on blur / pagehide / visibilitychange →
// hidden; that covers every case a live page can reach.
window.addEventListener('pagehide', () => {
  releaseInput();
  sender.stop();
});