import { lapLimits, TRACKS } from '@racing-sim/shared';
import { describe, expect, it } from 'vitest';
import { sampleTrack, wallOffset } from './trackLayout';

it('gives every track its own id', () => {
  expect(new Set(TRACKS.map((t) => t.id)).size).toBe(TRACKS.length);
});

describe.each(TRACKS.map((t) => [t.name, t] as const))('%s', (_, layout) => {
  const { samples, length } = sampleTrack(layout);
  const n = samples.length;
  const wall = wallOffset(layout);

  it('has a straight for the grid, the grandstand and the pits', () => {
    for (let i = -36; i <= 45; i++) expect(Math.abs(samples[(i + n) % n].position.z)).toBeLessThan(1);
  });

  it('never bends tighter than its inner wall allows', () => {
    const tightest = Math.min(...samples.map((s) => 1 / Math.abs(s.curvature)));
    expect(tightest).toBeGreaterThan(wall + 3);
  });

  it('keeps separate parts of the road apart', () => {
    let closest = Infinity;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const along = Math.min(j - i, n - j + i) * 2;
        if (along < Math.max(60, wall * 4)) continue;
        const [a, b] = [samples[i].position, samples[j].position];
        closest = Math.min(closest, Math.hypot(a.x - b.x, a.z - b.z));
      }
    }
    expect(closest).toBeGreaterThan(wall * 2 + 6);
  });

  it('keeps the road clear of the buildings', () => {
    // Grandstand on the left, pits on the right; see gfx/trackside.ts.
    for (const { position: p } of samples) {
      const beside = Math.abs(p.z) > 1 && p.x > -36 && p.x < 94;
      if (beside) expect(Math.abs(p.z)).toBeGreaterThan(wall * 2 + 22);
    }
  });

  it('accepts laps that cut the corners a little, but not much', () => {
    const { distance, time } = lapLimits(layout);
    expect(distance / length).toBeGreaterThan(0.84);
    expect(distance / length).toBeLessThan(0.9);
    expect(length / time).toBeGreaterThan(58);
  });
});
