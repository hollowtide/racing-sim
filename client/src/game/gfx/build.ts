import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export function instanced(geo: THREE.BufferGeometry, mat: THREE.Material, matrices: THREE.Matrix4[]): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geo, mat, matrices.length);
  matrices.forEach((mx, i) => mesh.setMatrixAt(i, mx));
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

type RGB = readonly [number, number, number];
const WHITE: RGB = [1, 1, 1];

/**
 * Collects simple shapes and merges them into one mesh per material, so a building made of
 * a hundred parts costs a few draw calls. Materials must use vertex colours.
 */
export class Kit {
  /** Everything added is placed relative to this. */
  readonly frame = new THREE.Matrix4();
  private readonly parts = new Map<THREE.Material, THREE.BufferGeometry[]>();

  /** Textures are laid flat on each face, `tile` metres per repeat, unless `ownUv` is set. */
  add(mat: THREE.Material, source: THREE.BufferGeometry, color: RGB = WHITE, tile = 3, ownUv = false): void {
    const geo = source.index ? source.toNonIndexed() : source;
    const p = geo.attributes.position;
    const n = geo.attributes.normal;
    const uv = ownUv ? geo.attributes.uv : new THREE.BufferAttribute(new Float32Array(p.count * 2), 2);
    const colors = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      colors.set(color, i * 3);
      if (ownUv) continue;
      const [nx, ny] = [Math.abs(n.getX(i)), Math.abs(n.getY(i))];
      if (ny > 0.6) uv.setXY(i, p.getX(i) / tile, p.getZ(i) / tile);
      else uv.setXY(i, (nx > 0.7 ? p.getZ(i) : p.getX(i)) / tile, p.getY(i) / tile);
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', p.clone());
    out.setAttribute('normal', n.clone());
    out.setAttribute('uv', uv);
    out.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    out.applyMatrix4(this.frame);
    const list = this.parts.get(mat);
    if (list) list.push(out);
    else this.parts.set(mat, [out]);
  }

  box(mat: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number, color?: RGB, tile?: number): void {
    this.add(mat, new THREE.BoxGeometry(w, h, d).translate(x, y, z), color, tile);
  }

  /** Round bar between two points. */
  bar(mat: THREE.Material, a: THREE.Vector3Tuple, b: THREE.Vector3Tuple, r: number, color?: RGB, sides = 8): void {
    const from = new THREE.Vector3(...a);
    const to = new THREE.Vector3(...b);
    const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
    const geo = new THREE.CylinderGeometry(r, r, from.distanceTo(to), sides);
    this.add(mat, geo.applyMatrix4(new THREE.Matrix4().compose(from.add(to).multiplyScalar(0.5), turn, new THREE.Vector3(1, 1, 1))), color);
  }

  /** Prism with the given outline in the x-y plane, `depth` long along z. */
  prism(mat: THREE.Material, outline: ReadonlyArray<readonly [number, number]>, depth: number, x: number, y: number, z: number, color?: RGB, tile?: number): void {
    const shape = new THREE.Shape(outline.map(([a, b]) => new THREE.Vector2(a, b)));
    this.add(mat, new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false }).translate(x, y, z), color, tile);
  }

  build(parent: THREE.Object3D): void {
    for (const [mat, list] of this.parts) parent.add(new THREE.Mesh(mergeGeometries(list), mat));
    this.parts.clear();
  }
}
