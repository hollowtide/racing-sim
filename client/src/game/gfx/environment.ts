import * as THREE from 'three';
import type { Assets } from './assets';

/** Must match the encoding used when sky.webp was baked. */
const SKY_RANGE = 3;
/** Direction towards the sun and colours, all measured from the sky photo. */
export const SUN_DIRECTION = new THREE.Vector3(0.5543, 0.7418, 0.3775).normalize();
const SUN_IRRADIANCE = { color: new THREE.Color(1, 0.96, 0.87), intensity: 4.6 };
export const HORIZON = new THREE.Color(0.425, 0.458, 0.554);
const FOG_DENSITY = 0.0013;
/** The sun is a directional light, so it is clipped out of the ambient light. */
const AMBIENT_CLIP = 6;
const SHADOW_RADIUS = 38;

/** Photographic sky, matching sun + ambient light, haze. */
export class Environment {
  private readonly dome: THREE.Mesh;
  private readonly sun = new THREE.DirectionalLight(SUN_IRRADIANCE.color, SUN_IRRADIANCE.intensity);

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer, assets: Assets) {
    scene.fog = new THREE.FogExp2(0xffffff, FOG_DENSITY);
    scene.fog.color.copy(HORIZON);

    const light = assets.skyLight;
    const data = light.image.data as Float32Array;
    for (let i = 0; i < data.length; i++) data[i] = Math.min(data[i], AMBIENT_CLIP);
    light.mapping = THREE.EquirectangularReflectionMapping;
    light.needsUpdate = true;
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromEquirectangular(light).texture;
    pmrem.dispose();
    light.dispose();

    this.dome = new THREE.Mesh(new THREE.SphereGeometry(10, 48, 24), skyMaterial(assets.sky));
    this.dome.frustumCulled = false;
    this.dome.renderOrder = 5; // after the opaque world, so hidden sky costs nothing
    scene.add(this.dome);

    const sun = this.sun;
    sun.castShadow = true;
    sun.shadow.mapSize.set(3072, 3072);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.045;
    sun.shadow.radius = 2.5;
    const c = sun.shadow.camera;
    c.left = c.bottom = -SHADOW_RADIUS;
    c.right = c.top = SHADOW_RADIUS;
    c.near = 1;
    c.far = 220;
    scene.add(sun, sun.target);
  }

  /** Keep the sky around the camera and the shadow map just ahead of the car. */
  update(camera: THREE.Camera, focus: THREE.Vector3): void {
    this.dome.position.copy(camera.position);
    // Snap to whole texels, otherwise shadow edges crawl while driving.
    const texel = (SHADOW_RADIUS * 2) / this.sun.shadow.mapSize.x;
    const t = this.sun.target.position;
    const ahead = VIEW.set(0, 0, -1).applyQuaternion(camera.quaternion).setY(0).normalize();
    t.copy(focus).addScaledVector(ahead, SHADOW_RADIUS * 0.55);
    RIGHT.crossVectors(UP, SUN_DIRECTION).normalize();
    TOP.crossVectors(SUN_DIRECTION, RIGHT);
    const r = Math.round(t.dot(RIGHT) / texel) * texel;
    const u = Math.round(t.dot(TOP) / texel) * texel;
    t.copy(SUN_DIRECTION).multiplyScalar(t.dot(SUN_DIRECTION)).addScaledVector(RIGHT, r).addScaledVector(TOP, u);
    this.sun.position.copy(t).addScaledVector(SUN_DIRECTION, 120);
  }
}

const VIEW = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const RIGHT = new THREE.Vector3();
const TOP = new THREE.Vector3();

function skyMaterial(sky: THREE.Texture): THREE.ShaderMaterial {
  sky.generateMipmaps = false;
  sky.minFilter = THREE.LinearFilter;
  sky.wrapS = THREE.RepeatWrapping;
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { sky: { value: sky }, horizon: { value: HORIZON }, sun: { value: SUN_DIRECTION } },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = (projectionMatrix * modelViewMatrix * vec4(position, 1.0)).xyww; // at the far plane
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D sky;
      uniform vec3 horizon;
      uniform vec3 sun;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec2 uv = vec2(atan(d.z, d.x) / (2.0 * PI) + 0.5, asin(clamp(d.y, 0.0, 1.0)) / (0.5 * PI));
        vec3 c = texture2D(sky, uv).rgb;
        c = c * c * ${SKY_RANGE.toFixed(1)};
        float s = dot(d, sun);
        c += vec3(1.0, 0.95, 0.85) * (smoothstep(0.99992, 0.99998, s) * 60.0 + pow(max(s, 0.0), 900.0) * 1.5);
        // Haze towards the horizon, so the ground's fog meets the sky without a line.
        c = mix(horizon, c, smoothstep(0.0, 0.09, d.y));
        gl_FragColor = vec4(c, 1.0);
      }`.replaceAll('PI', '3.14159265'),
  });
}
