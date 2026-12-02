/**
 * First-person camera + view-model layer. The world is rendered with the main
 * camera; the FP arms + weapon are rendered on a SEPARATE layer with their own
 * FOV so the gun never clips walls (ARCHITECTURE §7). Here we set up the rig;
 * loading the actual arms/weapon models is TODO (see Asset Reference).
 */
import * as THREE from 'three';

export class FirstPersonCamera {
  readonly camera: THREE.PerspectiveCamera;
  /** Scene layer index the view model renders on. */
  static readonly VIEWMODEL_LAYER = 1;

  yaw = 0;
  pitch = 0;
  readonly position = new THREE.Vector3(0, 1.6, 0); // eye height

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(75, aspect, 0.05, 500);
    this.camera.layers.enable(FirstPersonCamera.VIEWMODEL_LAYER);
  }

  resize(aspect: number) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /** Point the camera from yaw/pitch/position. */
  apply() {
    this.camera.position.copy(this.position);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    this.camera.quaternion.copy(q);
  }
}
