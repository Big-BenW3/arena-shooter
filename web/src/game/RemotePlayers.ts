/**
 * Renders + interpolates OTHER players between the two most recent snapshots,
 * so remote movement stays smooth at 20–30 snapshots/s (ARCHITECTURE §4).
 *
 * Each remote is a toy-robot rig from ./Characters (one base body, four
 * cosmetic variants) sized to sit inside the physics capsule that stays the
 * truth reference: radius 0.4, feet at pos.y, centre at pos.y + PLAYER_H/2.
 *
 * Animation is derived, never random:
 *  - walk speed comes from the interpolation delta of the two snapshots, so
 *    the leg/arm swing and the bob always match the visible ground speed;
 *  - landing squash is an edge trigger on the vertical velocity crossing the
 *    ground plane;
 *  - hit / death / respawn / muzzle are edges of the one-shot snapshot VFX
 *    flags (server clears them after exactly one broadcast — see
 *    server/src/game/snapshot.ts).
 * Idle bob and walk swing respect prefers-reduced-motion.
 */
import * as THREE from 'three';
import type { Snapshot, EntityState } from '@arena/shared';
import { buildRig, disposeRig, VARIANTS, type CharacterRig } from './Characters';

interface Remote {
  rig: CharacterRig;
  prev: EntityState;
  next: EntityState;
  prevTime: number;
  nextTime: number;
  /** Base height scale of the variant (death/pop animations multiply it). */
  base: number;
  dead: boolean;
  /** Smoothed horizontal speed (m/s), from the interpolation delta. */
  speed: number;
  /** Vertical velocity (m/s) implied by the snapshot window. */
  vy: number;
  airborne: boolean;
  phase: number;   // walk cycle (radians)
  bobT: number;    // idle bob clock (s)
  squashT: number; // landing squash timer (remaining s)
  flashT: number;  // hit flash (remaining s)
  sparkT: number;  // hit spark (remaining s)
  muzzleT: number; // muzzle flash (remaining s)
  deadT: number;   // death anim timer (running s, -1 = alive)
  popT: number;    // respawn pop timer (running s, -1 = not popping)
}

/* ------------------------------ tuning (fixed) ---------------------------- */

const FLASH_T = 0.16;
const SPARK_T = 0.26;
const MUZZLE_T = 0.09;
const SQUASH_T = 0.24;
const DEATH_POP_T = 0.1;   // quick inflate before the collapse
const DEATH_T = 0.55;      // total death anim
const POP_T = 0.34;        // respawn pop-in
/** Ground clearance (m) above which a remote counts as airborne. */
const AIR_EPS = 0.06;
/** Landing vertical speed (m/s) that triggers the squash. */
const LAND_VY = -2;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
function lerpAngle(a: number, b: number, t: number) {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  return a + d * t;
}

export class RemotePlayers {
  private readonly map = new Map<string, Remote>();
  private readonly reduced: boolean;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly localId: () => string,
    reducedMotion = matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  ) {
    this.reduced = reducedMotion;
  }

  /** Ingest a snapshot; create/update remote entities (skip the local player). */
  ingest(snap: Snapshot) {
    const seen = new Set<string>();
    for (const e of snap.entities) {
      if (e.id === this.localId()) continue;
      seen.add(e.id);
      let r = this.map.get(e.id);
      if (!r) {
        const rig = buildRig(e.character, e.weapon);
        rig.root.position.set(e.pos.x, e.pos.y, e.pos.z);
        rig.root.rotation.y = e.yaw;
        this.scene.add(rig.root);
        const spawnDead = e.health <= 0;
        r = {
          rig, prev: e, next: e, prevTime: snap.time, nextTime: snap.time,
          base: VARIANTS[e.character]?.height ?? 1,
          dead: spawnDead, speed: 0, vy: 0, airborne: false,
          phase: 0, bobT: 0, squashT: 0, flashT: 0, sparkT: 0, muzzleT: 0,
          deadT: spawnDead ? DEATH_T : -1, popT: -1,
        };
        this.map.set(e.id, r);
      } else {
        // One-shot VFX edges from the server flags.
        if (e.flags?.hit) { r.flashT = FLASH_T; r.sparkT = SPARK_T; }
        if (e.flags?.firing) r.muzzleT = MUZZLE_T;
        const nowDead = e.health <= 0;
        if (nowDead && !r.dead) r.deadT = 0;            // death anim starts
        else if (!nowDead && r.dead) { r.deadT = -1; r.popT = 0; } // respawn pop
        r.dead = nowDead;
        r.prev = r.next; r.prevTime = r.nextTime;
        r.next = e; r.nextTime = snap.time;
      }
    }
    // Remove entities no longer present.
    for (const [id, r] of this.map) {
      if (!seen.has(id)) {
        this.scene.remove(r.rig.root);
        disposeRig(r.rig);
        this.map.delete(id);
      }
    }
  }

  /** Interpolate + animate every remote. `now` is server-clock ms. */
  update(now: number, dt: number) {
    const step = Math.min(1, dt * 8);
    for (const r of this.map.values()) {
      const rig = r.rig;
      const span = Math.max(1, r.nextTime - r.prevTime);
      const t = clamp01((now - r.prevTime) / span);

      const px = lerp(r.prev.pos.x, r.next.pos.x, t);
      const py = lerp(r.prev.pos.y, r.next.pos.y, t);
      const pz = lerp(r.prev.pos.z, r.next.pos.z, t);
      const yaw = lerpAngle(r.prev.yaw, r.next.yaw, t);

      // Smoothed speed/vertical velocity implied by the snapshot window.
      const secs = span / 1000;
      const inst = secs > 0
        ? Math.hypot(r.next.pos.x - r.prev.pos.x, r.next.pos.z - r.prev.pos.z) / secs
        : 0;
      r.speed = lerp(r.speed, inst, step);
      r.vy = lerp(r.vy, secs > 0 ? (r.next.pos.y - r.prev.pos.y) / secs : 0, Math.min(1, dt * 10));

      const wasAir = r.airborne;
      r.airborne = r.next.pos.y > AIR_EPS || r.vy < -1.2;
      if (wasAir && !r.airborne && r.vy < LAND_VY) r.squashT = SQUASH_T;

      // ---- timers ----
      r.squashT = Math.max(0, r.squashT - dt);
      r.flashT = Math.max(0, r.flashT - dt);
      r.sparkT = Math.max(0, r.sparkT - dt);
      r.muzzleT = Math.max(0, r.muzzleT - dt);
      if (r.deadT >= 0) r.deadT = Math.min(DEATH_T, r.deadT + dt);
      if (r.popT >= 0) r.popT = r.popT + dt >= POP_T ? -1 : r.popT + dt;

      // ---- walk cycle + idle bob (skipped under reduced motion) ----
      const moving = r.speed > 0.15 && !r.dead;
      if (!this.reduced) {
        if (moving) r.phase += dt * (4 + r.speed * 1.4);
        r.bobT += dt;
      }
      const swing = this.reduced ? 0 : Math.sin(r.phase) * 0.55 * Math.min(1, r.speed / 6);
      const bob = this.reduced ? 0 : (moving ? Math.abs(Math.sin(r.phase)) * 0.045 : Math.sin(r.bobT * 2) * 0.018);
      rig.legL.rotation.x = swing;
      rig.legR.rotation.x = -swing;
      rig.armL.rotation.x = -swing * 0.8;
      rig.armR.rotation.x = swing * 0.5 + (rig.muzzle.visible ? -0.15 : 0);
      rig.body.position.y = bob;

      // ---- landing squash ----
      let sx = 1;
      let sy = 1;
      if (r.squashT > 0) {
        const k = r.squashT / SQUASH_T;            // 1 → 0
        const ease = Math.sin(k * Math.PI) * 0.35;
        sy = 1 - ease * 0.5;
        sx = 1 + ease * 0.35;
      }

      // ---- death / respawn scale ----
      let scale = r.base;
      let sink = 0;
      if (r.deadT >= 0) {
        const p = r.deadT / DEATH_T;
        if (p < DEATH_POP_T / DEATH_T) {
          scale = r.base * (1 + 1.6 * (p / (DEATH_POP_T / DEATH_T))); // inflate
        } else {
          const q = (p - DEATH_POP_T / DEATH_T) / (1 - DEATH_POP_T / DEATH_T);
          scale = r.base * Math.max(0.04, lerp(1.25, 0.04, q));
          sink = 0.25 * q;
        }
      } else if (r.popT >= 0) {
        const q = r.popT / POP_T;
        scale = r.base * lerp(0.15, 1, q) * (1 + 0.25 * Math.sin(q * Math.PI));
      }
      rig.root.scale.set(scale * sx, scale * sy, scale * sx);
      rig.root.position.set(px, py - sink, pz);
      rig.root.rotation.y = yaw;

      // ---- VFX edges ----
      const flashing = r.flashT > 0;
      for (const m of rig.flash) {
        m.emissive.setHex(flashing ? 0xff5a2e : 0x000000);
        m.emissiveIntensity = flashing ? r.flashT / FLASH_T : 0;
      }
      rig.spark.visible = r.sparkT > 0 && !r.dead;
      if (rig.spark.visible) {
        (rig.spark.material as THREE.MeshBasicMaterial).opacity = r.sparkT / SPARK_T;
        rig.spark.rotation.y += dt * 9;
        rig.spark.rotation.x += dt * 6;
      }
      rig.muzzle.visible = r.muzzleT > 0 && !r.dead;
      if (rig.muzzle.visible) {
        (rig.muzzle.material as THREE.MeshBasicMaterial).opacity = r.muzzleT / MUZZLE_T;
      }

      // ---- contact shadow: fades with height, hidden when dead/collapsed ----
      const shadowMat = rig.shadow.material as THREE.MeshBasicMaterial;
      shadowMat.opacity = r.dead ? 0 : 0.26 * clamp01(1 - (py - sink) / 3);
      rig.shadow.visible = !r.dead && scale > 0.2;
    }
  }
}