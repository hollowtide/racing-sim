import { STATE_RATE, type CarState } from '@racing-sim/shared';

const INTERVAL = 1000 / STATE_RATE;
/** Playback delay limits (ms). */
const MIN_DELAY = 60;
const MAX_DELAY = 400;
/** Spare time on top of the worst recent lateness (ms). */
const MARGIN = 15;
/** How far to guess ahead when the next state is missing (ms). */
const MAX_GUESS = 250;
const HISTORY = 40;

/**
 * Another player's car: turns states that arrive 30 times a second, late and unevenly, into
 * smooth motion. The car is shown a little in the past, so that there is (almost) always a
 * state on both sides of the shown moment. The delay adapts to the connection.
 * Pure logic; all times are server time in milliseconds.
 */
export class RemoteMotion {
  private readonly states: CarState[] = [];
  /** Worst recent lateness of incoming states, slowly forgotten. */
  private lateness = 0;
  private delayMs = 120;
  private lastSample = 0;

  get delay(): number {
    return this.delayMs;
  }

  push(state: CarState, now: number): void {
    const list = this.states;
    const last = list.at(-1);
    if (last && state.time <= last.time) return;
    // After a silence (paused, reconnected) the old states say nothing about the new motion.
    if (last && state.time - last.time > 1000) list.length = 0;
    list.push(state);
    if (list.length > HISTORY) list.shift();
    this.lateness = Math.max(this.lateness * 0.995, now - state.time);
  }

  /** Milliseconds since the newest state was recorded; Infinity if there is none. */
  age(now: number): number {
    const last = this.states.at(-1);
    return last ? now - last.time : Infinity;
  }

  /** Write the car's state to show at `now` into `out`. False if nothing is known yet. */
  sample(now: number, out: CarState): boolean {
    const list = this.states;
    if (list.length === 0) return false;

    // Change the delay gently: at most 5% faster or slower than real time.
    const wanted = Math.min(Math.max(this.lateness + INTERVAL + MARGIN, MIN_DELAY), MAX_DELAY);
    const step = Math.min(Math.max(now - this.lastSample, 0), 100) * 0.05;
    this.lastSample = now;
    this.delayMs += Math.min(Math.max(wanted - this.delayMs, -step), step);

    const time = now - this.delayMs;
    let i = list.length - 1;
    while (i > 0 && list[i].time > time) i--;
    const a = list[i];
    const b = list[i + 1];
    if (time <= a.time || !b) {
      const dt = Math.min(Math.max(time - a.time, 0), MAX_GUESS) / 1000;
      Object.assign(out, a);
      out.x += a.vx * dt;
      out.y += a.vy * dt;
      out.z += a.vz * dt;
      out.time = time;
      return true;
    }
    blend(a, b, (time - a.time) / (b.time - a.time), out);
    out.time = time;
    return true;
  }
}

/** Between two states: a curve that respects both velocities; no sliding across a car reset. */
function blend(a: CarState, b: CarState, k: number, out: CarState): void {
  const dt = (b.time - a.time) / 1000;
  const moved = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  const fastest = Math.max(Math.hypot(a.vx, a.vy, a.vz), Math.hypot(b.vx, b.vy, b.vz));
  if (moved > fastest * dt * 1.5 + 2) {
    Object.assign(out, a);
    return;
  }
  const [k2, k3] = [k * k, k * k * k];
  const [h0, h1, m0, m1] = [2 * k3 - 3 * k2 + 1, 3 * k2 - 2 * k3, (k3 - 2 * k2 + k) * dt, (k3 - k2) * dt];
  out.x = h0 * a.x + h1 * b.x + m0 * a.vx + m1 * b.vx;
  out.y = h0 * a.y + h1 * b.y + m0 * a.vy + m1 * b.vy;
  out.z = h0 * a.z + h1 * b.z + m0 * a.vz + m1 * b.vz;

  // Normalised lerp, the shorter way round (q and -q are the same rotation).
  const s = a.qx * b.qx + a.qy * b.qy + a.qz * b.qz + a.qw * b.qw < 0 ? -1 : 1;
  const qx = a.qx * (1 - k) + b.qx * s * k;
  const qy = a.qy * (1 - k) + b.qy * s * k;
  const qz = a.qz * (1 - k) + b.qz * s * k;
  const qw = a.qw * (1 - k) + b.qw * s * k;
  const len = Math.hypot(qx, qy, qz, qw) || 1;
  out.qx = qx / len;
  out.qy = qy / len;
  out.qz = qz / len;
  out.qw = qw / len;

  const mix = (p: number, q: number) => p + (q - p) * k;
  out.vx = mix(a.vx, b.vx);
  out.vy = mix(a.vy, b.vy);
  out.vz = mix(a.vz, b.vz);
  out.steer = mix(a.steer, b.steer);
  out.braking = a.braking;
}
