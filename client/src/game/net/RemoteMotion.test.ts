import type { CarState } from '@racing-sim/shared';
import { describe, expect, it } from 'vitest';
import { RemoteMotion } from './RemoteMotion';

/** A car on a circle: radius 50 m, 40 m/s. */
const R = 50;
const V = 40;
function truth(time: number): CarState {
  const a = ((time / 1000) * V) / R;
  return {
    time, x: R * Math.cos(a), y: 0.5, z: R * Math.sin(a), qx: 0, qy: Math.sin(-a / 2), qz: 0, qw: Math.cos(a / 2),
    vx: -V * Math.sin(a), vy: 0, vz: V * Math.cos(a), steer: 0.1, braking: false,
  };
}
const blank = () => truth(0);

/** Play ten seconds at 60 fps over a connection with the given latency; returns the worst errors. */
function play(latency: () => number, lost: () => boolean) {
  const motion = new RemoteMotion();
  const mail: { at: number; state: CarState }[] = [];
  for (let t = 0; t < 10_000; t += 1000 / 30) if (!lost()) mail.push({ at: t + latency(), state: truth(t) });
  mail.sort((a, b) => a.at - b.at);
  const out = blank();
  let error = 0;
  let jump = 0;
  let previous: CarState | null = null;
  for (let now = 0; now < 10_000; now += 1000 / 60) {
    while (mail[0]?.at <= now) motion.push(mail.shift()!.state, now);
    if (!motion.sample(now, out) || now < 2000) continue; // two seconds to settle
    const real = truth(out.time);
    error = Math.max(error, Math.hypot(out.x - real.x, out.z - real.z));
    if (previous) jump = Math.max(jump, Math.abs(Math.hypot(out.x - previous.x, out.z - previous.z) - V / 60));
    previous = { ...out };
  }
  return { error, jump, delay: motion.delay };
}

/** Repeatable pseudo-random numbers. */
function random(seed: number) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

describe('RemoteMotion', () => {
  it('follows the real path closely on a steady connection', () => {
    const r = play(() => 40, () => false);
    expect(r.error).toBeLessThan(0.02);
    expect(r.jump).toBeLessThan(0.05);
    expect(r.delay).toBeLessThan(110);
  });

  it('stays smooth with jitter and lost states', () => {
    const rnd = random(7);
    const r = play(() => 40 + rnd() * 60, () => rnd() < 0.05);
    expect(r.error).toBeLessThan(0.6);
    expect(r.jump).toBeLessThan(0.6);
    expect(r.delay).toBeLessThan(180);
  });

  it('jumps instead of sliding when the car is reset', () => {
    const motion = new RemoteMotion();
    const out = blank();
    const still = { ...truth(0), vx: 0, vz: 0 };
    motion.push({ ...still, time: 1000, x: 0, z: 0 }, 1000);
    motion.push({ ...still, time: 1033, x: 300, z: 0 }, 1033);
    motion.sample(1000 + motion.delay + 20, out);
    expect(out.x).toBe(0);
    motion.sample(1033 + motion.delay + 5, out);
    expect(out.x).toBe(300);
  });

  it('stops guessing when a player goes silent', () => {
    const motion = new RemoteMotion();
    const out = blank();
    motion.push({ ...truth(0), time: 1000, x: 0, vx: 40 }, 1000);
    motion.sample(9000, out);
    expect(out.x).toBeCloseTo(10);
    expect(motion.age(9000)).toBe(8000);
  });
});
