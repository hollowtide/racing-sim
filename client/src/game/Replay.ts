import * as THREE from 'three';
import { CAR, ENGINE, GEARBOX } from './config';
import { Drivetrain, type ShiftEvent } from './Drivetrain';
import type { GhostLap, GhostPose } from './GhostLap';

/** Half of the time window (s) used to measure speed from recorded positions. */
const SPEED_WINDOW = 0.06;

/** Read-only view of a recorded lap: where the car was and how it moved at any lap time. */
export class LapMotion {
  private readonly scratch: GhostPose = { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, steer: 0, braking: false };
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();

  constructor(private readonly lap: GhostLap) {}

  get duration(): number {
    return this.lap.time;
  }

  /** Times outside the lap are clamped to its first / last moment. */
  pose(t: number, out: GhostPose): GhostPose {
    this.lap.sample(THREE.MathUtils.clamp(t, 0, this.lap.time), out);
    return out;
  }

  position(t: number, out: THREE.Vector3): THREE.Vector3 {
    const p = this.pose(t, this.scratch);
    return out.set(p.x, p.y, p.z);
  }

  /** Average velocity (m/s) between two moments. */
  velocity(from: number, to: number, out: THREE.Vector3): THREE.Vector3 {
    const t0 = Math.max(from, 0);
    const t1 = Math.min(to, this.lap.time);
    if (t1 - t0 < 1e-3) return out.set(0, 0, 0);
    return out.copy(this.position(t1, this.b)).sub(this.position(t0, this.a)).divideScalar(t1 - t0);
  }

  speed(t: number): number {
    return this.velocity(t - SPEED_WINDOW, t + SPEED_WINDOW, this.b).length();
  }

  /** Track sample the car had reached at lap time `t`. */
  sampleAt(t: number): number {
    const s = this.lap.splits;
    let lo = 0;
    let hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s[mid] <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** Lap time at which the car reached a sample; samples past the line give the lap's end. */
  timeAt(sample: number): number {
    const s = this.lap.splits;
    return sample >= s.length ? this.lap.time : s[Math.max(sample, 0)];
  }
}

/**
 * Plays a recorded lap in real time. Pedals, gear and rpm aren't recorded: they are worked out
 * from how the car accelerated, using the same gearbox logic as in the live game.
 */
export class Replay {
  readonly motion: LapMotion;
  readonly drivetrain = new Drivetrain(ENGINE, GEARBOX, CAR.wheelRadius);
  readonly pose: GhostPose = { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, steer: 0, braking: false };
  time = 0;
  speed = 0;
  engineLoad = 0;
  /** Distance covered since the start (m), for the wheels. */
  distance = 0;
  private shifts: Exclude<ShiftEvent, null>[] = [];

  constructor(lap: GhostLap) {
    this.motion = new LapMotion(lap);
    this.speed = this.motion.speed(0);
    // Laps start at racing speed: go through the gears before the first frame is shown.
    for (let i = 0; i < 200; i++) this.drive(1, false, 0.02);
    this.shifts = [];
    this.motion.pose(0, this.pose);
  }

  /** Returns false once the lap is over. */
  advance(dt: number): boolean {
    this.time += dt;
    if (this.time >= this.motion.duration) return false;
    this.motion.pose(this.time, this.pose);
    this.speed = this.motion.speed(this.time);
    this.distance += this.speed * dt;

    // Engine force = what accelerated the car + what drag took away.
    const accel = (this.motion.speed(this.time + 0.08) - this.motion.speed(this.time - 0.08)) / 0.16;
    const drag = (CAR.dragCoefficient * this.speed ** 2 + CAR.rollingResistance * this.speed) / CAR.mass;
    const throttle = this.pose.braking ? 0 : THREE.MathUtils.clamp((accel + drag) / 4, 0, 1);
    this.drive(throttle > 0.12 ? throttle : 0, this.pose.braking, dt);
    return true;
  }

  takeShiftEvents(): Exclude<ShiftEvent, null>[] {
    const events = this.shifts;
    this.shifts = [];
    return events;
  }

  private drive(throttle: number, braking: boolean, dt: number): void {
    const out = this.drivetrain.step({ throttle, brake: braking && this.speed > 1 ? 1 : 0, speed: this.speed, dt });
    this.engineLoad = out.load;
    if (out.shift) this.shifts.push(out.shift);
  }
}
