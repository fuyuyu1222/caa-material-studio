import { CylinderGeometry, Quaternion, Vector2, Vector3 } from 'three';
import type { DesignState, LaserPart2D, Part3DMeshData } from '../types/design';
import { bounded, groundParts, meshPart, newLaserPart, normalizePart, thickenSheet } from './geometry';
import { createSurfaceEvaluator } from './surfaces';

interface Station {
  t: number;
  lift: number; // Signed fraction of the half-amplitude
}

interface Strip {
  id: string;
  step: number;
  start: Vector2;
  end: Vector2;
  stations: Station[];
}

function buildStrip(strip: Strip, evaluator: ReturnType<typeof createSurfaceEvaluator>,
  width: number, thickness: number, halfAmp: number, radius: number) {
  const { start, end, stations } = strip;
  const direction = end.clone().sub(start);
  const part = newLaserPart(strip.id, 'STRIP', strip.step);
  const points: Vector3[] = [], triangles: number[] = [];
  let previous: Vector3 | undefined;
  let length = 0;

  function sample(t: number, lift: number) {
    const { pos, du, dv, normal } = evaluator.samplePoint(start.x + t * direction.x, start.y + t * direction.y);
    const center = pos.clone().addScaledVector(normal, lift * halfAmp);
    const tangent = du.clone().multiplyScalar(direction.x).addScaledVector(dv, direction.y);
    const side = new Vector3().crossVectors(normal, tangent).normalize();
    const a = points.length;
    points.push(center.clone().addScaledVector(side, -width / 2), center.clone().addScaledVector(side, width / 2));
    if (previous) {
      length += previous.distanceTo(center);
      triangles.push(a - 2, a, a - 1, a - 1, a, a + 1);
    }
    previous = center;
  }

  stations.sort((a, b) => a.t - b.t);
  let from = { t: 0, lift: 0 };
  sample(from.t, from.lift);
  // Include each crossing as an actual mesh row. Its hole uses the accumulated
  // chords of the same displaced neutral axis that defines the rendered ribbon.
  for (const to of [...stations, { t: 1, lift: 0 }]) {
    const span = to.t - from.t;
    const steps = Math.max(8, Math.ceil(span * direction.length() * 128));
    for (let k = 1; k < steps; k++) {
      const s = k / steps;
      const blend = (1 - Math.cos(Math.PI * s)) / 2;
      sample(from.t + span * s, from.lift + (to.lift - from.lift) * blend);
    }
    sample(to.t, to.lift);
    if (to.lift !== 0) {
      part.cutCircles.push({ cx: length, cy: width / 2, r: radius });
      part.scoreLines.push({ x1: length, x2: length, y1: 0, y2: width });
    }
    from = to;
  }
  part.cutPolygons.push([{ x: 0, y: 0 }, { x: length, y: 0 }, { x: length, y: width }, { x: 0, y: width }]);
  const text = strip.id + ' · ' + stations.length + ' crossings';
  const size = Math.min(2.6, width * 0.16, length * 0.8 / text.length);
  part.engraveTexts.push({ x: size, y: width * 0.23, text, size });
  return { flat: normalizePart(part), mesh: meshPart(strip.id, 'STRIP', strip.step, thickenSheet(points, triangles, thickness)) };
}

export function generateWeaving(state: DesignState, evaluator = createSurfaceEvaluator(state.surface)):
  { parts2D: LaserPart2D[]; parts3D: Part3DMeshData[] } {
  const { pattern, stripWidth, weaveAmp, rivetDiameter } = state.weaving;
  const nu = Math.round(bounded(state.weaving.uStrips, 1, 96, 9));
  const nv = Math.round(bounded(state.weaving.vStrips, 1, 96, 11));
  const width = bounded(stripWidth, 0.1, 200, 12), amp = bounded(weaveAmp, 0, 100, 3);
  const radius = bounded(rivetDiameter, 0.05, width, 2.4) / 2;
  const thickness = bounded(state.material.thickness, 0.05, 20, 1);
  const bias = pattern === 'bias';
  function family(first: boolean, count: number, edgeSums: number[] = []): Strip[] {
    const prefix = first ? (bias ? 'A' : 'U') : (bias ? 'B' : 'V');
    return Array.from({ length: count }, (_, i) => {
      const f = (i + 0.5) / count;
      const start = first ? new Vector2(0, f) : new Vector2(f, 0);
      const end = first ? new Vector2(1, f) : new Vector2(f, 1);
      if (bias) {
        // Clip each diagonal to the unit square. Stagger the sum-lines off
        // difference-line endpoints so an edge intersection cannot split a hole.
        if (first) {
          const d = 2 * f - 1;
          start.set(Math.max(0, d), Math.max(0, -d));
          end.set(Math.min(1, 1 + d), Math.min(1, 1 - d));
        } else {
          let sum = 2 * f;
          const margin = 0.5 / Math.max(nu, nv);
          const edge = edgeSums.find(value => Math.abs(value - sum) < margin);
          if (edge !== undefined) sum = edge + (sum < edge ? -margin : margin);
          start.set(Math.max(0, sum - 1), Math.min(1, sum));
          end.set(Math.min(1, sum), Math.max(0, sum - 1));
        }
      }
      return { id: 'W-' + prefix + (i + 1), step: first ? 1 : 2, start, end, stations: [] };
    });
  }
  const first = family(true, nu);
  const edgeSums = bias ? first.flatMap(({ start, end }) => [start.x + start.y, end.x + end.y]) : [];
  const second = family(false, nv, edgeSums);
  const pins: Part3DMeshData[] = [];
  const up = new Vector3(0, 1, 0);
  for (const [i, a] of first.entries()) for (const [j, b] of second.entries()) {
    const da = a.end.clone().sub(a.start), db = b.end.clone().sub(b.start);
    const gap = b.start.clone().sub(a.start), det = da.cross(db);
    const ta = gap.cross(db) / det, tb = gap.cross(da) / det;
    if (ta < 0 || ta > 1 || tb < 0 || tb > 1) continue;
    const lift = (i + j) % (pattern === 'twill' ? 3 : 2) === 0 ? 1 : -1;
    a.stations.push({ t: ta, lift });
    b.stations.push({ t: tb, lift: -lift });
    const uv = a.start.clone().addScaledVector(da, ta);
    const { pos, normal } = evaluator.samplePoint(uv.x, uv.y);
    const pin = new CylinderGeometry(radius, radius, thickness * 2.5 + amp, 16);
    pin.applyQuaternion(new Quaternion().setFromUnitVectors(up, normal)).translate(pos.x, pos.y, pos.z);
    pins.push(meshPart('W-R' + (i + 1) + '-' + (j + 1), 'RIVET', 3, pin));
  }
  const parts2D: LaserPart2D[] = [], parts3D: Part3DMeshData[] = [];
  for (const strip of [...first, ...second]) {
    const { flat, mesh } = buildStrip(strip, evaluator, width, thickness, amp / 2, radius);
    parts2D.push(flat);
    parts3D.push(mesh);
  }
  parts3D.push(...pins);
  groundParts(parts3D);
  return { parts2D, parts3D };
}
