/**
 * Laptop first-person game client bootstrap.
 *
 *  - resume handshake as the FIRST frame on the socket (lobby → game drops the
 *    old socket; this page re-binds to the same player and rotates the token),
 *  - the frozen ARENA blockout (game/Arena.ts) as world geometry,
 *  - the two-pass render: world on layer 0 with the main camera, then the FP
 *    view model on layer 1 with its own camera/FOV and its own depth buffer, so
 *    the weapon can never clip arena geometry (ARCHITECTURE §7),
 *  - remote interpolation against `snapshot.time + clock offset` (ClockSync),
 *  - ack-driven local camera smoothing, HUD + countdown/results/ended overlays.
 */
import * as THREE from 'three';
import { FirstPersonCamera } from './FirstPersonCamera';
import { RemotePlayers } from './RemotePlayers';
import { LocalPlayer } from './LocalPlayer';
import { ViewModel } from './ViewModel';
import { Hud } from './Hud';
import { NetClient } from './NetClient';
import { buildArena } from './Arena';
import type { ScoreEntry } from '@arena/shared';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const hud = new Hud();

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
// Two passes per frame: world (layer 0) then view model (layer 1). The renderer
// clears once up front; the depth buffer is cleared between the two passes so
// each has its own.
renderer.autoClear = false;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xffe9c7); // warm backyard sky placeholder

// Lighting: one key + hemisphere (swap for a Poly Haven HDRI later).
scene.add(new THREE.HemisphereLight(0xffffff, 0x886644, 1.0));
const key = new THREE.DirectionalLight(0xffffff, 1.2);
key.position.set(5, 10, 3);
scene.add(key);

// The frozen arena blockout (walls, crates, central platform, props).
const arena = buildArena();
scene.add(arena);

const fpCam = new FirstPersonCamera(window.innerWidth / window.innerHeight);
// The view model owns layer 1; it is created AFTER the arena so its light rig
// and guns are the only things that camera ever draws.
const viewModel = new ViewModel(scene, fpCam.viewCamera);

const remotes = new RemotePlayers(scene, () => net.playerId);
const local = new LocalPlayer(fpCam);

let isHost = false;
let phase: 'lobby' | 'countdown' | 'live' | 'results' = 'lobby';
/** Latest scoreboard, re-rendered when a lobby frame confirms who the host is. */
let scores: ScoreEntry[] | null = null;

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight);
  fpCam.resize(window.innerWidth / window.innerHeight);
}
window.addEventListener('resize', resize);

/* ------------------------------- networking ------------------------------- */

const net = new NetClient({
  onWelcome: () => hud.setStatus('connected'),
  onAck: (auth) => {
    local.reconcile(auth);
    hud.setVitals({ health: auth.health, ammo: auth.ammo, weapon: auth.weapon });
    viewModel.setWeapon(auth.weapon);
  },
  onSnapshot: (snap) => {
    remotes.ingest(snap);
    const me = snap.entities.find((e) => e.id === net.playerId);
    if (me?.flags?.firing) viewModel.setFiring(true);
  },
  onLobby: (lobby) => {
    isHost = lobby.hostId === net.playerId;
    phase = lobby.phase;
    if (phase === 'results') {
      // `results` is sent before the lobby frame that names the host, so the
      // scoreboard is re-rendered once we know whether we own the Rematch.
      if (scores) hud.showResults(scores, { isHost, localId: net.playerId });
    } else {
      hud.hideResults();
      hud.hideCountdown();
    }
  },
  onCountdown: (n) => {
    phase = n > 0 ? 'countdown' : 'live';
    if (n > 0) hud.showCountdown(n);
    else hud.hideCountdown();
  },
  onResults: (scoresList) => {
    phase = 'results';
    scores = scoresList;
    hud.showResults(scoresList, { isHost, localId: net.playerId });
  },
  onSessionEnded: (reason) => {
    hud.hideCountdown();
    hud.hideResults();
    // Reconnect is offered (except after a server restart, where PROTOCOL is
    // explicit that resume can never work); the retry is genuinely attempted.
    hud.showEnded(reason, { canRetry: reason !== 'serverRestart' });
    hud.setStatus('session ended');
  },
  onError: (code, message) => {
    if (code === 'resume_failed') {
      // Single-flight token spent: no way back into this room from this page.
      hud.hideCountdown();
      hud.showExpired();
      hud.setStatus('session expired');
      return;
    }
    hud.setStatus(message);
  },
  onRtt: (ms) => hud.setRtt(ms),
  onConnState: (open) => {
    if (!open) hud.setStatus('reconnecting…');
    else hud.setStatus('connected');
    // Keep the last sample but mark it stale while the socket is down.
    hud.setRtt(net.clock.rtt || null, !open);
  },
});

hud.onRematch(() => {
  if (isHost && phase === 'results') net.rematch();
});
hud.onRetry(() => {
  // A genuine resume attempt; if there is nothing left to resume the user is
  // sent back to the lobby to create/join a room.
  if (!net.retryResume()) location.href = '/lobby.html';
});

// Open the socket. No stored session (direct navigation to game.html) => the
// expired overlay, with the way back to the lobby.
if (!net.start()) {
  hud.showExpired();
  hud.setStatus('session expired');
} else {
  hud.setRtt(null);
}

/* ------------------------------- render loop ------------------------------ */

let last = performance.now();
function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;

  // Remotes interpolate in the SERVER clock domain: snapshot stamps plus the
  // smoothed offset estimate (fed by every snapshot's arrival + the RTT), minus
  // the interpolation buffer. Never raw local Date.now(), and never a stepped
  // offset — ClockSync smooths per sample and re-anchors only on a real clock
  // change, so a re-estimate can't teleport a remote.
  remotes.update(net.clock.serverNow(), dt);
  local.update();
  viewModel.update(dt);

  // Pass 1: the world (layer 0).
  renderer.clear();
  renderer.render(scene, fpCam.camera);
  // Pass 2: the view model (layer 1) with its own depth buffer, so the gun
  // can never intersect arena geometry.
  renderer.clearDepth();
  renderer.render(scene, fpCam.viewCamera);

  requestAnimationFrame(frame);
}

resize();
requestAnimationFrame(frame);

/** Back-to-lobby links (also used by the ended overlay). */
for (const id of ['ended-lobby', 'results-lobby']) {
  const el = document.getElementById(id);
  if (el) el.addEventListener('click', () => { location.href = '/lobby.html'; });
}