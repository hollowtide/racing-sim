import type * as THREE from 'three';

/** Value noise + fbm, enough to break up tiling and add wear. */
export const NOISE_GLSL = /* glsl */ `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1, 0)), f.x), mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) {
  return vnoise(p) * 0.5 + vnoise(p * 2.03 + 17.1) * 0.3 + vnoise(p * 4.1 + 5.7) * 0.2;
}
`;

interface Patch {
  /** Declarations added to both stages (varyings) and to one stage only. */
  shared?: string;
  vertexPars?: string;
  fragmentPars?: string;
  /** Shader chunk name -> code inserted right after it. */
  vertex?: Record<string, string>;
  fragment?: Record<string, string>;
  uniforms?: Record<string, THREE.IUniform>;
}

/** Extend a built-in material by inserting GLSL after named shader chunks. */
export function patchMaterial<T extends THREE.Material>(material: T, key: string, patch: Patch): T {
  const previous = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    Object.assign(shader.uniforms, patch.uniforms);
    const insert = (source: string, chunk: string, code: string) => {
      const include = `#include <${chunk}>`;
      if (!source.includes(include)) throw new Error(`Shader chunk not found: ${chunk}`);
      return source.replace(include, `${include}\n${code}`);
    };
    shader.vertexShader = insert(shader.vertexShader, 'common', `${patch.shared ?? ''}\n${patch.vertexPars ?? ''}`);
    shader.fragmentShader = insert(shader.fragmentShader, 'common', `${patch.shared ?? ''}\n${patch.fragmentPars ?? ''}`);
    for (const [chunk, code] of Object.entries(patch.vertex ?? {})) shader.vertexShader = insert(shader.vertexShader, chunk, code);
    for (const [chunk, code] of Object.entries(patch.fragment ?? {})) shader.fragmentShader = insert(shader.fragmentShader, chunk, code);
  };
  material.customProgramCacheKey = () => `${previousKey}|${key}`;
  return material;
}

/**
 * The alpha channel of the HDR frame marks what the motion blur may smear (1) and what moves
 * with the camera and must stay sharp (0): the player's car.
 */
export function keepSharp<T extends THREE.Material>(material: T): T {
  return patchMaterial(material, 'sharp', { fragment: { dithering_fragment: 'gl_FragColor.a = 0.0;' } });
}

/**
 * Fade by leaving out pixels in a fixed pattern. Unlike real transparency it needs no sorting
 * and never shows the parts inside the model.
 */
export function fadeable<T extends THREE.Material>(material: T, opacity: THREE.IUniform<number>): T {
  return patchMaterial(material, 'fade', {
    uniforms: { fadeOpacity: opacity },
    fragmentPars: 'uniform float fadeOpacity;',
    fragment: {
      clipping_planes_fragment: /* glsl */ `
        if (fadeOpacity < 0.999 && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) > fadeOpacity) discard;
      `,
    },
  });
}
