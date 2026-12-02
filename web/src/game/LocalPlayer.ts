/**
 * Local player state on the laptop. Because controller input arrives phone →
 * server (not directly here), v1 drives the local player from the server's
 * authoritative `ack`, smoothed for responsiveness. Hooks are left for full
 * client-side prediction later (the server can also stream the player's own
 * input to the laptop to predict ahead of acks). See ARCHITECTURE §4.
 */
import type { AuthState } from '@arena/shared';
import type { FirstPersonCamera } from './FirstPersonCamera';

const SMOOTH = 0.35; // 0 = snap, 1 = never move; tune to avoid visible snapping

export class LocalPlayer {
  private target: AuthState | null = null;

  constructor(private readonly cam: FirstPersonCamera) {}

  /** Latest authoritative state, before smoothing (HUD + view model read this). */
  get auth(): AuthState | null {
    return this.target;
  }

  /** Receive the latest authoritative state for this player. */
  reconcile(auth: AuthState) {
    this.target = auth;
    // TODO: if predicting locally, replay un-acked inputs after seq `auth.seq`.
  }

  /** Called each render frame to ease the camera toward authoritative state. */
  update() {
    if (!this.target) return;
    this.cam.position.x += (this.target.pos.x - this.cam.position.x) * SMOOTH;
    this.cam.position.z += (this.target.pos.z - this.cam.position.z) * SMOOTH;
    this.cam.position.y += (this.target.pos.y + 1.6 - this.cam.position.y) * SMOOTH;
    this.cam.yaw += angleDelta(this.cam.yaw, this.target.yaw) * SMOOTH;
    this.cam.pitch += (this.target.pitch - this.cam.pitch) * SMOOTH;
    this.cam.apply();
  }
}

function angleDelta(a: number, b: number) {
  return ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
}
