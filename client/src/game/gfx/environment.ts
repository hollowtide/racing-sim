import * as THREE from 'three';
import type { Assets } from './assets';
import { sunDirection, type SkyName, type Theme } from './themes';

/** Must match the encoding used when the sky photos were baked. */
const SKY_RANGE = 3;
/** The sun is a directional light, so it is clipped out of the ambient light. */
const AMBIENT_CLIP = 6;
const SHADOW_RADIUS = 38;

/** Photographic sky, matching sun + ambient light, haze. */
export class Environment {
  private readonly sun = new THREE.DirectionalLight();
  private readonly sunDirection = new THREE.Vector3(0, 1, 0);
  private readonly fog = new THREE.FogExp2(0xffffff);
  private readonly skyUniforms = {
    sky: { value: null as THREE.Texture | null },
    gain: { value: 1 },
    saturation: { value: 1 },
    /** How far the photo is turned to bring its sun to where the theme wants it (rad). */
    turn: { value: 0 },
    haze: { value: new THREE.Color() },
    hazeTop: { value: 0.09 },
    sun: { value: this.sunDirection },
    glare: { value: new THREE.Color() },
  };
  private readonly dome = new THREE.Mesh(new THREE.SphereGeometry(10, 48, 24), skyMaterial(this.skyUniforms));
  /** Ambient light prepared from the photos, made when first needed. */
  private readonly ambient = new Map<SkyName, THREE.Texture>();

  constructor(
    private readonly scene: THREE.Scene,
    private readonly renderer: THREE.WebGLRenderer,
    private readonly assets: Assets,
  ) {
    scene.fog = this.fog;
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

  setTheme(theme: Theme): void {
    const { sky } = theme;
    const u = this.skyUniforms;
    const turn = THREE.MathUtils.degToRad(sky.worldAzimuth - sky.sunAzimuth);
    this.sunDirection.copy(sunDirection(theme));
    u.sky.value = this.assets.skies[sky.photo].dome;
    u.gain.value = sky.gain;
    u.saturation.value = sky.saturation;
    u.turn.value = turn;
    u.haze.value.setRGB(...sky.haze);
    u.hazeTop.value = sky.hazeTop;
    u.glare.value.setRGB(...sky.sunColor).multiplyScalar(sky.glare);
    this.fog.color.copy(u.haze.value);
    this.fog.density = sky.fog;
    this.sun.color.setRGB(...sky.sunColor);
    this.sun.intensity = sky.sunIntensity;
    this.scene.environment = this.ambientFrom(sky.photo);
    this.scene.environmentIntensity = sky.ambient;
    this.scene.environmentRotation.y = -turn;
  }

  private ambientFrom(name: SkyName): THREE.Texture {
    const known = this.ambient.get(name);
    if (known) return known;
    const { light } = this.assets.skies[name];
    const data = light.image.data as Float32Array;
    for (let i = 0; i < data.length; i++) data[i] = Math.min(data[i], AMBIENT_CLIP);
    light.mapping = THREE.EquirectangularReflectionMapping;
    light.needsUpdate = true;
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const { texture } = pmrem.fromEquirectangular(light);
    pmrem.dispose();
    light.dispose();
    this.ambient.set(name, texture);
    return texture;
  }

  /** Keep the sky around the camera and the shadow map just ahead of the car. */
  update(camera: THREE.Camera, focus: THREE.Vector3): void {
    this.dome.position.copy(camera.position);
    const sun = this.sunDirection;
    // Snap to whole texels, otherwise shadow edges crawl while driving.
    const texel = (SHADOW_RADIUS * 2) / this.sun.shadow.mapSize.x;
    const t = this.sun.target.position;
    const ahead = VIEW.set(0, 0, -1).applyQuaternion(camera.quaternion).setY(0).normalize();
    t.copy(focus).addScaledVector(ahead, SHADOW_RADIUS * 0.55);
    RIGHT.crossVectors(UP, sun).normalize();
    TOP.crossVectors(sun, RIGHT);
    const r = Math.round(t.dot(RIGHT) / texel) * texel;
    const u = Math.round(t.dot(TOP) / texel) * texel;
    t.copy(sun).multiplyScalar(t.dot(sun)).addScaledVector(RIGHT, r).addScaledVector(TOP, u);
    this.sun.position.copy(t).addScaledVector(sun, 120);
  }
}

const VIEW = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const RIGHT = new THREE.Vector3();
const TOP = new THREE.Vector3();

function skyMaterial(uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = (projectionMatrix * modelViewMatrix * vec4(position, 1.0)).xyww; // at the far plane
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D sky;
      uniform float gain;
      uniform float saturation;
      uniform float turn;
      uniform vec3 haze;
      uniform float hazeTop;
      uniform vec3 sun;
      uniform vec3 glare;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        vec2 uv = vec2((atan(d.z, d.x) - turn) / (2.0 * PI) + 0.5, asin(clamp(d.y, 0.0, 1.0)) / (0.5 * PI));
        vec3 c = texture2D(sky, uv).rgb;
        c = c * c * ${SKY_RANGE.toFixed(1)} * gain;
        c = max(mix(vec3(dot(c, vec3(0.3, 0.6, 0.1))), c, saturation), 0.0);
        float s = dot(d, sun);
        c += glare * (smoothstep(0.99992, 0.99998, s) * 60.0 + pow(max(s, 0.0), 900.0) * 1.5);
        // Haze towards the horizon, so the ground's fog meets the sky without a line.
        c = mix(haze, c, smoothstep(0.0, hazeTop, d.y));
        gl_FragColor = vec4(c, 1.0);
      }`.replaceAll('PI', '3.14159265'),
  });
}
