import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CarModel, restWheelY } from './CarModel';
import { CAR } from './config';
import type { GhostPose } from './GhostLap';

const COLOR = 0x59c8ff;
/** Opacity when overlapping the player's car and when well clear of it. */
const OPACITY: readonly [number, number] = [0.1, 0.45];
/** Distances to the player (m) between which the opacity fades. */
const FADE: readonly [number, number] = [2, 9];

/**
 * Translucent, single-colour copy of the race car without any physics.
 * The model is merged into one body mesh + four wheels, and drawn in two passes: depth first,
 * then colour. That way only the outer surface shows, not every part inside the car.
 */
export class GhostCar {
  readonly object = new THREE.Group();
  private readonly pivots: THREE.Object3D[] = [];
  private readonly spinners: THREE.Object3D[] = [];
  private readonly color = new THREE.MeshStandardMaterial({
    color: COLOR,
    emissive: COLOR,
    emissiveIntensity: 0.35,
    roughness: 0.5,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  private readonly depth = new THREE.MeshBasicMaterial({ colorWrite: false, transparent: true, side: THREE.DoubleSide });
  private readonly last = new THREE.Vector3();
  private rotation = 0;

  constructor(scene: THREE.Scene) {
    const model = new CarModel();
    // Detach the wheels first, so the rest can be baked into a single body mesh.
    for (const pivot of model.wheelPivots) model.root.remove(pivot);
    this.addPasses(this.object, bake(model.root));

    model.wheelSpinners.forEach((source, i) => {
      const pivot = new THREE.Object3D();
      const spinner = new THREE.Object3D();
      const front = i < 2;
      const left = i % 2 === 0;
      pivot.position.set(front ? CAR.wheelBase : -CAR.wheelBase, restWheelY(), left ? -CAR.wheelTrack : CAR.wheelTrack);
      source.removeFromParent();
      this.addPasses(spinner, bake(source));
      pivot.add(spinner);
      this.object.add(pivot);
      this.pivots.push(pivot);
      this.spinners.push(spinner);
    });

    this.object.visible = false;
    scene.add(this.object);
  }

  hide(): void {
    this.object.visible = false;
  }

  /** Show the ghost at `pose`, faded when it is close to the player. */
  show(pose: GhostPose, player: THREE.Vector3): void {
    const o = this.object;
    o.position.set(pose.x, pose.y, pose.z);
    o.quaternion.set(pose.qx, pose.qy, pose.qz, pose.qw);

    // Roll the wheels by the distance covered since the last frame (ignoring lap restarts).
    const moved = o.visible ? o.position.distanceTo(this.last) : 0;
    if (moved < 20) this.rotation = (this.rotation + moved / CAR.wheelRadius) % (Math.PI * 2);
    this.last.copy(o.position);
    this.spinners.forEach((s) => (s.rotation.z = -this.rotation));
    this.pivots[0].rotation.y = this.pivots[1].rotation.y = pose.steer;

    const near = THREE.MathUtils.smoothstep(o.position.distanceTo(player), FADE[0], FADE[1]);
    this.color.opacity = THREE.MathUtils.lerp(OPACITY[0], OPACITY[1], near);
    this.color.emissiveIntensity = pose.braking ? 0.7 : 0.35;
    o.visible = true;
  }

  private addPasses(parent: THREE.Object3D, geometry: THREE.BufferGeometry): void {
    const depth = new THREE.Mesh(geometry, this.depth);
    const color = new THREE.Mesh(geometry, this.color);
    depth.renderOrder = 1;
    color.renderOrder = 2;
    parent.add(depth, color);
  }
}

/** Merge all meshes below `root` into one geometry (positions + normals) in root space. */
function bake(root: THREE.Object3D): THREE.BufferGeometry {
  root.updateMatrixWorld(true);
  const toRoot = root.matrixWorld.clone().invert();
  const parts: THREE.BufferGeometry[] = [];
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    // Decals, blur discs and the contact shadow make no sense in a single colour.
    if ((o.material as THREE.Material).transparent) return;
    const source = o.geometry as THREE.BufferGeometry;
    const geo = source.index ? source.toNonIndexed() : source.clone();
    for (const name of Object.keys(geo.attributes)) if (name !== 'position' && name !== 'normal') geo.deleteAttribute(name);
    geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(toRoot, o.matrixWorld));
    parts.push(geo);
  });
  return mergeGeometries(parts);
}
