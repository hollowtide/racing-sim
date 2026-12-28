/**
 * Tyre model. Pure math (no Three.js / Rapier), one call per wheel per physics step.
 *
 * Lateral force follows a simplified Pacejka "magic formula": it rises with the slip
 * angle, peaks at `peakSlip` and falls off a little beyond it (the tyre starts sliding).
 * Longitudinal (drive / brake) and lateral force share one friction ellipse, so braking
 * or accelerating hard in a corner costs cornering grip, like on a real car.
 */

export interface TyreSpec {
  /** Peak friction coefficient at nominal load. */
  mu: number;
  /** Slip angle with the most lateral grip (rad). Race slicks peak around 6°. */
  peakSlip: number;
  /** Pacejka C: grip far past the peak is sin(C·π/2) of the peak value. */
  shape: number;
  /** Grip coefficient drops by this fraction per extra nominal load (heavily loaded tyres grip less per newton). */
  loadSensitivity: number;
}

export interface TyreInput {
  /** Vertical load on the tyre (N). */
  load: number;
  /** Nominal (static) load the spec is tuned for (N). */
  nominalLoad: number;
  /** Contact patch velocity along / across the wheel (m/s). Lateral is positive to the left. */
  vLong: number;
  vLat: number;
  /** Wanted drive force along the wheel (N), negative = backwards. */
  drive: number;
  /** Wanted brake force (N, ≥ 0), always against the rolling direction. */
  brake: number;
  /** Wheel locked (handbrake): the tyre slides along its rolling direction. */
  locked: boolean;
  /** Surface grip multiplier (1 = tarmac). */
  surfaceGrip: number;
  /** Share of the car's mass resting on this tyre (kg), used to keep low-speed forces stable. */
  mass: number;
  dt: number;
}

export interface TyreOutput {
  /** Force along / across the wheel (N). */
  fx: number;
  fy: number;
  /** Slip angle (rad). */
  slip: number;
  /** 0..1, how much of the friction ellipse is used. */
  usage: number;
}

export interface TyreAssists {
  /** Drive force always available, as a fraction of the grip (rest is traction control). */
  minDriveShare: number;
  /** Brake force always available, as a fraction of the grip (rest is ABS keeping some steering). */
  minBrakeShare: number;
}

/** Below this speed the slip angle is computed against this speed, so it doesn't blow up near standstill. */
const LOW_SPEED = 4;

/** Normalised lateral grip (−1..1) for a slip angle. */
export function lateralGrip(slip: number, spec: TyreSpec): number {
  const c = spec.shape;
  const b = Math.tan(Math.PI / (2 * c)) / spec.peakSlip; // peak exactly at peakSlip
  return Math.sin(c * Math.atan(b * slip));
}

export function frictionCoefficient(load: number, nominalLoad: number, spec: TyreSpec): number {
  return spec.mu * Math.max(0.5, 1 - spec.loadSensitivity * (load / nominalLoad - 1));
}

export function tyreForces(i: TyreInput, spec: TyreSpec, assists: TyreAssists): TyreOutput {
  if (i.load <= 0) return { fx: 0, fy: 0, slip: 0, usage: 0 };

  const fMax = frictionCoefficient(i.load, i.nominalLoad, spec) * i.surfaceGrip * i.load;
  const speed = Math.abs(i.vLong);
  const slip = Math.atan2(i.vLat, Math.max(speed, LOW_SPEED));

  // Never push harder than what stops the sliding within this step (avoids jitter at low speed).
  const stopLat = (0.5 * i.mass * Math.abs(i.vLat)) / i.dt;
  const stopLong = (0.5 * i.mass * speed) / i.dt;

  let fy = clamp(-lateralGrip(slip, spec) * fMax, -stopLat, stopLat);
  const lateralUse = Math.min(Math.abs(fy) / fMax, 1);

  let fx: number;
  if (i.locked) {
    // A locked tyre slides: kinetic friction against the motion, little side grip left.
    fx = -Math.sign(i.vLong) * Math.min(0.8 * fMax, stopLong);
  } else {
    const brake = Math.min(i.brake, stopLong);
    fx = i.drive - Math.sign(i.vLong) * brake;
    // Traction control / ABS: leave room for cornering, but always allow a minimum share.
    const minShare = brake > 0 ? assists.minBrakeShare : assists.minDriveShare;
    const allowed = fMax * Math.sqrt(Math.max(minShare * minShare, 1 - lateralUse * lateralUse));
    fx = clamp(fx, -allowed, allowed);
  }

  // Friction ellipse: whatever longitudinal force uses is gone from the lateral budget.
  const longUse = Math.min(Math.abs(fx) / fMax, 1);
  const fyMax = fMax * Math.sqrt(1 - longUse * longUse);
  fy = clamp(fy, -fyMax, fyMax);

  return { fx, fy, slip, usage: Math.hypot(fx, fy) / fMax };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
