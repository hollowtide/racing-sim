import * as THREE from 'three';
import type { Track } from '../Track';
import type { Assets } from './assets';
import { HORIZON, SUN_DIRECTION } from './environment';
import { patchMaterial } from './shaderUtils';

interface TreeKind {
  /** Width / height of the photo and where the trunk stands (0..1 across). */
  aspect: number;
  trunk: number;
  /** Height range (m) and how common it is. */
  height: readonly [number, number];
  weight: number;
}

/** Cells of the 4×2 tree atlas, in order (see public/assets/CREDITS.md). */
const TREES: TreeKind[] = [
  { aspect: 0.341, trunk: 0.534, height: [15, 23], weight: 5 },
  { aspect: 0.42, trunk: 0.45, height: [9, 15], weight: 4 },
  { aspect: 0.388, trunk: 0.546, height: [14, 21], weight: 4 },
  { aspect: 0.468, trunk: 0.469, height: [10, 15], weight: 3 },
  { aspect: 0.423, trunk: 0.391, height: [12, 18], weight: 3 },
  { aspect: 0.931, trunk: 0.502, height: [6, 9], weight: 3 },
  { aspect: 1.321, trunk: 0.526, height: [8, 12], weight: 4 },
  { aspect: 0.676, trunk: 0.422, height: [6, 10], weight: 3 },
];

export interface Clearing {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Forest around the circuit (photo billboards) and hazy hills on the horizon. */
export function buildScenery(scene: THREE.Scene, track: Track, assets: Assets, center: THREE.Vector2, clearings: Clearing[], rand: () => number): void {
  buildTrees(scene, track, assets, center, clearings, rand);
  buildHills(scene, center);
}

function buildTrees(scene: THREE.Scene, track: Track, assets: Assets, center: THREE.Vector2, clearings: Clearing[], rand: () => number): void {
  const list: { x: number; z: number; h: number; kind: number; flip: number; tint: number }[] = [];
  const bag = TREES.flatMap((t, i) => Array<number>(t.weight).fill(i));
  const clump = (x: number, z: number) =>
    Math.sin(x * 0.021 + 1.3) * Math.sin(z * 0.024 + 0.4) + 0.6 * Math.sin(x * 0.051 + z * 0.037) + 0.35 * Math.sin(z * 0.09 - x * 0.07);

  for (let attempt = 0; attempt < 16000 && list.length < 2600; attempt++) {
    const r = 520 * Math.sqrt(rand());
    const a = rand() * Math.PI * 2;
    const x = center.x + r * Math.cos(a);
    const z = center.y + r * Math.sin(a);
    const clear = nearestDistance(track, x, z);
    if (clear < 24) continue;
    // Woods in clumps; denser further out so the horizon is closed off by trees.
    const density = clump(x, z) + (clear > 90 ? 0.75 : 0) + (clear > 160 ? 0.6 : 0);
    if (density < 0.35 + rand() * 0.5) continue;
    if (clearings.some((c) => x > c.minX && x < c.maxX && z > c.minZ && z < c.maxZ)) continue;
    const kind = bag[Math.floor(rand() * bag.length)];
    const [lo, hi] = TREES[kind].height;
    list.push({ x, z, h: lo + (hi - lo) * rand(), kind, flip: rand() < 0.5 ? -1 : 1, tint: 0.78 + rand() * 0.4 });
  }

  const n = list.length;
  const cells = new Float32Array(n * 4);
  const plane = () => {
    const g = new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0);
    g.setAttribute('aCell', new THREE.InstancedBufferAttribute(cells, 4));
    return g;
  };
  const uvPatch = /* glsl */ `
    vec2 cellUv = vec2(aCell.z < 0.0 ? 1.0 - uv.x : uv.x, uv.y);
    cellUv = (vec2(aCell.x, 1.0 - aCell.y) + cellUv) / vec2(4.0, 2.0);
  `;

  // The photos are already lit, so they only need fog and exposure.
  const leaves = new THREE.InstancedMesh(
    plane(),
    patchMaterial(
      new THREE.MeshBasicMaterial({ map: assets.treesColor, alphaMap: assets.treesAlpha, alphaTest: 0.42, alphaToCoverage: true, side: THREE.DoubleSide }),
      'tree',
      {
        vertexPars: 'attribute vec4 aCell;',
        vertex: {
          uv_vertex: `${uvPatch} vMapUv = cellUv; vAlphaMapUv = cellUv;`,
          // Turn the card towards the camera around the vertical axis.
          begin_vertex: /* glsl */ `
            vec2 toCamera = normalize(cameraPosition.xz - instanceMatrix[3].xz);
            float across = position.x - (aCell.w - 0.5) * aCell.z;
            transformed = vec3(toCamera.y * across, position.y, -toCamera.x * across);
          `,
        },
      },
    ),
    n,
  );

  // The ground is flat, so each shadow is simply the same photo laid down away from the sun.
  const shadows = new THREE.InstancedMesh(
    plane(),
    patchMaterial(
      new THREE.MeshBasicMaterial({ color: 0x05070a, alphaMap: assets.treesAlpha, transparent: true, opacity: 0.62, depthWrite: false, side: THREE.DoubleSide }),
      'tree-shadow',
      {
        vertexPars: 'attribute vec4 aCell;',
        vertex: {
          uv_vertex: `${uvPatch} vAlphaMapUv = cellUv;`,
          begin_vertex: /* glsl */ `
            float across = position.x - (aCell.w - 0.5) * aCell.z;
            vec2 away = vec2(${(-SUN_DIRECTION.x / SUN_DIRECTION.y).toFixed(4)}, ${(-SUN_DIRECTION.z / SUN_DIRECTION.y).toFixed(4)});
            float ratio = instanceMatrix[1][1] / instanceMatrix[0][0];
            vec2 side = normalize(vec2(-away.y, away.x));
            transformed = vec3(side.x * across + away.x * position.y * ratio, 0.0, side.y * across + away.y * position.y * ratio);
          `,
        },
      },
    ),
    n,
  );
  shadows.renderOrder = 2;

  const m = new THREE.Matrix4();
  const tint = new THREE.Color();
  list.forEach((t, i) => {
    const kind = TREES[t.kind];
    const w = t.h * kind.aspect;
    cells.set([t.kind % 4, Math.floor(t.kind / 4), t.flip, kind.trunk], i * 4);
    leaves.setMatrixAt(i, m.makeScale(w, t.h, w).setPosition(t.x, -0.035 * t.h, t.z));
    leaves.setColorAt(i, tint.setRGB(t.tint * 1.02, t.tint * 1.06, t.tint * 0.86));
    shadows.setMatrixAt(i, m.makeScale(w, t.h, w).setPosition(t.x, 0.03, t.z));
  });
  leaves.frustumCulled = shadows.frustumCulled = false;
  scene.add(shadows, leaves);
}

function nearestDistance(track: Track, x: number, z: number): number {
  const s = track.samples[track.locate({ x, z }).index].position;
  return Math.hypot(x - s.x, z - s.z);
}

/** Two rings of forested ridges, already tinted by the haze. */
function buildHills(scene: THREE.Scene, center: THREE.Vector2): void {
  for (const [radius, height, haze] of [
    [1050, 62, 0.72],
    [1500, 120, 0.86],
  ] as const) {
    const segments = 360;
    const pos: number[] = [];
    const index: number[] = [];
    for (let i = 0; i <= segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      const ridge =
        0.5 + 0.25 * Math.sin(a * 3 + radius) + 0.16 * Math.sin(a * 7 + 1.7) + 0.09 * Math.sin(a * 17 + radius * 0.3) + 0.025 * Math.sin(a * 61) + 0.018 * Math.sin(a * 143);
      const x = center.x + radius * Math.cos(a);
      const z = center.y + radius * Math.sin(a);
      pos.push(x, -5, z, x, Math.max(8, height * ridge), z);
      if (i < segments) index.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 1, i * 2 + 2, i * 2 + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(index);
    const color = new THREE.Color(0.045, 0.075, 0.035).lerp(HORIZON, haze);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, fog: false, side: THREE.DoubleSide }));
    mesh.frustumCulled = false;
    scene.add(mesh);
  }
}
