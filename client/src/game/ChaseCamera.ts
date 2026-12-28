import * as THREE from 'three';
import type { Car } from './Car';

const FORWARD = new THREE.Vector3(1, 0, 0); // car's local forward
const VELOCITY = new THREE.Vector3();

/**
 * Third-person camera. It stays rigidly at a fixed distance behind the car, but its
 * heading lags slightly behind the car's heading, so you can see the car rotate into
 * a corner (instead of the whole world rotating with it). At speed it also leans towards the
 * direction of travel. FOV widens with speed.
 */
export class ChaseCamera {
  private readonly carHeading = new THREE.Vector3();
  private readonly heading = new THREE.Vector3(1, 0, 0);
  private readonly target = new THREE.Vector3();
  private readonly lookAt = new THREE.Vector3();
  private height = 0;
  private initialised = false;
  /** Smoothed longitudinal acceleration (m/s²) and the previous speed. */
  private accel = 0;
  private prevSpeed = 0;
  private time = 0;
  private readonly near: number;

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private readonly distance = 7,
    private readonly elevation = 2.6,
    /** How quickly the camera swings behind the car (1/s). Higher = stiffer. */
    private readonly headingStiffness = 7,
    private readonly baseFov = 62,
    private readonly maxExtraFov = 14,
  ) {
    this.near = camera.near;
  }

  update(car: Car, dt: number): void {
    // Heading flattened to the ground plane, so the camera ignores body roll/pitch.
    this.carHeading.copy(FORWARD).applyQuaternion(car.quaternion).setY(0);
    if (this.carHeading.lengthSq() < 1e-6) return;
    this.carHeading.normalize();
    // At speed, aim half-way towards where the car is actually going: the view swings into
    // the corner together with the car instead of trailing behind its nose.
    const v = car.velocity;
    const planar = Math.hypot(v.x, v.z);
    if (planar > 5 && car.speed > 0) {
      const w = 0.5 * Math.min((planar - 5) / 10, 1);
      this.carHeading.multiplyScalar(1 - w).add(VELOCITY.set(v.x / planar, 0, v.z / planar).multiplyScalar(w)).normalize();
    }

    if (!this.initialised) {
      this.heading.copy(this.carHeading);
      this.height = car.position.y;
      this.initialised = true;
    } else {
      // Frame-rate independent smoothing.
      this.heading.lerp(this.carHeading, 1 - Math.exp(-this.headingStiffness * dt)).normalize();
      this.height += (car.position.y - this.height) * (1 - Math.exp(-8 * dt));
    }

    // Sense of speed: the car pulls away when accelerating and closes in under braking,
    // the FOV kicks with acceleration and the camera vibrates slightly at high speed.
    const speed = car.speed;
    if (dt > 0) {
      const a = (speed - this.prevSpeed) / dt;
      this.accel += (THREE.MathUtils.clamp(a, -40, 25) - this.accel) * (1 - Math.exp(-4 * dt));
    }
    this.prevSpeed = speed;
    this.time += dt;
    const distance = this.distance + THREE.MathUtils.clamp(this.accel * 0.06, -0.9, 0.8);
    const speedFactor = Math.min(Math.abs(speed) / 55, 1);
    const shake = 0.012 * speedFactor * speedFactor;

    this.target.copy(car.position).addScaledVector(this.heading, -distance);
    this.target.y = this.height + this.elevation + shake * (Math.sin(this.time * 61) + 0.6 * Math.sin(this.time * 97));
    this.camera.position.copy(this.target);
    this.camera.position.x += shake * Math.sin(this.time * 73);

    this.lookAt.copy(car.position).addScaledVector(this.heading, 4);
    this.lookAt.y = this.height + 0.9;
    this.camera.lookAt(this.lookAt);

    const fov = this.baseFov + this.maxExtraFov * speedFactor * speedFactor + THREE.MathUtils.clamp(this.accel * 0.25, -3, 4);
    if (Math.abs(fov - this.camera.fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  /** Take the camera back after something else (the replay) has been driving it. */
  release(): void {
    this.snap();
    this.camera.near = this.near;
    this.camera.updateProjectionMatrix();
  }

  /** Snap to the target on the next update (after a reset). */
  snap(): void {
    this.initialised = false;
    this.accel = 0;
    this.prevSpeed = 0;
  }
}
