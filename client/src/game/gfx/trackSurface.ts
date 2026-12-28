import * as THREE from 'three';
import { TRACK } from '../config';
import type { Track } from '../Track';
import type { Assets } from './assets';
import { NOISE_GLSL, patchMaterial } from './shaderUtils';
import type { Theme } from './themes';

/** Texture tile sizes (m). */
const ROAD_TILE = 4;
const GRASS_TILE = 3.4;
const GRAVEL_TILE = 2.6;

/** Per-sample description of how the track is used; drives surface wear and trackside objects. */
export interface TrackUsage {
  /** Lateral offset of the racing line (m, positive = right). */
  line: Float32Array;
  /** 0..1, how hard cars brake here (skid marks). */
  braking: Float32Array;
  /** 0..1, run-off need on the left / right side (outside of tight corners). */
  runoff: [Float32Array, Float32Array];
}

export function analyseTrack(track: Track): TrackUsage {
  const s = track.samples;
  const n = s.length;
  const limit = track.halfWidth - 1.3;

  // Racing line: relax an elastic band inside the road until it is as straight as possible.
  const line = new Float32Array(n);
  const px = (i: number) => s[i].position.x + s[i].right.x * line[i];
  const pz = (i: number) => s[i].position.z + s[i].right.z * line[i];
  for (let pass = 0; pass < 700; pass++) {
    for (let i = 0; i < n; i++) {
      const a = (i - 4 + n) % n;
      const b = (i + 4) % n;
      const dx = (px(a) + px(b)) / 2 - s[i].position.x;
      const dz = (pz(a) + pz(b)) / 2 - s[i].position.z;
      const wanted = dx * s[i].right.x + dz * s[i].right.z;
      line[i] = THREE.MathUtils.clamp(line[i] + (wanted - line[i]) * 0.6, -limit, limit);
    }
  }

  // Speed profile (corner limit + braking distance) tells where cars slow down.
  const speed = s.map((p) => Math.min(66, Math.sqrt(17 / Math.max(Math.abs(p.curvature), 1e-4))));
  const free = speed.slice();
  for (let pass = 0; pass < 2; pass++) {
    for (let i = n - 1; i >= 0; i--) free[i] = Math.min(free[i], Math.sqrt(free[(i + 1) % n] ** 2 + 2 * 17 * TRACK.sampleSpacing));
  }
  const braking = smooth(new Float32Array(n).map((_, i) => (free[i] - free[(i + 3) % n] > 1.2 ? 1 : 0)), 5);

  // Outside of tight corners, extended towards the exit where cars run wide.
  const runoff = [-1, 1].map((side) => {
    const raw = new Float32Array(n);
    s.forEach((p, i) => {
      if (Math.abs(p.curvature) < 1 / 62 || Math.sign(p.curvature) !== side) return; // left corner (+) -> right side
      for (let k = -6; k <= 14; k++) raw[(i + k + n) % n] = 1;
    });
    return smooth(raw, 5);
  }) as [Float32Array, Float32Array];

  return { line, braking, runoff };
}

function smooth(v: Float32Array, r: number): Float32Array {
  const n = v.length;
  return v.map((_, i) => {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += v[(i + k + n) % n];
    return sum / (2 * r + 1);
  });
}

/** Cross-section point of a ribbon: lateral offset (m) and height (m). */
type Profile = ReadonlyArray<readonly [number, number]>;

interface RibbonOptions {
  tile: number;
  include?: (i: number) => boolean;
  /** Extra per-sample values passed to the shader as aTrack.zw. */
  extra?: (i: number) => readonly [number, number];
}

/**
 * Smooth strip along the centre line. Attribute aTrack = (lateral m, distance m, extra, extra);
 * UVs are in metres / tile, stretched slightly so the texture closes at the start line.
 */
export function ribbon(track: Track, profile: Profile, o: RibbonOptions): THREE.BufferGeometry {
  const { samples } = track;
  const n = samples.length;
  const spacing = track.length / n;
  const vScale = Math.round(track.length / o.tile) / n;
  const m = profile.length;
  const pos: number[] = [];
  const uv: number[] = [];
  const extra: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= n; i++) {
    const s = samples[i % n];
    const [a, b] = o.extra?.(i % n) ?? [0, 0];
    for (const [lat, y] of profile) {
      pos.push(s.position.x + s.right.x * lat, y, s.position.z + s.right.z * lat);
      uv.push(lat / o.tile, i * vScale);
      extra.push(lat, i * spacing, a, b);
    }
    if (i === n || (o.include && !o.include(i))) continue;
    for (let k = 0; k < m - 1; k++) {
      const p = i * m + k;
      index.push(p, p + 1, p + m, p + 1, p + m + 1, p + m);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aTrack', new THREE.Float32BufferAttribute(extra, 4));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

// Track dimensions go in as uniforms, not as constants: that way all tracks share the same
// compiled shaders and changing the track doesn't freeze the game.
const TRACK_VARYING = {
  shared: 'varying vec4 vTrack;',
  vertexPars: 'attribute vec4 aTrack;',
  vertex: { begin_vertex: 'vTrack = aTrack;' },
  fragmentPars: NOISE_GLSL,
};

export function buildSurfaces(scene: THREE.Object3D, track: Track, usage: TrackUsage, assets: Assets, theme: Theme, size: { center: THREE.Vector2; half: number }): void {
  const hw = track.halfWidth;
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, order = 0) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.renderOrder = order;
    scene.add(mesh);
    return mesh;
  };

  const ground = add(new THREE.PlaneGeometry(size.half * 2, size.half * 2).rotateX(-Math.PI / 2), groundMaterial(assets, theme.ground));
  ground.position.set(size.center.x, 0, size.center.y);

  // Gravel traps on the outside of tight corners, dirt verge along the whole road.
  const curbEnd = hw + TRACK.curbWidth;
  const wall = track.wallOffset;
  ([-1, 1] as const).forEach((side, k) => {
    const strip = (a: number, b: number): Profile => (side < 0 ? [[-b, 0.012], [-a, 0.012]] : [[a, 0.012], [b, 0.012]]);
    const need = usage.runoff[k];
    add(
      ribbon(track, strip(curbEnd + 0.4, wall + 0.6), { tile: GRAVEL_TILE, include: (i) => need[i] > 0.01 || need[(i + 1) % need.length] > 0.01, extra: (i) => [need[i], 0] }),
      gravelMaterial(assets, curbEnd + 0.4, wall + 0.6, theme.ground.trap),
      1,
    );
    add(ribbon(track, strip(hw - 0.05, hw + 1.6), { tile: GRAVEL_TILE }), vergeMaterial(assets, hw, theme.ground.verge), 1);
  });

  add(
    ribbon(track, [[-hw, 0.02], [-hw / 2, 0.02], [0, 0.02], [hw / 2, 0.02], [hw, 0.02]], {
      tile: ROAD_TILE,
      extra: (i) => [usage.line[i], usage.braking[i]],
    }),
    roadMaterial(assets, hw, theme.road),
  );

  buildCurbs(track, assets, theme.road.curbs, add);
}

function buildCurbs(track: Track, assets: Assets, colors: Theme['road']['curbs'], add: (g: THREE.BufferGeometry, m: THREE.Material) => THREE.Mesh): void {
  const n = track.samples.length;
  const hw = track.halfWidth;
  const w = TRACK.curbWidth;
  const side = new Int8Array(n);
  const extend = 6;
  track.samples.forEach((s, i) => {
    if (Math.abs(s.curvature) < 1 / TRACK.curbMaxRadius) return;
    const sgn = s.curvature > 0 ? -1 : 1; // left-hand corner -> curb on the left
    for (let k = -extend; k <= extend; k++) side[(i + k + n) % n] = sgn;
  });
  const material = curbMaterial(assets, hw, colors);
  // Low bevelled profile, highest at the outer edge.
  const right: Profile = [[hw, 0.02], [hw + 0.12, 0.045], [hw + w * 0.75, 0.075], [hw + w, 0.07], [hw + w + 0.05, 0]];
  const left: Profile = right.map(([x, y]) => [-x, y] as const).reverse();
  add(ribbon(track, left, { tile: ROAD_TILE, include: (i) => side[i] === -1 }), material);
  add(ribbon(track, right, { tile: ROAD_TILE, include: (i) => side[i] === 1 }), material);
}

function roadMaterial(a: Assets, halfWidth: number, look: Theme['road']): THREE.Material {
  const mat = new THREE.MeshStandardMaterial({
    map: a.asphaltColor,
    normalMap: a.asphaltNormal,
    roughnessMap: a.asphaltRough,
    normalScale: new THREE.Vector2(0.9, 0.9),
    color: new THREE.Color(4.3, 4.75, 4.85).multiply(rgb(look.tint)), // the scan is very dark; lift it to sun-bleached asphalt
  });
  return patchMaterial(mat, 'road', {
    ...TRACK_VARYING,
    uniforms: { halfWidth: { value: halfWidth }, wet: { value: look.wet }, slabs: { value: look.slabs }, dustColor: { value: rgb(look.dust) } },
    fragmentPars: `uniform float halfWidth, wet, slabs;\nuniform vec3 dustColor;\n${NOISE_GLSL}`,
    fragment: {
      map_fragment: /* glsl */ `
        float lat = vTrack.x;
        float dist = vTrack.y;
        // A second, larger scale hides the texture repeating.
        diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(map, vMapUv * 0.19 + 0.37).rgb * diffuse, 0.45);
        float blotch = fbm(vec2(dist * 0.06, lat * 0.16));
        float streak = fbm(vec2(dist * 0.03, lat * 2.4));
        diffuseColor.rgb *= mix(0.78, 1.2, blotch) * mix(0.92, 1.06, streak);
        // Paving lanes: each strip was laid separately, with a dark seam between them.
        float lane = floor((lat + halfWidth) / 4.0);
        diffuseColor.rgb *= 0.95 + 0.1 * hash21(vec2(lane, floor(dist / 160.0)));
        float seam = abs(fract((lat + halfWidth) / 4.0 + 0.5) - 0.5) * 4.0;
        diffuseColor.rgb *= 1.0 - 0.35 * (1.0 - smoothstep(0.015, 0.05, seam + 0.03 * vnoise(vec2(dist * 3.0, 1.0))));
        // Old concrete runways: joints across the road, filled with tar.
        float joint = abs(fract(dist / 7.5) - 0.5) * 7.5;
        diffuseColor.rgb *= 1.0 - slabs * 0.5 * (1.0 - smoothstep(0.03, 0.09, 3.75 - joint + 0.04 * vnoise(vec2(lat * 3.0, 4.0))));
        diffuseColor.rgb *= 1.0 + slabs * 0.16 * (hash21(vec2(lane + 9.0, floor(dist / 7.5 + 0.5))) - 0.5);
        // Rubber laid down along the racing line.
        float off = lat - vTrack.z;
        float rubber = exp(-off * off / 4.5) * (0.45 + 0.75 * streak);
        // Skid marks: pairs of dark tracks in braking zones, each one a few metres long.
        float skid = 0.0;
        for (int i = 0; i < 4; i++) {
          float id = float(i);
          float cell = floor(dist / 26.0 + id * 0.37);
          float r = hash21(vec2(cell, id));
          float along = fract(dist / 26.0 + id * 0.37);
          float centre = vTrack.z + (r - 0.5) * 3.4 + (along - 0.5) * (r - 0.4) * 1.2;
          float pair = min(abs(lat - centre - 0.82), abs(lat - centre + 0.82));
          skid += (1.0 - smoothstep(0.1, 0.17, pair)) * smoothstep(0.0, 0.25, along) * (1.0 - smoothstep(0.6, 0.95, along)) * step(0.35, r);
        }
        skid = min(skid, 1.2) * vTrack.w * (0.6 + 0.5 * vnoise(vec2(dist * 6.0, lat * 20.0)));
        float dark = clamp(rubber * 0.45 + skid * 0.5, 0.0, 0.8);
        diffuseColor.rgb *= 1.0 - dark;
        // Dust and sand collecting at the edges.
        float edge = halfWidth - abs(lat);
        float dust = (1.0 - smoothstep(0.0, 1.5, edge)) * fbm(vec2(dist * 0.35, lat * 1.3)) * 0.75;
        diffuseColor.rgb = mix(diffuseColor.rgb, dustColor, dust * 0.7);
        // Painted edge lines, worn where cars run over them.
        float aa = max(fwidth(lat), 0.004);
        float paint = smoothstep(0.22 - aa, 0.22 + aa, edge) * (1.0 - smoothstep(0.37 - aa, 0.37 + aa, edge));
        float wear = smoothstep(0.18, 0.5, fbm(vec2(dist * 1.7, lat * 9.0)) + 0.12);
        paint *= mix(0.55, 1.0, wear);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.62, 0.60) * (0.85 + 0.2 * blotch), paint);
      `,
      roughnessmap_fragment: /* glsl */ `
        roughnessFactor = clamp(mix(0.93, 0.62, dark) - 0.25 * paint + 0.05 * dust, 0.3, 1.0);
        // Damp tarmac shines, most of all where water stands.
        float puddle = smoothstep(0.45, 0.8, fbm(vec2(dist * 0.13, lat * 0.6)));
        roughnessFactor = mix(roughnessFactor, mix(0.5, 0.3, puddle), wet * (1.0 - 0.5 * dark));
      `,
    },
  });
}

function curbMaterial(a: Assets, halfWidth: number, [light, dark]: Theme['road']['curbs']): THREE.Material {
  const mat = new THREE.MeshStandardMaterial({ map: a.concreteColor, normalMap: a.concreteNormal, roughness: 0.75 });
  return patchMaterial(mat, 'curb', {
    ...TRACK_VARYING,
    uniforms: { halfWidth: { value: halfWidth }, light: { value: rgb(light) }, dark: { value: rgb(dark) } },
    fragmentPars: `uniform float halfWidth;\nuniform vec3 light, dark;\n${NOISE_GLSL}`,
    fragment: {
      map_fragment: /* glsl */ `
        float tone = dot(diffuseColor.rgb, vec3(0.333)) / 0.2;
        float block = vTrack.y / 1.5;
        float aa = max(fwidth(block), 0.01);
        float t = abs(fract(block * 0.5) - 0.5) * 2.0;
        float isDark = smoothstep(0.5 - aa * 0.5, 0.5 + aa * 0.5, t);
        vec3 paint = mix(light, dark, isDark);
        float grime = fbm(vTrack.xy * vec2(3.0, 0.8));
        float chips = smoothstep(0.62, 0.72, fbm(vTrack.xy * vec2(11.0, 7.0)));
        vec3 worn = paint * mix(0.62, 1.05, grime) * mix(0.8, 1.1, tone);
        diffuseColor.rgb = mix(worn, vec3(0.16, 0.155, 0.15), chips * 0.7);
        // Black rubber on the edge next to the road.
        float edge = abs(vTrack.x);
        diffuseColor.rgb *= mix(0.55, 1.0, smoothstep(0.0, 0.45, edge - halfWidth + 0.15 * grime));
      `,
    },
  });
}

/** World-space ground: two texture scales, colour patches, no visible repetition. */
function groundMaterial(a: Assets, look: Theme['ground']): THREE.Material {
  const [map, normalMap] = {
    grass: [a.grassColor, a.grassNormal],
    moss: [a.mossColor, a.mossNormal],
    sand: [a.sandColor, a.sandNormal],
  }[look.photo];
  const mat = new THREE.MeshStandardMaterial({ map, normalMap, roughness: 1, normalScale: new THREE.Vector2(0.8, 0.8) });
  return patchMaterial(mat, 'ground', {
    uniforms: {
      colorA: { value: rgb(look.colors[0]) },
      colorB: { value: rgb(look.colors[1]) },
      balance: { value: look.balance },
      naturalTint: { value: rgb(look.naturalTint) },
      natural: { value: look.natural },
    },
    shared: 'varying vec2 vGround;',
    vertex: {
      uv_vertex: /* glsl */ `
        vGround = (modelMatrix * vec4(position, 1.0)).xz;
        vMapUv = vGround / ${GRASS_TILE.toFixed(1)};
        vNormalMapUv = vMapUv;
      `,
    },
    fragmentPars: `${NOISE_GLSL}\n${GROUND_COLOR_GLSL}`,
    fragment: {
      map_fragment: 'diffuseColor.rgb = groundColor(map, vGround);',
    },
  });
}

const GROUND_COLOR_GLSL = /* glsl */ `
uniform vec3 colorA, colorB, naturalTint;
uniform float balance, natural;
vec3 groundColor(sampler2D tex, vec2 p) {
  mat2 turn = mat2(0.8, 0.6, -0.6, 0.8);
  vec3 near = texture2D(tex, p / ${GRASS_TILE.toFixed(1)}).rgb;
  vec3 far = texture2D(tex, turn * p / 13.0).rgb;
  float patches = fbm(p * 0.045);
  float fine = fbm(p * 0.4);
  vec3 c = mix(near, far, 0.4);
  // Regrade the photo into the theme's two colours, keeping some of its own.
  float l = dot(c, vec3(0.3, 0.6, 0.1));
  vec3 graded = l * mix(colorA, colorB, smoothstep(0.42, 0.78, patches * 0.7 + fine * 0.3 + balance));
  return mix(graded, c * naturalTint, natural) * mix(0.8, 1.2, fine);
}
`;

const rgb = (c: readonly [number, number, number]) => new THREE.Color(...c);

function gravelMaterial(a: Assets, from: number, to: number, tint: Theme['ground']['trap']): THREE.Material {
  const mat = new THREE.MeshStandardMaterial({
    map: a.gravelColor,
    normalMap: a.gravelNormal,
    color: rgb(tint),
    roughness: 1,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  return patchMaterial(mat, 'gravel', {
    ...TRACK_VARYING,
    uniforms: { strip: { value: new THREE.Vector2(from, to) } },
    fragmentPars: `uniform vec2 strip;\n${NOISE_GLSL}`,
    fragment: {
      map_fragment: /* glsl */ `
        diffuseColor.rgb *= mix(0.75, 1.12, fbm(vTrack.xy * vec2(0.5, 0.2)));
        // Raked furrows along the track.
        diffuseColor.rgb *= 0.93 + 0.07 * sin(vTrack.x * 14.0 + vnoise(vTrack.xy * 0.6) * 2.0);
        float ragged = (fbm(vTrack.xy * vec2(1.6, 0.9)) - 0.5) * 1.2;
        float inside = min(abs(vTrack.x) - strip.x, strip.y - abs(vTrack.x) + 1.0) + ragged;
        diffuseColor.a = smoothstep(0.0, 0.35, inside) * smoothstep(0.25, 0.6, vTrack.z + ragged * 0.25);
      `,
    },
  });
}

/** Dusty, half-bare strip where asphalt meets grass. */
function vergeMaterial(a: Assets, halfWidth: number, tint: Theme['ground']['verge']): THREE.Material {
  const mat = new THREE.MeshStandardMaterial({
    map: a.gravelColor,
    normalMap: a.gravelNormal,
    color: rgb(tint),
    roughness: 1,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  return patchMaterial(mat, 'verge', {
    ...TRACK_VARYING,
    uniforms: { halfWidth: { value: halfWidth } },
    fragmentPars: `uniform float halfWidth;\n${NOISE_GLSL}`,
    fragment: {
      map_fragment: /* glsl */ `
        float out_ = abs(vTrack.x) - halfWidth;
        float n = fbm(vTrack.xy * vec2(2.2, 0.8)) * 0.7 + fbm(vTrack.xy * vec2(9.0, 7.0)) * 0.3;
        diffuseColor.a = 0.9 * (1.0 - smoothstep(-0.25, 0.3, out_ / 1.6 - n * 0.95 + 0.1));
      `,
    },
  });
}
