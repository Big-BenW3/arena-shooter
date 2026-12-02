/**
 * Practice mode bootstrap. Same renderer, same frozen arena, same FP rig and
 * view model as the match client — only the simulation source changes: instead
 * of a server socket, a LOCAL instance of the server's authoritative
 * Simulation drives one player against target boards (see PracticeSim.ts for
 * exactly which parts are the real server code and which are drill-local).
 *
 * Input is keyboard + mouse today (WASD, pointer-lock look, click fire, R
 * reload, 1-5 switch). A phone controller pairs against the real server in a
 * normal room, so practice-with-phone is a Phase C item — the seam is
 * `InputSource` (an `InputState` from '@arena/shared' feeds this simulation).
 */
// FIRST: the browser shim the reused server modules need (they read process.env).
import './browserEnv';
import * as THREE from 'three';
import { FirstPersonCamera } from '../game/FirstPersonCamera';
import { ViewModel } from '../game/ViewModel';
import { buildArena } from '../game/Arena';
import { createInputSource, KeyboardMouseInput, type InputSource } from './input';
import { buildTargets, updateTargets } from './targets';
import { PracticeSim } from './PracticeSim';
import { PracticeHud } from './hud';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const source: InputSource = createInputSource(canvas);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
// Two passes: world (layer 0), then the view model (layer 1) with its own
// depth buffer so the weapon can never clip arena geometry.
renderer.autoClear = false;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xffe9c7);
scene.add(new THREE.HemisphereLight(0xffffff, 0x886644, 1.0));
const key = new THREE.DirectionalLight(0xffffff, 1.2);
key.position.set(5, 10, 3);
scene.add(key);
scene.add(buildArena());

const targets = buildTargets(scene);
const hud = new PracticeHud(source);

const fpCam = new FirstPersonCamera(window.innerWidth / window.innerHeight);
// The view model owns layer 1 (its own camera + FOV + lights); created after
// the arena so it is the only thing that camera ever draws.
const viewModel = new ViewModel(scene, fpCam.viewCamera);

const sim = new PracticeSim(source, targets, {
  onHit: () => {
    hud.flashHit();
    viewModel.kick();
  },
});

const restartBtn = document.getElementById('restart') as HTMLButtonElement;
restartBtn.addEventListener('click', () => {
  sim.restart();
  restartBtn.hidden = true;
});

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight);
  fpCam.resize(window.innerWidth / window.innerHeight);
}
window.addEventListener('resize', resize);

// Pointer lock is the mouse-look affordance (Esc releases it).
canvas.addEventListener('click', () => {
  if (source instanceof KeyboardMouseInput) source.requestLook();
});

let last = performance.now();
let shotsSeen = 0;

function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;

  sim.update(dt);
  updateTargets(targets, dt);

  const auth = sim.auth;
  fpCam.position.set(auth.pos.x, auth.pos.y + 1.6, auth.pos.z);
  fpCam.yaw = auth.yaw;
  fpCam.pitch = auth.pitch;
  fpCam.apply();

  // Recoil only when the simulation actually spent a round (its ammo is the
  // authority, so a dry trigger never kicks).
  if (sim.shots !== shotsSeen) {
    shotsSeen = sim.shots;
    viewModel.kick();
  }
  viewModel.update(dt);

  hud.setScore(sim.score, sim.hits, sim.shots);
  hud.setWeapon(auth.weapon);
  hud.setAmmo(sim.ammo(), sim.reloading);
  restartBtn.hidden = !sim.finished;

  // Pass 1: world (layer 0). Pass 2: view model (layer 1), own depth buffer.
  renderer.clear();
  renderer.render(scene, fpCam.camera);
  renderer.clearDepth();
  renderer.render(scene, fpCam.viewCamera);

  requestAnimationFrame(frame);
}

resize();
requestAnimationFrame(frame);