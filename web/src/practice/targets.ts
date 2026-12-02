/**
 * Practice target BOARDS — the client half of the server's drill entities
 * (`kind: 'target'` in a snapshot). See server/src/game/practice.ts for the
 * authority: 3 stationary boards at fixed homes + 5 boards patrolling fixed
 * segments, each with 30 health and a ~2 s respawn. The client NEVER decides a
 * hit here: it only draws what the snapshot says, and the server's one-shot
 * `flags.hit` edge is what triggers the flash.
 *
 * Visual language (warm toy palette, same as the arena):
 *  - STATIONARY board: a red-orange panel in a cream frame, two amber rings
 *    painted on the face, standing on two legs;
 *  - MOVING board: a blue panel in the same cream frame with a chevron marker,
 *    carried on a stone pole, so the two kinds read apart before you shoot.
 * The variant is learned from the entity (stationary targets come first, and a
 * board that starts moving is promoted), so nothing here depends on a hardcoded
 * count drifting out of sync with the server.
 *
 * Per-board state machine: hit flash (emissive + pop + spark ring) → destroyed
 * (the board topples and stays down) → respawn (pop back up). Movement is
 * smoothed toward the authoritative position rather than stepped, so 20 Hz
 * snapshots read as continuous motion without guessing at the server clock.
 */
import * as THREE from 'three';
import type { Snapshot, EntityState } from '@arena/shared';

/* ------------------------------ board geometry ---------------------------- */

/** Board half-extents, mirroring the server's TARGET_* numbers (practice.ts). */
const BOARD_W = 1.6;
const BOARD_H = 1.4;
const BOARD_T = 0.3;
/** Feet / top of the board above the floor (TARGET_FEET_Y / TARGET_TOP_Y). */
const BOARD_FEET = 0.4;
const BOARD_CENTER_Y = (0.4 + 1.8) / 2; // = 1.1

/* -------------------------------- tuning --------------------------------- */

/** Hit flash + spark durations (s). */
const FLASH_T = 0.18;
const SPARK_T = 0.3;
/** How fast a toppled board completes its collapse (s). */
const COLLAPSE_T = 0.45;
/** Respawn pop duration (s). */
const POP_T = 0.34;
/** Position smoothing rate (1/s) — fast enough to feel live, smooth at 20 Hz. */
const SMOOTH_RATE = 22;

const STATIONARY_PANEL = 0xff5a52;
const MOVING_PANEL = 0x4aa3ff;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/* --------------------------- shared resources ----------------------------- */

const panelGeo = new THREE.BoxGeometry(BOARD_W, BOARD_H, BOARD_T);
const frameGeo = new THREE.BoxGeometry(BOARD_W + 0.14, BOARD_H + 0.14, BOARD_T - 0.06);
const ringGeo = new THREE.TorusGeometry(0.3, 0.045, 8, 20);
const ringCoreGeo = new THREE.CircleGeometry(0.1, 12);
const chevronGeo = new THREE.ConeGeometry(0.26, 0.32, 3);
const legGeo = new THREE.BoxGeometry(0.16, 1, 0.16);
const poleGeo = new THREE.BoxGeometry(0.14, 1, 0.14);
const baseGeo = new THREE.CylinderGeometry(0.42, 0.5, 0.12, 12);
const sparkGeo = new THREE.TorusGeometry(0.3, 0.05, 6, 18);

const frameMat = new THREE.MeshStandardMaterial({ color: 0xffe9c7, roughness: 0.55 });
const ringMat = new THREE.MeshStandardMaterial({ color: 0xffc02e, roughness: 0.5 });
const ringCoreMat = new THREE.MeshStandardMaterial({ color: 0x241c17, roughness: 0.7 });
const legMat = new THREE.MeshStandardMaterial({ color: 0xffc63f, roughness: 0.6 });
const poleMat = new THREE.MeshStandardMaterial({ color: 0x8a7f6e, roughness: 0.9 });
const baseMat = new THREE.MeshStandardMaterial({ color: 0x3a2e24, roughness: 0.85 });

interface Board {
  root: THREE.Group;
  /** Panel mesh + its own material (per-board emissive for the hit flash). */
  panel: THREE.Mesh;
  panelMat: THREE.MeshStandardMaterial;
  spark: THREE.Mesh;
  sparkMat: THREE.MeshBasicMaterial;
  /** Variant groups (one is always visible). */
  rings: THREE.Group;
  chevron: THREE.Group;
  legs: THREE.Group;
  pole: THREE.Group;
  /** Latest authoritative state. */
  target: THREE.Vector3;
  yaw: number;
  /** Smoothed render state. */
  cur: THREE.Vector3;
  yawCur: number;
  /** Variant: stationary look vs the moving look. */
  moving: boolean;
  /** Animation timers (remaining s; -1 = not running). */
  flashT: number;
  sparkT: number;
  popT: number;
  collapseT: number;
  /** Last known health (drives the toppled state). */
  dead: boolean;
}

export class PracticeTargets {
  private readonly map = new Map<string, Board>();

  constructor(private readonly scene: THREE.Scene) {}

  /** Ingest one snapshot: create/update boards, fire one-shot hit edges. */
  ingest(snap: Snapshot): void {
    const seen = new Set<string>();
    for (const e of snap.entities) {
      if (e.kind !== 'target') continue;
      seen.add(e.id);
      let b = this.map.get(e.id);
      if (!b) {
        b = this.makeBoard(e);
        this.map.set(e.id, b);
      }
      b.target.set(e.pos.x, e.pos.y, e.pos.z);
      b.yaw = e.yaw;
      // A board that starts walking is a mover — promote its look once, so the
      // two drill kinds always read apart even if the server reorders ids.
      if (!b.moving && b.cur.distanceTo(b.target) > 0.25) setMoving(b, true);
      if (e.flags?.hit) {
        b.flashT = FLASH_T;
        b.sparkT = SPARK_T;
      }
      const nowDead = e.health <= 0;
      if (nowDead && !b.dead) b.collapseT = 0;          // start the topple
      else if (!nowDead && b.dead) { b.collapseT = -1; b.popT = 0; } // respawn pop
      b.dead = nowDead;
    }
    // Boards no longer in the world are gone for good.
    for (const [id, b] of this.map) {
      if (!seen.has(id)) {
        this.scene.remove(b.root);
        b.panelMat.dispose();
        this.map.delete(id);
      }
    }
  }

  /** Smooth motion + run every per-board timer. `dt` is the frame delta (s). */
  update(dt: number): void {
    const step = 1 - Math.exp(-dt * SMOOTH_RATE);
    for (const b of this.map.values()) {
      b.cur.lerp(b.target, step);
      b.yawCur += shortestAngle(b.yawCur, b.yaw) * step;

      b.flashT = Math.max(0, b.flashT - dt);
      b.sparkT = Math.max(0, b.sparkT - dt);
      if (b.popT >= 0) b.popT = b.popT + dt >= POP_T ? -1 : b.popT + dt;
      if (b.collapseT >= 0) b.collapseT = Math.min(COLLAPSE_T, b.collapseT + dt);

      // ---- hit flash ----
      const flashing = b.flashT > 0;
      b.panelMat.emissive.setHex(flashing ? 0xfff3e0 : 0x000000);
      b.panelMat.emissiveIntensity = flashing ? 2.2 * (b.flashT / FLASH_T) : 0;

      // ---- spark ring (one-shot, additive, expands + fades) ----
      const sparking = b.sparkT > 0 && !b.dead;
      b.spark.visible = sparking;
      if (sparking) {
        const q = 1 - b.sparkT / SPARK_T;
        b.spark.scale.setScalar(0.6 + q * 1.9);
        b.sparkMat.opacity = (1 - q) * 0.9;
        b.spark.rotation.z += dt * 6;
      }

      // ---- destroyed: topple forward and stay down ----
      let scale = 1;
      let tilt = 0;
      let sink = 0;
      if (b.collapseT >= 0) {
        const p = b.collapseT / COLLAPSE_T;
        const ease = clamp01(p) * clamp01(p);
        tilt = ease * 1.35;             // tips forward onto its face
        scale = 1 - 0.12 * ease;
        sink = -0.12 * ease;
      } else if (b.popT >= 0) {
        const q = b.popT / POP_T;
        scale = lerp(0.15, 1, q) * (1 + 0.25 * Math.sin(q * Math.PI));
      }

      b.root.position.set(b.cur.x, b.cur.y + sink, b.cur.z);
      b.root.rotation.y = b.yawCur;
      b.root.rotation.x = tilt;
      b.root.scale.setScalar(scale);
    }
  }

  /** Number of live boards (mostly for diagnostics). */
  get count(): number {
    return this.map.size;
  }

  private makeBoard(e: EntityState): Board {
    const root = new THREE.Group();
    root.name = `target-${e.id}`;

    const panelMat = new THREE.MeshStandardMaterial({
      color: STATIONARY_PANEL, roughness: 0.5,
      emissive: new THREE.Color(0x000000), emissiveIntensity: 0,
    });
    const panel = new THREE.Mesh(panelGeo, panelMat);
    panel.name = 'panel';
    root.add(panel);

    const frame = new THREE.Mesh(frameGeo, frameMat);
    frame.position.z = -BOARD_T / 2 + 0.03;
    root.add(frame);

    // ---- stationary decoration: painted bullseye on the face ----
    const rings = new THREE.Group();
    const faceZ = BOARD_T / 2 + 0.02;
    const bullseye: Array<[THREE.BufferGeometry, THREE.Material, number]> = [
      [ringGeo, ringMat, 0.42 / 0.3],
      [ringGeo, ringMat, 0.3 / 0.3],
      [ringCoreGeo, ringCoreMat, 0.15 / 0.1],
    ];
    for (const [geo, mat, s] of bullseye) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.z = faceZ;
      mesh.scale.setScalar(s);
      rings.add(mesh);
    }
    root.add(rings);

    // ---- moving decoration: a chevron fin on top ----
    const chevron = new THREE.Group();
    const fin = new THREE.Mesh(chevronGeo, ringMat);
    fin.position.y = BOARD_H / 2 + 0.18;
    fin.rotation.x = Math.PI; // point down: "this one walks"
    chevron.add(fin);
    root.add(chevron);

    // ---- stationary stand: two legs ----
    const legs = new THREE.Group();
    const legH = BOARD_CENTER_Y - BOARD_H / 2 - BOARD_FEET;
    for (const sx of [-1, 1]) {
      const leg = new THREE.Mesh(legGeo, legMat);
      leg.scale.y = legH;
      leg.position.set(sx * (BOARD_W / 2 - 0.16), -BOARD_H / 2 - legH / 2, 0);
      legs.add(leg);
    }
    root.add(legs);

    // ---- moving stand: a stone pole to the floor with a base ----
    const pole = new THREE.Group();
    const poleH = BOARD_CENTER_Y - BOARD_H / 2 - 0.06;
    const shaft = new THREE.Mesh(poleGeo, poleMat);
    shaft.scale.y = poleH;
    shaft.position.y = -BOARD_H / 2 - poleH / 2;
    pole.add(shaft);
    const base = new THREE.Mesh(baseGeo, baseMat);
    base.position.y = -BOARD_H / 2 - poleH;
    pole.add(base);
    root.add(pole);

    // ---- one-shot spark ring (hidden until a hit lands) ----
    const sparkMat = new THREE.MeshBasicMaterial({
      color: 0xfff3e0, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    });
    const spark = new THREE.Mesh(sparkGeo, sparkMat);
    spark.position.z = BOARD_T / 2 + 0.04;
    spark.visible = false;
    root.add(spark);

    const b: Board = {
      root, panel, panelMat, spark, sparkMat,
      rings, chevron, legs, pole,
      target: new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z),
      yaw: e.yaw,
      cur: new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z),
      yawCur: e.yaw,
      moving: false,
      flashT: 0, sparkT: 0, popT: -1, collapseT: -1,
      dead: e.health <= 0,
    };
    setMoving(b, false);
    if (b.dead) b.collapseT = COLLAPSE_T; // spawn already destroyed → stay down
    this.scene.add(root);
    return b;
  }
}

/** Swap a board between the stationary and the moving look. */
function setMoving(b: Board, moving: boolean): void {
  b.moving = moving;
  b.rings.visible = !moving;
  b.legs.visible = !moving;
  b.chevron.visible = moving;
  b.pole.visible = moving;
  b.panelMat.color.setHex(moving ? MOVING_PANEL : STATIONARY_PANEL);
}

/** Shortest signed angle from a to b. */
function shortestAngle(a: number, b: number): number {
  return ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
}