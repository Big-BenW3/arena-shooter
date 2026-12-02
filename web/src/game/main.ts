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
 *
 * Environment (this file only — arena geometry numbers stay in game/Arena.ts):
 * a warm fog + gradient sky dome, one sun key light, and deterministic
 * decorative props / ground detail for motion reference. Nothing here uses
 * Math.random, and the frame loop allocates nothing.
 */
import * as THREE from 'three';
import { FirstPersonCamera } from './FirstPersonCamera';
import { RemotePlayers } from './RemotePlayers';
import { LocalPlayer } from './LocalPlayer';
import { ViewModel } from './ViewModel';
import { Hud } from './Hud';
import { NetClient } from './NetClient';
import { buildArena, ARENA, ARENA_COLLIDERS } from './Arena';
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

/* ------------------------------ environment ------------------------------ */

/** Warm toy palette (mirrors Arena.ts's blockout art direction): the horizon
 *  band is the fog colour and the clear colour, so geometry at distance melts
 *  seamlessly into the sky dome. */
const SKY_HORIZON = 0xffd7a8;
const SUN_TINT = 0xfff3e0;

/** Sun direction (world units, not normalised — matches the key light below and
 *  the soft glow baked into the sky gradient, so shading and sky agree). */
const SUN_DIR = new THREE.Vector3(5, 10, 3);

/**
 * Sky: a large gradient dome on layer 0. `scene.background` is deliberately
 * NOT used: the renderer re-applies a background on EVERY render() call — as a
 * full-screen clear (Color) or a full-screen quad (Texture) — which would wipe
 * the world pass when the view-model camera renders second in the two-pass
 * pipeline. The dome only exists in pass 1, and the clear colour (the horizon
 * band) covers anything the dome misses.
 */
function skyGradient(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 512;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 512);
  grad.addColorStop(0.0, '#ffe9c7'); // zenith
  grad.addColorStop(0.42, '#ffe6c8');
  grad.addColorStop(0.5, '#ffd7a8'); // horizon band — matches the fog
  grad.addColorStop(0.62, '#ffcf94');
  grad.addColorStop(1.0, '#ffc48c');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 512);
  // Soft sun glow on the sun's side, at the horizon line. SphereGeometry maps
  // u = 0.25 + azimuth/(2π) (+Z = 0.25, +X = 0.5, -Z = 0.75), so the glow lands
  // in the same direction as SUN_DIR — turn toward the sun and you see it.
  const u = (0.25 + Math.atan2(SUN_DIR.x, SUN_DIR.z) / (Math.PI * 2)) * 64;
  const glow = g.createRadialGradient(u, 256, 4, u, 256, 96);
  glow.addColorStop(0, 'rgba(255,251,236,.85)');
  glow.addColorStop(1, 'rgba(255,251,236,0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, 64, 512);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const sky = new THREE.Mesh(
  new THREE.SphereGeometry(220, 32, 16),
  new THREE.MeshBasicMaterial({
    map: skyGradient(), side: THREE.BackSide, fog: false, depthWrite: false,
  }),
);
sky.name = 'sky';
sky.renderOrder = -1; // painted first; the world draws over it
scene.add(sky);

renderer.setClearColor(SKY_HORIZON, 1);
// Warm depth haze: the far walls melt into the horizon without flattening the
// play space (the arena is 40 units across).
scene.fog = new THREE.Fog(SKY_HORIZON, 22, 78);

// Lighting: one warm sun key + hemisphere fill (swap for a Poly Haven HDRI
// later). The key sits along SUN_DIR so the shading matches the sky glow.
scene.add(new THREE.HemisphereLight(0xffffff, 0x886644, 1.0));
const key = new THREE.DirectionalLight(SUN_TINT, 1.35);
key.position.copy(SUN_DIR);
scene.add(key);

// The frozen arena blockout (walls, crates, central platform, props).
const arena = buildArena();
scene.add(arena);

/* ------------------------- decoration (deterministic) -------------------- */

/** True when (x,z) would sit inside a solid collider or on a spawn point. */
function blocked(x: number, z: number, r: number): boolean {
  for (const c of ARENA_COLLIDERS) {
    if (x > c.min[0] - r && x < c.max[0] + r && z > c.min[2] - r && z < c.max[2] + r) return true;
  }
  for (const [sx, , sz] of ARENA.SPAWNS) {
    if (Math.hypot(x - sx, z - sz) < r) return true;
  }
  return false;
}

/** Shared decoration geometry + materials (built once). */
const decoGeo = {
  cone: new THREE.ConeGeometry(0.8, 1.6, 12),
  ball: new THREE.SphereGeometry(0.9, 16, 12),
  rock: new THREE.IcosahedronGeometry(0.9, 0),
  hoop: new THREE.TorusGeometry(0.62, 0.09, 8, 18),
  crate: new THREE.BoxGeometry(1, 1, 1),
};
const decoMat = [
  new THREE.MeshStandardMaterial({ color: 0xff5a52, roughness: 0.6 }),
  new THREE.MeshStandardMaterial({ color: 0xffe9c7, roughness: 0.6 }),
  new THREE.MeshStandardMaterial({ color: 0xffc63f, roughness: 0.65 }),
];

type DecoKind = keyof typeof decoGeo;
/** FIXED prop list — no Math.random, identical every load. Each spot is also
 *  filtered against the colliders + spawns at startup, so decoration can never
 *  block movement even if the arena geometry changes. */
const PROP_SPOTS: Array<[DecoKind, number, number, number, number, number]> = [
  ['cone', -13, 13, 1.15, 0.5, 0],
  ['ball', 13, -13, 1.1, 0, 1],
  ['rock', 1.2, -17.5, 1.0, 0, 0],
  ['crate', -16.5, -8, 1.6, 0.4, 2],
  ['crate', -16.0, -6.8, 0.9, 0.2, 2],
  ['hoop', 17.4, 4, 1.3, 0.3, 0],
  ['cone', -9.5, 17.2, 0.9, 0, 1],
  ['ball', 17.2, 9.5, 0.8, 0, 0],
  ['rock', 12.5, 12.5, 0.75, 0, 2],
  ['crate', 5.5, 16.8, 1.1, -0.3, 1],
  ['hoop', -17.2, -2, 1.1, -0.2, 1],
  ['cone', 8, -16.8, 1.0, 0.7, 0],
  ['ball', -12.5, -12.5, 0.95, 0, 1],
  ['rock', 16.5, -4, 0.8, 0, 0],
  ['crate', -8, 16.9, 0.8, 0.5, 2],
  ['hoop', 2.5, -17.0, 1.2, 0, 0],
];

function buildProps(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'decor-props';
  for (const [kind, x, z, s, ry, mi] of PROP_SPOTS) {
    if (blocked(x, z, 0.75 + s * 0.5)) continue; // never inside a collider
    const m = new THREE.Mesh(decoGeo[kind], decoMat[mi] ?? decoMat[0]);
    m.position.set(x, 0, z);
    m.rotation.y = ry;
    if (kind === 'cone') m.position.y = 0.8 * s;
    else if (kind === 'ball' || kind === 'rock') m.position.y = 0.9 * s;
    else if (kind === 'hoop') m.position.y = 0.62 * s;
    else m.scale.set(1.2 * s, 0.6 * s, 1.2 * s);
    g.add(m);
  }
  return g;
}

/** Ground detail: a 5-unit inset grid + scattered pebbles (one instanced draw)
 *  so speed and distance read at a glance. */
function buildGroundDetail(): THREE.Group {
  const g = new THREE.Group();
  g.name = 'decor-ground';

  const pts: number[] = [];
  const step = 5;
  const half = ARENA.HALF - 0.5;
  for (let i = -half; i <= half + 1e-6; i += step) {
    pts.push(i, 0, -half, i, 0, half, -half, 0, i, half, 0, i);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const grid = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
    color: 0x1a1410, transparent: true, opacity: 0.1,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  }));
  grid.position.y = 0.012;
  g.add(grid);

  const COUNT = 96;
  const mesh = new THREE.InstancedMesh(
    new THREE.DodecahedronGeometry(0.075, 0),
    new THREE.MeshStandardMaterial({ color: 0x241c17, roughness: 0.9 }),
    COUNT,
  );
  // Deterministic scatter: a fixed-seed LCG, never Math.random.
  let seed = 0x5eed;
  const rnd = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const v = new THREE.Vector3();
  const sc = new THREE.Vector3();
  let i = 0;
  for (let n = 0; n < COUNT * 4 && i < COUNT; n++) {
    const x = (rnd() * 2 - 1) * (ARENA.HALF - 1.2);
    const z = (rnd() * 2 - 1) * (ARENA.HALF - 1.2);
    if (blocked(x, z, 0.5)) continue;
    const k = 0.6 + rnd() * 0.9;
    e.set(rnd() * Math.PI, rnd() * Math.PI, rnd() * Math.PI);
    q.setFromEuler(e);
    v.set(x, 0.04 * k, z);
    sc.set(k, k, k);
    mesh.setMatrixAt(i++, m4.compose(v, q, sc));
  }
  mesh.count = i;
  mesh.instanceMatrix.needsUpdate = true;
  g.add(mesh);
  return g;
}

scene.add(buildProps(), buildGroundDetail());

/* ------------------------------- cameras --------------------------------- */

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

let lastHealth = -1;
/** Held-fire state of the local player (snapshot flag) — keeps the aim stance
 *  tight while shooting. */
let firingHeld = false;

const net = new NetClient({
  onWelcome: () => hud.setStatus('connected'),
  onAck: (auth) => {
    local.reconcile(auth);
    // Health dropped since the last ack => damage vignette.
    if (lastHealth >= 0 && auth.health < lastHealth) hud.damage(lastHealth - auth.health);
    lastHealth = auth.health;
    hud.setVitals({ health: auth.health, ammo: auth.ammo, weapon: auth.weapon });
    viewModel.setWeapon(auth.weapon);
  },
  onSnapshot: (snap) => {
    remotes.ingest(snap);
    const me = snap.entities.find((e) => e.id === net.playerId);
    if (me?.flags?.firing) viewModel.setFiring(true);
    // One-shot VFX flags: `hit` fires on exactly one snapshot, so this shows
    // one hitmarker per confirmed hit.
    if (me?.flags?.hit) hud.hitmarker();
    firingHeld = me?.flags?.firing === true;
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

  // Remotes interpolate in the SERVER clock domain: snapshot stamps plus the
  // smoothed offset estimate (fed by every snapshot's arrival + the RTT), minus
  // the interpolation buffer. Never raw local Date.now(), and never a stepped
  // offset — ClockSync smooths per sample and re-anchors only on a real clock
  // change, so a re-estimate can't teleport a remote.
  remotes.update(net.clock.serverNow(), dt);
  local.update();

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