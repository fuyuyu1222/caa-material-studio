import type { KerfPivotPin3D, Part3DMeshData } from '../types/design';
import { BufferGeometry, BufferAttribute, BoxGeometry, CylinderGeometry, Matrix4, Quaternion, Vector3 } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fastenerMaterials } from '../data/hardwareMaterial';
import { meshPart } from './geometry';

export type Fastener = 'cord' | 'pinch' | 'rivet';
export interface SeamAnchor { point: Vector3; normal: Vector3; outward?: Vector3; rimDistance?: number }

export interface HardwareSite extends SeamAnchor {
  outward: Vector3;
  radius: number;
  rimDistance: number;
}

/** The pin axis follows the actual hole pair. A coincident pair uses the sheet normal. */
export function seamHardware(id: string, step: number, mode: Fastener, a: SeamAnchor[], b: SeamAnchor[],
  tangent: Vector3, thickness: number, holeRadius = 1.4, outward?: Vector3, edgeLength = Infinity) {
  const up = new Vector3(0, 1, 0);
  function rod(p: Vector3, q: Vector3, radius: number) {
    const axis = q.clone().sub(p);
    const g = new CylinderGeometry(radius, radius, Math.max(.01, axis.length()), 12);
    if (axis.lengthSq()) g.applyQuaternion(new Quaternion().setFromUnitVectors(up, axis.normalize()));
    const mid = p.clone().lerp(q, .5);
    return g.translate(mid.x, mid.y, mid.z);
  }
  const kind = mode === 'cord' ? 'cord' : 'metal';
  const tint = fastenerMaterials[mode].color;
  function part(suffix: string, pieces: (CylinderGeometry | BoxGeometry)[]) {
    const geometry = mergeGeometries(pieces);
    pieces.forEach(g => g.dispose());
    return { ...meshPart(id + suffix, 'RIVET', step, geometry), hardwareKind: kind as 'cord' | 'metal', accentTint: tint };
  }
  if (mode === 'cord') {
    const radius = Math.max(.7, Math.min(1.35, holeRadius * .6 + thickness * .1)), offset = thickness / 2 + radius;
    const side = (p: SeamAnchor, sign: number) => p.point.clone().addScaledVector(p.normal, sign * offset);
    const pieces = a.flatMap((p, k) => [
      rod(side(p, 1), side(b[1-k], 1), radius), rod(side(p, -1), side(b[1-k], -1), radius),
      rod(side(p, 1), side(p, -1), radius), rod(side(b[k], 1), side(b[k], -1), radius),
    ]);
    return [part('', pieces)];
  }
  return a.map(({ point, normal }, k) => {
    const other = b[k].point, axis = other.clone().sub(point);
    const half = (axis.length() + thickness) / 2, mid = point.clone().lerp(other, .5);
    if (axis.lengthSq() < 1e-8) axis.copy(normal);
    axis.normalize();
    const along = (distance: number) => mid.clone().addScaledVector(axis, distance);
    if (mode === 'rivet') {
      const cap = Math.max(.85, thickness * .35 + .5), capR = Math.max(holeRadius * 1.9, thickness * .5 + 1.5);
      return part('-' + k, [rod(along(-half), along(half), holeRadius * .8),
        rod(along(half), along(half + cap), capR),
        rod(along(-half-cap), along(-half), capR)]);
    }
    const x = tangent.clone().projectOnPlane(axis);
    if (x.lengthSq() < 1e-8) x.copy(Math.abs(axis.y) < .9 ? up : new Vector3(1,0,0)).projectOnPlane(axis);
    x.normalize();
    const reach = axis.clone().cross(x);
    const rimDirection = a[k].outward ?? outward;
    if (rimDirection && reach.dot(rimDirection) < 0) { reach.negate(); x.negate(); }
    const basis = new Matrix4().makeBasis(x, reach, axis);
    const limit = .45 * edgeLength;
    const clipW = Math.min(limit, Math.max(4.4 * holeRadius, 2.2 * thickness + 3.2));
    const jaw = Math.min(limit / 3, Math.max(.65, holeRadius * .55));
    const depth = Math.min(limit - jaw, Math.max(4.6 * holeRadius, 1.8 * thickness + 4.2));
    const rim = (Math.max(a[k].rimDistance ?? 0,b[k].rimDistance ?? 0) || depth/2) + jaw/2;
    function block(w: number, d: number, h: number, offset: number, z: number) {
      const p = along(z).addScaledVector(reach, offset);
      return new BoxGeometry(w, d, h).applyMatrix4(basis).translate(p.x, p.y, p.z);
    }
    return part('-' + k, [block(clipW, jaw, 2*half+2*jaw, rim, 0),
      block(clipW, depth, jaw, rim-depth/2, half+jaw/2), block(clipW, depth, jaw, rim-depth/2, -half-jaw/2)]);
  });
}

// Transform a single indexed cylinder template into a batched set of axles
// and flanges. No per-pin materials, draw calls or intermediate geometries.
const cylinder = new CylinderGeometry(1,1,1,16);
export function pivotHardware(pins: KerfPivotPin3D[], lengths:number[], diameter:number, step:number): Part3DMeshData {
  const {position,normal} = cylinder.attributes;
  const indices = cylinder.index!;
  const xyz = new Float32Array(pins.length*9*position.count), normals = new Float32Array(xyz.length);
  const index = new Uint16Array(pins.length*3*indices.count);
  const up = new Vector3(0,1,0), v = new Vector3(), center = new Vector3();
  let piece = 0;
  pins.forEach((pin,i)=>{
    const axis = new Vector3(...pin.axis), q = new Quaternion().setFromUnitVectors(up,axis);
    const cap = Math.max(.55,diameter*.24);
    function rod(radius:number,height:number,distance:number) {
      center.fromArray(pin.position).addScaledVector(axis,distance);
      const start = piece*position.count;
      for (let k=0;k<position.count;k++) {
        v.set(position.getX(k)*radius,position.getY(k)*height,position.getZ(k)*radius)
          .applyQuaternion(q).add(center).toArray(xyz,(start+k)*3);
        v.fromBufferAttribute(normal,k).applyQuaternion(q).toArray(normals,(start+k)*3);
      }
      for (let k=0;k<indices.count;k++) index[piece*indices.count+k] = start+indices.getX(k);
      piece++;
    }
    rod((diameter-.2)/2,lengths[i],0);
    for (const sign of [-1,1]) rod(diameter*.94,cap,sign*(lengths[i]+cap)/2);
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position',new BufferAttribute(xyz,3));
  geometry.setAttribute('normal',new BufferAttribute(normals,3));
  geometry.setIndex(new BufferAttribute(index,1));
  return {...meshPart('KB-RIVETS','RIVET',step,geometry),hardwareKind:'metal',accentTint:'#A4B2C2'};
}
