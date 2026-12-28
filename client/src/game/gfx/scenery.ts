import * as THREE from 'three';
import type { Track } from '../Track';
import type { Assets } from './assets';
import { patchMaterial } from './shaderUtils';
import { buildTerrain } from './terrain';
import { sunDirection, type PlantKind, type Theme } from './themes';

export interface Clearing {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Plants around the circuit (photo billboards) and the land on the horizon. */
export function buildScenery(scene: THREE.Object3D, track: Track, assets: Assets, theme: Theme, center: THREE.Vector2, clearings: Clearing[], rand: () => number): void {
  buildPlants(scene, track, assets, theme, center, clearings, rand);
  buildTerrain(scene, track, assets, theme, center, rand);
}

function buildPlants(scene: THREE.Object3D, track: Track, assets: Assets, theme: Theme, center: THREE.Vector2, clearings: Clearing[], rand: () => number): void {
  const { kinds, density: growth, belt: beltShare, max, tint: shade, shadow, atlas } = theme.plants;
  const [map, alphaMap, rows] = atlas === 'trees' ? [assets.treesColor, assets.treesAlpha, 2] : [assets.desertColor, assets.desertAlpha, 1];
  const list: { x: number; z: number; h: number; kind: PlantKind; flip: number; tint: number }[] = [];
  const bag = kinds.flatMap((k) => Array<PlantKind>(k.weight).fill(k));
  const clump = (x: number, z: number) =>
    Math.sin(x * 0.021 + 1.3) * Math.sin(z * 0.024 + 0.4) + 0.6 * Math.sin(x * 0.051 + z * 0.037) + 0.35 * Math.sin(z * 0.09 - x * 0.07);

  // Woods reach a bit further than the circuit, at the same density on any size of track.
  const radius = Math.max(520, 220 + Math.max(...track.samples.map((s) => Math.hypot(s.position.x - center.x, s.position.z - center.y))));
  const area = (radius / 520) ** 2;
  const most = Math.min(2600 * area * Math.max(growth, 0.4), max);
  for (let attempt = 0; attempt < 16000 * area && list.length < most; attempt++) {
    // Part of the plants stand in a belt right behind the fences, where they are seen.
    const belt = beltShare > 0 && rand() < beltShare;
    let x: number;
    let z: number;
    if (belt) {
      const s = track.samples[Math.floor(rand() * track.samples.length)];
      const lateral = (rand() < 0.5 ? -1 : 1) * (track.wallOffset + 6 + 38 * rand() ** 1.3);
      x = s.position.x + s.right.x * lateral;
      z = s.position.z + s.right.z * lateral;
    } else {
      const r = radius * Math.sqrt(rand());
      const a = rand() * Math.PI * 2;
      x = center.x + r * Math.cos(a);
      z = center.y + r * Math.sin(a);
    }
    const clear = nearestDistance(track, x, z);
    if (clear < track.wallOffset + (belt ? 5.5 : 11.8)) continue;
    // Woods in clumps; denser further out so the horizon is closed off by trees.
    const density = (growth - 1) * 0.8 + (belt ? 0.5 : 0) + clump(x, z) + (clear > 90 ? 0.75 : 0) + (clear > 160 ? 0.6 : 0);
    if (density < 0.35 + rand() * 0.5) continue;
    if (clearings.some((c) => x > c.minX && x < c.maxX && z > c.minZ && z < c.maxZ)) continue;
    const kind = bag[Math.floor(rand() * bag.length)];
    const [lo, hi] = kind.height;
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
    cellUv = (vec2(aCell.x, ${(rows - 1).toFixed(1)} - aCell.y) + cellUv) / vec2(4.0, ${rows.toFixed(1)});
  `;

  // The photos are already lit, so they only need fog and exposure.
  const leaves = new THREE.InstancedMesh(
    plane(),
    patchMaterial(
      new THREE.MeshBasicMaterial({ map, alphaMap, alphaTest: 0.42, alphaToCoverage: true, side: THREE.DoubleSide }),
      `plant${rows}`,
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

  const sun = sunDirection(theme);
  const away = new THREE.Vector2(-sun.x / sun.y, -sun.z / sun.y);
  // The ground is flat, so each shadow is simply the same photo laid down away from the sun.
  const shadows = new THREE.InstancedMesh(
    plane(),
    patchMaterial(
      new THREE.MeshBasicMaterial({ color: 0x05070a, alphaMap, transparent: true, opacity: shadow, depthWrite: false, side: THREE.DoubleSide }),
      `plant-shadow${rows}`,
      {
        uniforms: { away: { value: away } },
        vertexPars: 'attribute vec4 aCell;\nuniform vec2 away;',
        vertex: {
          uv_vertex: `${uvPatch} vAlphaMapUv = cellUv;`,
          begin_vertex: /* glsl */ `
            float across = position.x - (aCell.w - 0.5) * aCell.z;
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
    const { kind } = t;
    const w = t.h * kind.aspect;
    cells.set([kind.cell % 4, Math.floor(kind.cell / 4), t.flip, kind.trunk], i * 4);
    leaves.setMatrixAt(i, m.makeScale(w, t.h, w).setPosition(t.x, -0.035 * t.h, t.z));
    leaves.setColorAt(i, tint.setRGB(t.tint * shade[0], t.tint * shade[1], t.tint * shade[2]));
    shadows.setMatrixAt(i, m.makeScale(w, t.h, w).setPosition(t.x, 0.03, t.z));
  });
  leaves.frustumCulled = shadows.frustumCulled = false;
  scene.add(shadows, leaves);
}

function nearestDistance(track: Track, x: number, z: number): number {
  const s = track.samples[track.locate({ x, z }).index].position;
  return Math.hypot(x - s.x, z - s.z);
}
