import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GRID, TRACK } from '../config';
import type { Track } from '../Track';
import type { Assets } from './assets';
import { instanced, Kit } from './build';
import { NOISE_GLSL, patchMaterial } from './shaderUtils';
import { box, buildSite, type Mats } from './startSite';
import type { Theme } from './themes';
import type { TrackUsage } from './trackSurface';

/** Physical wall line; the visible barrier stands right behind it. */
export const wallLine = (track: Track) => track.wallOffset - TRACK.wallThickness / 2;
/** Room for the tyre stacks between the wall line and the steel barrier. */
const TYRE_DEPTH = 0.72;

export function buildTrackside(scene: THREE.Object3D, track: Track, usage: TrackUsage, assets: Assets, theme: Theme, rand: () => number): void {
  const m: Mats = {
    steel: weatheredSteel(),
    post: new THREE.MeshStandardMaterial({ color: 0x6d7276, metalness: 0.7, roughness: 0.55 }),
    concrete: new THREE.MeshStandardMaterial({ map: assets.concreteColor, normalMap: assets.concreteNormal, roughness: 0.9 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x1b1d20, metalness: 0.3, roughness: 0.6 }),
    white: new THREE.MeshStandardMaterial({ color: 0xc9cbca, metalness: 0.1, roughness: 0.55 }),
    glass: new THREE.MeshStandardMaterial({ color: 0x0d1418, metalness: 0.9, roughness: 0.08 }),
  };
  buildBarriers(scene, track, usage, theme.barrier, m, rand);
  buildFence(scene, track, usage, m.post);

  const site = new THREE.Group();
  const s = track.samples[0];
  site.position.copy(s.position);
  site.rotation.y = Math.atan2(-s.tangent.z, s.tangent.x); // local +X = forward, +Z = right
  buildGantry(site, track, theme, assets, m);
  buildSite(site, theme.site, wallLine(track), assets, m, rand);
  if (theme.site === 'airfield') buildRunwayLights(scene, track);
  buildGrid(site, track);
  site.traverse((o) => {
    if (o instanceof THREE.Mesh && !(o.material as THREE.Material).transparent) o.castShadow = o.receiveShadow = true;
  });
  scene.add(site);
}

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

/** W-beam of a steel barrier: (depth, height), repeated for each rail. */
const BEAM = [[0.03, -0.155], [0, -0.13], [0, -0.085], [0.075, -0.04], [0.075, 0.04], [0, 0.085], [0, 0.13], [0.03, 0.155]] as const;
/** Concrete or plastic barrier blocks: wide foot, sloping face. */
const BLOCK = [[0.14, 0], [0.14, 0.1], [0.02, 0.36], [-0.03, 0.96], [-0.2, 0.96], [-0.26, 0.36], [-0.38, 0.1], [-0.38, 0]] as const;

/** Barrier along both sides of the road, with painted tyre stacks where cars run wide. */
function buildBarriers(scene: THREE.Object3D, track: Track, usage: TrackUsage, kind: Theme['barrier'], m: Mats, rand: () => number): void {
  const n = track.samples.length;
  const base = wallLine(track);
  const steel = kind === 'steel';
  const beam = steel ? BEAM : BLOCK;
  const posts: THREE.Matrix4[] = [];
  const tyres: { matrix: THREE.Matrix4; band: boolean }[] = [];
  const rails: THREE.BufferGeometry[] = [];
  const spacing = track.length / n;

  ([-1, 1] as const).forEach((side, k) => {
    const back = (i: number) => base + usage.runoff[k][i % n] * TYRE_DEPTH;
    for (const height of steel ? [0.26, 0.59, 0.92] : [0]) {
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
      if (steel && i % 2 === 0) posts.push(place(s, side * (back(i) + 0.17), 0.56, yaw));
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

  const rail = new THREE.Mesh(mergeGeometries(rails), steel ? m.steel : blockMaterial(kind));
  rail.material.side = THREE.DoubleSide;
  rail.castShadow = rail.receiveShadow = true;
  scene.add(rail);
  if (steel) scene.add(instanced(new THREE.BoxGeometry(0.12, 1.12, 0.07), m.post, posts));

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

/** Two-metre blocks: dusty concrete, or red and white plastic. */
function blockMaterial(kind: 'concrete' | 'blocks'): THREE.Material {
  const plastic = kind === 'blocks';
  const [a, b] = plastic ? [[0.62, 0.6, 0.57], [0.5, 0.035, 0.02]] : [[0.5, 0.42, 0.34], [0.46, 0.385, 0.31]];
  const mat = new THREE.MeshStandardMaterial({ roughness: plastic ? 0.5 : 0.95 });
  return patchMaterial(mat, 'blocks', {
    uniforms: { blockA: { value: new THREE.Color(...a) }, blockB: { value: new THREE.Color(...b) } },
    shared: 'varying vec2 vRail;',
    vertex: { begin_vertex: 'vRail = vec2(uv.y, position.y);' },
    fragmentPars: `uniform vec3 blockA, blockB;\n${NOISE_GLSL}`,
    fragment: {
      map_fragment: /* glsl */ `
        float block = vRail.x / 2.0;
        float stain = fbm(vec2(vRail.x * 1.3, vRail.y * 4.0));
        diffuseColor.rgb = mix(blockA, blockB, step(1.0, mod(block, 2.0))) * mix(0.68, 1.1, stain);
        diffuseColor.rgb *= mix(0.5, 1.0, smoothstep(0.0, 0.45, vRail.y + stain * 0.25));
        diffuseColor.rgb *= 1.0 - 0.75 * (1.0 - smoothstep(0.008, 0.022, 0.5 - abs(fract(block) - 0.5)));
      `,
    },
  });
}

function place(s: Track['samples'][number], lateral: number, y: number, yaw: number): THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationY(yaw).setPosition(s.position.x + s.right.x * lateral, y, s.position.z + s.right.z * lateral);
}

/** Debris fence behind the barrier along the start straight and on the outside of corners. */
function buildFence(scene: THREE.Object3D, track: Track, usage: TrackUsage, post: THREE.Material): void {
  const n = track.samples.length;
  const mesh = chainLink();
  const posts: THREE.Matrix4[] = [];
  ([-1, 1] as const).forEach((side, k) => {
    const lat = side * (wallLine(track) + 1.25);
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

/** Steel truss from wall to wall. */
function buildTruss(site: THREE.Group, span: number, frame: THREE.Material, m: Mats): void {
  const tubes: THREE.BufferGeometry[] = [];
  const tube = (a: THREE.Vector3, b: THREE.Vector3, r: number) => {
    const g = new THREE.CylinderGeometry(r, r, a.distanceTo(b), 8);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
    tubes.push(g.applyMatrix4(new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1))));
  };
  const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  const { low, high, w } = GANTRY;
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
  site.add(new THREE.Mesh(mergeGeometries(tubes), frame));
}

const GANTRY = { low: 6.1, high: 7.2, w: 0.45 };

/** Start gantry in the style of the place, with a banner and the five start lights. */
function buildGantry(site: THREE.Group, track: Track, theme: Theme, assets: Assets, m: Mats): void {
  const { low, high, w } = GANTRY;
  const span = wallLine(track) - 0.3;
  if (theme.site === 'timber') buildLogArch(site, span, assets);
  else if (theme.site === 'desert') buildInflatableArch(site, span);
  else {
    const frame = theme.site === 'airfield' ? new THREE.MeshStandardMaterial({ color: 0xb98a12, metalness: 0.2, roughness: 0.55 }) : m.post;
    buildTruss(site, span, frame, m);
  }

  // Banner facing oncoming cars, and the light panel below it.
  const banner = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.05), new THREE.MeshStandardMaterial({ map: bannerTexture(track.layout.name, theme.accent), roughness: 0.7 }));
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

function buildLogArch(site: THREE.Group, span: number, assets: Assets): void {
  const { low, high, w } = GANTRY;
  const wood = new THREE.MeshStandardMaterial({ map: assets.woodColor, normalMap: assets.woodNormal, roughness: 0.9, vertexColors: true });
  const color = [2.1, 1.7, 1.35] as const;
  const kit = new Kit();
  for (const z of [-span, span]) {
    for (const x of [-w, w]) kit.bar(wood, [x, 0, z], [x, high + 0.5, z], 0.24, color, 12);
    const inward = -Math.sign(z);
    kit.bar(wood, [0, low - 2.2, z], [0, low, z + inward * 2.4], 0.14, color, 10);
    for (const y of [1.2, 3.4]) kit.bar(wood, [-w, y, z], [w, y, z], 0.13, color, 10);
  }
  for (const x of [-w, w]) for (const y of [low, high + 0.1]) kit.bar(wood, [x, y, -span - 0.9], [x, y, span + 0.9], 0.2, color, 12);
  // Shingled roof over the beam.
  kit.prism(wood, [[-1.35, 0], [1.35, 0], [0, 0.95]], span * 2 + 2.4, 0, high + 0.3, -span - 1.2, [0.9, 0.85, 0.8], 2);
  kit.build(site);
}

/** Air-filled event arch, as used at rallies. */
function buildInflatableArch(site: THREE.Group, span: number): void {
  const { low, high } = GANTRY;
  const mid = (low + high) / 2;
  const cloth = new THREE.MeshStandardMaterial({ color: 0xc8500c, roughness: 0.55 });
  const path = new THREE.CurvePath<THREE.Vector3>();
  const p = (y: number, z: number) => new THREE.Vector3(0.2, y, z);
  const [foot, knee] = [span + 0.1, span - 1.9];
  path.add(new THREE.LineCurve3(p(0, -foot), p(mid - 2, -foot)));
  path.add(new THREE.LineCurve3(p(mid - 2, -foot), p(mid, -knee)));
  path.add(new THREE.LineCurve3(p(mid, -knee), p(mid, knee)));
  path.add(new THREE.LineCurve3(p(mid, knee), p(mid - 2, foot)));
  path.add(new THREE.LineCurve3(p(mid - 2, foot), p(0, foot)));
  const curve = new THREE.CatmullRomCurve3(path.getSpacedPoints(26));
  site.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 90, 0.72, 16), cloth));
}

/** Small lamps along both edges of the road. */
function buildRunwayLights(scene: THREE.Object3D, track: Track): void {
  const lamps: THREE.Matrix4[] = [];
  const every = 9; // samples
  for (let i = 0; i < track.samples.length; i += every) {
    for (const side of [-1, 1]) lamps.push(place(track.samples[i], side * (track.halfWidth + TRACK.curbWidth + 0.45), 0.1, 0));
  }
  const glow = new THREE.MeshStandardMaterial({ color: 0x201408, emissive: 0xffa040, emissiveIntensity: 7 });
  const mesh = instanced(new THREE.SphereGeometry(0.1, 10, 8), glow, lamps);
  mesh.castShadow = false;
  scene.add(mesh);
}

/** Fictional event branding. */
function bannerTexture(name: string, accent: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 166;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#14181d';
  ctx.fillRect(0, 0, 2048, 166);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 2048, 10);
  ctx.fillStyle = '#e9e9e6';
  ctx.font = 'italic 800 104px "Helvetica Neue", Arial, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText(name.toUpperCase(), 1024, 92);
  for (const [x0, dir] of [[40, 1], [2008, -1]] as const) {
    for (let i = 0; i < 14; i++) for (let j = 0; j < 5; j++) if ((i + j) % 2) ctx.fillRect(x0 + dir * i * 28 - (dir < 0 ? 28 : 0), 18 + j * 28, 28, 28);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 12;
  return tex;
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
