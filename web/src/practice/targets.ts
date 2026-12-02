/**
 * Practice targets: 3 stationary boards + 2 moving ones. Each target owns its
 * mesh, its live AABB and its hit flash; the AABB is what the hitscan ray is
 * tested against, so what you see is what you hit.
 *
 * The AABB shape is the SERVER's (`server/src/game/arena`), so the same
 * `rayAABB` the match uses tests these boards.
 */
import * as THREE from 'three';
import type { AABB } from '../../../server/src/game/arena';

export interface Target {
  readonly id: number;
  /** Live AABB (updated every frame for moving targets). */
  box: AABB;
  readonly center: THREE.Vector3;
  readonly points: number;
  readonly mesh: THREE.Group;
  /** 0..1 hit flash, decays over time. */
  flash: number;
  hits: number;
  /** Movement config; null = stationary. */
  readonly motion: { axis: 'x' | 'z'; from: number; to: number; period: number } | null;
  t: number;
}

const BOARD_W = 1.5;
const BOARD_H = 1.5;
const BOARD_T = 0.25;
const BOARD_Y = 1.2;
const MOVER_W = 1.2;
const MOVER_H = 1.2;

/** Build the full drill set and add its meshes to the scene. */
export function buildTargets(scene: THREE.Scene): Target[] {
  // [x, z] placements kept clear of the crates (x/z ∈ [-6,-2] & [2,6]) and the
  // central platform (|x|,|z| <= 3).
  const specs: Array<{
    pos: [number, number];
    moving?: { axis: 'x' | 'z'; range: [number, number]; period: number };
  }> = [
    { pos: [-10, -10] },
    { pos: [10, 6] },
    { pos: [-6, 12] },
    { pos: [0, -12], moving: { axis: 'x', range: [-8, 8], period: 5 } },
    { pos: [14, 10], moving: { axis: 'z', range: [4, 16], period: 7 } },
  ];
  const targets: Target[] = [];
  specs.forEach((spec, i) => {
    const moving = spec.moving;
    const w = moving ? MOVER_W : BOARD_W;
    const h = moving ? MOVER_H : BOARD_H;
    const center = new THREE.Vector3(spec.pos[0], BOARD_Y, spec.pos[1]);
    const box: AABB = {
      min: { x: center.x - w / 2, y: center.y - h / 2, z: center.z - BOARD_T / 2 },
      max: { x: center.x + w / 2, y: center.y + h / 2, z: center.z + BOARD_T / 2 },
    };
    const mesh = makeBoard(w, h, Boolean(moving));
    mesh.position.copy(center);
    scene.add(mesh);
    targets.push({
      id: i,
      box,
      center,
      points: moving ? 150 : 100,
      mesh,
      flash: 0,
      hits: 0,
      motion: moving
        ? { axis: moving.axis, from: moving.range[0], to: moving.range[1], period: moving.period }
        : null,
      t: 0,
    });
  });
  return targets;
}

/** Toy board: painted panel on two legs (the panel is the hittable AABB). */
function makeBoard(w: number, h: number, moving: boolean): THREE.Group {
  const g = new THREE.Group();
  g.name = moving ? 'target-mover' : 'target-static';
  const panelMat = new THREE.MeshStandardMaterial({
    color: moving ? 0x4aa3ff : 0xff5a52,
    roughness: 0.5,
    emissive: new THREE.Color(0x000000),
  });
  const panel = new THREE.Mesh(new THREE.BoxGeometry(w, h, BOARD_T), panelMat);
  panel.name = 'panel';
  g.add(panel);

  const legMat = new THREE.MeshStandardMaterial({ color: 0x8a7f6e, roughness: 0.9 });
  const legH = BOARD_Y - h / 2;
  for (const sx of [-1, 1]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.16, legH, 0.16), legMat);
    leg.position.set(sx * (w / 2 - 0.18), -h / 2 - legH / 2, 0);
    g.add(leg);
  }
  return g;
}

/** Advance oscillating movers and decay hit flashes. */
export function updateTargets(targets: readonly Target[], dt: number): void {
  for (const tgt of targets) {
    if (tgt.motion) {
      tgt.t = (tgt.t + dt) % tgt.motion.period;
      const phase = Math.sin((tgt.t / tgt.motion.period) * Math.PI * 2);
      const span = (tgt.motion.to - tgt.motion.from) / 2;
      const mid = (tgt.motion.to + tgt.motion.from) / 2;
      const value = mid + phase * span;
      if (tgt.motion.axis === 'x') {
        tgt.center.x = value;
        tgt.box.min.x = value - MOVER_W / 2;
        tgt.box.max.x = value + MOVER_W / 2;
      } else {
        tgt.center.z = value;
        tgt.box.min.z = value - MOVER_W / 2;
        tgt.box.max.z = value + MOVER_W / 2;
      }
      tgt.mesh.position.copy(tgt.center);
    }
    if (tgt.flash > 0) {
      tgt.flash = Math.max(0, tgt.flash - dt / 0.25);
      const panel = tgt.mesh.getObjectByName('panel') as THREE.Mesh | undefined;
      const mat = panel?.material as THREE.MeshStandardMaterial | undefined;
      if (mat) mat.emissive.setRGB(tgt.flash, tgt.flash * 0.9, tgt.flash * 0.6);
    }
  }
}