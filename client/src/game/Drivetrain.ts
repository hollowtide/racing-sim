/**
 * Engine + automatic sequential gearbox. Pure logic (no Three.js / Rapier),
 * stepped at the fixed physics rate.
 *
 * Shifting mimics a race gearbox: upshift close to the limiter with a short torque cut,
 * aggressive downshifts under braking (each one blips the revs), kickdown on throttle.
 */

export interface EngineSpec {
  idleRpm: number;
  /** Rev limiter. */
  maxRpm: number;
  /** [rpm, Nm] pairs, ascending rpm. */
  torqueCurve: ReadonlyArray<readonly [number, number]>;
  /** Engine braking torque at maxRpm (Nm), scales linearly with rpm. */
  engineBrakeTorque: number;
  /** Rpm the slipping clutch holds when launching from low speed. */
  launchRpm: number;
  /** How quickly free-revving rpm follows its target (1/s). */
  revResponse: number;
}

export interface GearboxSpec {
  /** Forward gear ratios, 1st first. */
  ratios: readonly number[];
  reverseRatio: number;
  /** Drive is cut above this speed in reverse (m/s). */
  reverseSpeedLimit: number;
  finalDrive: number;
  efficiency: number;
  /** Torque cut during an upshift (s). */
  shiftTime: number;
  /** Minimum time between two shifts (s). */
  minShiftInterval: number;
  upshiftRpm: number;
  /** Under braking: downshift once the lower gear would be below this rpm. */
  brakingDownshiftRpm: number;
  /** On throttle: kick down if rpm falls below this and the lower gear fits under the upshift point. */
  kickdownRpm: number;
  /** Coasting: downshift below this rpm. */
  coastDownshiftRpm: number;
}

export interface DrivetrainInput {
  throttle: number;
  brake: number;
  /** Signed forward speed of the car (m/s). */
  speed: number;
  dt: number;
}

export type ShiftEvent = 'upshift' | 'downshift' | null;

export interface DrivetrainOutput {
  /** Total longitudinal force at the driven wheels (N), negative = backwards / engine braking. */
  driveForce: number;
  rpm: number;
  /** 0..1, how hard the engine is working (for sound). */
  load: number;
  shift: ShiftEvent;
}

const RPM_PER_RAD_S = 60 / (2 * Math.PI);

export class Drivetrain {
  /** 1..n forward, -1 reverse. */
  gear = 1;
  rpm: number;
  limiterActive = false;

  private shiftTimer = 0;
  private sinceShift = 0;
  private limiterTimer = 0;

  constructor(
    private readonly engine: EngineSpec,
    private readonly box: GearboxSpec,
    private readonly wheelRadius: number,
  ) {
    this.rpm = engine.idleRpm;
  }

  get gearLabel(): string {
    return this.gear < 0 ? 'R' : String(this.gear);
  }

  /** No combustion right now (upshift torque cut or rev limiter). */
  get ignitionCut(): boolean {
    return this.shiftTimer > 0 || this.limiterActive;
  }

  get topGear(): number {
    return this.box.ratios.length;
  }

  reset(): void {
    this.gear = 1;
    this.rpm = this.engine.idleRpm;
    this.shiftTimer = 0;
    this.sinceShift = 0;
    this.limiterTimer = 0;
    this.limiterActive = false;
  }

  step({ throttle, brake, speed, dt }: DrivetrainInput): DrivetrainOutput {
    const { engine: e, box } = this;
    this.sinceShift += dt;
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);

    // S at a standstill selects reverse; W from reverse selects 1st.
    if (brake > 0 && speed < 0.5 && this.gear > 0) this.gear = -1;
    else if (throttle > 0 && speed > -0.5 && this.gear < 0) this.gear = 1;
    const reversing = this.gear < 0;
    const pedal = reversing ? brake : throttle;

    let shift: ShiftEvent = null;
    if (!reversing) shift = this.autoShift(throttle, brake, speed);

    // Engine speed: locked to the wheels, except when the clutch slips at low speed.
    const ratio = this.totalRatio();
    const wheelRpm = (Math.abs(speed) / this.wheelRadius) * ratio * RPM_PER_RAD_S;
    const slipTarget = e.idleRpm + pedal * (e.launchRpm - e.idleRpm);
    const target = Math.max(wheelRpm, this.gear === 1 || reversing ? slipTarget : e.idleRpm);
    // Locked to the wheels: follow instantly (downshift = immediate rev-matched blip).
    // Clutch slipping: rev up / drop smoothly.
    const follow = wheelRpm < target - 1 ? 1 - Math.exp(-e.revResponse * dt) : 1;
    this.rpm = Math.min(e.maxRpm, this.rpm + (target - this.rpm) * follow);

    // Rev limiter: hard cut for a short moment, then fuel back on (the classic bounce).
    this.limiterTimer = Math.max(0, this.limiterTimer - dt);
    if (this.rpm >= e.maxRpm - 1 && pedal > 0) this.limiterTimer = 0.06;
    this.limiterActive = this.limiterTimer > 0;

    let torque = 0;
    let load = 0;
    const reverseLimited = reversing && Math.abs(speed) > box.reverseSpeedLimit;
    if (this.shiftTimer > 0 || this.limiterActive || reverseLimited) {
      torque = 0;
    } else if (pedal > 0) {
      torque = pedal * torqueAt(e.torqueCurve, this.rpm);
      load = pedal;
    } else if (Math.abs(speed) > 1) {
      torque = -e.engineBrakeTorque * (this.rpm / e.maxRpm);
    }

    let driveForce = (torque * ratio * box.efficiency) / this.wheelRadius;
    if (reversing) driveForce = -driveForce;
    return { driveForce, rpm: this.rpm, load, shift };
  }

  private totalRatio(gear = this.gear): number {
    const r = gear < 0 ? this.box.reverseRatio : this.box.ratios[gear - 1];
    return r * this.box.finalDrive;
  }

  private rpmInGear(gear: number, speed: number): number {
    return (Math.abs(speed) / this.wheelRadius) * this.totalRatio(gear) * RPM_PER_RAD_S;
  }

  private autoShift(throttle: number, brake: number, speed: number): ShiftEvent {
    const box = this.box;
    if (this.sinceShift < box.minShiftInterval) return null;

    const rpm = this.rpmInGear(this.gear, speed);
    if (throttle > 0.1 && this.gear < this.topGear && rpm >= box.upshiftRpm) {
      this.gear++;
      this.shiftTimer = box.shiftTime;
      this.sinceShift = 0;
      return 'upshift';
    }

    if (this.gear > 1) {
      const lower = this.rpmInGear(this.gear - 1, speed);
      const down =
        brake > 0
          ? lower < box.brakingDownshiftRpm
          : throttle > 0.5
            ? rpm < box.kickdownRpm && lower < box.upshiftRpm - 400
            : rpm < box.coastDownshiftRpm;
      if (down) {
        this.gear--;
        this.sinceShift = 0;
        return 'downshift';
      }
    }
    return null;
  }
}

/** Linear interpolation in the torque curve, clamped at both ends. */
export function torqueAt(curve: EngineSpec['torqueCurve'], rpm: number): number {
  if (rpm <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    const [r1, t1] = curve[i];
    if (rpm <= r1) {
      const [r0, t0] = curve[i - 1];
      return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
    }
  }
  return curve[curve.length - 1][1];
}
