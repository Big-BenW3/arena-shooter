/**
 * PRACTICE page bootstrap — the real drill, phone-first.
 *
 * The old practice page was a keyboard-only local simulation with no way out;
 * this one is a REAL ROOM on the server:
 *
 *  1. the page opens the socket and creates a practice room
 *     (`createRoom {name, mode:'practice'}` — one laptop, server-side boards +
 *     one bot, endless, no results);
 *  2. it shows the SAME pairing QR as the lobby (src/lobby/qr.ts) so a phone
 *     pairs exactly the way it does for a match;
 *  3. once that player has a controller (phone OR the keyboard fallback below)
 *     the host starts the drill and the page renders the world with the match
 *     client's own modules (FirstPersonCamera two-pass view model, ViewModel,
 *     Hud, RemotePlayers for players/bots, LocalPlayer, ClockSync) plus a
 *     practice board renderer for `kind:'target'`;
 *  4. a PROMINENT "Leave practice" control (button + Esc) is always on screen
 *     and returns to the lobby — that was the #1 reported problem.
 *
 * Input is phone-first. Keyboard + mouse is a documented FALLBACK: it opens its
 * own controller-role socket with this room's pairing token and streams
 * keyboard/mouse-derived InputState, so the server — not this page — still
 * decides every shot and every step. See ./keyboard.ts.
 */
import * as THREE from 'three';
import { FirstPersonCamera } from '../game/FirstPersonCamera';
import { RemotePlayers } from '../game/RemotePlayers';
import { LocalPlayer } from '../game/LocalPlayer';
import { ViewModel } from '../game/ViewModel';
import { Hud } from '../game/Hud';
import { PracticeClient } from '../net/PracticeClient';
import { buildEnvironment } from './scene';
import { PracticeTargets } from './targets';
import { KeyboardController } from './keyboard';
import { DrillPanel } from './drill';
import { renderQR } from '../lobby/qr';
import type { Snapshot, LobbyState, ScoreEntry } from '@arena/shared';

const $ = (id: string): HTMLElement => document.getElementById(id)!;

/* ------------------------------- renderer -------------------------------- */

const canvas = document.getElementById('view') as HTMLCanvasElement;
const hud = new Hud();

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
// Two passes per frame: world (layer 0) then view model (layer 1). The renderer
// clears once up front; the depth buffer is cleared between the two passes so
// each has its own.
renderer.autoClear = false;
renderer.setClearColor(0xffd7a8, 1); // the fog/horizon colour, as in the game

const scene = new THREE.Scene();
buildEnvironment(scene);

const fpCam = new FirstPersonCamera(window.innerWidth / window.innerHeight);
// The view model owns layer 1; created AFTER the arena so its light rig and
// guns are the only things that camera ever draws.
const viewModel = new ViewModel(scene, fpCam.viewCamera);

const remotes = new RemotePlayers(scene, () => net.playerId);
const local = new LocalPlayer(fpCam);
/** Drill boards (`kind:'target'`) — rendered separately from the player rigs. */
const targets = new PracticeTargets(scene);
const drill = new DrillPanel();

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight);
  fpCam.resize(window.innerWidth / window.innerHeight);
}
window.addEventListener('resize', resize);

/* --------------------------------- state ---------------------------------- */

let phase: LobbyState['phase'] = 'lobby';
let isHost = false;
/** True once a controller (phone or fallback) is bound to our player. */
let controllerPaired = false;
/** True once this page sent `startMatch` for the current lobby phase. */
let drillStarted = false;
/** Latest pairing token (single-use) — the fallback attaches with it. */
let pairingToken = '';
/** True once the fallback is attached: the on-screen QR is then consumed. */
let keyboardRequested = false;

/* ------------------------------- networking ------------------------------- */

let lastHealth = -1;
/** Held-fire state of the local player (snapshot flag) — keeps the aim stance
 *  tight while shooting. */
let firingHeld = false;

const net = new PracticeClient(
  {
    onWelcome: (m) => {
      hud.setStatus('connected');
      $('pair-code').textContent = m.roomCode;
      // Offer a controller QR immediately, exactly like the lobby.
      net.requestPairing();
    },
    onPairing: (m) => {
      pairingToken = m.token;
      ($('repair') as HTMLButtonElement).disabled = false;
      void renderQR($('qr'), m.controllerUrl);
      $('pair-hint').textContent = pairingHint(m.expiresIn);
      // A fallback that asked for a code while none was ready attaches now.
      if (keyboardRequested && kb.state === 'off') attachKeyboard();
    },
    onControllerBound: () => {
      controllerPaired = true;
      renderPairingPanel();
      maybeStartDrill();
    },
    onLobby: (lobby: LobbyState) => {
      phase = lobby.phase;
      isHost = lobby.hostId === net.playerId;
      const me = lobby.players.find((p) => p.playerId === net.playerId);
      const paired = me?.controllerPaired ?? controllerPaired;
      if (phase === 'lobby') {
        drillStarted = false;
        hud.hideCountdown();
      }
      if (paired !== controllerPaired) {
        controllerPaired = paired;
        if (paired) {
          // Keep the QR usable: the token that just paired is now consumed.
          net.requestPairing();
        }
        renderPairingPanel();
      }
      maybeStartDrill();
    },
    onCountdown: (n) => {
      phase = n > 0 ? 'countdown' : 'live';
      if (n > 0) hud.showCountdown(n);
      else hud.hideCountdown();
      renderPairingPanel();
    },
    onSnapshot: (snap: Snapshot) => {
      targets.ingest(snap);
      // RemotePlayers renders player/bot rigs; drill boards have their own
      // renderer, so they are filtered out before the rigs see them.
      remotes.ingest({
        tick: snap.tick,
        time: snap.time,
        entities: snap.entities.filter((e) => e.kind !== 'target'),
      });
      const me = snap.entities.find((e) => e.id === net.playerId);
      if (me?.flags?.firing) viewModel.setFiring(true);
      firingHeld = me?.flags?.firing === true;

      // ---- drill score: the SERVER decides every hit ----
      for (const e of snap.entities) {
        if (e.kind !== 'target') continue;
        // `flags.hit` is one-shot: exactly the snapshot after the hit landed.
        if (e.flags?.hit) {
          drill.addHit();
          viewModel.kick(); // recoil feedback for the drill, same as fire
        }
      }
    },
    onAck: (auth) => {
      local.reconcile(auth);
      // Health dropped since the last ack => damage vignette (the bot's shots).
      if (lastHealth >= 0 && auth.health < lastHealth) hud.damage(lastHealth - auth.health);
      lastHealth = auth.health;
      hud.setVitals({ health: auth.health, ammo: auth.ammo, weapon: auth.weapon });
      viewModel.setWeapon(auth.weapon);
    },
    onResults: (scores: ScoreEntry[]) => {
      // A practice drill never ends, so the host's Rematch is meaningless here
      // — the scoreboard is shown read-only if the server ever sends one.
      phase = 'results';
      hud.showResults(scores, { isHost: false, localId: net.playerId });
    },
    onSessionEnded: (reason) => {
      hud.hideCountdown();
      hud.hideResults();
      hud.showEnded(reason, { canRetry: reason !== 'serverRestart' });
      hud.setStatus('session ended');
      renderPairingPanel();
    },
    onError: (code, message) => {
      if (code === 'resume_failed' || code === 'gone') {
        // The stored session is dead; this client already created a fresh room.
        hud.setStatus('starting a new practice room…');
        return;
      }
      if (code === 'unpaired') {
        hud.setStatus('waiting for your controller…');
        return;
      }
      hud.setStatus(message);
    },
    onRtt: (ms) => hud.setRtt(ms),
    onConnState: (open) => {
      hud.setStatus(open ? 'connected' : 'reconnecting…');
      // Keep the last sample but mark it stale while the socket is down.
      hud.setRtt(net.clock.rtt || null, !open);
    },
  },
  {
    name: sessionStorage.getItem('arena.name') ?? 'Player',
    mode: 'practice',
  },
);

hud.onRetry(() => {
  // A genuine resume attempt; if there is nothing left to resume the user is
  // sent back to the lobby to create/join a room.
  if (!net.retryResume()) location.href = '/lobby.html';
});

/** Back-to-lobby links (also used by the ended overlay). */
for (const id of ['ended-lobby', 'results-lobby']) {
  const el = document.getElementById(id);
  if (el) el.addEventListener('click', () => leavePractice());
}

/* ------------------------------ pairing panel ----------------------------- */

function pairingHint(expiresIn: number): string {
  if (kb.state === 'on') return `Scan with your phone to take over · valid ${expiresIn}s`;
  if (kb.state === 'lost') return `Code ready · valid ${expiresIn}s`;
  return `Scan with your phone camera · valid ${expiresIn}s`;
}

/** Show the pairing screen while we are waiting for a controller; hide it as
 *  soon as the drill is running. */
function renderPairingPanel(): void {
  const waiting = phase === 'lobby';
  $('overlay-pair').hidden = !waiting;
  const mode = kb.state === 'on' ? 'keyboard + mouse (fallback)' : 'phone controller';
  const inputMode = $('input-mode');
  inputMode.replaceChildren(document.createTextNode('input: '), el('b', mode));
  $('kb-hint').hidden = kb.state !== 'on';
  ($('kb-btn') as HTMLButtonElement).disabled = kb.state === 'on' || kb.state === 'connecting';
}

/** Small local helper: a styled text node. */
function el(tag: string, text: string): HTMLElement {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

/** Host starts the drill once this player has a controller (the server refuses
 *  otherwise), which is what makes practice phone-first without a dead-end. */
function maybeStartDrill(): void {
  if (!isHost || drillStarted || !controllerPaired) return;
  if (phase !== 'lobby') return;
  drillStarted = true;
  net.startDrill();
}

/* --------------------------- keyboard fallback ---------------------------- */

const kb = new KeyboardController(canvas, {
  onState: (state, detail) => {
    const note = $('kb-state');
    note.hidden = false;
    note.textContent =
      state === 'on'
        ? 'Keyboard + mouse are live. Scan the code to take over with your phone.'
        : state === 'connecting'
          ? 'Attaching your keyboard controller…'
          : state === 'lost'
            ? `Fallback stopped${detail ? `: ${detail}` : ''}.`
            : '';
    if (state === 'lost') {
      // The pairing is gone (a phone took over, or the token was spent). The
      // instance stays usable, so the button can attach again with the fresh
      // code this page requests in its place.
      controllerPaired = false;
      net.requestPairing();
    } else {
      controllerPaired = state === 'on';
    }
    renderPairingPanel();
    maybeStartDrill();
  },
});

function attachKeyboard(): void {
  if (!pairingToken) return;
  keyboardRequested = false;
  kb.attach(pairingToken);
  // The token is single-use: the on-screen QR is now consumed, so mint a fresh
  // one right away (the phone can then take the slot over whenever it scans).
  net.requestPairing();
}

($('kb-btn') as HTMLButtonElement).addEventListener('click', () => {
  if (kb.state !== 'off') return;
  if (pairingToken) {
    attachKeyboard();
    return;
  }
  // No pairing token yet — ask for one and attach as soon as it lands.
  keyboardRequested = true;
  ($('kb-btn') as HTMLButtonElement).disabled = true;
  $('kb-state').hidden = false;
  $('kb-state').textContent = 'Fetching a pairing code…';
  net.requestPairing();
});

/* ------------------------------- leave path ------------------------------- */

let leaving = false;

/** ALWAYS available: the button in the HUD and the Esc key both land here. */
function leavePractice(): void {
  if (leaving) return;
  leaving = true;
  kb.stop();
  net.stop();
  location.href = '/lobby.html';
}

$('leave').addEventListener('click', leavePractice);

window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || leaving) return;
  // While the mouse is pointer-locked the browser consumes the first Esc to
  // release it; the next one leaves practice.
  if (document.pointerLockElement) return;
  e.preventDefault();
  leavePractice();
});

/* ------------------------------- frame loop ------------------------------- */

/** Server movement speeds (server/src/game/Simulation.ts) — the midpoint of
 *  walk (6) and sprint (9.6) is where the view model treats it as a sprint. */
const SPRINT_MPS = 7.8;
/** Below this ground speed the player counts as settled (aim stance). */
const AIM_MOVE_MPS = 1.2;
/** How long the settled state must hold before the weapon tightens (s). */
const AIM_DELAY = 0.35;

let last = performance.now();
/** Scratch state for the frame loop — nothing is allocated per frame. */
const prevEye = new THREE.Vector3().copy(fpCam.position);
let groundSpeed = 0;
let settleT = 0;

function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;

  // Remotes (the bot) interpolate in the SERVER clock domain: snapshot stamps
  // plus the smoothed offset estimate, minus the interpolation buffer.
  remotes.update(net.clock.serverNow(), dt);
  local.update();
  targets.update(dt);

  // Ground speed from the smoothed camera: the laptop has no input of its own
  // (the phone owns it), so the view model reads the motion it can actually
  // see. Vertical motion is ignored — jumping is not sprinting.
  const dx = fpCam.position.x - prevEye.x;
  const dz = fpCam.position.z - prevEye.z;
  prevEye.copy(fpCam.position);
  const instant = Math.hypot(dx, dz) / Math.max(dt, 1e-4);
  groundSpeed += (instant - groundSpeed) * Math.min(1, dt * 8);

  viewModel.setSpeed(groundSpeed);
  viewModel.setSprint(groundSpeed > SPRINT_MPS);
  if (groundSpeed > AIM_MOVE_MPS) settleT = 0;
  else settleT = Math.min(1, settleT + dt);
  viewModel.setAim(settleT > AIM_DELAY || firingHeld);
  viewModel.update(dt);

  // Pass 1: the world (layer 0).
  renderer.clear();
  renderer.render(scene, fpCam.camera);
  // Pass 2: the view model (layer 1) with its own depth buffer, so the gun can
  // never intersect arena geometry.
  renderer.clearDepth();
  renderer.render(scene, fpCam.viewCamera);

  requestAnimationFrame(frame);
}

resize();
requestAnimationFrame(frame);
renderPairingPanel();

net.start();
hud.setRtt(null);