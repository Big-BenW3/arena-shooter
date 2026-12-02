/**
 * Renders + interpolates OTHER players between the two most recent snapshots,
 * so remote movement stays smooth at 20–30 snapshots/s (ARCHITECTURE §4).
 * Placeholder capsule meshes stand in until the approved character models are
 * wired (see Asset Reference — one base body + 4 cosmetic variants).
 */
import * as THREE from 'three';
import type { Snapshot, EntityState } from '@arena/shared';

interface Remote {
  mesh: THREE.Object3D;
  prev: EntityState;
  next: EntityState;
  prevTime: number;
  nextTime: number;
}

const CHAR_COLORS: Record<string, number> = {
  pip: 0x8b6bff, chonk: 0xff5a52, bolt: 0x17b6a7, biscuit: 0xffb02e,
};

export class RemotePlayers {
  private readonly map = new Map<string, Remote>();

  constructor(private readonly scene: THREE.Scene, private readonly localId: () => string) {}

  /** Ingest a snapshot; create/update remote entities (skip the local player). */
  ingest(snap: Snapshot) {
    const seen = new Set<string>();
    for (const e of snap.entities) {
      if (e.id === this.localId()) continue;
      seen.add(e.id);
      let r = this.map.get(e.id);
      if (!r) {
        r = { mesh: this.makeMesh(e), prev: e, next: e, prevTime: snap.time, nextTime: snap.time };
        this.scene.add(r.mesh);
        this.map.set(e.id, r);
      } else if (snap.time < r.nextTime) {
        // Out-of-order / late snapshot: re-anchor instead of inverting the
        // interpolation window (which would teleport the remote).
        r.prev = e; r.prevTime = snap.time;
        r.next = e; r.nextTime = snap.time;
      } else {
        r.prev = r.next; r.prevTime = r.nextTime;
        r.next = e; r.nextTime = snap.time;
      }
    }
    // Remove entities no longer present.
    for (const [id, r] of this.map) {
      if (!seen.has(id)) { this.scene.remove(r.mesh); this.map.delete(id); }
    }
  }

  /** Interpolate every remote toward `now` (ms, server clock domain). */
  update(now: number) {
    for (const r of this.map.values()) {
      const span = Math.max(1, r.nextTime - r.prevTime);
      const t = Math.min(1, Math.max(0, (now - r.prevTime) / span));
      r.mesh.position.set(
        lerp(r.prev.pos.x, r.next.pos.x, t),
        lerp(r.prev.pos.y, r.next.pos.y, t),
        lerp(r.prev.pos.z, r.next.pos.z, t),
      );
      r.mesh.rotation.y = lerpAngle(r.prev.yaw, r.next.yaw, t);
    }
  }

  private makeMesh(e: EntityState): THREE.Object3D {
    const geo = new THREE.CapsuleGeometry(0.4, 1.0, 4, 8);
    const mat = new THREE.MeshStandardMaterial({ color: CHAR_COLORS[e.character] ?? 0xffffff });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(e.pos.x, e.pos.y + 0.9, e.pos.z);
    return mesh; // TODO: replace with the approved rigged character model.
  }
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
function lerpAngle(a: number, b: number, t: number) {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  return a + d * t;
}
