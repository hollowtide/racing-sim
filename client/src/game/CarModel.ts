import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CAR } from './config';
import { fadeable, keepSharp, NOISE_GLSL, patchMaterial } from './gfx/shaderUtils';

const UP = new THREE.Vector3(0, 1, 0);
const FORWARD = new THREE.Vector3();
const UNDO = new THREE.Quaternion();
const YAW = new THREE.Quaternion();
const MOUNT = new THREE.Vector3();

/**
 * Visual-only open-wheel race car (single-seater), built in code from lofted cross-sections
 * and airfoil surfaces. No external models.
 * Local axes: +X forward, +Y up, +Z right. Origin = chassis centre of the physics body.
 */
export class CarModel {
  readonly root = new THREE.Group();
  /** Steering pivots (rotate around Y); index order FL, FR, RL, RR. */
  readonly wheelPivots: THREE.Object3D[] = [];
  /** Spinning part of each wheel (rotate around Z). */
  readonly wheelSpinners: THREE.Object3D[] = [];

  private readonly rainLight: THREE.MeshStandardMaterial;
  private readonly rimBlur: THREE.MeshStandardMaterial;
  private readonly spokes: THREE.Object3D[] = [];
  private readonly contactShadow: THREE.Mesh;
  private readonly opacity = { value: 1 };

  /** `canFade`: allow `setOpacity()` (costs a little on every pixel). */
  constructor(livery: Livery = DEFAULT_LIVERY, canFade = false) {
    const m = materials(livery);
    this.rainLight = m.tail;
    this.rimBlur = m.rimBlur;

    this.buildBody(m);
    this.buildCockpit(m);
    this.buildFloor(m);
    this.buildFrontWing(m);
    this.buildRearWing(m);
    this.buildSuspension(m);
    this.buildNumbers(livery);
    this.buildWheels(m);

    // Hundreds of small parts become a few meshes, one per material.
    for (const s of this.spokes) mergeByMaterial(s);
    for (const s of this.wheelSpinners) mergeByMaterial(s, this.spokes);
    mergeByMaterial(this.root, this.wheelPivots);

    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh && !(o.material as THREE.Material).transparent) o.castShadow = o.receiveShadow = true;
    });
    if (canFade) for (const mat of this.materials()) fadeable(mat, this.opacity);
    this.contactShadow = this.buildContactShadow();
  }

  /** 1 = solid, 0 = invisible. Only for models created with `canFade`. */
  setOpacity(value: number): void {
    this.opacity.value = value;
    this.contactShadow.visible = value > 0.99;
  }

  /** Free GPU memory; the model can't be used afterwards. */
  dispose(): void {
    this.root.removeFromParent();
    this.root.traverse((o) => o instanceof THREE.Mesh && (o.geometry as THREE.BufferGeometry).dispose());
    for (const mat of this.materials()) {
      (mat as THREE.MeshStandardMaterial).map?.dispose();
      mat.dispose();
    }
  }

  private materials(): Set<THREE.Material> {
    const found = new Set<THREE.Material>();
    this.root.traverse((o) => o instanceof THREE.Mesh && found.add(o.material as THREE.Material));
    return found;
  }

  /**
   * Set everything that follows from the car's world pose, for cars without physics of their own
   * (replay, other players). `distance`: metres driven, turns the wheels.
   */
  showPose(position: THREE.Vector3, rotation: THREE.Quaternion, steer: number, braking: boolean, speed: number, distance: number): void {
    const up = MOUNT.set(0, 1, 0).applyQuaternion(rotation).y;
    this.wheelPivots.forEach((pivot, i) => {
      const front = i < 2;
      // Suspension travel isn't known, but the ground is flat: put each wheel on it.
      MOUNT.set(front ? CAR.wheelBase : -CAR.wheelBase, CAR.wheelMountY, i % 2 ? CAR.wheelTrack : -CAR.wheelTrack);
      pivot.position.copy(MOUNT);
      const height = MOUNT.applyQuaternion(rotation).y + position.y;
      const longest = CAR.suspensionRestLength;
      pivot.position.y -= THREE.MathUtils.clamp((height - CAR.wheelRadius) / Math.max(up, 0.1), longest - CAR.maxSuspensionTravel, longest);
      pivot.rotation.y = front ? steer : 0;
      this.wheelSpinners[i].rotation.z = -((distance / CAR.wheelRadius) % (Math.PI * 2));
    });
    this.setBraking(braking);
    this.setWheelSpeed(speed / CAR.wheelRadius);
    this.groundShadow(position, rotation);
  }

  setBraking(on: boolean): void {
    this.rainLight.emissiveIntensity = on ? 9 : 0.5;
  }

  /** Wheel speed (rad/s): spinning spokes melt into a blurred disc, like on film. */
  setWheelSpeed(rate: number): void {
    const blur = THREE.MathUtils.smoothstep(Math.abs(rate), 12, 45);
    this.rimBlur.opacity = blur;
    for (const s of this.spokes) s.visible = blur < 0.98;
  }

  /**
   * Keep the contact shadow flat on the ground (y = 0) while the body squats, dives and rolls
   * above it. Pass the car's world pose.
   */
  groundShadow(position: THREE.Vector3, rotation: THREE.Quaternion): void {
    const mesh = this.contactShadow;
    const heading = FORWARD.set(1, 0, 0).applyQuaternion(rotation);
    const yaw = Math.atan2(-heading.z, heading.x);
    UNDO.copy(rotation).invert();
    mesh.quaternion.copy(UNDO).multiply(YAW.setFromAxisAngle(UP, yaw));
    mesh.position.set(0, 0.03 - position.y, 0).applyQuaternion(UNDO);
  }

  private add(geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, rz = 0): THREE.Mesh {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.rotation.z = rz;
    this.root.add(mesh);
    return mesh;
  }

  private buildBody(m: Materials): void {
    // Nose and monocoque.
    this.add(
      loft([
        { x: 2.66, w: 0.1, y0: -0.38, y1: -0.33 },
        { x: 2.6, w: 0.125, y0: -0.4, y1: -0.3 },
        { x: 2.3, w: 0.14, y0: -0.41, y1: -0.24 },
        { x: 1.8, w: 0.18, y0: -0.42, y1: -0.14 },
        { x: 1.3, w: 0.23, y0: -0.44, y1: -0.05 },
        { x: 0.8, w: 0.285, y0: -0.45, y1: 0.01 },
        { x: 0.3, w: 0.31, y0: -0.46, y1: 0.045 },
        { x: -0.3, w: 0.32, y0: -0.46, y1: 0.07 },
        { x: -0.9, w: 0.28, y0: -0.46, y1: 0.0 },
        { x: -1.4, w: 0.19, y0: -0.45, y1: -0.12 },
        { x: -1.8, w: 0.12, y0: -0.43, y1: -0.2 },
        { x: -2.05, w: 0.075, y0: -0.4, y1: -0.25 },
      ]),
      m.paint,
    );

    // Airbox and engine cover, tapering into a thin spine.
    const intake: Section = { x: -0.4, w: 0.115, y0: 0.17, y1: 0.42 };
    this.add(
      loft(
        [
          intake,
          { x: -0.46, w: 0.14, y0: 0.06, y1: 0.44 },
          { x: -0.7, w: 0.17, y0: -0.05, y1: 0.42 },
          { x: -1.05, w: 0.155, y0: -0.1, y1: 0.31 },
          { x: -1.45, w: 0.1, y0: -0.2, y1: 0.13 },
          { x: -1.8, w: 0.055, y0: -0.28, y1: -0.04 },
          { x: -1.98, w: 0.035, y0: -0.3, y1: -0.14 },
        ],
        40,
        2.3,
      ),
      m.paint,
    );
    this.add(cap({ ...intake, w: 0.095, y0: 0.195, y1: 0.4 }, 2.3), m.void, 0.004);
    // Shark fin.
    const fin = new THREE.Shape();
    fin.moveTo(-0.75, 0.4);
    fin.quadraticCurveTo(-1.3, 0.38, -1.72, 0.3);
    fin.lineTo(-1.76, -0.08);
    fin.lineTo(-1.1, 0.2);
    fin.closePath();
    this.add(new THREE.ExtrudeGeometry(fin, { depth: 0.012, bevelEnabled: false }).translate(0, 0, -0.006), m.paint);

    // Side pods: undercut at the front, sweeping down and in at the back ("coke bottle").
    for (const side of [-1, 1]) {
      const mouth: Section = { x: 0.72, z: side * 0.485, w: 0.185, y0: -0.29, y1: -0.09 };
      this.add(
        loft(
          [
            mouth,
            { x: 0.62, z: side * 0.485, w: 0.21, y0: -0.34, y1: -0.065 },
            { x: 0.3, z: side * 0.49, w: 0.225, y0: -0.42, y1: -0.06 },
            { x: -0.2, z: side * 0.47, w: 0.215, y0: -0.455, y1: -0.09 },
            { x: -0.7, z: side * 0.4, w: 0.175, y0: -0.46, y1: -0.17 },
            { x: -1.15, z: side * 0.3, w: 0.11, y0: -0.46, y1: -0.28 },
            { x: -1.5, z: side * 0.2, w: 0.05, y0: -0.45, y1: -0.36 },
          ],
          40,
          3.2,
        ),
        m.paint,
      );
      this.add(cap({ ...mouth, w: 0.165, y0: -0.27, y1: -0.107 }, 3.2), m.void, 0.004);
      // Cooling louvres on top of the pod.
      for (let i = 0; i < 5; i++) {
        const l = this.add(new THREE.BoxGeometry(0.018, 0.012, 0.17), m.void, -0.18 - i * 0.075, -0.082 - i * 0.012, side * (0.46 - i * 0.008), 0.16);
        l.rotation.y = side * 0.25;
      }
    }

    // Exhaust above the gearbox.
    this.add(new THREE.CylinderGeometry(0.062, 0.055, 0.3, 24, 1, true).rotateZ(Math.PI / 2), m.exhaust, -1.98, -0.13, 0, 0.08);
    this.add(new THREE.CircleGeometry(0.054, 20).rotateY(-Math.PI / 2), m.void, -2.06, -0.137, 0);
    // Crash structure with the rain light (doubles as brake light).
    this.add(loft([{ x: -1.95, w: 0.07, y0: -0.38, y1: -0.27 }, { x: -2.2, w: 0.05, y0: -0.36, y1: -0.28 }], 20, 4), m.carbon);
    this.add(new THREE.BoxGeometry(0.02, 0.07, 0.085), m.tail, -2.215, -0.32, 0);
  }

  private buildCockpit(m: Materials): void {
    // Cockpit opening with a padded surround.
    const rim = new THREE.CatmullRomCurve3(
      Array.from({ length: 20 }, (_, i) => {
        const a = (i / 20) * Math.PI * 2;
        const x = 0.13 + 0.4 * Math.cos(a);
        return new THREE.Vector3(x, 0.052 + (0.13 - x) * 0.045, 0.215 * Math.sin(a) * (1 - 0.18 * Math.cos(a)));
      }),
      true,
    );
    this.add(new THREE.TubeGeometry(rim, 60, 0.028, 10, true), m.pad);
    const opening = new THREE.Shape(rim.getPoints(48).map((p) => new THREE.Vector2(p.x, p.z)));
    this.add(new THREE.ShapeGeometry(opening).rotateX(-Math.PI / 2).scale(1, 1, -1), m.void, 0, 0.062);

    // Driver: shoulders, helmet, visor.
    this.add(new THREE.SphereGeometry(0.17, 24, 12).scale(0.75, 0.4, 1.1), m.suit, -0.03, 0.055, 0);
    this.add(new THREE.SphereGeometry(0.128, 32, 24).scale(1.12, 1.05, 0.95), m.helmet, 0.0, 0.175, 0);
    this.add(new THREE.SphereGeometry(0.13, 32, 12, Math.PI - 1.15, 2.3, 1.2, 0.5).scale(1.13, 1.05, 0.96), m.glass, 0.0, 0.175, 0);
    // Headrest behind the helmet.
    this.add(loft([{ x: -0.13, w: 0.15, y0: 0.05, y1: 0.24 }, { x: -0.4, w: 0.13, y0: 0.05, y1: 0.3 }], 24, 3), m.pad);
    this.add(new THREE.BoxGeometry(0.02, 0.1, 0.24), m.carbon, 0.36, 0.09, 0, 0.35); // steering wheel

    // Halo.
    const p = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    const ring = new THREE.CatmullRomCurve3([
      p(-0.42, 0.16, -0.23), p(-0.15, 0.29, -0.27), p(0.15, 0.315, -0.25), p(0.4, 0.305, -0.15),
      p(0.5, 0.3, 0),
      p(0.4, 0.305, 0.15), p(0.15, 0.315, 0.25), p(-0.15, 0.29, 0.27), p(-0.42, 0.16, 0.23),
    ]);
    this.add(new THREE.TubeGeometry(ring, 72, 0.026, 14), m.carbon);
    this.add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([p(0.5, 0.3, 0), p(0.6, 0.2, 0), p(0.72, 0.02, 0)]), 16, 0.02, 12), m.carbon);

    // Mirrors, camera pod on the airbox, antenna on the nose.
    for (const side of [-1, 1]) {
      this.root.add(rod(p(0.56, 0.0, side * 0.27), p(0.6, 0.11, side * 0.47), 0.008, m.carbon));
      this.add(loft([{ x: 0.64, z: side * 0.5, w: 0.075, y0: 0.1, y1: 0.15 }, { x: 0.58, z: side * 0.5, w: 0.085, y0: 0.09, y1: 0.16 }], 20, 3.5), m.paint);
      this.add(new THREE.PlaneGeometry(0.15, 0.05).rotateY(-Math.PI / 2), m.mirror, 0.574, 0.125, side * 0.5);
    }
    this.add(loft([{ x: -0.42, w: 0.05, y0: 0.46, y1: 0.49 }, { x: -0.58, w: 0.06, y0: 0.455, y1: 0.5 }], 16, 4), m.carbon);
    this.root.add(rod(p(1.05, -0.02, 0), p(1.03, 0.11, 0), 0.004, m.carbon));
  }

  private buildFloor(m: Materials): void {
    const floor = new THREE.Shape();
    floor.moveTo(0.95, -0.3);
    floor.bezierCurveTo(0.8, -0.62, 0.72, -0.74, 0.45, -0.75);
    floor.lineTo(-0.95, -0.72);
    floor.bezierCurveTo(-1.2, -0.7, -1.25, -0.52, -1.5, -0.5);
    floor.lineTo(-1.5, 0.5);
    floor.bezierCurveTo(-1.25, 0.52, -1.2, 0.7, -0.95, 0.72);
    floor.lineTo(0.45, 0.75);
    floor.bezierCurveTo(0.72, 0.74, 0.8, 0.62, 0.95, 0.3);
    floor.closePath();
    this.add(plate(floor, 0.022), m.carbon, 0, -0.475, 0);
    for (const side of [-1, 1]) {
      // Upturned floor edge and the vertical fences at the floor entry.
      this.add(new THREE.BoxGeometry(1.25, 0.05, 0.012), m.carbon, -0.25, -0.45, side * 0.735);
      for (let i = 0; i < 3; i++) {
        const f = this.add(new THREE.BoxGeometry(0.34, 0.13, 0.008), m.carbon, 0.82 - i * 0.05, -0.41, side * (0.36 + i * 0.11));
        f.rotation.y = side * (0.22 + i * 0.1);
      }
      this.add(new THREE.BoxGeometry(0.62, 0.17, 0.012), m.carbon, -1.8, -0.39, side * 0.5);
    }
    // Diffuser: rises towards the back in a curve, with strakes.
    const ramp = new THREE.Shape();
    ramp.moveTo(-1.45, -0.485);
    ramp.quadraticCurveTo(-1.85, -0.47, -2.1, -0.32);
    ramp.lineTo(-2.1, -0.302);
    ramp.quadraticCurveTo(-1.85, -0.452, -1.45, -0.465);
    this.add(new THREE.ExtrudeGeometry(ramp, { depth: 1, bevelEnabled: false, curveSegments: 12 }).translate(0, 0, -0.5), m.carbon);
    for (const z of [-0.34, -0.17, 0.17, 0.34]) this.add(new THREE.BoxGeometry(0.5, 0.1, 0.008), m.carbon, -1.84, -0.435, z, -0.24);
  }

  private buildFrontWing(m: Materials): void {
    const tip = 0.93;
    // Four stacked elements: swept back, flaps growing towards the tips.
    const element = (x: number, y: number, chord: number, angle: number, rise: number, sweep: number) =>
      wing(
        [-1, -0.75, -0.45, -0.14, 0.14, 0.45, 0.75, 1].map((k) => {
          const a = Math.abs(k);
          return { z: k * tip, x: x - sweep * a * a, y: y + rise * a * a, chord: chord * (0.86 + 0.14 * a), angle: angle * (0.55 + 0.45 * Math.sin(Math.min(a * 1.7, 1.57))) };
        }),
        0.09,
      );
    this.add(element(2.82, -0.455, 0.27, 0.06, 0.012, 0.2), m.carbon);
    this.add(element(2.57, -0.432, 0.17, 0.26, 0.016, 0.19), m.paint);
    this.add(element(2.42, -0.385, 0.14, 0.46, 0.018, 0.18), m.accent);
    this.add(element(2.31, -0.325, 0.11, 0.66, 0.02, 0.17), m.carbon);
    for (const side of [-1, 1]) {
      const s = new THREE.Shape();
      s.moveTo(2.68, -0.475);
      s.lineTo(2.02, -0.475);
      s.lineTo(2.0, -0.27);
      s.quadraticCurveTo(2.3, -0.25, 2.62, -0.39);
      s.closePath();
      this.add(new THREE.ExtrudeGeometry(s, { depth: 0.012, bevelEnabled: false }), m.paint, 0, 0, side * tip - 0.006);
      this.add(new THREE.BoxGeometry(0.6, 0.008, 0.09), m.carbon, 2.33, -0.472, side * (tip + 0.035));
      this.add(new THREE.BoxGeometry(0.2, 0.09, 0.012), m.carbon, 2.52, -0.41, side * 0.085);
    }
  }

  private buildRearWing(m: Materials): void {
    const half = 0.52;
    const span = (x: number, y: number, chord: number, angle: number, dip = 0) =>
      wing([-1, -0.6, -0.2, 0.2, 0.6, 1].map((k) => ({ z: k * half, x, y: y - dip * (1 - k * k), chord, angle })), 0.1);
    this.add(span(-1.74, 0.31, 0.32, 0.18, 0.03), m.carbon);
    this.add(span(-2.03, 0.405, 0.19, 0.62), m.accent);
    this.add(span(-1.78, -0.1, 0.2, 0.2), m.carbon);
    this.add(span(-1.96, -0.045, 0.14, 0.5), m.carbon);
    for (const side of [-1, 1]) {
      const s = new THREE.Shape();
      s.moveTo(-1.66, 0.36);
      s.quadraticCurveTo(-1.66, 0.5, -1.82, 0.52);
      s.lineTo(-2.24, 0.54);
      s.lineTo(-2.25, 0.2);
      s.quadraticCurveTo(-2.12, 0.05, -2.14, -0.12);
      s.lineTo(-2.1, -0.4);
      s.lineTo(-1.82, -0.42);
      s.quadraticCurveTo(-1.78, 0.0, -1.68, 0.15);
      s.closePath();
      this.add(new THREE.ExtrudeGeometry(s, { depth: 0.014, bevelEnabled: false, curveSegments: 14 }), m.paint, 0, 0, side * half - 0.007);
      this.add(new THREE.BoxGeometry(0.012, 0.24, 0.016), m.tail, -2.252, 0.36, side * half);
    }
    // Swan-neck pylon and the flap actuator.
    const neck = new THREE.CatmullRomCurve3([[-1.75, -0.15], [-1.72, 0.15], [-1.76, 0.36], [-1.9, 0.385]].map(([x, y]) => new THREE.Vector3(x, y, 0)));
    this.add(new THREE.TubeGeometry(neck, 20, 0.02, 10), m.carbon);
    this.add(loft([{ x: -1.86, w: 0.022, y0: 0.37, y1: 0.43 }, { x: -2.08, w: 0.018, y0: 0.42, y1: 0.47 }], 16, 3), m.carbon);
  }

  private buildSuspension(m: Materials): void {
    const wheelY = restWheelY();
    // Axle position, then the mounting points on the body: half width, upper and lower height.
    for (const [x, inner, upper, lower] of [
      [CAR.wheelBase, 0.09, -0.22, -0.37],
      [-CAR.wheelBase, 0.07, -0.22, -0.38],
    ] as const) {
      for (const side of [-1, 1]) {
        const hub = side * (CAR.wheelTrack - 0.14);
        // Wishbones have an airfoil section: flat ellipses instead of round tubes.
        for (const [y0, y1] of [
          [upper, wheelY + 0.14],
          [lower, wheelY - 0.12],
        ] as const) {
          for (const dx of [-0.24, 0.17]) this.root.add(strut(new THREE.Vector3(x + dx, y0, side * inner), new THREE.Vector3(x, y1, hub), 0.034, 0.011, m.carbon));
        }
        this.root.add(strut(new THREE.Vector3(x - 0.03, upper + 0.04, side * (inner - 0.03)), new THREE.Vector3(x, wheelY - 0.1, hub), 0.022, 0.011, m.carbon));
        this.root.add(rod(new THREE.Vector3(x + 0.12, (upper + lower) / 2, side * inner), new THREE.Vector3(x + 0.1, wheelY + 0.02, hub), 0.009, m.carbon));
        // Upright and brake duct inside the wheel.
        this.add(new THREE.CylinderGeometry(0.2, 0.2, 0.1, 28).rotateX(Math.PI / 2), m.carbon, x, wheelY, side * (CAR.wheelTrack - 0.16));
      }
    }
  }

  private buildNumbers(livery: Livery): void {
    const mat = keepSharp(new THREE.MeshStandardMaterial({ map: numberTexture(livery.number, livery.accent), transparent: true, roughness: 0.4 }));
    for (const side of [-1, 1]) {
      const plateMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.27, 0.27), mat);
      plateMesh.position.set(-1.98, 0.36, side * 0.531);
      plateMesh.rotation.y = side > 0 ? 0 : Math.PI;
      this.root.add(plateMesh);
    }
    const nose = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.2), mat);
    nose.position.set(1.78, -0.128, 0);
    nose.rotation.set(-Math.PI / 2, 0, -Math.PI / 2);
    nose.rotateX(-0.19);
    this.root.add(nose);
  }

  private buildWheels(m: Materials): void {
    const r = CAR.wheelRadius;
    for (let i = 0; i < 4; i++) {
      const front = i < 2;
      const side = i % 2 === 0 ? -1 : 1; // left wheels sit at -Z
      const width = front ? CAR.frontTyreWidth : CAR.rearTyreWidth;
      const pivot = new THREE.Object3D();
      const spinner = new THREE.Object3D();
      pivot.add(spinner);
      const add = (geo: THREE.BufferGeometry, mat: THREE.Material, z = 0) => {
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.z = z;
        spinner.add(mesh);
        return mesh;
      };
      const outward = <T extends THREE.BufferGeometry>(geo: T): T => (side > 0 ? geo : (geo.rotateY(Math.PI) as T));

      add(tyreGeometry(r, width), m.tyre);
      const face = side * (width / 2);
      add(outward(new THREE.RingGeometry(r * 0.665, r * 0.93, 64)), m.sidewall, face + side * 0.004);

      // Rim: machined lip, dark barrel, ten slim spokes, centre nut.
      add(new THREE.TorusGeometry(r * 0.655, 0.009, 10, 48), m.metal, face - side * 0.004);
      add(new THREE.CylinderGeometry(r * 0.65, r * 0.6, width * 0.9, 36, 1, true).rotateX(Math.PI / 2), m.barrel);
      add(outward(new THREE.CircleGeometry(r * 0.64, 36)), m.barrel, face - side * 0.09);
      const star = new THREE.Object3D();
      for (let k = 0; k < 10; k++) {
        const spoke = new THREE.Mesh(new THREE.BoxGeometry(r * 0.58, 0.02, 0.03), m.rim);
        const a = (k / 10) * Math.PI * 2;
        spoke.position.set(Math.cos(a) * r * 0.36, Math.sin(a) * r * 0.36, face - side * 0.035);
        spoke.rotation.set(0, side * 0.12, a, 'ZYX');
        star.add(spoke);
      }
      spinner.add(star);
      this.spokes.push(star);
      add(outward(new THREE.CircleGeometry(r * 0.645, 40)), m.rimBlur, face - side * 0.02);
      add(new THREE.CylinderGeometry(0.05, 0.06, 0.05, 24).rotateX(Math.PI / 2), m.rim, face - side * 0.03);
      add(new THREE.CylinderGeometry(0.028, 0.028, 0.06, 6).rotateX(Math.PI / 2), m.accent, face - side * 0.015);

      this.root.add(pivot);
      this.wheelPivots.push(pivot);
      this.wheelSpinners.push(spinner);
    }
  }

  /** Soft occlusion under the car: sky light can't reach there, which the shadow map ignores. */
  private buildContactShadow(): THREE.Mesh {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    // Only the blurred canvas shadows are wanted, so the shapes themselves are drawn off-canvas.
    ctx.shadowColor = '#000';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetX = size * 2;
    const soft = (x: number, y: number, w: number, h: number) => ctx.fillRect(x - size * 2, y, w, h);
    soft(20, 35, 84, 58);
    for (const x of [27, 88]) for (const y of [24, 90]) soft(x, y, 13, 14);
    const mat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(canvas), transparent: true, opacity: 0.85, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 3.1).rotateX(-Math.PI / 2).translate(0.1, 0, 0), mat);
    mesh.position.set(0, restWheelY() - CAR.wheelRadius + 0.03, 0);
    mesh.renderOrder = 3;
    this.root.add(mesh);
    return mesh;
  }
}

// ------------------------------------------------------------------ materials

export interface Livery {
  paint: number;
  accent: number;
  number: string;
}

export const DEFAULT_LIVERY: Livery = { paint: 0xd3d5d8, accent: 0xe2400c, number: '07' };

/** One per multiplayer slot, easy to tell apart at speed. The first is the default car. */
export const LIVERIES: readonly Livery[] = [
  DEFAULT_LIVERY,
  { paint: 0x123a8c, accent: 0xf2c414, number: '11' },
  { paint: 0x0d6b3c, accent: 0xe8e6da, number: '23' },
  { paint: 0xd9a400, accent: 0x16181c, number: '44' },
  { paint: 0x8e0f14, accent: 0xf0f0ec, number: '05' },
  { paint: 0x17191d, accent: 0x15c4c9, number: '81' },
  { paint: 0x5a2d91, accent: 0xb6e02a, number: '16' },
  { paint: 0xd45a8a, accent: 0x1d2a52, number: '99' },
];

type Materials = ReturnType<typeof materials>;

function materials(l: Livery) {
  const std = (p: THREE.MeshStandardMaterialParameters) => keepSharp(new THREE.MeshStandardMaterial(p));
  const coat = (p: THREE.MeshPhysicalMaterialParameters) => new THREE.MeshPhysicalMaterial({ clearcoat: 1, clearcoatRoughness: 0.05, ...p });
  return {
    paint: keepSharp(bodyPaint(coat({ color: l.paint, roughness: 0.42, side: THREE.DoubleSide }), new THREE.Color(l.accent))),
    accent: keepSharp(coat({ color: l.accent, roughness: 0.4, side: THREE.DoubleSide })),
    helmet: keepSharp(coat({ color: l.accent, roughness: 0.3 })),
    carbon: keepSharp(coat({ color: 0x101113, roughness: 0.55, clearcoat: 0.6, clearcoatRoughness: 0.25, side: THREE.DoubleSide })),
    void: std({ color: 0x020202, roughness: 1, side: THREE.DoubleSide }),
    pad: std({ color: 0x17181a, roughness: 0.85 }),
    suit: std({ color: 0x1c2028, roughness: 0.95 }),
    glass: std({ color: 0x0a0c12, roughness: 0.05, metalness: 0.9 }),
    mirror: std({ color: 0xcfd4d8, roughness: 0.03, metalness: 1, side: THREE.DoubleSide }),
    exhaust: std({ color: 0x5c4a3e, roughness: 0.4, metalness: 0.9, side: THREE.DoubleSide }),
    metal: std({ color: 0xa9adb2, roughness: 0.28, metalness: 0.95 }),
    rim: std({ color: 0x24262a, roughness: 0.35, metalness: 0.85 }),
    barrel: std({ color: 0x0b0c0d, roughness: 0.6, metalness: 0.5, side: THREE.DoubleSide }),
    rimBlur: std({ color: 0x15171a, roughness: 0.45, metalness: 0.7, transparent: true, opacity: 0, depthWrite: false }),
    tyre: keepSharp(rubber()),
    sidewall: std({ map: sidewallTexture(), roughness: 0.8 }),
    tail: std({ color: 0x300000, emissive: 0xff1206, emissiveIntensity: 0.5 }),
  };
}

/** Livery painted by position on the car: accent sweep, bare carbon below, panel gaps. */
function bodyPaint(mat: THREE.MeshPhysicalMaterial, accent: THREE.Color): THREE.MeshPhysicalMaterial {
  const rgb = [accent.r, accent.g, accent.b].map((v) => v.toFixed(4)).join(', ');
  return patchMaterial(mat, `livery${rgb}`, {
    shared: 'varying vec3 vBody;',
    vertex: { begin_vertex: 'vBody = (vec4(position, 1.0)).xyz;' },
    fragment: {
      map_fragment: /* glsl */ `
        vec3 b = vBody;
        float px = max(fwidth(b.x) + fwidth(b.y), 0.0008);
        // Accent sweep rising from the pod towards the engine cover, and the nose tip.
        float sweep = b.y - (-0.215 - 0.17 * sin((b.x - 0.55) * 1.35));
        float sx = max(fwidth(sweep), 0.0004);
        float onBody = step(b.x, 0.95) * step(-1.6, b.x);
        float band = smoothstep(-sx, sx, sweep + 0.05) * (1.0 - smoothstep(-sx, sx, sweep - 0.05)) * onBody;
        float line = smoothstep(-sx, sx, sweep + 0.085) * (1.0 - smoothstep(-sx, sx, sweep + 0.066)) * onBody;
        float tip = smoothstep(-px, px, b.x - 2.32 - abs(b.z) * 0.9);
        float spine = (1.0 - smoothstep(0.022 - px, 0.022 + px, abs(b.z))) * step(0.02, b.y) * step(b.x, -0.42);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${rgb}), clamp(band + line + tip + spine, 0.0, 1.0));
        // Unpainted carbon along the bottom edge.
        float low = 1.0 - smoothstep(-px, px, b.y + 0.385 - 0.05 * smoothstep(0.6, -1.6, b.x));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012), low * step(abs(b.z), 0.72) * step(b.x, 2.2));
        // Panel gaps.
        float gap = min(min(abs(b.x - 1.32), abs(b.x + 0.62)), abs(b.x + 1.32));
        diffuseColor.rgb *= 1.0 - 0.75 * (1.0 - smoothstep(0.002, 0.002 + px, gap));
      `,
    },
  });
}

/** Slick rubber: scrubbed grey tread, darker shoulders. */
function rubber(): THREE.MeshStandardMaterial {
  return patchMaterial(new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.9, side: THREE.DoubleSide }), 'rubber', {
    shared: 'varying vec3 vTyre;',
    vertex: { begin_vertex: 'vTyre = position;' },
    fragmentPars: NOISE_GLSL,
    fragment: {
      map_fragment: /* glsl */ `
        float radius = length(vTyre.xy);
        float tread = smoothstep(${(CAR.wheelRadius - 0.012).toFixed(3)}, ${(CAR.wheelRadius - 0.002).toFixed(3)}, radius);
        float scrub = fbm(vec2(vTyre.z * 60.0, atan(vTyre.y, vTyre.x) * 9.0));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.034, 0.033, 0.032) * (0.7 + 0.6 * scrub), tread);
      `,
    },
  });
}

/** Tyre lettering (fictional) and the compound stripe, wrapped around a ring. */
function sidewallTexture(): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const c = size / 2;
  ctx.fillStyle = '#151515';
  ctx.fillRect(0, 0, size, size);
  // RingGeometry maps its outer radius to the edge of the texture.
  const R = c;
  for (const [r, w, color] of [[0.985, 3, '#222'], [0.945, 2, '#262626'], [0.735, 4, '#242424']] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.arc(c, c, R * r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.strokeStyle = '#d9a90a';
  ctx.lineWidth = R * 0.022;
  for (const start of [0.62, 0.62 + Math.PI]) {
    ctx.beginPath();
    ctx.arc(c, c, R * 0.925, start, start + 1.9);
    ctx.stroke();
  }
  ctx.fillStyle = '#d9a90a';
  ctx.font = `italic 900 ${R * 0.115}px "Helvetica Neue", Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const base of [-Math.PI / 2, Math.PI / 2]) {
    const text = 'APEX  SLICK';
    [...text].forEach((ch, i) => {
      const a = base + (i - (text.length - 1) / 2) * 0.115;
      ctx.save();
      ctx.translate(c + Math.cos(a) * R * 0.845, c + Math.sin(a) * R * 0.845);
      ctx.rotate(a + Math.PI / 2);
      ctx.fillText(ch, 0, 0);
      ctx.restore();
    });
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// ------------------------------------------------------------------ geometry

/** Replace all meshes below `root` with one mesh per material. Subtrees in `keep` stay as they are. */
function mergeByMaterial(root: THREE.Object3D, keep: readonly THREE.Object3D[] = []): void {
  root.updateMatrixWorld(true);
  const toRoot = root.matrixWorld.clone().invert();
  const groups = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const collect = (o: THREE.Object3D) => {
    if (keep.includes(o)) return;
    if (o instanceof THREE.Mesh) {
      const mat = o.material as THREE.MeshStandardMaterial;
      const geo = (o.geometry as THREE.BufferGeometry).clone();
      // Merging needs matching attributes: UVs only matter with a texture, and everything indexed.
      if (!mat.map) geo.deleteAttribute('uv');
      if (!geo.index) geo.setIndex(Array.from({ length: geo.attributes.position.count }, (_, i) => i));
      geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(toRoot, o.matrixWorld));
      groups.set(mat, [...(groups.get(mat) ?? []), geo]);
    }
    o.children.forEach(collect);
  };
  root.children.forEach(collect);
  for (const child of [...root.children]) if (!keep.includes(child)) root.remove(child);
  for (const [mat, parts] of groups) root.add(new THREE.Mesh(mergeGeometries(parts), mat));
}

/** Wheel centre height (chassis space) with the car at rest on its springs. */
export function restWheelY(): number {
  const sag = (CAR.mass * 9.81) / (4 * CAR.springRate);
  return CAR.wheelMountY - (CAR.suspensionRestLength - sag);
}

interface Section {
  x: number;
  /** Half width (Z) and vertical extent. */
  w: number;
  y0: number;
  y1: number;
  /** Centre offset across the car. */
  z?: number;
}

function outline(s: Section, around: number, roundness: number): THREE.Vector3[] {
  const yc = (s.y0 + s.y1) / 2;
  const h = (s.y1 - s.y0) / 2;
  return Array.from({ length: around }, (_, k) => {
    const a = (k / around) * Math.PI * 2;
    const [c, sn] = [Math.cos(a), Math.sin(a)];
    return new THREE.Vector3(s.x, yc + h * Math.sign(sn) * Math.abs(sn) ** (2 / roundness), (s.z ?? 0) + s.w * Math.sign(c) * Math.abs(c) ** (2 / roundness));
  });
}

/**
 * Smooth body through rounded-rectangle (superellipse) cross-sections, ordered front to back.
 * Sections in between are spline-interpolated, so a few of them describe a flowing surface.
 */
function loft(sections: Section[], around = 48, roundness = 2.8): THREE.BufferGeometry {
  const steps = sections.length > 2 ? 7 : 1;
  const dense: Section[] = [];
  const at = (i: number) => sections[THREE.MathUtils.clamp(i, 0, sections.length - 1)];
  for (let i = 0; i < sections.length - 1; i++) {
    for (let k = 0; k < steps; k++) dense.push(mixSections(at(i - 1), at(i), at(i + 1), at(i + 2), k / steps));
  }
  dense.push(sections[sections.length - 1]);

  const pos: number[] = [];
  const idx: number[] = [];
  const rings = dense.map((s) => outline(s, around, roundness));
  for (const r of rings) for (const p of r) pos.push(p.x, p.y, p.z);
  for (let i = 0; i < rings.length - 1; i++) {
    for (let k = 0; k < around; k++) {
      const a = i * around + k;
      const b = i * around + ((k + 1) % around);
      idx.push(a, b, a + around, b, b + around, a + around);
    }
  }
  // End caps with their own vertices (hard edge at the ends).
  for (const [ri, front] of [[0, true], [rings.length - 1, false]] as const) {
    const s = dense[ri];
    const centre = pos.length / 3;
    pos.push(s.x, (s.y0 + s.y1) / 2, s.z ?? 0);
    for (const p of rings[ri]) pos.push(p.x, p.y, p.z);
    for (let k = 0; k < around; k++) {
      const a = centre + 1 + k;
      const b = centre + 1 + ((k + 1) % around);
      if (front) idx.push(centre, b, a);
      else idx.push(centre, a, b);
    }
  }
  return indexed(pos, idx);
}

/** Cubic Hermite between b and c, with tangents that respect uneven section spacing. */
function mixSections(a: Section, b: Section, c: Section, d: Section, t: number): Section {
  const dx = c.x - b.x;
  const f = (get: (s: Section) => number) => {
    const slope = (p: Section, q: Section) => (p === q ? 0 : (get(q) - get(p)) / (q.x - p.x));
    const m0 = (a === b ? slope(b, c) : slope(a, c)) * dx;
    const m1 = (c === d ? slope(b, c) : slope(b, d)) * dx;
    const [t2, t3] = [t * t, t * t * t];
    return (2 * t3 - 3 * t2 + 1) * get(b) + (t3 - 2 * t2 + t) * m0 + (3 * t2 - 2 * t3) * get(c) + (t3 - t2) * m1;
  };
  return { x: b.x + dx * t, w: f((s) => s.w), y0: f((s) => s.y0), y1: f((s) => s.y1), z: f((s) => s.z ?? 0) };
}

/** Flat face filling one cross-section (intake openings). */
function cap(s: Section, roundness: number): THREE.BufferGeometry {
  const pts = outline(s, 40, roundness);
  const pos = [s.x, (s.y0 + s.y1) / 2, s.z ?? 0, ...pts.flatMap((p) => [p.x, p.y, p.z])];
  return indexed(pos, pts.flatMap((_, k) => [0, 1 + ((k + 1) % pts.length), 1 + k]));
}

interface WingSection {
  z: number;
  /** Leading edge position. */
  x: number;
  y: number;
  chord: number;
  /** Angle of attack (rad), trailing edge up. */
  angle: number;
}

/** Wing surface: inverted, cambered airfoil sections joined across the span. */
function wing(sections: WingSection[], thickness: number): THREE.BufferGeometry {
  const half = 9;
  const profile: [number, number][] = [];
  const foil = (u: number, up: number): [number, number] => {
    const t = 5 * thickness * (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u * u + 0.2843 * u ** 3 - 0.1036 * u ** 4);
    return [u, -0.26 * u * (1 - u) + up * t];
  };
  for (let i = 0; i <= half; i++) profile.push(foil((1 - Math.cos((i / half) * Math.PI)) / 2, 1));
  for (let i = half - 1; i > 0; i--) profile.push(foil((1 - Math.cos((i / half) * Math.PI)) / 2, -1));
  const n = profile.length;
  const pos: number[] = [];
  const idx: number[] = [];
  sections.forEach((s, i) => {
    const [c, sn] = [Math.cos(s.angle), Math.sin(s.angle)];
    for (const [u, v] of profile) pos.push(s.x - (u * c + v * sn) * s.chord, s.y + (u * sn + v * c) * s.chord, s.z);
    if (i === sections.length - 1) return;
    for (let k = 0; k < n; k++) {
      const a = i * n + k;
      const b = i * n + ((k + 1) % n);
      idx.push(a, a + n, b, b, a + n, b + n);
    }
  });
  return indexed(pos, idx);
}

function indexed(pos: number[], idx: number[]): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

/** Flat plate from a top-view outline (x, z), `thickness` thick, centred on y = 0. */
function plate(shape: THREE.Shape, thickness: number): THREE.ExtrudeGeometry {
  const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
  geo.rotateX(Math.PI / 2); // shape Y -> world Z, extrusion -> downwards
  geo.translate(0, thickness / 2, 0);
  return geo;
}

/** Suspension arm with a flat elliptical section, `wide` along the car. */
function strut(a: THREE.Vector3, b: THREE.Vector3, wide: number, thin: number, mat: THREE.Material): THREE.Mesh {
  const len = a.distanceTo(b);
  const along = b.clone().sub(a).normalize();
  const thinAxis = new THREE.Vector3().crossVectors(new THREE.Vector3(1, 0, 0), along).normalize();
  const wideAxis = new THREE.Vector3().crossVectors(along, thinAxis);
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, len, 14).scale(wide, 1, thin), mat);
  mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(wideAxis, along, thinAxis));
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  return mesh;
}

/** Thin cylinder between two points. */
function rod(a: THREE.Vector3, b: THREE.Vector3, radius: number, mat: THREE.Material): THREE.Mesh {
  const len = a.distanceTo(b);
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, len, 6), mat);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  return mesh;
}

/** Slick tyre: lathe profile with rounded shoulders and bulging sidewalls, axis along Z. */
function tyreGeometry(r: number, width: number): THREE.BufferGeometry {
  const hw = width / 2;
  const half = [
    [r * 0.64, hw - 0.02], [r * 0.67, hw], [r * 0.93, hw + 0.002], [r - 0.012, hw - 0.012],
    [r - 0.004, hw - 0.026], [r, hw - 0.05], [r + 0.002, 0.04],
  ];
  const pts = [...half.map(([x, y]) => new THREE.Vector2(x, y)), ...half.map(([x, y]) => new THREE.Vector2(x, -y)).reverse()];
  return new THREE.LatheGeometry(pts, 64).rotateX(Math.PI / 2);
}

function numberTexture(text: string, accent: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#' + accent.toString(16).padStart(6, '0');
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size * 0.48, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size * 0.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#111';
  ctx.font = `900 ${size * 0.46}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, size / 2, size / 2 + size * 0.02);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
