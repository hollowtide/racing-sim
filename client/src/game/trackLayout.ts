import type { TrackLayout } from '@racing-sim/shared';
import * as THREE from 'three';
import { TRACK } from './config';

export interface TrackSample {
  position: THREE.Vector3;
  /** Unit direction of travel (XZ plane). */
  tangent: THREE.Vector3;
  /** Unit vector to the driver's right (XZ plane). */
  right: THREE.Vector3;
  /** Signed curvature (rad/m), positive = left-hand corner. */
  curvature: number;
}

/** Turn a layout's control points into evenly spaced centre-line samples. */
export function sampleTrack(layout: TrackLayout): { samples: TrackSample[]; length: number } {
  const curve = new THREE.CatmullRomCurve3(
    layout.points.map(([x, z]) => new THREE.Vector3(x, 0, z)),
    true,
    'centripetal',
  );
  const length = curve.getLength();
  const n = Math.round(length / TRACK.sampleSpacing);
  const samples: TrackSample[] = Array.from({ length: n }, (_, i) => {
    const tangent = curve.getTangentAt(i / n).setY(0).normalize();
    return { position: curve.getPointAt(i / n), tangent, right: new THREE.Vector3(-tangent.z, 0, tangent.x), curvature: 0 };
  });

  // Signed curvature from the heading change between neighbours, lightly smoothed.
  const raw = samples.map((s, i) => {
    const t = samples[(i + 1) % n].tangent;
    const cross = s.tangent.z * t.x - s.tangent.x * t.z;
    return Math.atan2(cross, s.tangent.dot(t)) / (length / n);
  });
  const r = 4;
  samples.forEach((s, i) => {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += raw[(i + k + n) % n];
    s.curvature = sum / (2 * r + 1);
  });
  return { samples, length };
}

/** From the centre line to the walls (m). */
export function wallOffset(layout: TrackLayout): number {
  return layout.width / 2 + TRACK.curbWidth + layout.runoff;
}
