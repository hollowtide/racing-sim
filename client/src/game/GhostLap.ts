/**
 * Best-lap ghost: recording, playback sampling and storage.
 * Pure logic (no Three.js / Rapier), stepped at the fixed physics rate.
 */

export interface GhostPose {
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  /** Front wheel angle (rad). */
  steer: number;
  braking: boolean;
}

/** Values per recorded frame: time + pose. */
const STRIDE = 10;
/** Record every n-th physics step (120 Hz / 4 = 30 frames per second). */
const STEPS_PER_FRAME = 4;
/** Laps longer than this aren't worth keeping (e.g. the car was parked mid-lap). */
const MAX_LAP_SECONDS = 300;

/** A finished, immutable lap recording. */
export class GhostLap {
  constructor(
    readonly time: number,
    private readonly frames: Float32Array,
    /** Lap time at which each track sample was first reached. */
    readonly splits: Float32Array,
  ) {}

  /** Interpolated pose at lap time `t`, written into `out`. False once the ghost has finished. */
  sample(t: number, out: GhostPose): boolean {
    const f = this.frames;
    const count = f.length / STRIDE;
    if (count < 2 || t < 0 || t > this.time) return false;

    // Binary search for the frame pair around t.
    let lo = 0;
    let hi = count - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (f[mid * STRIDE] <= t) lo = mid;
      else hi = mid;
    }
    const a = lo * STRIDE;
    const b = hi * STRIDE;
    const span = f[b] - f[a];
    const k = span > 0 ? Math.min(Math.max((t - f[a]) / span, 0), 1) : 0;
    const mix = (i: number) => f[a + i] + (f[b + i] - f[a + i]) * k;

    out.x = mix(1);
    out.y = mix(2);
    out.z = mix(3);
    // Normalised lerp; q and -q are the same rotation, so take the shorter way round.
    const dot = f[a + 4] * f[b + 4] + f[a + 5] * f[b + 5] + f[a + 6] * f[b + 6] + f[a + 7] * f[b + 7];
    const s = dot < 0 ? -1 : 1;
    const q = (i: number) => f[a + i] * (1 - k) + f[b + i] * s * k;
    const [qx, qy, qz, qw] = [q(4), q(5), q(6), q(7)];
    const len = Math.hypot(qx, qy, qz, qw) || 1;
    out.qx = qx / len;
    out.qy = qy / len;
    out.qz = qz / len;
    out.qw = qw / len;
    out.steer = mix(8);
    out.braking = f[a + 9] > 0.5;
    return true;
  }

  serialize(): string {
    return JSON.stringify({ v: 1, time: this.time, frames: toBase64(this.frames), splits: toBase64(this.splits) });
  }

  /** Null if the data is missing, damaged or belongs to a different track sampling. */
  static parse(json: string | null, sampleCount: number): GhostLap | null {
    if (!json) return null;
    try {
      const d = JSON.parse(json) as { v: number; time: number; frames: string; splits: string };
      if (d.v !== 1 || !(d.time > 0)) return null;
      const frames = fromBase64(d.frames);
      const splits = fromBase64(d.splits);
      if (frames.length < STRIDE * 2 || frames.length % STRIDE !== 0 || splits.length !== sampleCount) return null;
      if (!frames.every(Number.isFinite) || !splits.every(Number.isFinite)) return null;
      return new GhostLap(d.time, frames, splits);
    } catch {
      return null;
    }
  }
}

/** Records the lap in progress. */
export class GhostRecorder {
  private recording = false;
  private frames: number[] = [];
  private readonly splits: Float32Array;
  /** Furthest track sample reached this lap. */
  private progress = -1;
  private steps = 0;

  constructor(sampleCount: number) {
    this.splits = new Float32Array(sampleCount);
  }

  begin(): void {
    this.recording = true;
    this.frames = [];
    this.progress = -1;
    this.steps = 0;
  }

  cancel(): void {
    this.recording = false;
    this.frames = [];
    this.progress = -1;
  }

  /** Call once per physics step. Returns true when the car reached a new furthest track sample. */
  step(time: number, index: number, pose: GhostPose): boolean {
    if (!this.recording) return false;
    if (time > MAX_LAP_SECONDS) {
      this.cancel();
      return false;
    }
    if (this.steps++ % STEPS_PER_FRAME === 0) this.push(time, pose);
    if (index <= this.progress) return false;
    this.splits.fill(time, this.progress + 1, index + 1);
    this.progress = index;
    return true;
  }

  /** Close the lap at the finish line. Null if nothing usable was recorded. */
  finish(time: number, pose: GhostPose): GhostLap | null {
    if (!this.recording) return null;
    this.push(time, pose);
    this.splits.fill(time, this.progress + 1);
    const lap = new GhostLap(time, new Float32Array(this.frames), this.splits.slice());
    this.cancel();
    return lap;
  }

  private push(t: number, p: GhostPose): void {
    this.frames.push(t, p.x, p.y, p.z, p.qx, p.qy, p.qz, p.qw, p.steer, p.braking ? 1 : 0);
  }
}

function toBase64(data: Float32Array): string {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function fromBase64(text: string): Float32Array {
  const s = atob(text);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}
