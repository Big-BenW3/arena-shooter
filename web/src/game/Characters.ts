/**
 * TOY-ROBOT CHARACTERS — one base body, four cosmetic variants.
 * (pip / chonk / bolt / biscuit; ARCHITECTURE §9 "character + arena".)
 *
 * The physics capsule stays the source of truth (radius 0.4, feet at pos.y,
 * centre at pos.y + PLAYER_H/2 — see game/Arena.ts). This rig is the VISUAL
 * stand-in: a chunky toy robot sized to sit inside that silhouette so the read
 * ("what you see is roughly the hitbox") never breaks.
 *
 * Everything is built from Three primitives with SHARED geometry (module
 * level, built once) and per-instance material clones (so hit-flash / death
 * fade affect only that one remote). No textures, no allocations after setup.
 */
import * as THREE from 'three';
import type { CharacterId, WeaponId } from '@arena/shared';

/* ------------------------------- variants -------------------------------- */

export interface CharacterVariant {
  /** Accent colour (chest plate, antenna tip, weapon stub). */
  readonly accent: number;
  /** Vertical scale — bolt is tall, biscuit/chonk are short. */
  readonly height: number;
  /** Torso width scale — chonk is wide, bolt is slim. */
  readonly width: number;
  /** Head shape — biscuit is round. */
  readonly head: 'box' | 'ball';
  /** Head size scale. */
  readonly headScale: number;
  /** Antenna length (0 = none). */
  readonly antenna: number;
}

export const VARIANTS: Record<CharacterId, CharacterVariant> = {
  pip:     { accent: 0x8b6bff, height: 1.0,  width: 1.0,  head: 'box',  headScale: 1.0,  antenna: 0.16 },
  chonk:   { accent: 0xff5a52, height: 0.95, width: 1.45, head: 'box',  headScale: 1.22, antenna: 0.05 },
  bolt:    { accent: 0x17b6a7, height: 1.18, width: 0.82, head: 'box',  headScale: 0.92, antenna: 0.36 },
  biscuit: { accent: 0xffb02e, height: 0.92, width: 1.12, head: 'ball', headScale: 1.18, antenna: 0.0 },
};

/** Warm toy palette (matches the arena blockout). */
export const BODY_COLOR = 0xf7e6cd;
export const DARK_COLOR = 0x1a1410;
export const OUTLINE_COLOR = 0x1a1410;
/** Small stub held in the right hand, tinted by the equipped weapon. */
const STUB_COLORS: Record<WeaponId, number> = {
  pepper: 0xffd23f,
  thumper: 0xff7a2f,
  longshot: 0x4aa3ff,
  hailstorm: 0xff5a52,
  boomer: 0x5fbf5f,
};

/* ------------------------- shared geometry (built once) ------------------- */

const G = {
  torso: new THREE.BoxGeometry(0.62, 0.56, 0.44),
  chest: new THREE.BoxGeometry(0.3, 0.26, 0.1),
  headBox: new THREE.BoxGeometry(0.42, 0.38, 0.4),
  headBall: new THREE.SphereGeometry(0.23, 18, 14),
  eye: new THREE.SphereGeometry(0.06, 10, 8),
  pupil: new THREE.SphereGeometry(0.03, 8, 6),
  arm: new THREE.CapsuleGeometry(0.07, 0.2, 3, 8),
  boot: new THREE.BoxGeometry(0.16, 0.07, 0.24),
  leg: new THREE.CapsuleGeometry(0.09, 0.24, 3, 8),
  antenna: new THREE.CylinderGeometry(0.014, 0.02, 1, 6),
  antennaTip: new THREE.SphereGeometry(0.05, 8, 6),
  stub: new THREE.BoxGeometry(0.05, 0.09, 0.3),
  shadow: new THREE.CircleGeometry(0.55, 22),
  spark: new THREE.TetrahedronGeometry(0.17),
  muzzle: new THREE.ConeGeometry(0.05, 0.16, 8),
} as const;

/** Shared (non-cloned) materials — per-WeaponId colour stubs only. */
const STUB_MATS = new Map<WeaponId, THREE.MeshStandardMaterial>();
function stubMaterial(weapon: WeaponId): THREE.MeshStandardMaterial {
  let m = STUB_MATS.get(weapon);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color: STUB_COLORS[weapon], roughness: 0.5 });
    STUB_MATS.set(weapon, m);
  }
  return m;
}

/* --------------------------------- the rig -------------------------------- */

export interface CharacterRig {
  /** Feet at local y=0, yaw applied here (matches the physics capsule). */
  readonly root: THREE.Group;
  /** Bob / squash / death scale are applied here. */
  readonly body: THREE.Group;
  readonly legL: THREE.Group;
  readonly legR: THREE.Group;
  readonly armL: THREE.Group;
  readonly armR: THREE.Group;
  readonly shadow: THREE.Mesh;
  readonly spark: THREE.Mesh;
  readonly muzzle: THREE.Mesh;
  /** Materials cloned per instance — disposed when the remote leaves. */
  readonly materials: THREE.Material[];
  /** Body + accent clones; driven to emissive on a hit. */
  readonly flash: THREE.MeshStandardMaterial[];
}

/**
 * Build the toy-robot rig for one character variant. Callers own nothing but
 * the returned tree: geometry is shared, `materials` must be disposed.
 */
export function buildRig(character: CharacterId, weapon: WeaponId): CharacterRig {
  const v = VARIANTS[character] ?? VARIANTS.pip;

  /* per-instance material clones (hit flash / death fade / shadow opacity) */
  const bodyMat = new THREE.MeshStandardMaterial({ color: BODY_COLOR, roughness: 0.75, metalness: 0.05 });
  const accentMat = new THREE.MeshStandardMaterial({ color: v.accent, roughness: 0.5, metalness: 0.05 });
  const darkMat = new THREE.MeshStandardMaterial({ color: DARK_COLOR, roughness: 0.6 });
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35 });
  const pupilMat = new THREE.MeshStandardMaterial({ color: DARK_COLOR, roughness: 0.4 });
  const outlineMat = new THREE.MeshBasicMaterial({ color: OUTLINE_COLOR, side: THREE.BackSide });
  const shadowMat = new THREE.MeshBasicMaterial({
    color: DARK_COLOR, transparent: true, opacity: 0.26, depthWrite: false,
  });
  const sparkMat = new THREE.MeshBasicMaterial({ color: 0xfff3e0, transparent: true, opacity: 0, depthWrite: false });
  const muzzleMat = new THREE.MeshBasicMaterial({
    color: 0xffc63f, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const materials: THREE.Material[] = [
    bodyMat, accentMat, darkMat, eyeMat, pupilMat, outlineMat, shadowMat, sparkMat, muzzleMat,
  ];

  const root = new THREE.Group();
  root.name = `remote-${character}`;
  const body = new THREE.Group();
  body.name = 'body';
  root.add(body);

  /* legs — pivots at the hip so the swing reads from the top down */
  const hipX = 0.14 * v.width;
  const legL = new THREE.Group();
  const legR = new THREE.Group();
  legL.position.set(-hipX, 0.44, 0);
  legR.position.set(hipX, 0.44, 0);
  for (const leg of [legL, legR]) {
    const limb = new THREE.Mesh(G.leg, darkMat);
    limb.position.set(0, -0.21, 0);
    const boot = new THREE.Mesh(G.boot, accentMat);
    boot.position.set(0, -0.41, 0.03);
    leg.add(limb, boot);
    body.add(leg);
  }

  /* torso + accent chest plate */
  const torso = new THREE.Mesh(G.torso, bodyMat);
  torso.scale.set(v.width, 1, 1);
  torso.position.y = 0.72;
  const chest = new THREE.Mesh(G.chest, accentMat);
  chest.scale.set(0.95, 0.95, 1);
  chest.position.set(0, 0.78, 0.24 * v.width + 0.03);
  body.add(torso, chest);

  /* readability outline: a slightly larger back-side hull */
  const torsoOutline = new THREE.Mesh(G.torso, outlineMat);
  torsoOutline.scale.set(v.width * 1.09, 1.09, 1.09);
  torsoOutline.position.y = 0.72;

  /* head + eyes (eyes face local +z, so facing reads at a glance) */
  const headGeo = v.head === 'ball' ? G.headBall : G.headBox;
  const headHalf = v.head === 'ball' ? 0.23 : 0.19;
  const headY = 1.0 + headHalf * v.headScale;
  const head = new THREE.Mesh(headGeo, bodyMat);
  head.scale.setScalar(v.headScale);
  head.position.y = headY;
  const headOutline = new THREE.Mesh(headGeo, outlineMat);
  headOutline.scale.setScalar(v.headScale * 1.09);
  headOutline.position.y = headY;
  const eyeZ = (v.head === 'ball' ? 0.215 : 0.195) * v.headScale;
  for (const x of [-0.1, 0.1]) {
    const eye = new THREE.Mesh(G.eye, eyeMat);
    eye.position.set(x, headY + 0.02, eyeZ);
    const pupil = new THREE.Mesh(G.pupil, pupilMat);
    pupil.position.set(x, headY + 0.02, eyeZ + 0.04);
    body.add(eye, pupil);
  }

  /* antenna — per-variant length; biscuit has none */
  if (v.antenna > 0) {
    const a = new THREE.Mesh(G.antenna, darkMat);
    a.scale.y = v.antenna;
    a.position.y = headY + headHalf * v.headScale + v.antenna / 2;
    const tip = new THREE.Mesh(G.antennaTip, accentMat);
    tip.position.y = headY + headHalf * v.headScale + v.antenna + 0.04;
    body.add(a, tip);
  }
  body.add(head, headOutline, torsoOutline);

  /* arms — pivots at the shoulder; the right hand holds a weapon stub */
  const shoulderX = 0.34 * v.width + 0.06;
  const armL = new THREE.Group();
  const armR = new THREE.Group();
  armL.position.set(-shoulderX, 0.95, 0);
  armR.position.set(shoulderX, 0.95, 0);
  for (const arm of [armL, armR]) {
    const limb = new THREE.Mesh(G.arm, darkMat);
    limb.position.set(0, -0.17, 0);
    arm.add(limb);
    body.add(arm);
  }
  const stub = new THREE.Mesh(G.stub, stubMaterial(weapon));
  stub.position.set(0.07, -0.33, 0.08);
  armR.add(stub);

  /* contact shadow — a dark blob under the feet (cheap, no shadow maps) */
  const shadow = new THREE.Mesh(G.shadow, shadowMat);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = 0.02;
  root.add(shadow);

  /* one-shot feedback: hit spark on the chest, muzzle flash at the hand */
  const spark = new THREE.Mesh(G.spark, sparkMat);
  spark.position.set(0, 0.86, 0.34);
  spark.visible = false;
  body.add(spark);
  const muzzle = new THREE.Mesh(G.muzzle, muzzleMat);
  muzzle.rotation.x = Math.PI / 2; // cone points +z (aim direction)
  muzzle.position.set(0.14, -0.3, 0.14);
  muzzle.visible = false;
  armR.add(muzzle);

  /* readability: dark outline already pops against the warm sky/ground. */
  root.scale.setScalar(v.height);

  return {
    root, body, legL, legR, armL, armR, shadow, spark, muzzle,
    materials, flash: [bodyMat, accentMat],
  };
}

/** Dispose the per-instance materials (shared geometry is never touched). */
export function disposeRig(rig: CharacterRig): void {
  for (const m of rig.materials) m.dispose();
}