/**
 * First-person VIEW MODEL. The weapon lives on layer 1 and is rendered by a
 * SECOND camera (FOV ~55) after the main world pass, so it can never clip
 * arena geometry: world and gun are in separate depth buffers / frustums.
 *
 * Structure: the view camera is parented to the scene, the weapon group is a
 * child of that camera (so it is locked to the view with no per-frame
 * transform math), and both carry layer 1 — the main camera renders layer 0
 * only, the view camera renders layer 1 only (see game/main.ts).
 *
 * Weapon models are Three-primitive placeholders with distinct silhouettes and
 * colours per WeaponId; the approved models replace them in the asset pass.
 * Motion: a recoil kick on fire + a small idle sway.
 */
import * as THREE from 'three';
import type { WeaponId } from '@arena/shared';
import { FirstPersonCamera } from './FirstPersonCamera';

const LAYER = FirstPersonCamera.VIEWMODEL_LAYER;

/** Weapon colours — warm toy palette, one hue per silhouette. */
const COLORS: Record<WeaponId, number> = {
  pepper: 0xffd23f,     // small yellow pistol
  thumper: 0xff7a2f,    // chunky orange
  longshot: 0x4aa3ff,   // long blue
  hailstorm: 0xff5a52,  // wide red
  boomer: 0x5fbf5f,     // green tube
};

const WEAPON_NAMES: Record<WeaponId, string> = {
  pepper: 'Pepper',
  thumper: 'Thumper',
  longshot: 'Longshot',
  hailstorm: 'Hailstorm',
  boomer: 'Boomer',
};

/** Base offset of the gun in camera space (right, down, forward). */
const REST = new THREE.Vector3(0.26, -0.24, -0.5);
const RECOIL_DECAY = 0.11; // seconds for the kick to decay

export class ViewModel {
  private readonly root = new THREE.Group();
  private readonly guns = new Map<WeaponId, THREE.Group>();
  private active: WeaponId = 'pepper';
  private recoil = 0;
  private swayT = 0;
  /** Set from ack/snapshot flags each frame; drives the recoil edge. */
  private firing = false;

  constructor(private readonly scene: THREE.Scene, viewCamera: THREE.PerspectiveCamera) {
    viewCamera.layers.set(LAYER);
    this.root.name = 'viewmodel';
    this.root.layers.set(LAYER); // world pass (main camera) never draws the gun
    viewCamera.add(this.root);

    // Dedicated light rig for layer 1 — world lights stay on layer 0 so the
    // gun's shading is stable no matter where the player stands.
    const rig = new THREE.Group();
    rig.name = 'viewmodel-lights';
    const key = new THREE.DirectionalLight(0xffffff, 2.0);
    key.position.set(0.4, 0.8, 1.0);
    const fill = new THREE.HemisphereLight(0xfff3e0, 0x6b4a33, 1.1);
    rig.add(key, fill);
    rig.traverse((o) => o.layers.set(LAYER));
    viewCamera.add(rig);

    for (const id of Object.keys(COLORS) as WeaponId[]) {
      const gun = buildGun(id);
      gun.traverse((o) => o.layers.set(LAYER)); // every child, not just the group
      this.root.add(gun);
      this.guns.set(id, gun);
      gun.visible = id === this.active;
    }

    scene.add(viewCamera); // parented so the gun (layer 1) is traversed
  }

  get weapon(): WeaponId {
    return this.active;
  }

  get weaponName(): string {
    return WEAPON_NAMES[this.active];
  }

  setWeapon(id: WeaponId): void {
    if (id === this.active) return;
    this.active = id;
    for (const [key, gun] of this.guns) gun.visible = key === id;
  }

  /** Continuous fire state (snapshot/ack flag for the local player). */
  setFiring(on: boolean): void {
    this.firing = on;
  }

  /** One-shot impulse (also fired by setFiring on the rising edge). */
  kick(): void {
    this.recoil = 1;
  }

  update(dt: number): void {
    if (this.firing && this.recoil < 0.35) this.kick();
    this.firing = false;
    this.recoil = Math.max(0, this.recoil - dt / RECOIL_DECAY);

    this.swayT += dt;
    const s = Math.sin(this.swayT * 1.6);
    const c = Math.sin(this.swayT * 0.9);
    // Idle sway is deliberately tiny — just enough to feel held.
    this.root.position.set(
      REST.x + s * 0.005,
      REST.y + c * 0.004,
      REST.z + this.recoil * 0.09,
    );
    this.root.rotation.set(
      -this.recoil * 0.18,
      s * 0.008,
      c * 0.01,
    );
  }
}

/** Placeholder silhouettes — one toy prop per WeaponId. */
function buildGun(id: WeaponId): THREE.Group {
  const g = new THREE.Group();
  g.name = `weapon-${id}`;
  const mat = new THREE.MeshStandardMaterial({ color: COLORS[id], roughness: 0.45 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x4a3b32, roughness: 0.6 });
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(x, y, z);
    g.add(mesh);
    return mesh;
  };

  switch (id) {
    case 'pepper': {
      // small pistol: short body + grip
      add(new THREE.BoxGeometry(0.07, 0.11, 0.2), mat, 0, 0, -0.06);
      add(new THREE.BoxGeometry(0.06, 0.12, 0.07), dark, 0, -0.09, 0.02).rotation.x = 0.3;
      break;
    }
    case 'thumper': {
      // chunky: wide body + fat muzzle
      add(new THREE.BoxGeometry(0.13, 0.17, 0.26), mat, 0, 0, -0.04);
      add(new THREE.BoxGeometry(0.1, 0.1, 0.1), dark, 0, 0.01, -0.2);
      add(new THREE.BoxGeometry(0.05, 0.14, 0.06), dark, 0, -0.11, 0.03).rotation.x = 0.25;
      break;
    }
    case 'longshot': {
      // long blue: slim barrel + scope
      add(new THREE.BoxGeometry(0.07, 0.09, 0.52), mat, 0, 0, -0.14);
      const scope = add(new THREE.CylinderGeometry(0.035, 0.035, 0.16, 12), dark, 0, 0.09, -0.06);
      scope.rotation.x = Math.PI / 2;
      add(new THREE.BoxGeometry(0.05, 0.13, 0.06), dark, 0, -0.1, 0.08).rotation.x = 0.25;
      break;
    }
    case 'hailstorm': {
      // wide red: boxy receiver + twin barrels
      add(new THREE.BoxGeometry(0.2, 0.15, 0.3), mat, 0, 0, -0.02);
      add(new THREE.CylinderGeometry(0.035, 0.035, 0.16, 10), dark, -0.05, 0.02, -0.22).rotation.x = Math.PI / 2;
      add(new THREE.CylinderGeometry(0.035, 0.035, 0.16, 10), dark, 0.05, 0.02, -0.22).rotation.x = Math.PI / 2;
      break;
    }
    case 'boomer': {
      // green tube: fat cylinder + muzzle ring
      const tube = add(new THREE.CylinderGeometry(0.075, 0.09, 0.42, 14), mat, 0, 0, -0.1);
      tube.rotation.x = Math.PI / 2;
      add(new THREE.TorusGeometry(0.1, 0.02, 8, 20), dark, 0, 0, -0.3);
      break;
    }
  }
  return g;
}