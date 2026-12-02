/**
 * First-person rig. TWO cameras share one transform:
 *  - `camera`      — the world pass (default layer 0 only).
 *  - `viewCamera`  — the view-model pass: its own ~55° FOV and its own layer,
 *                    so the FP weapon can never clip arena geometry
 *                    (ARCHITECTURE §7). game/ViewModel.ts owns its contents.
 */
import * as THREE from 'three';

export class FirstPersonCamera {
  readonly camera: THREE.PerspectiveCamera;
  /** Second camera for the view model: layer 1 only, tighter FOV. */
  readonly viewCamera: THREE.PerspectiveCamera;

  /** Scene layer index the view model renders on. */
  static readonly VIEWMODEL_LAYER = 1;

  yaw = 0;
  pitch = 0;
  readonly position = new THREE.Vector3(0, 1.6, 0); // eye height

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(75, aspect, 0.05, 500);
    this.camera.layers.set(0); // world pass: layer 0 only

    this.viewCamera = new THREE.PerspectiveCamera(55, aspect, 0.01, 50);
    this.viewCamera.layers.set(FirstPersonCamera.VIEWMODEL_LAYER);
  }

  resize(aspect: number) {
    for (const cam of [this.camera, this.viewCamera]) {
      cam.aspect = aspect;
      cam.updateProjectionMatrix();
    }
  }

  /** Point the camera from yaw/pitch/position and keep the view camera in sync. */
  apply() {
    this.camera.position.copy(this.position);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    this.camera.quaternion.copy(q);
    this.viewCamera.position.copy(this.position);
    this.viewCamera.quaternion.copy(q);
  }
}