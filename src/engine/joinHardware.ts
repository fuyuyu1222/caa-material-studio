import { BoxGeometry, CylinderGeometry, Matrix4, Quaternion, Vector3 } from 'three';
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
