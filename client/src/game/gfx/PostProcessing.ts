import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';

const EXPOSURE = 0.95;
/** Virtual shutter time (s): how much camera travel each frame is blurred over. */
const SHUTTER = 0.013;

/** HDR frame -> camera motion blur -> bloom -> tone mapping and film look. */
export class PostProcessing {
  private readonly composer: EffectComposer;
  private readonly blur: MotionBlurPass;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    const target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: 4,
      depthTexture: new THREE.DepthTexture(1, 1, THREE.UnsignedIntType),
    });
    this.composer = new EffectComposer(renderer, target);
    // The scene is always drawn into renderTarget2; the other buffer only holds full-screen
    // passes, where multisampling and depth would be pure waste.
    this.composer.renderTarget1.samples = 0;
    this.composer.renderTarget1.depthTexture = null;
    this.composer.renderTarget1.depthBuffer = false;
    this.composer.addPass(new RenderPass(scene, camera));
    this.blur = new MotionBlurPass(camera);
    this.composer.addPass(this.blur);
    this.composer.addPass(new SoftBloomPass(new THREE.Vector2(256, 256), 0.16, 0.7, 1.4));
    this.composer.addPass(new ShaderPass(filmMaterial()));
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    this.composer.setPixelRatio(pixelRatio);
    this.composer.setSize(width, height);
  }

  /** Forget the previous camera pose (after a teleport), so the jump isn't blurred. */
  cut(): void {
    this.blur.cut();
  }

  render(dt: number): void {
    this.composer.render(dt);
  }
}

/** Bloom is blurry by nature, so half the resolution looks the same at a fraction of the cost. */
class SoftBloomPass extends UnrealBloomPass {
  setSize(width: number, height: number): void {
    super.setSize(Math.round(width / 2), Math.round(height / 2));
  }
}

/**
 * Per-pixel camera motion blur: rebuild each pixel's world position from depth, see where it
 * was on screen in the previous frame, and average along that path. The player's car is marked
 * with alpha 0 (see keepSharp) and stays sharp, like a car filmed by a chase vehicle.
 */
class MotionBlurPass extends Pass {
  private readonly previous = new THREE.Matrix4();
  private readonly current = new THREE.Matrix4();
  private fresh = true;
  private readonly quad: FullScreenQuad;
  private readonly material = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tColor: { value: null },
      tDepth: { value: null },
      inverseCurrent: { value: new THREE.Matrix4() },
      previous: { value: new THREE.Matrix4() },
      amount: { value: 0 },
    },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */ `
      uniform sampler2D tColor;
      uniform sampler2D tDepth;
      uniform mat4 inverseCurrent;
      uniform mat4 previous;
      uniform float amount;
      varying vec2 vUv;
      void main() {
        vec4 centre = texture2D(tColor, vUv);
        float mask = smoothstep(0.2, 0.9, centre.a);
        vec4 ndc = vec4(vec3(vUv, texture2D(tDepth, vUv).r) * 2.0 - 1.0, 1.0);
        vec4 world = inverseCurrent * ndc;
        vec4 old = previous * (world / world.w);
        vec2 v = (vUv - (old.xy / old.w * 0.5 + 0.5)) * amount * mask;
        float len = length(v);
        v *= min(1.0, 0.045 / max(len, 1e-5));
        if (len < 0.0006) { gl_FragColor = vec4(centre.rgb, 1.0); return; }
        // Interleaved gradient noise hides the individual samples.
        float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
        vec3 sum = centre.rgb;
        float weight = 1.0;
        for (int i = 0; i < 8; i++) {
          vec2 p = vUv + v * ((float(i) + 0.5 + jitter) / 8.0 - 0.5);
          vec4 s = texture2D(tColor, clamp(p, 0.0, 1.0));
          float w = smoothstep(0.2, 0.9, s.a); // don't drag the car into the background
          sum += min(s.rgb, vec3(20.0)) * w;
          weight += w;
        }
        gl_FragColor = vec4(sum / weight, 1.0);
      }`,
  });

  constructor(private readonly camera: THREE.PerspectiveCamera) {
    super();
    this.quad = new FullScreenQuad(this.material);
  }

  cut(): void {
    this.fresh = true;
  }

  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget, dt: number): void {
    const u = this.material.uniforms;
    this.current.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    if (this.fresh) this.previous.copy(this.current);
    this.fresh = false;
    u.tColor.value = readBuffer.texture;
    u.tDepth.value = readBuffer.depthTexture;
    u.inverseCurrent.value.copy(this.current).invert();
    u.previous.value.copy(this.previous);
    u.amount.value = Math.min(SHUTTER / Math.max(dt, 0.004), 1);
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
    this.previous.copy(this.current);
  }

  dispose(): void {
    this.material.dispose();
    this.quad.dispose();
  }
}

/** Tone mapping, sRGB, then a light film treatment: contrast, vignette, grain. */
function filmMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    uniforms: { tDiffuse: { value: null }, exposure: { value: EXPOSURE } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform float exposure;
      varying vec2 vUv;
      // ACES filmic fit (Stephen Hill), as used by three.js.
      vec3 fit(vec3 v) {
        vec3 a = v * (v + 0.0245786) - 0.000090537;
        vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
        return a / b;
      }
      vec3 aces(vec3 c) {
        const mat3 inM = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
        const mat3 outM = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
        return clamp(outM * fit(inM * (c / 0.6)), 0.0, 1.0);
      }
      void main() {
        vec3 c = aces(texture2D(tDiffuse, vUv).rgb * exposure);
        c = mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0031308)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
        float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c = mix(vec3(luma), c, 0.94);
        vec2 q = vUv - 0.5;
        c *= 1.0 - 0.45 * pow(dot(q, q) * 2.0, 1.5);
        c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.012;
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
}
