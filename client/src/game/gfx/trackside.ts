import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GRID, TRACK } from '../config';
import type { Track } from '../Track';
import type { Assets } from './assets';
import type { Clearing } from './scenery';
import { NOISE_GLSL, patchMaterial } from './shaderUtils';
import type { TrackUsage } from './trackSurface';

/** Physical wall line; the visible barrier stands right behind it. */
const WALL = (track: Track) => track.halfWidth + TRACK.curbWidth + TRACK.runoff - TRACK.wallThickness / 2;
/** Room for the tyre stacks between the wall line and the steel barrier. */
const TYRE_DEPTH = 0.72;

/** Areas next to the start straight (local: x along the track, z to the right). */
const GRANDSTAND = { x0: 14, x1: 86, z: -17.5 };
const PITS = { x0: -26, x1: 74, z: 19 };

export function trackClearings(track: Track): Clearing[] {
  const o = track.samples[0].position; // the start straight runs along +X
  return [
    { minX: o.x + GRANDSTAND.x0 - 8, maxX: o.x + GRANDSTAND.x1 + 8, minZ: o.z - 42, maxZ: o.z },
    { minX: o.x + PITS.x0 - 10, maxX: o.x + PITS.x1 + 10, minZ: o.z, maxZ: o.z + 42 },
  ];
}

export function buildTrackside(scene: THREE.Scene, track: Track, usage: TrackUsage, assets: Assets, rand: () => number): void {
  const m = {
    steel: weatheredSteel(),
    post: new THREE.MeshStandardMaterial({ color: 0x6d7276, metalness: 0.7, roughness: 0.55 }),
    concrete: new THREE.MeshStandardMaterial({ map: assets.concreteColor, normalMap: assets.concreteNormal, roughness: 0.9 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x1b1d20, metalness: 0.3, roughness: 0.6 }),
    white: new THREE.MeshStandardMaterial({ color: 0xc9cbca, metalness: 0.1, roughness: 0.55 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x0d1418, metalness: 0.9, roughness: 0.08 }),
  };
  buildBarriers(scene, track, usage, m, rand);
  buildFence(scene, track, usage, m.post);

  const site = new THREE.Group();
  const s = track.samples[0];
  site.position.copy(s.position);
  site.rotation.y = Math.atan2(-s.tangent.z, s.tangent.x); // local +X = forward, +Z = right
  buildGantry(site, track, m);
  buildGrandstand(site, m, rand);
  buildPits(site, m);
  buildGrid(site, track);
  site.traverse((o) => {
    if (o instanceof THREE.Mesh && !(o.material as THREE.Material).transparent) o.castShadow = o.receiveShadow = true;
  });
  scene.add(site);
}

type Mats = Record<'steel' | 'post' | 'concrete' | 'dark' | 'white' | 'glass', THREE.Material>;

function weatheredSteel(): THREE.Material {
  const mat = new THREE.MeshStandardMaterial({ color: 0x9ea3a6, metalness: 0.75, roughness: 0.5 });
  return patchMaterial(mat, 'steel', {
    shared: 'varying vec2 vRail;',
    vertex: { begin_vertex: 'vRail = vec2(uv.y, position.y);' },
    fragmentPars: NOISE_GLSL,
    fragment: {
      map_fragment: /* glsl */ `
        float stain = fbm(vec2(vRail.x * 0.9, vRail.y * 5.0));
        float drip = fbm(vec2(vRail.x * 7.0, vRail.y * 0.8));
        diffuseColor.rgb *= mix(0.62, 1.08, stain);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.085, 0.045), smoothstep(0.66, 0.85, drip) * 0.55);
        // Tyre marks and dirt low down, a panel joint every 4 m.
        diffuseColor.rgb *= mix(0.55, 1.0, smoothstep(0.1, 0.5, vRail.y + stain * 0.2));
        diffuseColor.rgb *= 1.0 - 0.5 * (1.0 - smoothstep(0.01, 0.03, abs(fract(vRail.x / 4.0) - 0.5)));
      `,
      roughnessmap_fragment: 'roughnessFactor = mix(0.38, 0.75, stain);',
    },
  });
}

/** Three-rail steel barrier on posts, with painted tyre stacks where cars run wide. */
function buildBarriers(scene: THREE.Scene, track: Track, usage: TrackUsage, m: Mats, rand: () => number): void {
  const n = track.samples.length;
  const base = WALL(track);
  // W-beam profile (depth, height), repeated for each rail.
  const beam = [[0.03, -0.155], [0, -0.13], [0, -0.085], [0.075, -0.04], [0.075, 0.04], [0, 0.085], [0, 0.13], [0.03, 0.155]] as const;
  const posts: THREE.Matrix4[] = [];
  const tyres: { matrix: THREE.Matrix4; band: boolean }[] = [];
  const rails: THREE.BufferGeometry[] = [];
  const spacing = track.length / n;

  ([-1, 1] as const).forEach((side, k) => {
    const back = (i: number) => base + usage.runoff[k][i % n] * TYRE_DEPTH;
    for (const height of [0.26, 0.59, 0.92]) {
      const pos: number[] = [];
      const uv: number[] = [];
      const index: number[] = [];
      for (let i = 0; i <= n; i++) {
        const s = track.samples[i % n];
        beam.forEach(([d, y], j) => {
          const lat = side * (back(i) + 0.075 - d);
          pos.push(s.position.x + s.right.x * lat, height + y, s.position.z + s.right.z * lat);
          uv.push(j / beam.length, i * spacing);
          if (i === n || j === beam.length - 1) return;
          const p = i * beam.length + j;
          const q = p + beam.length;
          if (side < 0) index.push(p, q, p + 1, p + 1, q, q + 1);
          else index.push(p, p + 1, q, p + 1, q + 1, q);
        });
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(index);
      geo.computeVertexNormals();
      rails.push(geo);
    }
    for (let i = 0; i < n; i++) {
      const s = track.samples[i];
      const yaw = Math.atan2(-s.tangent.z, s.tangent.x);
      if (i % 2 === 0) posts.push(place(s, side * (back(i) + 0.17), 0.56, yaw));
      if (usage.runoff[k][i] < 0.93) continue;
      for (const along of [0.33, 0.99, 1.65]) {
        for (let level = 0; level < 4; level++) {
          const p = place(s, side * (base + 0.33 + (rand() - 0.5) * 0.05), 0.12 + level * 0.235, rand() * 6.28);
          p.elements[12] += s.tangent.x * along;
          p.elements[14] += s.tangent.z * along;
          tyres.push({ matrix: p, band: level === 2 });
        }
      }
    }
  });

  const rail = new THREE.Mesh(mergeGeometries(rails), m.steel);
  (rail.material as THREE.MeshStandardMaterial).side = THREE.DoubleSide;
  rail.castShadow = rail.receiveShadow = true;
  scene.add(rail);
  scene.add(instanced(new THREE.BoxGeometry(0.12, 1.12, 0.07), m.post, posts));

  const tyreGeo = new THREE.LatheGeometry(
    [[0.17, -0.09], [0.29, -0.115], [0.325, -0.06], [0.325, 0.06], [0.29, 0.115], [0.17, 0.09]].map(([x, y]) => new THREE.Vector2(x, y)),
    14,
  );
  const stack = instanced(tyreGeo, new THREE.MeshStandardMaterial({ roughness: 0.92, side: THREE.DoubleSide }), tyres.map((t) => t.matrix));
  const c = new THREE.Color();
  tyres.forEach((t, i) => {
    const v = 0.016 + rand() * 0.02;
    stack.setColorAt(i, t.band ? c.setRGB(0.42 + v * 3, 0.41 + v * 3, 0.38 + v * 3) : c.setRGB(v, v, v * 1.05));
  });
  scene.add(stack);
}

function place(s: Track['samples'][number], lateral: number, y: number, yaw: number): THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationY(yaw).setPosition(s.position.x + s.right.x * lateral, y, s.position.z + s.right.z * lateral);
}

function instanced(geo: THREE.BufferGeometry, mat: THREE.Material, matrices: THREE.Matrix4[]): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geo, mat, matrices.length);
  matrices.forEach((mx, i) => mesh.setMatrixAt(i, mx));
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

/** Debris fence behind the barrier along the start straight and on the outside of corners. */
function buildFence(scene: THREE.Scene, track: Track, usage: TrackUsage, post: THREE.Material): void {
  const n = track.samples.length;
  const mesh = chainLink();
  const posts: THREE.Matrix4[] = [];
  ([-1, 1] as const).forEach((side, k) => {
    const lat = side * (WALL(track) + 1.25);
    const near = (i: number) => Math.min(i, n - i) < 55;
    const has = (i: number) => near(i % n) || usage.runoff[k][i % n] > 0.02;
    const pos: number[] = [];
    const uv: number[] = [];
    const index: number[] = [];
    for (let i = 0; i <= n; i++) {
      const s = track.samples[i % n];
      const x = s.position.x + s.right.x * lat;
      const z = s.position.z + s.right.z * lat;
      // Upright mesh with the top leaning towards the track.
      const lean = -side * 0.45;
      pos.push(x, 0.1, z, x, 3, z, x + s.right.x * lean, 3.6, z + s.right.z * lean);
      uv.push(i * 4, 0, i * 4, 6, i * 4, 7.4);
      if (i < n && has(i) && has(i + 1)) {
        const p = i * 3;
        index.push(p, p + 3, p + 1, p + 1, p + 3, p + 4, p + 1, p + 4, p + 2, p + 2, p + 4, p + 5);
        if (i % 2 === 0) posts.push(place(s, lat + side * 0.06, 1.55, 0));
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(index);
    geo.computeVertexNormals();
    const fence = new THREE.Mesh(geo, mesh);
    fence.renderOrder = 4;
    scene.add(fence);
  });
  scene.add(instanced(new THREE.CylinderGeometry(0.035, 0.035, 3.1, 8), post, posts));
}

function chainLink(): THREE.Material {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 5;
  const cell = size / 4;
  for (let i = -4; i <= 8; i++) {
    ctx.beginPath();
    ctx.moveTo(i * cell, 0);
    ctx.lineTo(i * cell + size, size);
    ctx.moveTo(i * cell, size);
    ctx.lineTo(i * cell + size, 0);
    ctx.stroke();
  }
  const alpha = new THREE.CanvasTexture(canvas);
  alpha.wrapS = alpha.wrapT = THREE.RepeatWrapping;
  alpha.anisotropy = 12;
  const img = ctx.getImageData(0, 0, size, size);
  // alphaMap reads the green channel, so transparent has to become black.
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i] = img.data[i + 1] = img.data[i + 2] = img.data[i + 3];
    img.data[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return new THREE.MeshStandardMaterial({ color: 0x8b9094, metalness: 0.6, roughness: 0.5, alphaMap: alpha, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide });
}

function box(parent: THREE.Object3D, w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number, tile = 0): THREE.Mesh {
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

/** Steel truss over the start line with a banner and the five start lights. */
function buildGantry(site: THREE.Group, track: Track, m: Mats): void {
  const span = track.halfWidth + 5.6;
  const tubes: THREE.BufferGeometry[] = [];
  const tube = (a: THREE.Vector3, b: THREE.Vector3, r: number) => {
    const g = new THREE.CylinderGeometry(r, r, a.distanceTo(b), 8);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    tubes.push(g.applyMatrix4(new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1))));
  };
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const [low, high, w] = [6.1, 7.2, 0.45];
  for (const x of [-w, w]) {
    for (const y of [low, high]) tube(v(x, y, -span), v(x, y, span), 0.055);
    for (const z of [-span, span]) for (const dz of [-w, w]) tube(v(x, 0, z + dz), v(x, high, z + dz), 0.06);
  }
  const bays = 16;
  for (let i = 0; i < bays; i++) {
    const z0 = -span + (i / bays) * span * 2;
    const z1 = -span + ((i + 1) / bays) * span * 2;
    for (const x of [-w, w]) tube(v(x, i % 2 ? low : high, z0), v(x, i % 2 ? high : low, z1), 0.028);
    tube(v(-w, low, z0), v(w, low, z1), 0.024);
  }
  for (const z of [-span, span]) {
    for (let i = 0; i < 7; i++) {
      const [y0, y1] = [i, i + 1];
      for (const x of [-w, w]) tube(v(x, y0, z + (i % 2 ? w : -w)), v(x, y1, z + (i % 2 ? -w : w)), 0.024);
    }
    box(site, 1.6, 0.35, 1.6, m.concrete, 0, 0.17, z, 2);
  }
  site.add(new THREE.Mesh(mergeGeometries(tubes), m.post));

  // Banner facing oncoming cars, and the light panel below it.
  const banner = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.05), new THREE.MeshStandardMaterial({ map: bannerTexture(), roughness: 0.7 }));
  banner.position.set(-w - 0.08, (low + high) / 2, 0);
  banner.rotation.y = -Math.PI / 2;
  site.add(banner);
  box(site, 0.18, 0.62, 2.9, m.dark, -w - 0.1, low - 0.42, 0);
  const lamp = new THREE.MeshStandardMaterial({ color: 0x200202, emissive: 0xff1505, emissiveIntensity: 0.05, roughness: 0.25 });
  for (let i = 0; i < 5; i++) {
    for (const dy of [-0.14, 0.14]) {
      const l = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.05, 20).rotateZ(Math.PI / 2), lamp);
      l.position.set(-w - 0.2, low - 0.42 + dy, (i - 2) * 0.55);
      site.add(l);
    }
  }
}

/** Fictional event branding. */
function bannerTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 166;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#14181d';
  ctx.fillRect(0, 0, 2048, 166);
  ctx.fillStyle = '#d6481a';
  ctx.fillRect(0, 0, 2048, 10);
  ctx.fillStyle = '#e9e9e6';
  ctx.font = 'italic 800 104px "Helvetica Neue", Arial, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText('START / FINISH', 1024, 92);
  for (const [x0, dir] of [[40, 1], [2008, -1]] as const) {
    for (let i = 0; i < 14; i++) for (let j = 0; j < 5; j++) if ((i + j) % 2) ctx.fillRect(x0 + dir * i * 28 - (dir < 0 ? 28 : 0), 18 + j * 28, 28, 28);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 12;
  return tex;
}

/** Concrete terrace with rows of seats, spectators and a cantilever roof. */
function buildGrandstand(site: THREE.Group, m: Mats, rand: () => number): void {
  const { x0, x1, z } = GRANDSTAND;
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

  const seats: THREE.Matrix4[] = [];
  const bodies: THREE.Matrix4[] = [];
  const heads: THREE.Matrix4[] = [];
  for (let r = 0; r < rows; r++) {
    const y = 1.6 + r * rise;
    const sz = z - r * run - 0.12;
    for (let x = x0 + 0.5; x < x1 - 0.4; x += 0.55) {
      if (Math.abs(((x - x0) % 18) - 9) < 0.7) continue; // stairways
      seats.push(new THREE.Matrix4().setPosition(x, y + 0.24, sz));
      if (rand() > 0.62) continue;
      const lean = new THREE.Matrix4().makeRotationY((rand() - 0.5) * 0.9);
      const s = 0.9 + rand() * 0.2;
      bodies.push(lean.clone().scale(new THREE.Vector3(s, s, s)).setPosition(x, y + 0.62, sz + 0.04));
      heads.push(new THREE.Matrix4().makeScale(s, s, s).setPosition(x + (rand() - 0.5) * 0.06, y + 1.0 * s + 0.06, sz + 0.08));
    }
  }
  const seatGeo = mergeGeometries([new THREE.BoxGeometry(0.44, 0.05, 0.4), new THREE.BoxGeometry(0.44, 0.38, 0.04).translate(0, 0.2, -0.19)]);
  site.add(instanced(seatGeo, new THREE.MeshStandardMaterial({ color: 0x24405e, roughness: 0.6 }), seats));
  const people = instanced(new THREE.CapsuleGeometry(0.17, 0.3, 3, 8), new THREE.MeshStandardMaterial({ roughness: 0.95 }), bodies);
  const faces = instanced(new THREE.SphereGeometry(0.11, 8, 6), new THREE.MeshStandardMaterial({ roughness: 0.9 }), heads);
  const c = new THREE.Color();
  const clothes = [0x2b2f36, 0x4a5560, 0x8a8f94, 0xb9b5aa, 0x6e2a22, 0x27405e, 0xa04a24, 0x3d4a35, 0x15171a, 0xc4c4c0];
  bodies.forEach((_, i) => people.setColorAt(i, c.setHex(clothes[Math.floor(rand() * clothes.length)]).multiplyScalar(0.7 + rand() * 0.4)));
  heads.forEach((_, i) => faces.setColorAt(i, c.setHex([0xb98a6a, 0x8a5a3c, 0xd0a184, 0x2a2320, 0x5a3a28][Math.floor(rand() * 5)])));
  site.add(people, faces);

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
function buildPits(site: THREE.Group, m: Mats): void {
  const { x0, x1, z } = PITS;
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

/** Chequered line and grid slots, painted on the tarmac. */
function buildGrid(site: THREE.Group, track: Track): void {
  const hw = track.halfWidth;
  const paint = (map: THREE.Texture | null, w: number, d: number, x: number, z: number) => {
    const mat = new THREE.MeshStandardMaterial({ map, color: 0xb8b8b4, roughness: 0.7, transparent: true, opacity: 0.88, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2), mat);
    mesh.position.set(x, 0.024, z);
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    site.add(mesh);
  };
  paint(checkerTexture(2, 14), 1.4, hw * 2 - 0.9, 0, 0);
  for (let i = 0; i < 8; i++) {
    const x = -GRID.first - i * GRID.spacing;
    const z = i % 2 ? GRID.offset : -GRID.offset;
    paint(null, 0.14, 2.5, x, z);
    paint(null, 0.9, 0.14, x - 0.45, z - 1.2);
    paint(null, 0.9, 0.14, x - 0.45, z + 1.2);
  }
}

function checkerTexture(cols: number, rows: number): THREE.CanvasTexture {
  const cell = 32;
  const canvas = document.createElement('canvas');
  canvas.width = cols * cell;
  canvas.height = rows * cell;
  const ctx = canvas.getContext('2d')!;
  for (let x = 0; x < cols; x++) {
    for (let y = 0; y < rows; y++) {
      ctx.fillStyle = (x + y) % 2 ? '#1a1a1a' : '#e8e8e4';
      ctx.fillRect(x * cell, y * cell, cell, cell);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 12;
  return tex;
}
