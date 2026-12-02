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
 *     `reconnecting… (attempt N)`; the next open resumes (the pairing token is
 *     gone).
 *
 * A real phone test got stuck on "connecting…", so every way that can happen
 * is now a named state on the diagnostic bar (see ./hud, ./failures,
 * ./endpoint) with the URL that is being dialed and a RETRY where retrying can
 * help. The failure classes handled here:
 *   - no/incomplete `?token=`      → say so before dialing (never send a
 *                                    meaningless `hello` and wait for silence);
 *   - socket never opens           → "can't reach the game server" + why, not
 *                                    "reconnecting…";
 *   - `error` before `welcome`      → the pairing was refused; stop and show the
 *                                    code-specific reason (the greeting is only
 *                                    ever sent on open, so a retry is a NEW
 *                                    socket — see redial());
 *   - socket opens but never replies → watchdog after WELCOME_TIMEOUT_MS;
 *   - mid-session drop              → reconnecting with an attempt count.
 */
import { CONN_STATE, LIMITS, type ClientMessage, type ServerMessage } from '@arena/shared';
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
import { Hud, type HudContext, type HudStatus } from './hud';
import { safeRect, type Rect } from './safeArea';
import {
  attachFailure,
  isPairingDead,
  malformedPairingCodeFailure,
  noPairingCodeFailure,
  sessionEndedFailure,
  type Failure,
} from './failures';
import { describeUrl, isDialableUrl, serverSocketUrl } from './endpoint';
import {
  clearCredentials,
  loadCredentials,
  saveCredentials,
  type ResumeCredentials,
} from './session';

const canvas = document.getElementById('pad') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const hud = Hud.attach();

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
const pairingToken = (new URLSearchParams(location.search).get('token') ?? '').trim();
/** A token the server will reject at its validation gate (it is length-checked
 *  against the same LIMITS we use) without consuming anything. */
const pairingTokenPlausible =
  pairingToken.length >= LIMITS.TOKEN_MIN && pairingToken.length <= LIMITS.TOKEN_MAX;

/** Resume credentials minted by the last `welcome` on this tab. */
let creds: ResumeCredentials | null = loadCredentials();
/** True once any welcome has bound this tab — tells an old code from a used one. */
let everPaired = false;
/** True once pairing is unrecoverable: no more reconnects, no HUD churn. */
let terminal = false;
/** True once THIS tab has had a socket open. Distinguishes "no route to the
 *  server" (never opened) from "dropped mid-session" (reconnecting). */
let everOpened = false;
/** Dials made since the last successful pairing, for the attempt count. */
let attempt = 0;

/** Which endpoint the phone is dialing, and its short form for the bar. */
const socketUrl = serverSocketUrl();
const shortUrl = describeUrl(socketUrl);

/** Context for the bar: URL + attempt + (once known) the room we are in. */
function bar(): HudContext {
  return { url: shortUrl, attempt, roomCode: creds?.roomCode };
}

/**
 * The connection under repair. Replaced wholesale by `redial()` rather than
 * reconnected in place: `Connection` has no guard against a LATE `onclose`
 * from the socket we are abandoning opening a second one behind our back, and
 * a second dial burns the single-use pairing token (the server would answer
 * `bad_token` while we are in fact paired). A fresh instance per dial makes
 * that impossible.
 */
let conn = new Connection();
/** The sender follows `conn`, so it never pumps into a retired connection. */
const sender = new InputSender(() => conn, stick, look, buttons);

/** Drop every held control and stop pumping input. Runs on socket close and on
 *  any terminal state, so a dead connection can never leave FIRE held, the
 *  stick stuck, or a queued look delta waiting to rotate the camera. */
function releaseInput() {
  sender.stop(); // stop() leaves `seq` alone — it must keep climbing
  handle.releaseAll();
  look.reset();
  hud.clearCountdown();
}

/**
 * Terminal state: stop reconnecting, release everything, say why on screen.
 * `f.fatal` takes over the screen (dead pairing, nothing to retry); everything
 * else stays on the bar with a RETRY button.
 */
function fail(f: Failure) {
  terminal = true;
  conn.setHello(null); // nothing left to attach with
  releaseInput();
  clearCredentials(); // replaying a consumed token can only fail
  conn.close(); // a dead pairing must not retry forever
  hud.failure(f, bar());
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

/**
 * Why the socket could not be reached, in words a user can act on. The three
 * cases that actually happen on a phone test:
 *   - VITE_SERVER_URL is an https:// / bare path → not a ws:// address at all;
 *   - VITE_SERVER_URL is still the localhost default → it means THIS phone;
 *   - everything else → the address did not answer (server down, Wi-Fi off).
 */
function unreachableHint(): string {
  if (!isDialableUrl(socketUrl)) {
    return 'That is not a ws:// or wss:// address — check VITE_SERVER_URL';
  }
  try {
    const host = new URL(socketUrl).hostname;
    if (host === 'localhost' || host === '127.0.0.1') {
      return '“localhost” is this phone — set VITE_SERVER_URL to your computer';
    }
  } catch {
    /* fall through to the generic hint */
  }
  return 'No answer from that address — check Wi-Fi / the server, then Retry';
}

function onConnState(s: 'open' | 'closed' | 'reconnecting') {
  if (s === 'open') {
    everOpened = true;
    if (terminal) return;
    // The greeting frame went out with this open. We are bound only when
    // `welcome` arrives, so the bar says exactly that — and arms a watchdog,
    // because "socket open, greeting sent, then silence" is the classic hang
    // and the greeting is never re-sent on a socket that stays open.
    hud.set('waiting', { ...bar(), resume: creds !== null });
    armWatchdog();
    return;
  }

  disarmWatchdog();

  if (s === 'closed') {
    // The socket is gone the instant we hear about it.
    releaseInput();
    attempt += 1;
    if (terminal) return;
    if (!everOpened) {
      // Never opened: nothing is listening at that URL. Calling this
      // "reconnecting…" would be a lie, and it is the one case where the URL
      // is the whole answer.
      hud.set('unreachable', { ...bar(), detail: unreachableHint() });
      return;
    }
    hud.set(CONN_STATE.RECONNECTING, bar());
    return;
  }

  // 'reconnecting' — Connection is backing off and will open again.
  if (terminal) return;
  hud.update(bar());
}

/** A socket that opened, sent its greeting and got no reply.
 *  `WELCOME_TIMEOUT_MS` is generous: a paired room answers `welcome` or `error`
 *  in milliseconds, so anything slower is a hung server or a dead pairing. */
const WELCOME_TIMEOUT_MS = 9000;
let welcomeTimer: ReturnType<typeof setTimeout> | null = null;
function armWatchdog() {
  disarmWatchdog();
  welcomeTimer = setTimeout(() => {
    welcomeTimer = null;
    if (terminal || everPaired) return;
    hud.set('waiting', {
      ...bar(),
      resume: creds !== null,
      detail: `No reply in ${Math.round(WELCOME_TIMEOUT_MS / 1000)}s — check the code, then Retry`,
    });
  }, WELCOME_TIMEOUT_MS);
}
function disarmWatchdog() {
  if (welcomeTimer !== null) clearTimeout(welcomeTimer);
  welcomeTimer = null;
}

/** A rejection that arrived BEFORE any `welcome` — the server refused to bind
 *  this phone. The socket stays open and the greeting is never re-sent, so this
 *  is where the old code showed the message for five seconds and then fell back
 *  to "connecting…" forever. Now: stop trying to pair and say exactly what the
 *  server said. */
function reject(code: string, message: string) {
  if (terminal) return; // a straggler from a pairing we already retired
  if (!everPaired || isPairingDead(code)) {
    fail(attachFailure(code, message));
    return;
  }
  // Already paired and the code is recoverable: show it, keep playing.
  hud.soft(message);
}

function onConnMessage(msg: ServerMessage) {
  switch (msg.t) {
    case 'welcome': {
      disarmWatchdog();
      if (msg.role !== 'controller') {
        // A welcome for another role on this socket means the server never
        // paired us; storing it would poison every later resume, and driving
        // with it would be driving somebody else's player.
        fail({
          status: 'fatal',
          title: 'This phone is not bound as a controller',
          detail: 'Reload the page on your computer, then scan the QR again.',
          retry: false,
          fatal: true,
        });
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
      attempt = 0;
      hud.set(CONN_STATE.PAIRED, { roomCode: msg.roomCode });
      // Input starts only once we are bound to a player.
      sender.start();
      break;
    }
    case 'connState':
      // The server sends 'connected' on every open and 'paired' after it binds
      // us; both are already on the bar. Only a declared 'disconnected' is news.
      if (msg.state === CONN_STATE.DISCONNECTED && !terminal) {
        fail({
          status: 'ended',
          title: 'Session ended',
          detail: 'The game server ended this session — re-scan the QR.',
          retry: false,
          fatal: false,
        });
      }
      break;
    case 'countdown':
      hud.countdown(msg.n);
      break;
    case 'sessionEnded':
      // The match/session is over — the phone's job ends with it.
      if (terminal) break;
      fail(sessionEndedFailure(msg.reason));
      break;
    case 'error':
      reject(msg.code, msg.message);
      break;
    case 'pong':
      // Liveness probe reply; nothing to render.
      break;
  }
}

/** Dial (or re-dial) with a brand-new connection. Retires the old socket first
 *  so a late close from it can never schedule a second dial; see `conn`. */
function redial() {
  if (Date.now() - lastDial < 400) return; // a stray double-tap
  lastDial = Date.now();

  const dead = conn;
  dead.setHello(null);
  dead.close();
  // Silence any late frame from the retired socket.
  dead.onStateChange(() => {});
  dead.onMessage(() => {});

  releaseInput();
  disarmWatchdog();
  terminal = false;
  everOpened = false;

  conn = new Connection();
  conn.setHello(attach).onStateChange(onConnState).onMessage(onConnMessage);
  hud.set(CONN_STATE.CONNECTING, bar());
  try {
    conn.connect();
  } catch {
    // `new WebSocket()` threw: the configured URL is not a dialable address,
    // so nothing is (or can be) listening there.
    hud.set('unreachable', { ...bar(), detail: unreachableHint() });
  }
}

let lastDial = 0;
hud.onRetry(redial);

/** First dial — and the two ways it is refused before a byte leaves the phone. */
if (!pairingToken && !creds) {
  fail(noPairingCodeFailure());
} else if (!pairingTokenPlausible && !creds) {
  fail(malformedPairingCodeFailure());
} else {
  hud.set(CONN_STATE.CONNECTING, bar());
  try {
    conn.setHello(attach).onStateChange(onConnState).onMessage(onConnMessage);
    conn.connect();
  } catch {
    hud.set('unreachable', { ...bar(), detail: unreachableHint() });
  }
}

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
