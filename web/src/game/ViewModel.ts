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
 *
 * Motion (every constant is module-level — the frame loop allocates nothing):
 *  - recoil kick + muzzle flash (additive cone + point light) on fire,
 *  - idle sway + walk bob, scaled by the smoothed ground speed,
 *  - sprint: the weapon dips and rolls while running,
 *  - settled aim: the gun centres toward the screen, sway tightens and the
 *    view camera FOV closes in to the per-weapon aim FOV,
 *  - a quick raise on weapon switch.
 *
 * prefers-reduced-motion removes the OSCILLATION (sway/bob) but keeps the
 * stance changes (sprint dip, aim tighten, recoil), which are state rather
 * than decoration and carry real information.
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

/** Per-weapon feel: how heavy each silhouette reads in the hands. */
interface WeaponFeel {
  /** Multiplier on sway/bob amplitude — light guns wobble more. */
  readonly wobble: number;
  /** Vertical dip (m) at full sprint. */
  readonly sprintDip: number;
  /** Roll (rad) at full sprint. */
  readonly sprintRoll: number;
  /** View-camera FOV in the settled-aim stance (tighter = "aim"). */
  readonly aimFov: number;
  /** Muzzle position in root space (forward is -z). */
  readonly muzzle: readonly [number, number, number];
}

const FEEL: Record<WeaponId, WeaponFeel> = {
  pepper:    { wobble: 1.25, sprintDip: 0.075, sprintRoll: 0.10, aimFov: 52, muzzle: [0, 0.01, -0.23] },
  thumper:   { wobble: 0.85, sprintDip: 0.10,  sprintRoll: 0.07, aimFov: 47, muzzle: [0, 0.0, -0.31] },
  longshot:  { wobble: 0.60, sprintDip: 0.085, sprintRoll: 0.05, aimFov: 38, muzzle: [0, 0.005, -0.63] },
  hailstorm: { wobble: 1.00, sprintDip: 0.09,  sprintRoll: 0.08, aimFov: 48, muzzle: [0, 0.02, -0.39] },
  boomer:    { wobble: 0.70, sprintDip: 0.12,  sprintRoll: 0.06, aimFov: 45, muzzle: [0, 0.0, -0.37] },
};

/** Base offset of the gun in camera space (right, down, forward). */
const REST = new THREE.Vector3(0.26, -0.24, -0.5);
/** Settled-aim rest: the gun centres a little and comes slightly forward. */
const AIM_REST = new THREE.Vector3(0.1, -0.2, -0.46);

const RECOIL_DECAY = 0.11;   // seconds for the kick to decay
const MUZZLE_FROM = 0.45;    // recoil level where the muzzle flash starts fading
const VIEW_FOV = 55;
const LERP_RATE = 7;         // stance easing rate (1/s)
const SWITCH_T = 0.22;       // weapon-raise animation (s)
const SWITCH_T_REDUCED = 0.08;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export class ViewModel {
  private readonly root = new THREE.Group();
  private readonly guns = new Map<WeaponId, THREE.Group>();
  private readonly viewCamera: THREE.PerspectiveCamera;
  private active: WeaponId = 'pepper';
  private recoil = 0;
  private swayT = 0;
  private bobPhase = 0;
  /** Set from ack/snapshot flags each frame; drives the recoil edge. */
  private firing = false;
  /** Locomotion stance, fed by main.ts from the smoothed local camera. */
  private speed = 0;         // horizontal ground speed (m/s)
  private sprinting = false;
  private aiming = false;
  /** Smoothed 0..1 eases for the stance changes (never snap). */
  private sprintEase = 0;
  private aimEase = 0;
  /** Weapon-switch raise timer (remaining s). */
  private switchT = 0;
  /** Muzzle flash: additive cone + a point light on the same layer. */
  private readonly flashMat: THREE.MeshBasicMaterial;
  private readonly flash: THREE.Mesh;
  private readonly flashLight: THREE.PointLight;
  /** media query kept alive so a preference change mid-session is honoured. */
  private readonly reducedMq: MediaQueryList | null;
  private reduced: boolean;
  /** Live listener — reassigning `reduced` keeps the stance logic honest when
   *  the OS setting flips without a reload. */
  private readonly onReducedChange = (e: MediaQueryListEvent) => { this.reduced = e.matches; };

  constructor(scene: THREE.Scene, viewCamera: THREE.PerspectiveCamera) {
    this.viewCamera = viewCamera;
    this.reducedMq = matchMedia?.('(prefers-reduced-motion: reduce)') ?? null;
    this.reduced = this.reducedMq?.matches ?? false;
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

    // Muzzle flash lives on the root (not the gun) so it can sit at the
    // active weapon's muzzle offset while still following the whole pose.
    this.flashMat = new THREE.MeshBasicMaterial({
      color: 0xffd98a, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    });
    this.flash = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.16, 10), this.flashMat);
    this.flash.rotation.x = -Math.PI / 2; // cone tip points forward (-z)
    this.flash.visible = false;
    this.flash.name = 'muzzle-flash';
    this.root.add(this.flash);
    this.flashLight = new THREE.PointLight(0xffc63f, 0, 3.5, 2);
    this.flashLight.name = 'muzzle-light';
    this.root.add(this.flashLight);
    for (const o of [this.flash, this.flashLight]) o.layers.set(LAYER);

    for (const id of Object.keys(COLORS) as WeaponId[]) {
      const gun = buildGun(id);
      gun.traverse((o) => o.layers.set(LAYER)); // every child, not just the group
      this.root.add(gun);
      this.guns.set(id, gun);
      gun.visible = id === this.active;
    }

    scene.add(viewCamera); // parented so the gun (layer 1) is traversed

    // Honour a mid-session reduced-motion change (OS toggle, devtools emulation).
    this.reducedMq?.addEventListener('change', this.onReducedChange);
  }

  /** Unparent + free GPU resources. Safe to call once; the game client never
   *  hot-reloads the view model, but this keeps the listener from outliving it. */
  dispose(): void {
    this.reducedMq?.removeEventListener('change', this.onReducedChange);
    const scene = this.viewCamera.parent;
    this.viewCamera.remove(this.root);
    scene?.remove(this.viewCamera);
    this.flash.geometry.dispose();
    this.flashMat.dispose();
    this.flashLight.dispose();
    for (const gun of this.guns.values()) {
      gun.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose();
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) m.dispose();
        }
      });
    }
    this.guns.clear();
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
    this.switchT = this.reduced ? SWITCH_T_REDUCED : SWITCH_T;
  }

  /** Continuous fire state (snapshot/ack flag for the local player). */
  setFiring(on: boolean): void {
    this.firing = on;
  }

  /** One-shot impulse (also fired by setFiring on the rising edge). */
  kick(): void {
    this.recoil = 1;
  }

  /** Horizontal ground speed (m/s) — drives walk bob and the sprint stance. */
  setSpeed(mps: number): void {
    this.speed = Number.isFinite(mps) ? Math.max(0, mps) : 0;
  }

  /** True while the player is running (dips + rolls the weapon). */
  setSprint(on: boolean): void {
    this.sprinting = on;
  }

  /** True in the settled-aim stance (centres the gun, tightens sway + FOV). */
  setAim(on: boolean): void {
    this.aiming = on;
  }

  update(dt: number): void {
    if (this.firing && this.recoil < 0.35) this.kick();
    this.firing = false;
    this.recoil = Math.max(0, this.recoil - dt / RECOIL_DECAY);
    this.switchT = Math.max(0, this.switchT - dt);

    // ---- eased stance (never snaps; the same code path for every state) ----
    const k = Math.min(1, dt * LERP_RATE);
    this.sprintEase += ((this.sprinting ? 1 : 0) - this.sprintEase) * k;
    this.aimEase += ((this.aiming ? 1 : 0) - this.aimEase) * k;

    const feel = FEEL[this.active];
    const r = this.reduced;
    const wob = r ? 0 : 1;                       // oscillation is the decoration
    const sprint = r ? this.sprintEase * 0.45 : this.sprintEase;
    const aim = this.aimEase;

    this.swayT += dt;
    this.bobPhase += dt * (2.2 + this.speed * 0.9);
    const swayAmp = wob * 0.006 * feel.wobble * (aim > 0.5 ? 0.35 : 1) * (1 + sprint * 0.6);
    const bobAmp = wob * Math.min(1, this.speed / 6) * 0.03 * feel.wobble;
    const s = Math.sin(this.swayT * 1.6);
    const c = Math.sin(this.swayT * 0.9);

    // ---- pose ----
    const raise = this.switchT > 0 ? 1 - Math.sin((1 - this.switchT / (r ? SWITCH_T_REDUCED : SWITCH_T)) * Math.PI * 0.5) : 0;
    const px = lerp(REST.x, AIM_REST.x, aim) + s * swayAmp + Math.sin(this.bobPhase) * bobAmp * 0.55 - raise * 0.05;
    const py = lerp(REST.y, AIM_REST.y, aim)
      + c * swayAmp * 0.7
      + Math.abs(Math.sin(this.bobPhase)) * bobAmp
      - sprint * feel.sprintDip
      - raise * 0.3
      + this.recoil * 0.012;
    const pz = lerp(REST.z, AIM_REST.z, aim) + sprint * 0.02 + this.recoil * 0.09;
    this.root.position.set(px, py, pz);

    this.root.rotation.set(
      -this.recoil * 0.18 + sprint * 0.05 - raise * 0.25,
      s * swayAmp * 1.3 + sprint * 0.05,
      c * swayAmp * 0.8 + sprint * feel.sprintRoll + this.recoil * 0.03,
    );

    // ---- muzzle flash (only during the first moments of the kick) ----
    const f = Math.max(0, (this.recoil - MUZZLE_FROM) / (1 - MUZZLE_FROM));
    this.flash.visible = f > 0.02;
    if (this.flash.visible) {
      const m = feel.muzzle;
      this.flash.position.set(m[0], m[1], m[2]);
      this.flash.rotation.z = this.recoil * 2.4; // deterministic spin, no randomness
      this.flash.scale.setScalar(0.75 + f * 0.55);
      this.flashMat.opacity = f;
      this.flashLight.position.copy(this.flash.position);
      this.flashLight.intensity = f * 5;
    } else if (this.flashLight.intensity !== 0) {
      this.flashLight.intensity = 0;
    }

    // ---- settled aim tightens the view camera FOV (per weapon) ----
    const fov = lerp(VIEW_FOV, feel.aimFov, aim);
    if (Math.abs(fov - this.viewCamera.fov) > 0.01) {
      this.viewCamera.fov = fov;
      this.viewCamera.updateProjectionMatrix();
    }
  }
}

/** Placeholder silhouettes — one toy prop per WeaponId. */
function buildGun(id: WeaponId): THREE.Group {
  const g = new THREE.Group();
  g.name = `weapon-${id}`;
  const mat = new THREE.MeshStandardMaterial({ color: COLORS[id], roughness: 0.45 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x241c17, roughness: 0.6 });
  const light = new THREE.MeshStandardMaterial({ color: 0xf7e6cd, roughness: 0.5 });
  const add = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number) => {
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.set(x, y, z);
    g.add(mesh);
    return mesh;
  };
  const barrel = (r: number, len: number, x: number, y: number, z: number) => {
    const m = add(new THREE.CylinderGeometry(r, r, len, 12), dark, x, y, z);
    m.rotation.x = Math.PI / 2; // cylinder lies along z
  };

  switch (id) {
    case 'pepper': {
      // small yellow pistol: short slide + grip + sight bead
      add(new THREE.BoxGeometry(0.06, 0.1, 0.22), mat, 0, 0, -0.08);
      barrel(0.018, 0.07, 0, 0.01, -0.2);
      add(new THREE.BoxGeometry(0.05, 0.12, 0.07), dark, 0, -0.09, 0.02).rotation.x = 0.35;
      add(new THREE.BoxGeometry(0.014, 0.025, 0.03), light, 0, 0.065, -0.17);
      break;
    }
    case 'thumper': {
      // chunky orange: wide receiver + top drum + fat muzzle + stock
      add(new THREE.BoxGeometry(0.14, 0.16, 0.3), mat, 0, 0, -0.05);
      const drum = add(new THREE.CylinderGeometry(0.075, 0.075, 0.08, 16), dark, 0, 0.1, -0.02);
      drum.rotation.z = Math.PI / 2;
      barrel(0.045, 0.13, 0, 0, -0.24);
      add(new THREE.BoxGeometry(0.055, 0.14, 0.07), dark, 0, -0.11, 0.04).rotation.x = 0.3;
      add(new THREE.BoxGeometry(0.05, 0.1, 0.11), dark, 0, -0.01, 0.13);
      break;
    }
    case 'longshot': {
      // long blue rifle: slim body + scope + long barrel + stock
      add(new THREE.BoxGeometry(0.06, 0.09, 0.5), mat, 0, 0, -0.16);
      barrel(0.016, 0.26, 0, 0.005, -0.5);
      add(new THREE.BoxGeometry(0.035, 0.04, 0.07), dark, 0, 0.055, -0.12);
      const scope = add(new THREE.CylinderGeometry(0.03, 0.03, 0.18, 12), dark, 0, 0.085, -0.12);
      scope.rotation.x = Math.PI / 2;
      add(new THREE.BoxGeometry(0.045, 0.12, 0.06), dark, 0, -0.09, 0.02).rotation.x = 0.3;
      add(new THREE.BoxGeometry(0.05, 0.09, 0.13), dark, 0, -0.005, 0.16);
      break;
    }
    case 'hailstorm': {
      // wide red: boxy receiver + twin barrels + magazine
      add(new THREE.BoxGeometry(0.22, 0.14, 0.34), mat, 0, 0, -0.04);
      add(new THREE.BoxGeometry(0.15, 0.06, 0.17), dark, 0, 0.02, -0.26);
      barrel(0.028, 0.2, -0.05, 0.02, -0.3);
      barrel(0.028, 0.2, 0.05, 0.02, -0.3);
      add(new THREE.BoxGeometry(0.05, 0.13, 0.06), dark, 0, -0.1, 0.03).rotation.x = 0.3;
      add(new THREE.BoxGeometry(0.09, 0.11, 0.06), dark, 0, -0.09, -0.06);
      break;
    }
    case 'boomer': {
      // green tube launcher: fat cylinder + muzzle/rear rings + grip + sight
      const tube = add(new THREE.CylinderGeometry(0.08, 0.095, 0.46, 16), mat, 0, 0, -0.12);
      tube.rotation.x = Math.PI / 2;
      add(new THREE.TorusGeometry(0.1, 0.022, 8, 20), dark, 0, 0, -0.34);
      add(new THREE.TorusGeometry(0.095, 0.02, 8, 20), dark, 0, 0, 0.1);
      add(new THREE.BoxGeometry(0.05, 0.12, 0.06), dark, 0, -0.1, 0.02).rotation.x = 0.35;
      add(new THREE.BoxGeometry(0.02, 0.055, 0.07), light, 0, 0.1, -0.06);
      break;
    }
  }
  return g;
}