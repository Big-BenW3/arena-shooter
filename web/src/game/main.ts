/**
 * Laptop first-person game client bootstrap. Sets up the Three.js renderer,
 * scene, FP camera + view-model layer, remote-player interpolation, local-
 * player reconciliation, and the net intake. Arena geometry + character/weapon
 * models are loaded from the approved assets (TODO — see Asset Reference).
 */
import * as THREE from 'three';
import { FirstPersonCamera } from './FirstPersonCamera';
import { RemotePlayers } from './RemotePlayers';
import { LocalPlayer } from './LocalPlayer';
import { NetClient } from './NetClient';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const statusEl = document.getElementById('status')!;

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xffe9c7); // warm backyard sky placeholder

// Lighting: one key + hemisphere (swap for a Poly Haven HDRI later).
scene.add(new THREE.HemisphereLight(0xffffff, 0x886644, 1.0));
const key = new THREE.DirectionalLight(0xffffff, 1.2);
key.position.set(5, 10, 3);
scene.add(key);

// Placeholder ground (the "rug" play ring) until the arena blockout is wired.
const ground = new THREE.Mesh(
  new THREE.CircleGeometry(30, 48).rotateX(-Math.PI / 2),
  new THREE.MeshStandardMaterial({ color: 0xff8f6b }),
);
scene.add(ground);

const fpCam = new FirstPersonCamera(window.innerWidth / window.innerHeight);
let localId = '';
const remotes = new RemotePlayers(scene, () => localId);
const local = new LocalPlayer(fpCam);

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight);
  fpCam.resize(window.innerWidth / window.innerHeight);
}
window.addEventListener('resize', resize);
resize();

// --- networking ---
const net = new NetClient();
net.onState = (s) => (statusEl.textContent = s === 'open' ? 'live' : s);
net.onSnapshot = (snap) => remotes.ingest(snap);
net.onAck = (auth) => local.reconcile(auth);
net.start();

// --- render loop ---
let serverNow = 0;
function frame(t: number) {
  // Interpolate remotes slightly behind the latest snapshot time for smoothness.
  serverNow = Date.now() - 100; // 100ms interpolation buffer; tune after testing
  remotes.update(serverNow);
  local.update();
  renderer.render(scene, fpCam.camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
