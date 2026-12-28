import RAPIER from '@dimforge/rapier3d-compat';
import type { TrackLayout } from '@racing-sim/shared';
import * as THREE from 'three';
import { GRID, TRACK } from './config';
import type { Assets } from './gfx/assets';
import { buildScenery } from './gfx/scenery';
import { siteClearings } from './gfx/startSite';
import { buildTrackside } from './gfx/trackside';
import { THEMES } from './gfx/themes';
import { analyseTrack, buildSurfaces } from './gfx/trackSurface';
import { sampleTrack, wallOffset, type TrackSample } from './trackLayout';

export interface TrackLocation {
  /** Nearest centre-line sample. */
  index: number;
  /** Signed distance from the centre line, positive = right (m). */
  lateral: number;
}

/** How far (in samples) a hinted search looks around the previous position. */
const SEARCH_WINDOW = 40;

/**
 * Closed circuit built from a Catmull-Rom spline: centre-line samples, colliders and
 * (through gfx/) everything visible. Also answers "where on the track is this point?".
 */
export class Track {
  readonly samples: TrackSample[];
  readonly length: number;
  readonly spawn: { position: THREE.Vector3; yaw: number };
  readonly halfWidth: number;
  /** From the centre line to the walls (m). */
  readonly wallOffset: number;
  private readonly visuals = new THREE.Group();
  private readonly colliders: RAPIER.Collider[] = [];

  constructor(
    private readonly world: RAPIER.World,
    scene: THREE.Scene,
    assets: Assets,
    readonly layout: TrackLayout,
  ) {
    this.halfWidth = layout.width / 2;
    this.wallOffset = wallOffset(layout);
    ({ samples: this.samples, length: this.length } = sampleTrack(layout));

    // Start a little behind the line, facing along the track.
    const s = this.samples[this.samples.length - Math.round(12 / TRACK.sampleSpacing)];
    this.spawn = {
      position: s.position.clone().setY(1.2),
      yaw: Math.atan2(-s.tangent.z, s.tangent.x),
    };

    this.buildGround();
    this.buildWalls();
    this.buildVisuals(assets);
    scene.add(this.visuals);
  }

  /** Take the track out of the world and free its GPU memory. */
  dispose(): void {
    for (const c of this.colliders) this.world.removeCollider(c, false);
    this.visuals.removeFromParent();
    this.visuals.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      (o.geometry as THREE.BufferGeometry).dispose();
      if (o instanceof THREE.InstancedMesh) o.dispose();
      const material = o.material as THREE.Material;
      // Photo textures belong to the shared assets; drawn ones (banner, fence) were made for this track.
      for (const value of Object.values(material)) if (value instanceof THREE.CanvasTexture) value.dispose();
      material.dispose();
    });
  }

  /** Painted grid box number `slot` (0 = pole position), matching gfx/trackside.ts. */
  gridSlot(slot: number): { position: THREE.Vector3; yaw: number } {
    const behind = GRID.first + slot * GRID.spacing + GRID.noseToCentre;
    const n = this.samples.length;
    const s = this.samples[(n - Math.round(behind / (this.length / n))) % n];
    return {
      position: s.position.clone().addScaledVector(s.right, slot % 2 ? GRID.offset : -GRID.offset).setY(1.2),
      yaw: Math.atan2(-s.tangent.z, s.tangent.x),
    };
  }

  /** Nearest centre-line sample. Pass the previous index as `hint` for a cheap local search. */
  locate(p: { x: number; z: number }, hint = -1): TrackLocation {
    const n = this.samples.length;
    let best = 0;
    let bestD = Infinity;
    const check = (i: number) => {
      const s = this.samples[i].position;
      const d = (p.x - s.x) ** 2 + (p.z - s.z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    };
    if (hint < 0) for (let i = 0; i < n; i++) check(i);
    else for (let k = -SEARCH_WINDOW; k <= SEARCH_WINDOW; k++) check((hint + k + n) % n);

    const s = this.samples[best];
    const lateral = (p.x - s.position.x) * s.right.x + (p.z - s.position.z) * s.right.z;
    return { index: best, lateral };
  }

  /** Tyre grip multiplier at a ground point: 1 on tarmac and curbs, less on grass. */
  gripAt(p: { x: number; z: number }, hint: number): number {
    const { lateral } = this.locate(p, hint);
    return Math.abs(lateral) <= this.halfWidth + TRACK.curbWidth ? 1 : TRACK.grassGrip;
  }

  // ---------------------------------------------------------------- geometry

  private bounds(margin: number): THREE.Box2 {
    const box = new THREE.Box2();
    for (const s of this.samples) box.expandByPoint(new THREE.Vector2(s.position.x, s.position.z));
    return box.expandByScalar(margin);
  }

  private collide(shape: RAPIER.ColliderDesc): void {
    this.colliders.push(this.world.createCollider(shape));
  }

  private buildGround(): void {
    const box = this.bounds(400);
    const center = box.getCenter(new THREE.Vector2());
    const size = box.getSize(new THREE.Vector2());
    this.collide(
      RAPIER.ColliderDesc.cuboid(size.x / 2, 0.5, size.y / 2)
        .setTranslation(center.x, -0.5, center.y)
        .setFriction(1),
    );
  }

  /** Invisible wall segments; the visible barriers follow the same line (see gfx/trackside.ts). */
  private buildWalls(): void {
    const n = this.samples.length;
    const step = 2; // samples per wall segment
    const offset = this.wallOffset;
    const h = TRACK.wallHeight;
    const t = TRACK.wallThickness;
    const q = new THREE.Quaternion();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const UP = new THREE.Vector3(0, 1, 0);

    for (const dir of [-1, 1]) {
      for (let i = 0; i < n; i += step) {
        const si = this.samples[i];
        const sj = this.samples[(i + step) % n];
        a.copy(si.position).addScaledVector(si.right, dir * offset);
        b.copy(sj.position).addScaledVector(sj.right, dir * offset);
        const len = a.distanceTo(b) + 0.4; // slight overlap closes gaps on the outside of corners
        q.setFromAxisAngle(UP, Math.atan2(-(b.z - a.z), b.x - a.x));
        this.collide(
          RAPIER.ColliderDesc.cuboid(len / 2, h / 2, t / 2)
            .setTranslation((a.x + b.x) / 2, h / 2, (a.z + b.z) / 2)
            .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
            .setFriction(0.1),
        );
      }
    }
  }

  private buildVisuals(assets: Assets): void {
    const scene = this.visuals;
    const rand = mulberry32(1337);
    const center = this.bounds(0).getCenter(new THREE.Vector2());
    const usage = analyseTrack(this);
    const theme = THEMES[this.layout.theme];
    buildSurfaces(scene, this, usage, assets, theme, { center, half: 1500 });
    buildTrackside(scene, this, usage, assets, theme, rand);
    buildScenery(scene, this, assets, theme, center, siteClearings(this, theme.site), rand);
  }
}

/** Small seeded PRNG so scenery is identical on every load. */
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
