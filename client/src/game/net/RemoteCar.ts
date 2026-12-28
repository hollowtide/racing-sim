import type { CarState } from '@racing-sim/shared';
import * as THREE from 'three';
import { CarModel, type Livery } from '../CarModel';
import { RemoteMotion } from './RemoteMotion';

/** Without news for this long (ms) the car disappears (paused, tab in the background, offline). */
const GONE_AFTER = 1500;
/** Distances to the player's car (m) between which the car fades: cars can drive through each other. */
const FADE: readonly [number, number] = [2.5, 6];
const LOWEST_OPACITY = 0.3;
/** Cars appear gradually (s). */
const FADE_IN = 0.6;
/** Name tags are shown up to this distance (m). */
const TAG_DISTANCE = 220;

const PROJECTED = new THREE.Vector3();

/** Another player's car: model, smoothed motion and name tag. */
export class RemoteCar {
  motion = new RemoteMotion();
  readonly object = new THREE.Group();
  private readonly model: CarModel;
  private readonly tag = document.createElement('div');
  private readonly state: CarState = {
    time: 0, x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, vx: 0, vy: 0, vz: 0, steer: 0, braking: false,
  };
  private readonly forward = new THREE.Vector3();
  private distance = 0;
  private shownFor = 0;
  private lastTime = 0;

  constructor(
    private readonly scene: THREE.Scene,
    tags: HTMLElement,
    livery: Livery,
  ) {
    this.model = new CarModel(livery, true);
    this.object.add(this.model.root);
    this.object.visible = false;
    scene.add(this.object);
    this.tag.className = 'tag';
    this.tag.hidden = true;
    tags.appendChild(this.tag);
  }

  setName(name: string): void {
    if (this.tag.textContent !== name) this.tag.textContent = name;
  }

  /** Forget where the car was (the track has changed). */
  restart(): void {
    this.motion = new RemoteMotion();
    this.hide();
  }

  hide(): void {
    this.object.visible = false;
    this.shownFor = 0;
    this.tag.hidden = true;
  }

  /** `now`: server time (ms). */
  update(now: number, camera: THREE.PerspectiveCamera, player: THREE.Vector3): void {
    const s = this.state;
    if (this.motion.age(now) > GONE_AFTER || !this.motion.sample(now, s)) {
      this.hide();
      return;
    }
    const o = this.object;
    o.position.set(s.x, s.y, s.z);
    o.quaternion.set(s.qx, s.qy, s.qz, s.qw);
    this.forward.set(1, 0, 0).applyQuaternion(o.quaternion);
    const speed = s.vx * this.forward.x + s.vy * this.forward.y + s.vz * this.forward.z;
    const dt = Math.min(Math.max(s.time - this.lastTime, 0), 200) / 1000;
    this.distance += speed * dt;
    this.shownFor += dt;
    this.lastTime = s.time;
    this.model.showPose(o.position, o.quaternion, s.steer, s.braking, speed, this.distance);

    const gap = o.position.distanceTo(player);
    const clear = THREE.MathUtils.lerp(LOWEST_OPACITY, 1, THREE.MathUtils.smoothstep(gap, FADE[0], FADE[1]));
    this.model.setOpacity(clear * Math.min(this.shownFor / FADE_IN, 1));
    o.visible = true;
    this.placeTag(camera, gap);
  }

  dispose(): void {
    this.scene.remove(this.object);
    this.model.dispose();
    this.tag.remove();
  }

  private placeTag(camera: THREE.PerspectiveCamera, gap: number): void {
    const p = PROJECTED.copy(this.object.position);
    p.y += 1.1;
    p.project(camera);
    const visible = p.z < 1 && Math.abs(p.x) < 1.1 && Math.abs(p.y) < 1.1 && gap < TAG_DISTANCE;
    this.tag.hidden = !visible;
    if (!visible) return;
    const x = ((p.x + 1) / 2) * window.innerWidth;
    const y = ((1 - p.y) / 2) * window.innerHeight;
    this.tag.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
    this.tag.style.opacity = String(1 - THREE.MathUtils.smoothstep(gap, TAG_DISTANCE * 0.6, TAG_DISTANCE));
  }
}
