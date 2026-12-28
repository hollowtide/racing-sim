import * as THREE from 'three';
import type { Track } from '../Track';
import type { Assets } from './assets';
import { sunDirection, type Theme } from './themes';

interface Range {
  inner: number;
  outer: number;
  /** Ground height at a point; `rise` goes 0 -> 1 -> 0 across the ring. */
  height: (x: number, z: number, rise: number) => number;
  /** Colour by height, steepness (0 = flat, 1 = vertical) and position. */
  color: (out: THREE.Color, y: number, steep: number, x: number, z: number) => void;
  /** Extra haze on top of the distance: more = paler. */
  haze: number;
}

/** The land around the circuit: a ring of real relief, shaded and hazed in advance. */
export function buildTerrain(scene: THREE.Object3D, track: Track, assets: Assets, theme: Theme, center: THREE.Vector2, rand: () => number): void {
  const range = RANGES[theme.horizon];
  const segments = 540;
  const rows = 64;
  const pos: number[] = [];
  const index: number[] = [];
  for (let j = 0; j <= rows; j++) {
    const v = j / rows;
    const radius = range.inner + (range.outer - range.inner) * v;
    const rise = Math.min(1, v * 2.6) * Math.min(1, (1 - v) * 4);
    for (let i = 0; i <= segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      const x = radius * Math.cos(a);
      const z = radius * Math.sin(a);
      pos.push(center.x + x, range.height(x, z, rise) - 3, center.y + z);
      if (i === segments || j === rows) continue;
      const p = j * (segments + 1) + i;
      const q = p + segments + 1;
      index.push(p, p + 1, q, p + 1, q + 1, q);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();

  const sun = sunDirection(theme);
  const light = new THREE.Color(...theme.sky.sunColor).multiplyScalar(theme.sky.sunIntensity * 0.3);
  const haze = new THREE.Color(...theme.sky.haze);
  const shade = haze.clone().multiplyScalar(0.75);
  const normals = geo.attributes.normal;
  const colors = new Float32Array(normals.count * 3);
  const c = new THREE.Color();
  const n = new THREE.Vector3();
  for (let i = 0; i < normals.count; i++) {
    n.fromBufferAttribute(normals, i);
    const [x, y, z] = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    range.color(c, y, 1 - Math.abs(n.y), x, z);
    const lit = Math.max(0, n.dot(sun));
    c.r *= shade.r + light.r * lit;
    c.g *= shade.g + light.g * lit;
    c.b *= shade.b + light.b * lit;
    // Haze is thickest near the ground, so peaks stand out above it.
    const distance = Math.hypot(x - center.x, z - center.y);
    const thickness = 1 - Math.exp(-(distance / 1000) * range.haze * Math.exp(-Math.max(y, 0) / 260));
    c.lerp(haze, THREE.MathUtils.clamp(thickness, 0, 1)).toArray(colors, i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide }));
  mesh.frustumCulled = false;
  scene.add(mesh);

  if (theme.horizon === 'mesas') buildButtes(scene, track, assets, center, rand);
}

const RANGES: Record<Theme['horizon'], Range> = {
  hills: {
    inner: 950, outer: 1900, haze: 1.35,
    height: (x, z, rise) => 190 * rise * fbm(x / 520, z / 520) ** 1.3 + 10 * rise * fbm(x / 60, z / 60),
    color: (c, _y, _steep, x, z) => c.setRGB(0.055, 0.1, 0.035).multiplyScalar(0.8 + 0.5 * noise(x / 45, z / 45)),
  },
  mountains: {
    inner: 700, outer: 2300, haze: 0.95,
    height: (x, z, rise) => rise * (720 * ridges(x / 760, z / 760) ** 1.7 + 70 * ridges(x / 170, z / 170) + 26 * fbm(x / 50, z / 50)),
    color: (c, y, steep, x, z) => {
      const rough = noise(x / 60, z / 60);
      // Forest at the bottom, bare rock above it, snow where it is high and not too steep.
      c.setRGB(0.025, 0.05, 0.034).lerp(ROCK, THREE.MathUtils.smoothstep(y + rough * 110, 170, 290));
      c.lerp(SNOW, THREE.MathUtils.smoothstep(y + rough * 130 - steep * 170, 215, 300));
    },
  },
  mesas: {
    inner: 900, outer: 2100, haze: 0.34,
    height: (x, z, rise) => {
      // Plateaus: long slopes of rubble, then a cliff, then a flat top.
      const h = fbm(x / 330, z / 330) * Math.min(1, rise * 1.6);
      const step = (from: number, to: number) => THREE.MathUtils.smoothstep(h, from, to);
      return 34 * step(0.3, 0.52) + 95 * step(0.52, 0.55) + 26 * step(0.62, 0.64) + 7 * noise(x / 40, z / 40) * rise;
    },
    color: (c, y, steep, x, z) => {
      const layer = 0.5 + 0.5 * Math.sin(y * 0.22 + noise(x / 90, z / 90) * 2.5);
      c.setRGB(0.42, 0.17, 0.08).lerp(CLIFF, THREE.MathUtils.smoothstep(steep, 0.25, 0.6) * (0.45 + 0.55 * layer));
    },
  },
  plain: {
    inner: 900, outer: 1800, haze: 1.25,
    height: (x, z, rise) => rise * (20 * fbm(x / 300, z / 300) + 14 * noise(x / 26, z / 26) * THREE.MathUtils.smoothstep(noise(x / 210, z / 210), 0.4, 0.6)),
    color: (c) => c.setRGB(0.05, 0.05, 0.03),
  },
};
const ROCK = new THREE.Color(0.15, 0.155, 0.165);
const SNOW = new THREE.Color(0.95, 0.98, 1.05);
const CLIFF = new THREE.Color(0.24, 0.06, 0.028);

/** Free-standing table mountains between the track and the horizon, close enough to see the rock. */
function buildButtes(scene: THREE.Object3D, track: Track, assets: Assets, center: THREE.Vector2, rand: () => number): void {
  const material = new THREE.MeshStandardMaterial({ map: assets.rockColor, normalMap: assets.rockNormal, normalScale: new THREE.Vector2(1.6, 1.6), vertexColors: true, roughness: 1 });
  const placed: { x: number; z: number; r: number }[] = [];
  for (let attempt = 0; attempt < 400 && placed.length < 13; attempt++) {
    const a = rand() * Math.PI * 2;
    const d = 230 + rand() * 520;
    const x = center.x + d * Math.cos(a);
    const z = center.y + d * Math.sin(a);
    const r = 24 + rand() * 20 + d * 0.06;
    const s = track.samples[track.locate({ x, z }).index].position;
    if (Math.hypot(x - s.x, z - s.z) < r * 1.7 + 45 || placed.some((p) => Math.hypot(p.x - x, p.z - z) < (p.r + r) * 1.5)) continue;
    placed.push({ x, z, r });
    const mesh = new THREE.Mesh(butte(r, 26 + rand() * 30 + d * 0.035, rand() * 100), material);
    mesh.position.set(x, -0.5, z);
    scene.add(mesh);
  }
}

function butte(radius: number, height: number, seed: number): THREE.BufferGeometry {
  // Outline from the foot to the middle of the top: (share of radius, share of height).
  const profile = [
    [1.65, 0], [1.42, 0.09], [1.2, 0.22], [1.03, 0.38], [0.98, 0.5], [0.93, 0.52], [0.92, 0.66],
    [0.87, 0.68], [0.86, 0.84], [0.82, 0.86], [0.81, 0.98], [0.77, 1], [0.4, 1.01], [0, 1.02],
  ] as const;
  const segments = 72;
  const pos: number[] = [];
  const uv: number[] = [];
  const colors: number[] = [];
  const index: number[] = [];
  const c = new THREE.Color();
  profile.forEach(([share, up], j) => {
    for (let i = 0; i <= segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      const [ca, sa] = [Math.cos(a), Math.sin(a)];
      // Buttresses and gullies, deepest in the cliffs.
      const bulge = 0.7 + 0.45 * fbm(ca * 1.6 + seed, sa * 1.6) + 0.2 * noise(ca * 7 + seed, sa * 7) + 0.07 * noise(ca * 21 + seed, sa * 21 + up * 3);
      const r = radius * share * bulge;
      const y = height * up * (up > 0.9 ? 1 : 0.94 + 0.12 * noise(ca * 5, sa * 5 + seed));
      pos.push(r * ca, y, r * sa);
      uv.push(((i / segments) * Math.round((radius * 6) / 13)), (y + (share < 0.8 ? (0.8 - share) * radius : 0)) / 13);
      const layer = 0.5 + 0.5 * Math.sin(up * 23 + seed);
      c.setRGB(2.5, 1.35, 0.85).lerp(new THREE.Color(1.9, 0.75, 0.4), up > 0.36 ? 0.35 + 0.65 * layer : 0).toArray(colors, colors.length);
      if (i === segments || j === profile.length - 1) continue;
      const p = j * (segments + 1) + i;
      const q = p + segments + 1;
      index.push(p, q, p + 1, p + 1, q, q + 1);
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

// ------------------------------------------------------------------- noise

function hash(x: number, y: number): number {
  const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return h - Math.floor(h);
}

/** Smooth value noise, 0..1. */
function noise(x: number, y: number): number {
  const [ix, iy] = [Math.floor(x), Math.floor(y)];
  const [fx, fy] = [x - ix, y - iy];
  const [u, v] = [fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)];
  const top = hash(ix, iy) * (1 - u) + hash(ix + 1, iy) * u;
  const bottom = hash(ix, iy + 1) * (1 - u) + hash(ix + 1, iy + 1) * u;
  return top * (1 - v) + bottom * v;
}

const fbm = (x: number, y: number) => 0.55 * noise(x, y) + 0.28 * noise(x * 2.1 + 9, y * 2.1) + 0.17 * noise(x * 4.3, y * 4.3 + 5);

/** Sharp crests, 0..1. */
function ridges(x: number, y: number): number {
  const crest = (v: number) => 1 - Math.abs(v * 2 - 1);
  return 0.6 * crest(noise(x, y)) + 0.27 * crest(noise(x * 2.2 + 3, y * 2.2)) + 0.13 * crest(noise(x * 4.7, y * 4.7 + 8));
}
