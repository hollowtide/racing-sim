import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Track } from '../Track';
import type { Assets } from './assets';
import { instanced, Kit } from './build';
import type { Clearing } from './scenery';
import type { Theme } from './themes';

export type Mats = Record<'steel' | 'post' | 'concrete' | 'dark' | 'white' | 'glass', THREE.Material>;

/** Areas next to the start straight: along the track, and distance behind the wall line (m). */
const GRANDSTAND = { x0: 14, x1: 86, behind: 5.6 };
const PITS = { x0: -26, x1: 74, behind: 7.1 };

/** Ground kept free of plants: on the left and right of the start straight. */
export function siteClearings(track: Track, site: Theme['site']): Clearing[] {
  const o = track.samples[0].position; // the start straight runs along +X
  const depth = track.wallOffset + (site === 'airfield' ? 75 : 30);
  return [
    { minX: o.x + GRANDSTAND.x0 - 8, maxX: o.x + GRANDSTAND.x1 + 8, minZ: o.z - depth, maxZ: o.z },
    { minX: o.x + PITS.x0 - 10, maxX: o.x + PITS.x1 + 10, minZ: o.z, maxZ: o.z + depth },
  ];
}

/** Buildings and spectators by the start line. `wall` = distance of the barriers from the centre line. */
export function buildSite(site: THREE.Object3D, kind: Theme['site'], wall: number, assets: Assets, m: Mats, rand: () => number): void {
  if (kind === 'stadium') {
    buildGrandstand(site, -(wall + GRANDSTAND.behind), m, rand);
    buildPits(site, wall + PITS.behind, m);
    return;
  }
  const textured = (map: THREE.Texture, normalMap: THREE.Texture, roughness: number, metalness = 0) =>
    new THREE.MeshStandardMaterial({ map, normalMap, roughness, metalness, vertexColors: true, side: THREE.DoubleSide });
  const kit = new Kit();
  const k: SiteMats = {
    wood: textured(assets.woodColor, assets.woodNormal, 0.9),
    iron: textured(assets.ironColor, assets.ironNormal, 0.8, 0.1),
    concrete: textured(assets.concreteColor, assets.concreteNormal, 0.9),
    paint: new THREE.MeshStandardMaterial({ roughness: 0.42, metalness: 0.1, vertexColors: true }),
    cloth: new THREE.MeshStandardMaterial({ roughness: 0.85, vertexColors: true, side: THREE.DoubleSide }),
    glass: new THREE.MeshStandardMaterial({ color: 0x0d1418, metalness: 0.9, roughness: 0.08, vertexColors: true }),
    glow: new THREE.MeshStandardMaterial({ color: 0x1a1209, emissive: 0xffb765, emissiveIntensity: 2.4, vertexColors: true }),
  };
  if (kind === 'timber') buildLodge(site, kit, k, wall, rand);
  else if (kind === 'desert') buildDesertCamp(site, kit, k, wall, rand);
  else buildAirfield(site, kit, k, wall, rand);
  kit.build(site);
}

type SiteMats = Record<'wood' | 'iron' | 'concrete' | 'paint' | 'cloth' | 'glass' | 'glow', THREE.Material>;

interface Terrace {
  x0: number;
  x1: number;
  rows: number;
  /** Front row: distance from the centre line and floor height. */
  z: number;
  floor: number;
  rise: number;
  run: number;
  /** Share of seats taken. */
  full: number;
  seat: number;
  /** A stairway every so many metres. */
  aisle: number;
}

/** Rows of seats and the people on them. */
function crowd(site: THREE.Object3D, t: Terrace, rand: () => number): void {
  const seats: THREE.Matrix4[] = [];
  const bodies: THREE.Matrix4[] = [];
  const heads: THREE.Matrix4[] = [];
  for (let r = 0; r < t.rows; r++) {
    const y = t.floor + r * t.rise;
    const sz = t.z - r * t.run - 0.12;
    for (let x = t.x0 + 0.5; x < t.x1 - 0.4; x += 0.55) {
      if (Math.abs(((x - t.x0) % t.aisle) - t.aisle / 2) < 0.7) continue; // stairways
      seats.push(new THREE.Matrix4().setPosition(x, y + 0.24, sz));
      if (rand() > t.full) continue;
      const lean = new THREE.Matrix4().makeRotationY((rand() - 0.5) * 0.9);
      const s = 0.9 + rand() * 0.2;
      bodies.push(lean.clone().scale(new THREE.Vector3(s, s, s)).setPosition(x, y + 0.62, sz + 0.04));
      heads.push(new THREE.Matrix4().makeScale(s, s, s).setPosition(x + (rand() - 0.5) * 0.06, y + 1.0 * s + 0.06, sz + 0.08));
    }
  }
  const seatGeo = mergeGeometries([new THREE.BoxGeometry(0.44, 0.05, 0.4), new THREE.BoxGeometry(0.44, 0.38, 0.04).translate(0, 0.2, -0.19)]);
  site.add(instanced(seatGeo, new THREE.MeshStandardMaterial({ color: t.seat, roughness: 0.6 }), seats));
  const people = instanced(new THREE.CapsuleGeometry(0.17, 0.3, 3, 8), new THREE.MeshStandardMaterial({ roughness: 0.95 }), bodies);
  const faces = instanced(new THREE.SphereGeometry(0.11, 8, 6), new THREE.MeshStandardMaterial({ roughness: 0.9 }), heads);
  const c = new THREE.Color();
  const clothes = [0x2b2f36, 0x4a5560, 0x8a8f94, 0xb9b5aa, 0x6e2a22, 0x27405e, 0xa04a24, 0x3d4a35, 0x15171a, 0xc4c4c0];
  bodies.forEach((_, i) => people.setColorAt(i, c.setHex(clothes[Math.floor(rand() * clothes.length)]).multiplyScalar(0.7 + rand() * 0.4)));
  heads.forEach((_, i) => faces.setColorAt(i, c.setHex([0xb98a6a, 0x8a5a3c, 0xd0a184, 0x2a2320, 0x5a3a28][Math.floor(rand() * 5)])));
  site.add(people, faces);
}

// ------------------------------------------------------------- mountain forest

const LOG = [2.3, 1.75, 1.3] as const;
const SHINGLE = [0.75, 0.72, 0.7] as const;

/** Small timber stands on the left, a long log lodge with garages on the right. */
function buildLodge(site: THREE.Object3D, kit: Kit, k: SiteMats, wall: number, rand: () => number): void {
  for (const x0 of [16, 43, 70]) {
    const [len, rows, rise, run] = [21, 6, 0.42, 0.85];
    const [cx, z] = [x0 + len / 2, -(wall + 4.2)];
    for (let r = 0; r < rows; r++) kit.box(k.wood, len, 0.14, run, cx, 0.72 + r * rise, z - r * run, LOG, 2);
    kit.box(k.wood, len, 1.1, 0.12, cx, 0.95, z + 0.6, LOG, 2);
    crowd(site, { x0, x1: x0 + len, rows, z, floor: 0.8, rise, run, full: 0.42, seat: 0x4a3222, aisle: 10.5 }, rand);
    const back = z - rows * run - 0.2;
    kit.box(k.wood, len, 5.2, 0.16, cx, 2.6, back, LOG, 2);
    for (let i = 0; i <= 3; i++) {
      const x = x0 + (i / 3) * len;
      kit.bar(k.wood, [x, 0, z + 0.9], [x, 5.5, z + 0.9], 0.15, LOG);
      kit.bar(k.wood, [x, 0, back], [x, 5.5, back], 0.15, LOG);
      kit.bar(k.wood, [x, 4.2, z + 0.9], [x, 5.5, z - 0.6], 0.09, LOG);
    }
    gableRoof(kit, k.wood, x0 - 1, len + 2, back - 0.9, z + 2, 5.4, 2, SHINGLE);
  }

  const { x0, x1 } = PITS;
  const [z, depth, len] = [wall + PITS.behind, 11, x1 - x0];
  const cx = (x0 + x1) / 2;
  kit.box(k.concrete, len + 1, 1, depth + 0.6, cx, 0.4, z + depth / 2, [0.75, 0.75, 0.75]);
  kit.box(k.wood, len, 3.6, depth, cx, 2.6, z + depth / 2, LOG, 2);
  gableRoof(kit, k.wood, x0 - 1.5, len + 3, z - 2.6, z + depth + 1.4, 4.4, 4.6, SHINGLE);
  for (let x = x0 + 3; x < x1 - 3; x += 8) {
    kit.box(k.paint, 5, 3.2, 0.1, x + 2.5, 1.65, z - 0.04, [0.02, 0.02, 0.02]);
    kit.box(k.glow, 4.2, 0.1, 0.06, x + 2.5, 3.05, z - 0.1);
    kit.bar(k.wood, [x - 1.4, 0, z - 2.1], [x - 1.4, 4.5, z - 2.1], 0.17, LOG);
    // Dormer with a lit window.
    const dx = x + 2.5;
    kit.box(k.wood, 2.4, 1.9, 3, dx, 5.9, z + 1.2, LOG, 2);
    kit.box(k.glow, 1.3, 1, 0.05, dx, 5.95, z - 0.32);
    kit.prism(k.wood, [[-1.6, 0], [1.6, 0], [0, 1.1]], 3.8, dx, 6.8, z - 0.7, SHINGLE, 2);
  }
  for (const x of [x0 + 14, x0 + 58]) kit.box(k.concrete, 1.3, 4.4, 1.3, x, 8.4, z + depth * 0.62, [0.6, 0.55, 0.5], 1.5);
  kit.box(k.concrete, len + 8, 0.03, 5.6, cx, 0.015, z - 2.8, [0.55, 0.56, 0.57], 4);

  // Timber waiting for the sawmill.
  for (const px of [-52, -44, 92, 101]) {
    for (let row = 0; row < 4; row++) {
      for (let i = 0; i < 6 - row; i++) {
        const lz = wall + 5 + row * 0.33 + i * 0.66;
        kit.bar(k.wood, [px + rand() * 0.5, 0.33 + row * 0.57, lz], [px + 6 + rand() * 0.6, 0.33 + row * 0.57, lz], 0.31, [1.9, 1.5, 1.15], 10);
      }
    }
  }
}

/** Two-sided roof with its ridge along x. */
function gableRoof(kit: Kit, mat: THREE.Material, x: number, len: number, z0: number, z1: number, y: number, rise: number, color: readonly [number, number, number]): void {
  const half = (z1 - z0) / 2;
  const prism = new THREE.Shape([[-half, 0], [half, 0], [half, 0.18], [0, rise + 0.18], [-half, 0.18]].map(([a, b]) => new THREE.Vector2(a, b)));
  const geo = new THREE.ExtrudeGeometry(prism, { depth: len, bevelEnabled: false }).rotateY(Math.PI / 2).translate(x, y, (z0 + z1) / 2);
  kit.add(mat, geo, color, 2);
}

// --------------------------------------------------------------------- desert

/** Scaffold stands under shade sails on the left, shipping containers and tents on the right. */
function buildDesertCamp(site: THREE.Object3D, kit: Kit, k: SiteMats, wall: number, rand: () => number): void {
  const pole = [0.42, 0.4, 0.37] as const;
  for (const x0 of [15, 52]) {
    const [len, rows, rise, run] = [33, 9, 0.44, 0.82];
    const z = -(wall + 4.6);
    const back = z - rows * run;
    for (let r = 0; r < rows; r++) kit.box(k.iron, len, 0.07, run, x0 + len / 2, 0.85 + r * rise, z - r * run, [1.6, 1.5, 1.35]);
    crowd(site, { x0, x1: x0 + len, rows, z, floor: 0.89, rise, run, full: 0.7, seat: 0xb5531c, aisle: 11 }, rand);
    for (let x = x0; x <= x0 + len + 0.1; x += 3) {
      kit.bar(k.paint, [x, 0, back], [x, 0.85 + rows * rise + 1, back], 0.04, pole, 6);
      kit.bar(k.paint, [x, 0, z], [x, 0.85, z], 0.04, pole, 6);
      kit.bar(k.paint, [x, 0.3, z], [x, 0.85 + rows * rise, back], 0.035, pole, 6);
      if (x < x0 + len - 1) kit.bar(k.paint, [x, 0, back], [x + 3, 0.85 + rows * rise, back], 0.03, pole, 6);
    }
    kit.bar(k.paint, [x0, 0.85 + rows * rise + 1, back], [x0 + len, 0.85 + rows * rise + 1, back], 0.04, pole, 6);
    // Sails in two colours, stretched between masts of different height.
    for (let i = 0; i < 3; i++) {
      const [a, b] = [x0 + i * 11, x0 + (i + 1) * 11];
      const [f, g] = [z + 1.6, back - 1.4];
      const up = i % 2;
      sail(kit, k.cloth, [[a, up ? 7.6 : 6.1, f], [b, up ? 6.1 : 7.6, f], [b, up ? 8.9 : 7.1, g], [a, up ? 7.1 : 8.9, g]], i % 2 ? [0.62, 0.2, 0.05] : [0.75, 0.68, 0.55]);
    }
    for (let i = 0; i <= 3; i++) for (const mz of [z + 1.6, back - 1.4]) kit.bar(k.paint, [x0 + i * 11, 0, mz], [x0 + i * 11, 9, mz], 0.09, pole);
  }

  const paints = [[2.6, 0.75, 0.25], [0.35, 1.2, 1.35], [2.7, 2.5, 2.2], [1.9, 0.5, 0.3], [2.6, 1.7, 0.35], [0.5, 0.7, 1.3]] as const;
  const { x0, x1 } = PITS;
  const z = wall + PITS.behind;
  let n = 0;
  for (let x = x0; x < x1 - 10; x += 14) {
    // Two containers with a garage under a canopy between them.
    for (const [level, dz] of [[0, 0], [1, rand() * 1.5]] as const) {
      if (level && n % 3 === 2) continue;
      const color = paints[(n * 2 + level) % paints.length];
      kit.box(k.iron, 6.06, 2.6, 2.44 * 2, x + 3, 1.3 + level * 2.62, z + 2.6 + dz, color, 2);
      for (const cx of [0, 6.06]) for (const cz of [0, 4.88]) kit.box(k.iron, 0.16, 2.62, 0.16, x + cx - 0.03, 1.3 + level * 2.62, z + 0.16 + dz + cz, color.map((v) => v * 0.6) as [number, number, number]);
    }
    const [tx, tz, half] = [x + 10, z + 1.4, 3.4];
    for (const px of [-half, half]) for (const pz of [-half, half]) kit.bar(k.paint, [tx + px, 0, tz + pz], [tx + px, 2.9, tz + pz], 0.05, pole, 6);
    const roof = new THREE.ConeGeometry(half * Math.SQRT2 * 1.06, 1.9, 4, 1, true).rotateY(Math.PI / 4).translate(tx, 3.8, tz);
    kit.add(k.cloth, roof, n % 2 ? [0.62, 0.2, 0.05] : [0.75, 0.7, 0.6]);
    kit.box(k.paint, 2.2, 0.9, 0.7, tx - 1, 0.45, tz + 2.2, [0.3, 0.03, 0.02]);
    for (let i = 0; i < 3; i++) kit.add(k.paint, new THREE.CylinderGeometry(0.29, 0.29, 0.88, 14).translate(tx + 1.4 + i * 0.62, 0.44, tz + 2.4), [0.05, 0.12, 0.2]);
    n++;
  }
  kit.box(k.concrete, x1 - x0 + 8, 0.03, 5.6, (x0 + x1) / 2, 0.015, z - 2.8, [1.1, 0.86, 0.64], 4);

  // Water tower.
  const [wx, wz] = [x1 + 4, z + 9];
  for (const [dx, dz] of [[-2, -2], [2, -2], [2, 2], [-2, 2]]) kit.bar(k.paint, [wx + dx * 1.25, 0, wz + dz * 1.25], [wx + dx, 9, wz + dz], 0.12, [0.25, 0.13, 0.08]);
  for (const y of [3, 6]) for (const s of [-1, 1]) {
    kit.bar(k.paint, [wx - 2.3, y, wz + s * 2.3], [wx + 2.3, y, wz + s * 2.3], 0.06, [0.25, 0.13, 0.08], 6);
    kit.bar(k.paint, [wx + s * 2.3, y, wz - 2.3], [wx + s * 2.3, y, wz + 2.3], 0.06, [0.25, 0.13, 0.08], 6);
  }
  kit.add(k.iron, new THREE.CylinderGeometry(3, 3, 4.2, 28).translate(wx, 11.1, wz), [2.2, 1.15, 0.7], 2);
  kit.add(k.iron, new THREE.ConeGeometry(3.3, 1.5, 28).translate(wx, 13.95, wz), [1.5, 0.75, 0.45], 2);
}

/** Cloth stretched between four corners, sagging in the middle. */
function sail(kit: Kit, mat: THREE.Material, corners: readonly THREE.Vector3Tuple[], color: readonly [number, number, number]): void {
  const geo = new THREE.PlaneGeometry(1, 1, 8, 8);
  const p = geo.attributes.position;
  const [a, b, c, d] = corners.map((v) => new THREE.Vector3(...v));
  const top = new THREE.Vector3();
  const bottom = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    const [u, v] = [p.getX(i) + 0.5, p.getY(i) + 0.5];
    top.lerpVectors(a, b, u);
    bottom.lerpVectors(d, c, u).lerp(top, 1 - v);
    // Edges curve inwards, as on a real sail.
    const pull = 0.9 * (4 * u * (1 - u)) * (v - 0.5) * 2;
    p.setXYZ(i, bottom.x, bottom.y - 2.2 * u * (1 - u) * v * (1 - v) * 4, bottom.z + pull);
  }
  geo.computeVertexNormals();
  kit.add(mat, geo, color);
}

// ------------------------------------------------------------------- airfield

/** Hangars with parked aircraft on the left, control tower and pit sheds on the right. */
function buildAirfield(site: THREE.Object3D, kit: Kit, k: SiteMats, wall: number, rand: () => number): void {
  const grey = [1.5, 1.55, 1.5] as const;
  const apron = [0.95, 0.93, 0.88] as const;
  kit.box(k.concrete, 190, 0.04, 46, 62, 0.012, -(wall + 27), apron, 5);
  for (const [i, x] of [-8, 30, 68, 106].entries()) hangar(kit, k, x, -(wall + 39), i % 2 ? [1.1, 1.35, 1.15] : grey, i !== 1);

  const stripes = [[0.5, 0.03, 0.02], [0.02, 0.08, 0.35], [0.55, 0.3, 0.02], [0.03, 0.22, 0.12]] as const;
  for (const [i, x] of [6, 26, 48, 82, 104].entries()) {
    kit.frame.makeRotationY(2.3 + rand() * 0.5).setPosition(x, 0, -(wall + 15 + (i % 2) * 5));
    lightAircraft(kit, k, stripes[i % stripes.length]);
  }
  kit.frame.identity();

  // Low stand between the hangars and the road.
  const [x0, len, rows] = [56, 30, 5];
  const z = -(wall + 3.6);
  for (let r = 0; r < rows; r++) kit.box(k.iron, len, 0.08, 0.8, x0 + len / 2, 0.6 + r * 0.4, z - r * 0.8, [1.6, 1.6, 1.6]);
  for (let x = x0; x <= x0 + len; x += 3) kit.bar(k.paint, [x, 0, z - rows * 0.8], [x, 3.4, z - rows * 0.8], 0.05, [0.4, 0.4, 0.4], 6);
  crowd(site, { x0, x1: x0 + len, rows, z, floor: 0.64, rise: 0.4, run: 0.8, full: 0.6, seat: 0x7a6a1c, aisle: 10 }, rand);

  // Pit sheds: one long corrugated roof, open towards the road.
  const pz = wall + PITS.behind;
  const [a, b] = [PITS.x0, 44];
  kit.box(k.concrete, b - a + 40, 0.04, 26, (a + b) / 2 + 14, 0.012, pz + 6, apron, 5);
  kit.box(k.iron, b - a, 4.4, 0.2, (a + b) / 2, 2.2, pz + 9, grey, 2);
  for (let x = a; x <= b; x += 7) {
    kit.box(k.iron, 0.2, 4.4, 9, x, 2.2, pz + 4.5, grey, 2);
    if (x < b) kit.box(k.glow, 4.6, 0.08, 0.16, x + 3.5, 4.1, pz + 3);
  }
  const roof = new THREE.BoxGeometry(b - a + 1.5, 0.16, 12).rotateX(0.09).translate((a + b) / 2, 4.95, pz + 3.8);
  kit.add(k.iron, roof, [1.7, 0.75, 0.55], 2);

  controlTower(kit, k, 58, pz + 8);
  windsock(kit, k, 98, wall + 6);
  for (const x of [-40, 10, 60, 110]) for (const side of [-1, 1]) floodlight(kit, k, x + side * 6, side * (wall + 2.2), side);
}

/** Arched corrugated hangar, open side towards the road (+z). */
function hangar(kit: Kit, k: SiteMats, x: number, z: number, color: readonly [number, number, number], open: boolean): void {
  const [r, depth] = [15, 26];
  const shell = new THREE.CylinderGeometry(r, r, depth, 40, 1, true, -Math.PI / 2, Math.PI);
  const uv = shell.attributes.uv;
  // Ribs run around the arch.
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (uv.getY(i) * depth) / 2.5, (uv.getX(i) * Math.PI * r) / 2.5);
  shell.rotateX(-Math.PI / 2).scale(1, 0.78, 1).translate(x, 0, z - depth / 2);
  kit.add(k.iron, shell, color, 2.5, true);
  const top = r * 0.78;
  const arch = (y0: number, y1: number, w: number): THREE.Shape => {
    const s = new THREE.Shape();
    for (let i = 0; i <= 24; i++) {
      const a = Math.PI * (i / 24);
      s[i ? 'lineTo' : 'moveTo'](r * Math.cos(a), top * Math.sin(a));
    }
    if (w) s.holes.push(new THREE.Path([[-w, y0], [w, y0], [w, y1], [-w, y1]].map(([px, py]) => new THREE.Vector2(px, py))));
    return s;
  };
  kit.add(k.iron, new THREE.ShapeGeometry(arch(0, 0, 0)).translate(x, 0, z - depth), color, 2.5);
  kit.add(k.iron, new THREE.ShapeGeometry(arch(0.02, 7.6, 10.4)).translate(x, 0, z - 0.1), color, 2.5);
  // Sliding doors, pushed aside or closed.
  const doors = open ? [-9, -7.4, 7.4, 9] : [-7.8, -2.6, 2.6, 7.8];
  doors.forEach((dx, i) => kit.box(k.iron, 5.2, 7.6, 0.14, x + dx, 3.8, z - 0.35 - (i % 2) * 0.2, [color[0] * 0.7, color[1] * 0.75, color[2] * 0.8], 2.5));
  if (open) for (const lz of [6, 13, 20]) kit.box(k.glow, 9, 0.1, 0.3, x, 8.6, z - lz);
  kit.box(k.glow, 1.4, 0.14, 0.3, x, 8.5, z + 0.15);
}

/** High-wing single-engine aeroplane; nose along +x. */
function lightAircraft(kit: Kit, k: SiteMats, stripe: readonly [number, number, number]): void {
  const white = [0.72, 0.72, 0.7] as const;
  const hull = new THREE.LatheGeometry([[0, -4.6], [0.12, -4.5], [0.3, -2.8], [0.62, -0.6], [0.66, 0.7], [0.56, 1.6], [0.48, 2.3], [0.2, 2.55], [0, 2.6]].map(([x, y]) => new THREE.Vector2(x, y)), 18);
  kit.add(k.paint, hull.rotateZ(-Math.PI / 2).translate(0, 1.35, 0), white);
  kit.box(k.paint, 4.4, 0.14, 1.36, -0.4, 1.36, 0, stripe);
  kit.add(k.glass, new THREE.SphereGeometry(0.72, 16, 10).scale(1.5, 0.75, 0.8).translate(0.25, 1.85, 0));
  kit.box(k.paint, 1.45, 0.14, 10.6, 0.25, 2.42, 0, white);
  for (const s of [-1, 1]) {
    kit.box(k.paint, 1.47, 0.15, 0.9, 0.25, 2.42, s * 4.9, stripe);
    kit.bar(k.paint, [0.2, 1.05, s * 0.5], [0.25, 2.38, s * 2.7], 0.05, white, 6);
    kit.bar(k.paint, [-0.2, 1, s * 0.4], [-0.3, 0.3, s * 1.15], 0.05, white, 6);
    kit.add(k.paint, new THREE.CylinderGeometry(0.27, 0.27, 0.16, 16).rotateX(Math.PI / 2).translate(-0.3, 0.27, s * 1.2), [0.02, 0.02, 0.02]);
  }
  kit.add(k.paint, new THREE.CylinderGeometry(0.22, 0.22, 0.14, 16).rotateX(Math.PI / 2).translate(1.9, 0.22, 0), [0.02, 0.02, 0.02]);
  kit.bar(k.paint, [1.9, 0.25, 0], [1.9, 1.1, 0], 0.05, white, 6);
  kit.box(k.paint, 0.85, 0.08, 3.3, -4.15, 1.5, 0, white);
  kit.prism(k.paint, [[-4.75, 1.4], [-3.5, 1.4], [-4.3, 2.95], [-4.85, 2.95]], 0.09, 0, 0, -0.045, stripe);
  kit.box(k.paint, 0.05, 1.9, 0.14, 2.62, 1.35, 0, [0.03, 0.03, 0.03]);
}

function controlTower(kit: Kit, k: SiteMats, x: number, z: number): void {
  const wallColor = [1.35, 1.32, 1.22] as const;
  kit.box(k.concrete, 15, 5.2, 10, x, 2.6, z + 1, wallColor);
  kit.box(k.glass, 13, 1.3, 0.1, x, 3.4, z - 4.02);
  kit.box(k.concrete, 15.8, 0.3, 10.8, x, 5.3, z + 1, [0.8, 0.8, 0.8]);
  kit.box(k.concrete, 5.6, 15, 5.6, x, 7.5, z + 1, wallColor);
  for (const y of [8, 11]) kit.box(k.glow, 1.1, 1.2, 0.06, x, y, z - 1.82);
  const ring = (r0: number, r1: number, h: number) => new THREE.CylinderGeometry(r1, r0, h, 8).rotateY(Math.PI / 8);
  kit.add(k.concrete, ring(3.4, 5, 1.2).translate(x, 15.6, z + 1), [0.8, 0.8, 0.8]);
  kit.add(k.glass, ring(4.1, 4.9, 2.7).translate(x, 17.5, z + 1));
  kit.add(k.glow, ring(4.25, 4.35, 0.12).translate(x, 16.3, z + 1));
  kit.add(k.concrete, ring(5.5, 5.3, 0.45).translate(x, 19.05, z + 1), [1.7, 0.4, 0.25]);
  kit.bar(k.paint, [x, 19, z + 1], [x, 24.5, z + 1], 0.06, [0.6, 0.6, 0.6], 6);
  kit.add(k.glow, new THREE.SphereGeometry(0.2, 10, 8).translate(x, 24.6, z + 1));
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    kit.bar(k.paint, [x + 4.8 * Math.sin(a), 16.2, z + 1 + 4.8 * Math.cos(a)], [x + 5 * Math.sin(a), 18.9, z + 1 + 5 * Math.cos(a)], 0.08, [0.5, 0.5, 0.48], 6);
  }
}

function windsock(kit: Kit, k: SiteMats, x: number, z: number): void {
  kit.bar(k.paint, [x, 0, z], [x, 7, z], 0.07, [0.6, 0.6, 0.6]);
  for (let i = 0; i < 5; i++) {
    const [r0, r1] = [0.48 - i * 0.055, 0.48 - (i + 1) * 0.055];
    const geo = new THREE.CylinderGeometry(r1, r0, 0.72, 14, 1, true).rotateZ(-Math.PI / 2 - 0.12 - i * 0.05).translate(x + 0.45 + i * 0.7, 6.75 - i * 0.11, z);
    kit.add(k.cloth, geo, i % 2 ? [0.75, 0.73, 0.7] : [0.75, 0.14, 0.02]);
  }
}

/** Mast with a panel of lamps turned towards the road. */
function floodlight(kit: Kit, k: SiteMats, x: number, z: number, side: number): void {
  kit.bar(k.paint, [x, 0, z], [x, 13, z], 0.11, [0.35, 0.35, 0.35]);
  kit.box(k.paint, 3, 1.5, 0.16, x, 13.4, z, [0.12, 0.12, 0.12]);
  for (let i = 0; i < 4; i++) for (const dy of [-0.36, 0.36]) kit.box(k.glow, 0.52, 0.48, 0.06, x - 1.08 + i * 0.72, 13.4 + dy, z - side * 0.11);
}

// ------------------------------------------------------------------- stadium

export function box(parent: THREE.Object3D, w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number, tile = 0): THREE.Mesh {
  const geo = new THREE.BoxGeometry(w, h, d);
  if (tile) {
    // UVs in metres, so concrete keeps its scale on any size of box.
    const p = geo.attributes.position;
    const nrm = geo.attributes.normal;
    const uv = geo.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      const up = Math.abs(nrm.getY(i)) > 0.5;
      const u = Math.abs(nrm.getX(i)) > 0.5 ? p.getZ(i) : p.getX(i);
      uv.setXY(i, u / tile, (up ? p.getZ(i) : p.getY(i)) / tile);
    }
  }
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

/** Concrete terrace with rows of seats, spectators and a cantilever roof. */
function buildGrandstand(site: THREE.Object3D, z: number, m: Mats, rand: () => number): void {
  const { x0, x1 } = GRANDSTAND;
  const len = x1 - x0;
  const cx = (x0 + x1) / 2;
  const rows = 13;
  const [rise, run] = [0.46, 0.85];
  const steps: THREE.BufferGeometry[] = [];
  for (let r = 0; r < rows; r++) {
    const h = 1.6 + r * rise;
    const step = box(new THREE.Group(), len, h, run, m.concrete, cx, h / 2, z - r * run, 3);
    steps.push(step.geometry.applyMatrix4(step.matrix.compose(step.position, step.quaternion, step.scale)));
  }
  site.add(new THREE.Mesh(mergeGeometries(steps), m.concrete));

  crowd(site, { x0, x1, rows, z, floor: 1.6, rise, run, full: 0.62, seat: 0x24405e, aisle: 18 }, rand);

  // Rear wall, columns, roof.
  const back = z - rows * run;
  const top = 1.6 + rows * rise;
  box(site, len, top + 3.4, 0.3, m.concrete, cx, (top + 3.4) / 2, back, 3);
  const roof = box(site, len + 2, 0.22, rows * run + 2.4, m.white, cx, top + 4.1, z - (rows * run) / 2 + 0.6);
  roof.rotation.x = -0.09;
  for (let x = x0 + 1; x <= x1; x += 10) {
    box(site, 0.3, top + 4, 0.45, m.post, x, (top + 4) / 2, back - 0.4);
    const beam = box(site, 0.22, 0.42, rows * run + 1.6, m.post, x, top + 3.78, z - (rows * run) / 2 + 0.4);
    beam.rotation.x = -0.09;
  }
  // Front parapet and handrail.
  box(site, len, 1.0, 0.18, m.concrete, cx, 1.5, z + 0.52, 3);
  box(site, len, 0.05, 0.05, m.post, cx, 2.15, z + 0.52);
}

/** Long two-storey pit building with garages below and a glazed gallery above. */
function buildPits(site: THREE.Object3D, z: number, m: Mats): void {
  const { x0, x1 } = PITS;
  const len = x1 - x0;
  const cx = (x0 + x1) / 2;
  const depth = 12;
  box(site, len, 4.1, depth, m.concrete, cx, 2.05, z + depth / 2, 3);
  box(site, len + 1.2, 0.35, depth + 3.2, m.white, cx, 4.25, z + depth / 2 - 1.0);
  box(site, len - 1, 2.6, depth - 1.6, m.glass, cx, 5.7, z + depth / 2 + 0.2);
  box(site, len + 2, 0.3, depth + 3.8, m.white, cx, 7.15, z + depth / 2 - 1.1);
  for (let x = x0 + 2.5; x < x1 - 2; x += 6) {
    box(site, 4.7, 3.1, 0.1, m.dark, x + 2.35, 1.6, z - 0.03); // open garage
    box(site, 0.28, 4.1, 0.5, m.white, x - 0.65, 2.05, z - 0.15);
  }
  for (let x = x0; x <= x1; x += 2.5) box(site, 0.09, 2.7, 0.12, m.post, x, 5.7, z + 0.98);
  box(site, len, 0.06, 0.06, m.post, cx, 5.4, z - 1.9);
  for (let x = x0; x <= x1; x += 4) box(site, 0.05, 1.0, 0.05, m.post, x, 4.9, z - 1.9);
  // Apron in front of the garages.
  box(site, len + 8, 0.03, 5.6, m.concrete, cx, 0.015, z - 2.8, 4);
}
