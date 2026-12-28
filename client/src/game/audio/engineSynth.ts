/**
 * Physically inspired V12 engine sound, generated sample by sample (no recordings).
 * Pure DSP with no Web Audio dependency, so it runs in an AudioWorklet and in Node tests.
 *
 * Signal path:
 *  1. Crankshaft: a 4-stroke V12 fires 6 times per revolution (every 60°), cylinders
 *     alternating between the two banks.
 *  2. Every firing is a short exhaust pressure pulse (critically damped, t·e^(−t/τ)) plus a
 *     burst of combustion noise. Each cylinder is slightly different and every firing has some
 *     random variation: this irregularity is what makes it sound like an engine, not a synth.
 *  3. Each bank's pulses travel down its own exhaust pipe, modelled as a delay line with an
 *     inverting reflection at the open end (pipe resonance), with high frequencies damped.
 *  4. Intake roar (band-passed noise following the firing pulses), gearbox whine from road
 *     speed, overrun crackle / pops, and a soft saturation stage.
 */

export interface EngineSoundState {
  rpm: number;
  /** 0..1 throttle actually delivered. */
  load: number;
  /** Ignition cut (upshift, rev limiter): no combustion. */
  cut: boolean;
  /** Road speed (m/s), drives the gearbox whine. */
  speed: number;
}

export type EngineSoundEvent = 'upshift' | 'downshift';

const CYLINDERS = 12;
/** Below this rpm the engine is fuelled even with the throttle closed (idle control). */
const IDLE_FUEL_RPM = 2200;
const MAX_RPM = 9200;
/** Exhaust pipe lengths per bank (m): slightly different, like real headers. */
const PIPE_LENGTHS = [0.95, 1.02];
const SPEED_OF_SOUND = 343;
/** Pressure reflection at the open pipe end (negative = inverted). */
const PIPE_REFLECTION = -0.5;

export class EngineSynth {
  private readonly sr: number;
  private readonly target: EngineSoundState = { rpm: 1100, load: 0, cut: false, speed: 0 };
  private rpm = 1100;
  private load = 0;
  private speed = 0;

  private fireAcc = 0;
  private cylinder = 0;
  private readonly cylinderGain: number[];

  // Per bank: pending impulse, two filter stages of the pulse, combustion noise envelope.
  private readonly impulse = [0, 0];
  private readonly stage1 = [0, 0];
  private readonly stage2 = [0, 0];
  private readonly noiseEnv = [0, 0];
  private readonly pipes: Float32Array[];
  private readonly pipeDelay: number[];
  private readonly pipeDamp = [0, 0];
  private pipeWrite = 0;

  private popEnv = 0;
  private popBank = 0;
  private blip = 0;
  private crackleTime = 0;
  private thump = 0;
  private thumpPhase = 0;
  private whinePhase = 0;
  private idleWobble = 0;

  // Intake band-pass (biquad) state and coefficients.
  private bx1 = 0;
  private bx2 = 0;
  private by1 = 0;
  private by2 = 0;
  private readonly bq: { b0: number; b2: number; a1: number; a2: number };

  // DC blockers per channel.
  private dcxL = 0;
  private dcyL = 0;
  private dcxR = 0;
  private dcyR = 0;

  private seed = 0x2545f491;

  constructor(sampleRate: number) {
    this.sr = sampleRate;
    // Fixed per-cylinder character (deterministic).
    this.cylinderGain = Array.from({ length: CYLINDERS }, (_, i) => 1 + 0.12 * Math.sin(i * 2.17 + 0.6));
    this.pipeDelay = PIPE_LENGTHS.map((l) => Math.round(((2 * l) / SPEED_OF_SOUND) * sampleRate));
    this.pipes = PIPE_LENGTHS.map(() => new Float32Array(4096));
    this.bq = bandpass(1300, 0.9, sampleRate);
  }

  setState(state: EngineSoundState): void {
    Object.assign(this.target, state);
  }

  event(kind: EngineSoundEvent): void {
    if (kind === 'upshift') {
      this.thump = 1;
      this.thumpPhase = 0;
    } else {
      // Rev-matching blip, then a moment of crackle as the throttle snaps shut.
      this.blip = 0.07;
      this.crackleTime = 0.45;
    }
  }

  /** Fill one block of stereo output. */
  render(left: Float32Array, right: Float32Array): void {
    const sr = this.sr;
    const dt = 1 / sr;
    const n = left.length;
    const t = this.target;

    // Pulse width: a fraction of the firing interval, capped so pulses stay sharp (bright) at low rpm.
    const firing = (Math.max(this.rpm, 300) / 60) * (CYLINDERS / 2);
    // Wider, softer pulses at idle (a thump, not a buzz), sharp ones at high rpm (the scream).
    const tau = Math.min(Math.max(0.11 / firing, 0.00006), 0.0005);
    const a = Math.exp(-1 / (tau * sr));
    const norm = tau * sr * Math.E; // peak of the two-stage pulse ≈ impulse amplitude
    const noiseDecay = Math.exp(-1 / (0.0012 * sr));
    const popDecay = Math.exp(-1 / (0.007 * sr));
    const thumpDecay = Math.exp(-1 / (0.035 * sr));
    const pipeLp = 0.35; // loop damping
    const kRpm = 1 - Math.exp(-1 / (0.006 * sr));
    const kLoad = 1 - Math.exp(-1 / (0.02 * sr));
    const kSpeed = 1 - Math.exp(-1 / (0.1 * sr));
    const mask = 4095;
    const { b0, b2, a1, a2 } = this.bq;

    for (let i = 0; i < n; i++) {
      this.blip = Math.max(0, this.blip - dt);
      this.crackleTime = Math.max(0, this.crackleTime - dt);
      const loadTarget = this.blip > 0 ? Math.max(t.load, 0.75) : t.load;
      // Idle hunting: a real engine at idle never holds a perfectly steady rpm.
      this.idleWobble += dt;
      const hunt = t.rpm < 1600 && t.load < 0.05 ? 35 * Math.sin(this.idleWobble * 2.3) + 20 * Math.sin(this.idleWobble * 5.1) : 0;
      this.rpm += (t.rpm + hunt - this.rpm) * kRpm;
      this.load += (loadTarget - this.load) * kLoad;
      this.speed += (t.speed - this.speed) * kSpeed;
      const rpmN = Math.min(this.rpm / MAX_RPM, 1);

      // Crankshaft: fire the next cylinder whenever its turn comes.
      this.fireAcc += ((this.rpm / 60) * (CYLINDERS / 2)) / sr;
      while (this.fireAcc >= 1) {
        this.fireAcc -= 1;
        // Irregular firing timing near idle: breaks the steady pitch that reads as a hum.
        const idleness = Math.max(0, 1 - (this.rpm - 1100) / 1500);
        if (idleness > 0) this.fireAcc -= idleness * 0.35 * this.random();
        this.fire(this.cylinder, t.cut && this.blip <= 0);
        this.cylinder = (this.cylinder + 1) % CYLINDERS;
      }

      let pulseSum = 0;
      let bankL = 0;
      let bankR = 0;
      for (let b = 0; b < 2; b++) {
        // Two one-pole stages turn the impulse into a smooth t·e^(−t/τ) pressure pulse.
        this.stage1[b] = a * this.stage1[b] + (1 - a) * this.impulse[b];
        this.stage2[b] = a * this.stage2[b] + (1 - a) * this.stage1[b];
        this.impulse[b] = 0;
        const pulse = this.stage2[b] * norm;
        pulseSum += pulse;

        this.noiseEnv[b] *= noiseDecay;
        let gas = pulse + this.noise() * this.noiseEnv[b] * (0.2 + 0.3 * this.load + 0.25 * (1 - rpmN));
        if (b === this.popBank && this.popEnv > 0.001) gas += this.noise() * this.popEnv * 1.4;

        // Exhaust pipe: delay line with a damped, inverted reflection.
        const pipe = this.pipes[b];
        const delayed = pipe[(this.pipeWrite - this.pipeDelay[b]) & mask];
        this.pipeDamp[b] += (delayed - this.pipeDamp[b]) * pipeLp;
        const out = gas + PIPE_REFLECTION * this.pipeDamp[b];
        pipe[this.pipeWrite & mask] = out;
        if (b === 0) bankL = out;
        else bankR = out;
      }
      this.pipeWrite = (this.pipeWrite + 1) & mask;
      this.popEnv *= popDecay;

      // Intake roar: band-passed noise, pulsing with the firings, mostly under load.
      const x = this.noise() * (0.55 + 0.45 * Math.min(pulseSum, 1.5));
      const y = b0 * x + b2 * this.bx2 - a1 * this.by1 - a2 * this.by2;
      this.bx2 = this.bx1;
      this.bx1 = x;
      this.by2 = this.by1;
      this.by1 = y;
      const intake = y * this.load * (0.08 + 0.35 * rpmN);

      // Straight-cut gearbox whine, from road speed (output shaft × gear teeth).
      const whineHz = (this.speed / (2 * Math.PI * 0.34)) * 3.7 * 31;
      this.whinePhase = (this.whinePhase + whineHz / sr) % 1;
      const whine = Math.sin(2 * Math.PI * this.whinePhase) * 0.02 * Math.min(this.speed / 15, 1) * (1 - 0.6 * this.load);

      // Gear engagement thump on upshifts.
      this.thump *= thumpDecay;
      this.thumpPhase += 48 / sr;
      const thump = Math.sin(2 * Math.PI * this.thumpPhase) * this.thump * 0.22;

      const common = intake + whine + thump;
      // Idle is a quiet background rumble; the engine only gets loud as it revs.
      const idleQuiet = 0.35 + 0.65 * Math.min(1, Math.max(0, (this.rpm - 1300) / 1700) + this.load);
      const gain = 0.42 * (0.55 + 0.45 * rpmN) * (0.75 + 0.25 * this.load) * idleQuiet;
      let l = (bankL * 0.7 + bankR * 0.55) * gain + common;
      let r = (bankR * 0.7 + bankL * 0.55) * gain + common;

      // DC blockers (the pulses are one-sided), then soft saturation.
      this.dcyL = l - this.dcxL + 0.996 * this.dcyL;
      this.dcxL = l;
      this.dcyR = r - this.dcxR + 0.996 * this.dcyR;
      this.dcxR = r;
      l = Math.tanh(this.dcyL * 1.4);
      r = Math.tanh(this.dcyR * 1.4);
      left[i] = l;
      right[i] = r;
    }
  }

  private fire(cyl: number, cut: boolean): void {
    const bank = cyl & 1;
    const rand = this.random();
    let amp: number;
    if (cut) {
      amp = 0.05; // no combustion, just air being pumped
    } else if (this.load > 0.03) {
      amp = 0.3 + 0.7 * this.load;
    } else if (this.rpm < IDLE_FUEL_RPM) {
      // Idle: just enough fuel to keep running; some firings are weak (lumpy race-cam idle).
      amp = this.random() < 0.2 ? 0.15 : 0.55;
    } else {
      // Overrun: weak, uneven firings, sometimes unburnt fuel ignites in the exhaust (pop).
      amp = rand < 0.3 ? 0.04 : 0.13;
      const popChance = this.crackleTime > 0 ? 0.08 : 0.012;
      if (this.rpm > 3600 && this.random() < popChance) {
        this.popEnv = 0.6 + this.random() * 0.6;
        this.popBank = bank;
        amp += 0.8 + this.random();
      }
    }
    // Firing-to-firing variation: large at idle (lumpy), small at high rpm (smooth scream).
    const spread = 0.12 + 0.5 * Math.max(0, 1 - this.rpm / 3500);
    amp *= this.cylinderGain[cyl] * (1 - spread / 2 + spread * this.random());
    this.impulse[bank] += amp;
    this.noiseEnv[bank] = Math.max(this.noiseEnv[bank], amp);
  }

  /** xorshift32 → [0, 1). */
  private random(): number {
    let x = this.seed;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.seed = x >>> 0;
    return this.seed / 4294967296;
  }

  private noise(): number {
    return this.random() * 2 - 1;
  }
}

/** RBJ band-pass (constant 0 dB peak gain), b1 = 0. */
function bandpass(freq: number, q: number, sr: number): { b0: number; b2: number; a1: number; a2: number } {
  const w = (2 * Math.PI * freq) / sr;
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  return { b0: alpha / a0, b2: -alpha / a0, a1: (-2 * Math.cos(w)) / a0, a2: (1 - alpha) / a0 };
}
