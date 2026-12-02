/**
 * Practice mode. Reuses the real movement/aim/weapon systems against stationary
 * + moving targets (bots if feasible), with NO multiplayer server — a local
 * simulation stands in for the server so a player can test the exact phone
 * controller they'll use in matches.
 *
 * OPEN DECISION (brief §13.7): whether practice requires phone pairing or also
 * offers laptop-only input. Default here: offer phone pairing (preferred) and
 * fall back to keyboard/mouse for solo testing.
 *
 * TODO: instantiate a local Simulation (reuse server/game logic compiled for
 * the browser), spawn target drills, and drive it with either the paired phone
 * controller or local keyboard/mouse.
 */
import * as THREE from 'three';

const canvas = document.getElementById('view') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xffe9c7);
scene.add(new THREE.HemisphereLight(0xffffff, 0x886644, 1.0));
const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.05, 500);
camera.position.set(0, 1.6, 6);

// Placeholder target board.
const target = new THREE.Mesh(
  new THREE.TorusGeometry(0.6, 0.15, 12, 32),
  new THREE.MeshStandardMaterial({ color: 0xff5a52 }),
);
target.position.set(0, 1.6, -4);
scene.add(target);

function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

function frame() {
  target.rotation.y += 0.01;
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
