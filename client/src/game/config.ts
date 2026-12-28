import type { EngineSpec, GearboxSpec } from './Drivetrain';

/**
 * Fixed physics step. Rendering runs at display rate, physics always at 120 Hz:
 * stiff tyre forces need small steps to stay stable.
 */
export const PHYSICS_DT = 1 / 120;

export const GRAVITY = -9.81;

/**
 * Car tuning. Units: metres, kilograms, newtons, radians.
 * The chassis' local forward axis is +X, up is +Y, right is +Z.
 */
export const CAR = {
  /** Physics box. The visual body (CarModel) is shaped, but roughly fits inside this. */
  halfExtents: { x: 2.25, y: 0.28, z: 0.95 },
  mass: 1100,
  /** Centre of mass relative to the box centre (~0.27 m above the ground). */
  centerOfMassY: -0.3,
  /** Principal inertia (kg·m²): roll (X), yaw (Y), pitch (Z). Mass is concentrated between the axles. */
  inertia: { x: 420, y: 1450, z: 1550 },

  wheelRadius: 0.34,
  /** Visual tyre widths. */
  frontTyreWidth: 0.3,
  rearTyreWidth: 0.4,
  /** Wheel mount points relative to the chassis centre (half wheelbase / half track). */
  wheelBase: 1.45,
  wheelTrack: 0.83,
  wheelMountY: -0.05,

  /** Spring-damper per wheel (N/m, N·s/m). ~2.8 Hz ride frequency. */
  suspensionRestLength: 0.22,
  maxSuspensionTravel: 0.14,
  springRate: 85_000,
  bumpDamping: 5_500,
  reboundDamping: 7_000,
  /** Anti-roll bars (N/m of left-right difference). Front vs rear sets the balance. */
  antiRollFront: 12_000,
  antiRollRear: 12_000,

  frontTyre: { mu: 1.85, peakSlip: 0.1, shape: 1.35, loadSensitivity: 0.08 },
  rearTyre: { mu: 1.95, peakSlip: 0.11, shape: 1.35, loadSensitivity: 0.08 },
  assists: {
    /** Traction control: in a corner, drive force is cut to keep rear grip, down to this share. */
    minDriveShare: 0.15,
    /** ABS: in a corner, braking keeps at least this share of the grip (the rest steers). */
    minBrakeShare: 0.8,
  },

  /** Total brake force at full pedal (N). More than the tyres can take, so braking is grip-limited (~2 g+). */
  brakeForce: 34_000,
  /** Share of brake force on the front axle. */
  brakeBias: 0.6,

  /** Aerodynamic drag, F = k·v² (N). With the engine gives ~235 km/h top speed. */
  dragCoefficient: 1.0,
  /** Aerodynamic downforce, F = k·v² (N): ~70% of the car's weight at 200 km/h. More grip at speed. */
  downforceCoefficient: 2.4,
  /** Share of downforce on the front axle. */
  downforceFront: 0.45,
  /** Rolling resistance, F = k·v (N). */
  rollingResistance: 30,
  /** Constant tyre rolling friction (N), so a coasting car eventually stops. */
  rollingFriction: 150,
  /** Below this speed with no pedals pressed the brakes gently stop and hold the car (m/s). */
  autoHoldSpeed: 2.5,
  autoHoldForce: 7_000,
  /** Extra rolling resistance per wheel on grass, F = k·v (N). */
  offroadDrag: 120,

  maxSteer: 0.55,
  /** Steering input ramp (1/s) at standstill and at 200 km/h, and when centring. */
  steerInputRate: [10, 4] as const,
  steerInputReturnRate: 8,
  /** How fast the wheels turn towards the target angle (rad/s). */
  steerSpeed: 6,
  /** Faster self-centring when the key is released (rad/s). */
  steerReturnSpeed: 9,
  /**
   * Steering assist (keyboard friendly): at speed the front wheels are aimed at the angle that
   * gives peak grip (peak slip + the geometric angle for a limit corner), measured from where
   * the car is actually travelling. Full lock gives the most cornering force; in a slide the
   * wheels countersteer by themselves.
   * It fades in between these speeds (m/s).
   */
  steerAssistFrom: 4,
  /** Lateral grip (in g, before downforce) the assist expects when adding the geometric angle. */
  steerAssistGrip: 1.6,
  steerAssistFull: 12,
} as const;

/** Naturally aspirated V12, ~640 hp. */
export const ENGINE: EngineSpec = {
  idleRpm: 1100,
  maxRpm: 9200,
  torqueCurve: [
    [1000, 300],
    [3000, 420],
    [5000, 520],
    [6500, 560],
    [8000, 545],
    [9200, 480],
  ],
  engineBrakeTorque: 110,
  launchRpm: 5200,
  revResponse: 10,
};

/** 7-speed sequential, shifted automatically. */
export const GEARBOX: GearboxSpec = {
  ratios: [3.89, 2.81, 2.18, 1.79, 1.51, 1.31, 1.16],
  reverseRatio: 3.4,
  reverseSpeedLimit: 8,
  finalDrive: 3.7,
  efficiency: 0.9,
  shiftTime: 0.06,
  minShiftInterval: 0.25,
  upshiftRpm: 8800,
  brakingDownshiftRpm: 7900,
  kickdownRpm: 5200,
  coastDownshiftRpm: 3200,
};

export const AUDIO = {
  masterVolume: 0.32,
};

export const TRACK = {
  /** Distance between centre-line samples (m). */
  sampleSpacing: 2,
  curbWidth: 1.2,
  /** Grass between the road edge (incl. curbs) and the wall (m). */
  runoff: 5,
  wallHeight: 1,
  wallThickness: 0.6,
  /** Tyre grip multiplier on grass. */
  grassGrip: 0.55,
  /** Curbs are painted where the corner radius is below this (m). */
  curbMaxRadius: 110,
};

/** Starting grid (m): first box behind the line, distance between boxes, offset from the centre line. */
export const GRID = { first: 8, spacing: 8, offset: 2.7, noseToCentre: 2.9 };
