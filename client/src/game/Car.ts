import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { CarModel, DEFAULT_LIVERY, type Livery } from './CarModel';
import { CAR, ENGINE, GEARBOX } from './config';
import { Drivetrain, type ShiftEvent } from './Drivetrain';
import type { GhostPose } from './GhostLap';
import type { Controls } from './Input';
import { tyreForces, type TyreSpec } from './Tyre';

export interface Pose {
  position: THREE.Vector3;
  yaw: number;
}

interface Wheel {
  readonly front: boolean;
  readonly left: boolean;
  /** Mount point in chassis space; the suspension ray starts here. */
  readonly mount: THREE.Vector3;
  readonly tyre: TyreSpec;
  steer: number;
  /** Current spring length (m) and the previous one for damping. */
  length: number;
  prevLength: number;
  contact: boolean;
  readonly contactPoint: THREE.Vector3;
  readonly normal: THREE.Vector3;
  /** Vertical load (N). */
  load: number;
  /** Visual spin angle (rad). */
  rotation: number;
  /** Telemetry from the last step. */
  slip: number;
  usage: number;
}

const UP = new THREE.Vector3(0, 1, 0);
const NOMINAL_LOAD = (CAR.mass * 9.81) / 4;

// Scratch objects (no allocations in the physics loop).
const Q = new THREE.Quaternion();
const POS = new THREE.Vector3();
const FWD = new THREE.Vector3();
const LEFT = new THREE.Vector3();
const BODY_UP = new THREE.Vector3();
const WF = new THREE.Vector3();
const WL = new THREE.Vector3();
const TMP = new THREE.Vector3();
const VEL = new THREE.Vector3();
const RAY = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });

/**
 * Race car with custom vehicle physics on top of a Rapier rigid body:
 * raycast spring-damper suspension with anti-roll bars, and a slip-angle tyre model (see Tyre.ts).
 * Rapier only integrates the chassis and handles collisions with walls.
 * Front wheels steer, rear wheels are driven by the engine through an automatic gearbox.
 */
export class Car {
  readonly object = new THREE.Group();
  readonly drivetrain = new Drivetrain(ENGINE, GEARBOX, CAR.wheelRadius);
  readonly wheels: Wheel[];
  /** 0..1 engine load from the last physics step (for sound). */
  engineLoad = 0;
  braking = false;
  /** Shifts since the last `takeShiftEvents()` call. */
  private shiftEvents: Exclude<ShiftEvent, null>[] = [];

  private readonly body: RAPIER.RigidBody;
  private livery = DEFAULT_LIVERY;
  private model = new CarModel();
  private steering = 0;
  /** Smoothed steering input (−1..1); keys are digital, the driver's hands aren't. */
  private steerInput = 0;

  constructor(
    private readonly world: RAPIER.World,
    scene: THREE.Scene,
    private spawn: Pose,
  ) {
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(spawn.position.x, spawn.position.y, spawn.position.z)
        .setRotation(yawQuat(spawn.yaw))
        .setCanSleep(false)
        .setAngularDamping(0.05),
    );

    const { x: hx, y: hy, z: hz } = CAR.halfExtents;
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(hx, hy, hz)
        .setMassProperties(CAR.mass, { x: 0, y: CAR.centerOfMassY, z: 0 }, CAR.inertia, { x: 0, y: 0, z: 0, w: 1 })
        .setFriction(0.3),
      this.body,
    );

    this.wheels = [
      [true, true],
      [true, false],
      [false, true],
      [false, false],
    ].map(([front, left]) => ({
      front,
      left,
      mount: new THREE.Vector3(front ? CAR.wheelBase : -CAR.wheelBase, CAR.wheelMountY, left ? -CAR.wheelTrack : CAR.wheelTrack),
      tyre: front ? CAR.frontTyre : CAR.rearTyre,
      steer: 0,
      length: CAR.suspensionRestLength,
      prevLength: CAR.suspensionRestLength,
      contact: false,
      contactPoint: new THREE.Vector3(),
      normal: new THREE.Vector3(0, 1, 0),
      load: 0,
      rotation: 0,
      slip: 0,
      usage: 0,
    }));

    this.object.add(this.model.root);
    scene.add(this.object);
  }

  /** Signed speed along the car's forward axis, m/s. */
  get speed(): number {
    const v = this.body.linvel();
    const r = this.body.rotation();
    FWD.set(1, 0, 0).applyQuaternion(Q.set(r.x, r.y, r.z, r.w));
    return v.x * FWD.x + v.y * FWD.y + v.z * FWD.z;
  }

  get position(): THREE.Vector3 {
    return this.object.position;
  }

  get quaternion(): THREE.Quaternion {
    return this.object.quaternion;
  }

  /** Chassis position straight from the physics body (valid between physics steps). */
  get bodyPosition(): RAPIER.Vector {
    return this.body.translation();
  }

  /** Chassis rotation straight from the physics body. */
  get bodyRotation(): RAPIER.Rotation {
    return this.body.rotation();
  }

  /** Chassis velocity (m/s, world space). */
  get velocity(): RAPIER.Vector {
    return this.body.linvel();
  }

  /** Current front wheel angle (rad, positive = left). */
  get steerAngle(): number {
    return this.steering;
  }

  takeShiftEvents(): Exclude<ShiftEvent, null>[] {
    const events = this.shiftEvents;
    this.shiftEvents = [];
    return events;
  }

  /**
   * Apply controls and all car forces; call once per physics step, before `world.step()`.
   * `gripAt` returns the tyre grip multiplier for a ground point (1 = tarmac).
   */
  update(controls: Controls, dt: number, gripAt?: (p: THREE.Vector3) => number): void {
    const body = this.body;
    const t = body.translation();
    const r = body.rotation();
    Q.set(r.x, r.y, r.z, r.w);
    POS.set(t.x, t.y, t.z);
    FWD.set(1, 0, 0).applyQuaternion(Q);
    LEFT.set(0, 0, -1).applyQuaternion(Q);
    BODY_UP.set(0, 1, 0).applyQuaternion(Q);

    const lv = body.linvel();
    const speed = lv.x * FWD.x + lv.y * FWD.y + lv.z * FWD.z;

    this.updateSteering(controls.steer, speed, dt);

    // Engine + gearbox. S selects reverse at a standstill, W selects 1st again.
    const drive = this.drivetrain.step({ throttle: controls.throttle, brake: controls.brake, speed, dt });
    this.engineLoad = drive.load;
    if (drive.shift) this.shiftEvents.push(drive.shift);

    // Service brakes: S while rolling forward, W while rolling backwards; hold the car when stopped.
    const brakePedal = speed > 0.5 ? controls.brake : speed < -0.5 ? controls.throttle : 0;
    // No pedals at walking pace: the car comes to a gentle stop and holds (no endless creeping).
    const noPedals = controls.throttle === 0 && controls.brake === 0;
    const holdBrake = noPedals && Math.abs(speed) < CAR.autoHoldSpeed ? CAR.autoHoldForce / 4 : 0;
    this.braking = brakePedal > 0;

    this.updateSuspension(dt);

    let totalLoad = 0;
    for (const w of this.wheels) totalLoad += w.load;

    let offroad = 0;
    for (const w of this.wheels) {
      if (!w.contact) {
        w.slip = 0;
        w.usage = 0;
        continue;
      }
      // Wheel frame on the ground plane: heading turned by the steering angle.
      WF.copy(FWD).multiplyScalar(Math.cos(w.steer)).addScaledVector(LEFT, Math.sin(w.steer));
      WF.addScaledVector(w.normal, -WF.dot(w.normal)).normalize();
      WL.crossVectors(w.normal, WF);

      const cv = body.velocityAtPoint(w.contactPoint);
      VEL.set(cv.x, cv.y, cv.z);
      const vLong = VEL.dot(WF);
      const vLat = VEL.dot(WL);
      w.rotation += (vLong / CAR.wheelRadius) * dt;

      const grip = gripAt ? gripAt(w.contactPoint) : 1;
      offroad += 1 - grip;
      const bias = w.front ? CAR.brakeBias : 1 - CAR.brakeBias;
      const brake = Math.max(holdBrake, (brakePedal * CAR.brakeForce * bias) / 2);

      const out = tyreForces(
        {
          load: w.load,
          nominalLoad: NOMINAL_LOAD,
          vLong,
          vLat,
          drive: w.front ? 0 : drive.driveForce / 2,
          brake,
          locked: !w.front && controls.handbrake && Math.abs(speed) > 1,
          surfaceGrip: grip,
          mass: (CAR.mass * w.load) / Math.max(totalLoad, 1),
          dt,
        },
        w.tyre,
        CAR.assists,
      );
      w.slip = out.slip;
      w.usage = out.usage;

      TMP.copy(WF).multiplyScalar(out.fx * dt).addScaledVector(WL, out.fy * dt);
      body.applyImpulseAtPoint(TMP, w.contactPoint, true);
    }

    this.applyAero(dt, offroad * CAR.offroadDrag);
  }

  /**
   * Keyboard-friendly steering. At low speed: plain lock. At speed: aim the front tyres at
   * their peak slip angle relative to the direction the front axle actually travels.
   */
  private updateSteering(rawInput: number, speed: number, dt: number): void {
    const body = this.body;
    // Keyboard smoothing: full lock takes ~0.1 s when parking, ~0.25 s at 200 km/h.
    const fast = THREE.MathUtils.clamp(Math.abs(speed) / 55, 0, 1);
    const centring = Math.abs(rawInput) < Math.abs(this.steerInput) || Math.sign(rawInput) !== Math.sign(this.steerInput);
    const rate = centring ? CAR.steerInputReturnRate : THREE.MathUtils.lerp(CAR.steerInputRate[0], CAR.steerInputRate[1], fast);
    this.steerInput += THREE.MathUtils.clamp(rawInput - this.steerInput, -rate * dt, rate * dt);
    const input = this.steerInput;

    // Body slip angle at the centre of mass: steering into a slide (countersteer) comes for free.
    // Deliberately not the front axle's direction, which includes yaw rate and would cancel
    // the natural yaw damping of the front tyres (the car starts to pendulum).
    const lv = body.linvel();
    VEL.set(lv.x, lv.y, lv.z);
    const v = Math.max(Math.abs(speed), 1);
    const bodySlip = Math.atan2(VEL.dot(LEFT), v);
    // Expected cornering at the grip limit -> extra angle the front axle needs on top of the slip angle.
    const aLat = CAR.steerAssistGrip * (9.81 + (CAR.downforceCoefficient * v * v) / CAR.mass);
    const geometric = (CAR.wheelBase * aLat) / (v * v);

    const assist = THREE.MathUtils.smoothstep(speed, CAR.steerAssistFrom, CAR.steerAssistFull);
    const plain = input * CAR.maxSteer;
    const aimed = bodySlip + input * (CAR.frontTyre.peakSlip + geometric);
    const target = THREE.MathUtils.clamp(plain + (aimed - plain) * assist, -CAR.maxSteer, CAR.maxSteer);

    const returning = Math.abs(target) < Math.abs(this.steering) || Math.sign(target) !== Math.sign(this.steering);
    const maxDelta = (returning ? CAR.steerReturnSpeed : CAR.steerSpeed) * dt;
    this.steering += THREE.MathUtils.clamp(target - this.steering, -maxDelta, maxDelta);

    // Slight Ackermann: the inner wheel turns a bit more.
    const ackermann = 0.12 * Math.abs(this.steering);
    for (const w of this.wheels) {
      if (!w.front) continue;
      const inner = this.steering > 0 === w.left;
      w.steer = this.steering + Math.sign(this.steering) * (inner ? ackermann : -ackermann) * 0.5;
    }
  }

  /** Raycast spring-damper per wheel + anti-roll bars; applies the spring forces. */
  private updateSuspension(dt: number): void {
    const maxLen = CAR.suspensionRestLength;
    const minLen = maxLen - CAR.maxSuspensionTravel;

    for (const w of this.wheels) {
      TMP.copy(w.mount).applyQuaternion(Q).add(POS);
      RAY.origin = { x: TMP.x, y: TMP.y, z: TMP.z };
      RAY.dir = { x: -BODY_UP.x, y: -BODY_UP.y, z: -BODY_UP.z };
      const hit = this.world.castRayAndGetNormal(RAY, maxLen + CAR.wheelRadius, true, undefined, undefined, undefined, this.body);

      w.prevLength = w.length;
      if (!hit) {
        w.contact = false;
        w.length = maxLen;
        w.load = 0;
        continue;
      }
      w.contact = true;
      w.length = Math.max(hit.timeOfImpact - CAR.wheelRadius, minLen);
      w.contactPoint.copy(TMP).addScaledVector(BODY_UP, -hit.timeOfImpact);
      w.normal.set(hit.normal.x, hit.normal.y, hit.normal.z);
      if (w.prevLength >= maxLen) w.prevLength = w.length; // just landed: no damping spike

      const compression = maxLen - w.length;
      const velocity = (w.prevLength - w.length) / dt; // > 0 compressing
      const damping = velocity > 0 ? CAR.bumpDamping : CAR.reboundDamping;
      w.load = CAR.springRate * compression + damping * velocity;
    }

    // Anti-roll bars move load from the less to the more compressed side.
    for (const [a, b, k] of [
      [0, 1, CAR.antiRollFront],
      [2, 3, CAR.antiRollRear],
    ] as const) {
      const wa = this.wheels[a];
      const wb = this.wheels[b];
      if (!wa.contact || !wb.contact) continue;
      const f = k * (wb.length - wa.length);
      wa.load += f;
      wb.load -= f;
    }

    for (const w of this.wheels) {
      if (!w.contact) continue;
      w.load = Math.max(0, w.load);
      TMP.copy(BODY_UP).multiplyScalar(w.load * dt);
      this.body.applyImpulseAtPoint(TMP, w.contactPoint, true);
    }
  }

  /**
   * Aerodynamics + rolling resistance: drag (+ extra on grass) opposite to the velocity,
   * downforce on each axle along the car's own down axis, both growing with v².
   */
  private applyAero(dt: number, extraRolling: number): void {
    const v = this.body.linvel();
    const speed = Math.hypot(v.x, v.y, v.z);
    if (speed < 0.01) return;
    const force =
      CAR.dragCoefficient * speed * speed + (CAR.rollingResistance + extraRolling) * speed + (speed > 0.2 ? CAR.rollingFriction : 0);
    const k = (-force * dt) / speed;
    this.body.applyImpulse({ x: v.x * k, y: v.y * k, z: v.z * k }, true);

    const down = CAR.downforceCoefficient * speed * speed * dt;
    for (const [x, share] of [
      [CAR.wheelBase, CAR.downforceFront],
      [-CAR.wheelBase, 1 - CAR.downforceFront],
    ] as const) {
      TMP.set(x, CAR.centerOfMassY, 0).applyQuaternion(Q).add(POS);
      VEL.copy(BODY_UP).multiplyScalar(-down * share);
      this.body.applyImpulseAtPoint(VEL, TMP, true);
    }
  }

  /** Copy physics state into the Three.js objects; call once per rendered frame. */
  syncVisuals(): void {
    const t = this.body.translation();
    const r = this.body.rotation();
    this.object.position.set(t.x, t.y, t.z);
    this.object.quaternion.set(r.x, r.y, r.z, r.w);

    this.wheels.forEach((w, i) => {
      const pivot = this.model.wheelPivots[i];
      pivot.position.set(w.mount.x, w.mount.y - w.length, w.mount.z);
      pivot.rotation.y = w.steer;
      this.model.wheelSpinners[i].rotation.z = -w.rotation;
    });
    this.model.setBraking(this.braking);
    this.model.setWheelSpeed(this.speed / CAR.wheelRadius);
    this.model.groundShadow(this.object.position, this.object.quaternion);
  }

  /**
   * Show the car at a recorded pose instead of its physics state (replay). The physics body is
   * untouched; the next `syncVisuals()` brings the car back.
   */
  showPose(pose: GhostPose, speed: number, distance: number): void {
    this.object.position.set(pose.x, pose.y, pose.z);
    this.object.quaternion.set(pose.qx, pose.qy, pose.qz, pose.qw);
    this.model.showPose(this.object.position, this.object.quaternion, pose.steer, pose.braking, speed, distance);
  }

  /** Where the car goes on the next `reset()`. */
  setSpawn(spawn: Pose): void {
    this.spawn = spawn;
  }

  setLivery(livery: Livery): void {
    if (livery === this.livery) return;
    this.livery = livery;
    this.model.dispose();
    this.model = new CarModel(livery);
    this.object.add(this.model.root);
    this.syncVisuals();
  }

  reset(): void {
    const p = this.spawn.position;
    this.body.setTranslation({ x: p.x, y: p.y, z: p.z }, true);
    this.body.setRotation(yawQuat(this.spawn.yaw), true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.steering = 0;
    this.steerInput = 0;
    for (const w of this.wheels) {
      w.steer = 0;
      w.length = w.prevLength = CAR.suspensionRestLength;
    }
    this.drivetrain.reset();
    this.shiftEvents = [];
  }
}

function yawQuat(yaw: number): RAPIER.Rotation {
  const q = new THREE.Quaternion().setFromAxisAngle(UP, yaw);
  return { x: q.x, y: q.y, z: q.z, w: q.w };
}
