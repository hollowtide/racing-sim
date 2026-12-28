import * as THREE from 'three';
import { TRACK } from './config';
import type { GhostPose } from './GhostLap';
import type { LapMotion } from './Replay';
import type { Track } from './Track';

/** Where the camera is, what it looks at and how it is zoomed. */
interface View {
  position: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
  near: number;
}

export interface Shot {
  kind: 'trackside' | 'helicopter' | 'onboard' | 'quarter' | 'tracking';
  start: number;
  end: number;
  /** The view at lap time `t`. Depends on `t` only, so a replay always looks the same. */
  frame: (t: number, view: View) => void;
}

/** A fixed camera next to the track and the stretch of road it can see. */
interface Site {
  position: THREE.Vector3;
  index: number;
  high: boolean;
  /** On the outside of a corner: the best place to watch it from. */
  outside: boolean;
  /** Samples before / after `index` with a clear view of the car. */
  before: number;
  after: number;
}

const DEFAULT_NEAR = 0.4;
const SITE_SPACING = 12; // samples
const MAX_VIEW_DISTANCE = 125;
/** Barrier and fence are taller than the sight line below this height (m). */
const FENCE_HEIGHT = 3.8;
/** Shot lengths (s). */
const MIN_SHOT = 2.6;
const MAX_TRACKSIDE = 5.5;
const MOVING_SHOT = 3.8;
/** Order of shots; trackside cameras tell the story, the rest adds variety. */
const PATTERN: Shot['kind'][] = [
  'trackside', 'trackside', 'onboard', 'trackside', 'helicopter',
  'trackside', 'trackside', 'quarter', 'trackside', 'tracking',
];

/** Cuts a recorded lap into TV-style shots and drives the camera through them. */
export class ReplayDirector {
  readonly shots: Shot[];
  private active = -1;
  private readonly view: View = { position: new THREE.Vector3(), target: new THREE.Vector3(), fov: 40, near: DEFAULT_NEAR };

  constructor(motion: LapMotion, track: Track, sites: Site[]) {
    this.shots = planShots(motion, track, sites);
  }

  /** Point the camera for lap time `t`. Returns true on a cut to another camera. */
  update(t: number, camera: THREE.PerspectiveCamera): boolean {
    let i = Math.max(this.active, 0);
    while (i < this.shots.length - 1 && t >= this.shots[i].end) i++;
    const cut = i !== this.active;
    this.active = i;

    const v = this.view;
    v.near = DEFAULT_NEAR;
    this.shots[i].frame(t, v);
    camera.position.copy(v.position);
    camera.lookAt(v.target);
    camera.fov = v.fov;
    camera.near = v.near;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    return cut;
  }
}

// ------------------------------------------------------------------ planning

function planShots(motion: LapMotion, track: Track, sites: Site[]): Shot[] {
  const shots: Shot[] = [];
  const recent: Site[] = [];
  let t = 0;
  for (let step = 0; t < motion.duration - 0.01; step++) {
    let kind = PATTERN[step % PATTERN.length];
    let length = MOVING_SHOT;
    let frame: Shot['frame'] | null = null;

    if (kind === 'trackside') {
      const best = pickSite(motion, track, sites, recent, t);
      if (best) {
        recent.push(best.site);
        if (recent.length > 6) recent.shift();
        length = best.length;
        frame = tracksideFrame(motion, best.site);
      } else {
        kind = 'helicopter';
      }
    }
    if (kind === 'onboard') frame = mountedFrame(motion, ONBOARD);
    else if (kind === 'quarter') frame = mountedFrame(motion, QUARTER);
    else if (kind === 'tracking') frame = trackingFrame(motion, track, t, t + length);
    frame ??= helicopterFrame(motion, step);

    // Never leave a scrap of a shot at the end of the lap.
    let end = t + length;
    if (motion.duration - end < 1.5) end = motion.duration;
    shots.push({ kind, start: t, end, frame });
    t = end;
  }
  return shots;
}

function pickSite(motion: LapMotion, track: Track, sites: Site[], recent: Site[], t: number): { site: Site; length: number } | null {
  const n = track.samples.length;
  const now = motion.sampleAt(t);
  let best: { site: Site; length: number } | null = null;
  let bestScore = -Infinity;
  for (const site of sites) {
    const ahead = (site.index - now + n) % n;
    if (ahead > site.before || recent.includes(site)) continue;
    const length = Math.min(motion.timeAt(now + ahead + site.after) - t, MAX_TRACKSIDE);
    if (length < Math.min(MIN_SHOT, motion.duration - t)) continue;
    // Best when the car comes closer, passes the camera a little after half-time and leaves.
    const pass = (motion.timeAt(now + ahead) - t) / length;
    const last = recent[recent.length - 1];
    const score =
      -2.5 * Math.abs(pass - 0.6) + (0.8 * length) / MAX_TRACKSIDE + (site.outside ? 0.5 : 0) + (last && last.high !== site.high ? 0.35 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = { site, length };
    }
  }
  return best;
}

/** Look for camera positions around the whole circuit and check what each of them can see. */
export function findSites(track: Track): Site[] {
  const n = track.samples.length;
  const wall = track.halfWidth + TRACK.curbWidth + TRACK.runoff;
  const reach = Math.ceil(MAX_VIEW_DISTANCE / TRACK.sampleSpacing);
  const sites: Site[] = [];
  const car = new THREE.Vector3();
  const p = new THREE.Vector3();

  const visible = (from: THREE.Vector3, index: number, offset: number): boolean => {
    car.copy(track.samples[(index + offset + n) % n].position).setY(0.6);
    const distance = from.distanceTo(car);
    if (distance > MAX_VIEW_DISTANCE) return false;
    // Walk along the sight line: leaving the track area below fence height means it is blocked.
    const steps = Math.ceil(distance / 6);
    for (let k = 1; k < steps; k++) {
      const u = k / steps;
      p.lerpVectors(from, car, u);
      if (p.y > FENCE_HEIGHT || u * distance < 3) continue;
      const hint = (index + Math.round(offset * u) + n) % n;
      if (Math.abs(track.locate(p, hint).lateral) > wall) return false;
    }
    return true;
  };

  for (let index = 0; index < n; index += SITE_SPACING) {
    const s = track.samples[index];
    for (const side of [-1, 1]) {
      for (const high of [false, true]) {
        // Low: a cameraman between barrier and fence. High: a platform behind the fence.
        const lateral = side * (wall + (high ? 2.4 : 0.55));
        const position = s.position.clone().addScaledVector(s.right, lateral).setY(high ? 7 : 1.75);
        // Skip places that belong to another part of the circuit.
        const nearest = track.samples[track.locate(position).index].position;
        if (Math.hypot(position.x - nearest.x, position.z - nearest.z) < wall) continue;

        let before = 0;
        while (before < reach && visible(position, index, -before - 2)) before += 2;
        let after = 0;
        while (after < reach && visible(position, index, after + 2)) after += 2;
        const outside = Math.abs(s.curvature) > 1 / 90 && Math.sign(s.curvature) === side; // left corner (+) -> right side
        sites.push({ position, index, high, outside, before, after });
      }
    }
  }
  return sites;
}

// ------------------------------------------------------------------ cameras

const CAR_POS = new THREE.Vector3();
const AIM = new THREE.Vector3();
const DIR = new THREE.Vector3();
const Q = new THREE.Quaternion();
const POSE: GhostPose = { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, steer: 0, braking: false };

/** Slow, irregular −1..1 drift: the hands of a camera operator. */
const drift = (t: number, seed: number) => 0.6 * Math.sin(t * 1.3 + seed) + 0.3 * Math.sin(t * 2.9 + seed * 2.1) + 0.1 * Math.sin(t * 7.3 + seed * 3.7);

/** Fixed camera that pans with the car and zooms to keep it a similar size. */
function tracksideFrame(motion: LapMotion, site: Site): Shot['frame'] {
  const seed = site.index * 0.37;
  return (t, view) => {
    motion.position(t, CAR_POS);
    const distance = site.position.distanceTo(CAR_POS);
    // Operator error grows with the framed area, so the car wanders only slightly in the picture.
    const half = 2.3 + distance * 0.03;
    AIM.set(drift(t, seed) * half * 0.12, 0.15 + half * 0.12 + drift(t, seed + 5) * half * 0.08, drift(t, seed + 9) * half * 0.12);
    view.position.copy(site.position);
    view.target.copy(CAR_POS).add(AIM);
    view.fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan(half / distance)), 5, 46);
  };
}

/** Follows from above, with a delay that smooths out the car's movements. */
function helicopterFrame(motion: LapMotion, seed: number): Shot['frame'] {
  const side = seed % 2 ? 1 : -1;
  return (t, view) => {
    motion.velocity(t - 1.2, t + 0.8, DIR).setY(0);
    if (DIR.lengthSq() < 1) forward(motion.pose(t, POSE), DIR);
    DIR.normalize();
    motion.position(t, CAR_POS);
    const back = 20 + drift(t * 0.4, seed) * 2;
    view.position.copy(CAR_POS).addScaledVector(DIR, -back);
    view.position.x += -DIR.z * side * 11;
    view.position.z += DIR.x * side * 11;
    view.position.y = 15 + drift(t * 0.5, seed + 3);
    view.target.copy(CAR_POS).addScaledVector(DIR, 5);
    view.fov = 38;
  };
}

interface Mount {
  position: readonly [number, number, number];
  target: readonly [number, number, number];
  fov: number;
}

/** Above the airbox, looking over the helmet. */
const ONBOARD: Mount = { position: [-0.62, 0.66, 0], target: [6, -0.25, 0], fov: 62 };
/** Low behind the rear wheel, looking forward along the side of the car. */
const QUARTER: Mount = { position: [-3.3, 0.12, 1.75], target: [2.5, -0.1, 0.35], fov: 52 };

/** Camera bolted to the car. */
function mountedFrame(motion: LapMotion, mount: Mount): Shot['frame'] {
  return (t, view) => {
    motion.pose(t, POSE);
    Q.set(POSE.qx, POSE.qy, POSE.qz, POSE.qw);
    CAR_POS.set(POSE.x, POSE.y, POSE.z);
    const shake = 0.004 * Math.min(motion.speed(t) / 50, 1);
    view.position.set(...mount.position).applyQuaternion(Q).add(CAR_POS);
    view.position.y += shake * Math.sin(t * 83) + shake * 0.6 * Math.sin(t * 131);
    view.target.set(...mount.target).applyQuaternion(Q).add(CAR_POS);
    view.fov = mount.fov;
    view.near = 0.12;
  };
}

/** Drives next to the car, slightly ahead, looking back at it. */
function trackingFrame(motion: LapMotion, track: Track, start: number, end: number): Shot['frame'] {
  // Take the side with more room, so the camera never touches the barrier.
  let sum = 0;
  for (let t = start; t <= end; t += 0.2) sum += track.locate(motion.position(t, CAR_POS), motion.sampleAt(t)).lateral;
  const side = sum > 0 ? -1 : 1;
  return (t, view) => {
    motion.velocity(t - 0.35, t + 0.35, DIR).setY(0);
    if (DIR.lengthSq() < 1) forward(motion.pose(t, POSE), DIR);
    DIR.normalize();
    motion.position(t, CAR_POS);
    const k = THREE.MathUtils.smoothstep(t, start, end);
    const ahead = THREE.MathUtils.lerp(5.2, 1.5, k);
    view.position.copy(CAR_POS).addScaledVector(DIR, ahead);
    view.position.x += -DIR.z * side * 4.3;
    view.position.z += DIR.x * side * 4.3;
    view.position.y = 0.95 + 0.04 * drift(t * 2, 1);
    view.target.copy(CAR_POS).addScaledVector(DIR, 0.2);
    view.fov = 46;
  };
}

function forward(pose: GhostPose, out: THREE.Vector3): THREE.Vector3 {
  return out.set(1, 0, 0).applyQuaternion(Q.set(pose.qx, pose.qy, pose.qz, pose.qw)).setY(0);
}
