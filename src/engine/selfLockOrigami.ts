import { ShapeUtils, Vector2, Vector3 } from 'three';
import type { Line2D, SelfLockConfig } from '../types/design';
import { signedArea } from './geometry';

type OrigamiPattern = 'origamiStar' | 'origamiCrown';
type OrigamiParams = Pick<SelfLockConfig, 'armWidth' | 'waistCurve' | 'archLift' | 'slitDepth' | 'apertureRatio' | 'invertFold'>
  & { pattern: OrigamiPattern; radius: number; slotWidth: number };

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const diagonal = Math.SQRT2;

// Leave material on both sides of a full-width slot even on the smallest fabrication tier.
export function origamiMinimumRadius(pattern: OrigamiPattern, alpha: number, width: number) {
  return diagonal * width / (.90 * (pattern === 'origamiStar' ? 1 : alpha));
}

function circleIntersections(a: Vector2, ra: number, b: Vector2, rb: number) {
  const direction = b.clone().sub(a);
  const distance = direction.length();
  direction.divideScalar(distance);
  const along = (distance + (ra - rb) * (ra + rb) / distance) / 2;
  const mid = a.clone().addScaledVector(direction, along);
  // Factored triangle area retains precision when one of the circles is nearly tangent.
  const height = Math.sqrt(Math.max(0, (ra + rb + distance) * (ra + rb - distance)
    * (distance + ra - rb) * (distance - ra + rb))) / (2 * distance);
  const offset = new Vector2(-direction.y, direction.x).multiplyScalar(height);
  return [mid.clone().add(offset), mid.sub(offset)];
}

// The first octant consists of two rigid facets. Each map uses the orthonormal
// images of the paper's X and Y axes, also for points introduced by a laser cut.
function foldOctant(star: boolean, inverted: boolean, lift: number, s: number, alpha: number) {
  const gamma = clamp(lift / 22, 0, 1) * (star ? 32 : inverted ? 62 : 20) * Math.PI / 180;
  if (gamma === 0 || (star && gamma < 1e-5)) {
    const flat = (p: Vector2) => new Vector3(p.x, p.y, 0);
    return { inner: flat, outer: flat };
  }
  const cos = Math.cos(gamma), sin = Math.sin(gamma);
  const phi = Math.atan2(diagonal * sin, cos);
  const delta = Math.acos(clamp(1 / Math.hypot(cos, diagonal * sin), -1, 1));
  const beta = phi + (!star && inverted ? -delta : delta);
  const ex = new Vector3(Math.cos(beta), 0, -Math.sin(beta));
  const diag = new Vector3(cos, cos, -diagonal * sin);
  const ey = diag.clone().sub(ex);
  const inner = (p: Vector2) => ex.clone().multiplyScalar(p.x).addScaledVector(ey, p.y);
  const a = alpha * s;

  if (star) {
    const m = ex.clone().multiplyScalar(a), c = diag.multiplyScalar(s);
    const [p, q] = circleIntersections(new Vector2(m.x, m.z), s - a, new Vector2(c.x, c.z), s * sin);
    const upper = p.y > q.y ? p : q;
    const e = new Vector3(upper.x, 0, upper.y);
    if (inverted) {
      ex.z *= -1; ey.z *= -1; m.z *= -1; e.z *= -1; c.z *= -1;
    }
    const outerX = e.clone().sub(m).divideScalar(s - a);
    const outerY = c.sub(e).divideScalar(s);
    return { inner, outer: (p: Vector2) => e.clone().addScaledVector(outerX, p.x - s).addScaledVector(outerY, p.y) };
  }

  const d = diag.multiplyScalar(a), q = inner(new Vector2(s, a));
  const project = (p: Vector3) => new Vector2((p.x + p.y) / diagonal, p.z);
  const rd = project(d), rq = project(q), offset = (q.x - q.y) / diagonal;
  const side = s - a;
  const [p1, p2] = circleIntersections(rd, diagonal * side, rq, Math.sqrt(Math.max(0, side * side - offset * offset)));
  const unfolded = rd.clone().divideScalar(alpha);
  const corner = p1.distanceToSquared(unfolded) > p2.distanceToSquared(unfolded) ? p1 : p2;
  const c = new Vector3(corner.x / diagonal, corner.x / diagonal, corner.y);
  const outerY = c.sub(q).divideScalar(side);
  return { inner, outer: (p: Vector2) => q.clone().addScaledVector(ex, p.x - s).addScaledVector(outerY, p.y - a) };
}

// Exact quarter turns keep shared flat crease vertices identical across sectors.
function symmetry(x: number, y: number, sector: number) {
  if (sector % 2) [x, y] = [y, x];
  switch (Math.floor(sector / 2)) {
    case 0: return new Vector2(x, y);
    case 1: return new Vector2(-y, x);
    case 2: return new Vector2(-x, -y);
    default: return new Vector2(y, -x);
  }
}

export interface OrigamiLabelBox { center: Vector2; halfHeight: number }
// An axis-aligned 4:1 text box about the centroid, inset from all three edges.
function triangleLabelBox(a: Vector2, b: Vector2, c: Vector2): OrigamiLabelBox {
  const allowance = (p: Vector2, q: Vector2) => Math.abs(q.x - p.x) + 4 * Math.abs(q.y - p.y);
  const twiceArea = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  return { center: a.clone().add(b).add(c).divideScalar(3),
    halfHeight: .9 * twiceArea / (3 * Math.max(allowance(a, b), allowance(b, c), allowance(c, a))) };
}

export function buildOrigamiUnit(params: OrigamiParams) {
  const { radius, slotWidth, slitDepth, armWidth, apertureRatio } = params;
  const star = params.pattern === 'origamiStar';
  const s = radius / diagonal, alpha = clamp(params.waistCurve, .28, .72), a = alpha * s;
  const fold = foldOctant(star, params.invertFold === true, params.archLift, s, alpha);
  const h = a * apertureRatio; // Half-side of a square aperture entirely inside the central facets.
  const span = star ? s : a;
  const slotFraction = star ? clamp(.18 + (armWidth - .18) * 1.1, .16, .48) : clamp(.28 + (armWidth - .18) * 1.4, .24, .68);
  const clearance = slotWidth / 2 + .04 * span;
  const ySlot = clamp(span * slotFraction, clearance, span - clearance);
  const lo = ySlot - slotWidth / 2, hi = ySlot + slotWidth / 2;
  const innerLimit = star ? a + (s - a) * hi / s : Math.max(hi, h);
  const rootX = s - Math.min(s * slitDepth, .8 * (s - innerLimit));

  const axis = new Vector2(h, 0), diag = new Vector2(h, h);
  const e = new Vector2(s, 0), c = new Vector2(s, s);
  const junction = star ? new Vector2(a, 0) : new Vector2(a, a);
  const q = new Vector2(s, a);
  const slot = [new Vector2(s, lo), new Vector2(rootX, lo), new Vector2(rootX, hi), new Vector2(s, hi)];
  const holeEnd = h > 0 ? [diag] : [];
  const facets = star ? [
    { loop: [axis, junction, c, ...holeEnd], map: fold.inner },
    { loop: [junction, e, ...slot, c], map: fold.outer },
  ] : [
    { loop: [axis, e, ...slot, q, junction, ...holeEnd], map: fold.inner },
    { loop: [junction, q, c], map: fold.outer },
  ];

  const points: Vector2[] = [], folded: Vector3[] = [], faces: number[] = [];
  const indices = new Map<string, number>();
  const openEdges = new Map<string, [number, number]>();
  const scores: Line2D[] = [];
  let labelBox: OrigamiLabelBox = { center: new Vector2(), halfHeight: h > 0 ? 0 : .13 * s };
  for (const { loop, map } of facets) {
    const triangles = ShapeUtils.triangulateShape(loop, []);
    const posed = loop.map(map);
    if (h > 0) for (const [i, j, k] of triangles) {
      const box = triangleLabelBox(loop[i], loop[j], loop[k]);
      if (box.halfHeight > labelBox.halfHeight) labelBox = box;
    }
    for (let sector = 0; sector < 8; sector++) {
      const ids = loop.map((p, i) => {
        const flat = symmetry(p.x, p.y, sector), key = flat.x + ',' + flat.y;
        let id = indices.get(key);
        if (id === undefined) {
          id = points.push(flat) - 1;
          indices.set(key, id);
          const xy = symmetry(posed[i].x, posed[i].y, sector);
          folded.push(new Vector3(xy.x, xy.y, posed[i].z));
        }
        return id;
      });
      for (const [i, j, k] of triangles) {
        if (sector % 2) faces.push(ids[k], ids[j], ids[i]);
        else faces.push(ids[i], ids[j], ids[k]);
      }
      // A shared facet edge is a score. Every unpaired edge is an actual cut.
      if (sector % 2) ids.reverse();
      ids.forEach((from, i) => {
        const to = ids[(i + 1) % ids.length], key = Math.min(from, to) + ':' + Math.max(from, to);
        if (openEdges.delete(key)) {
          scores.push({ x1: points[from].x, y1: points[from].y, x2: points[to].x, y2: points[to].y });
        } else openEdges.set(key, [from, to]);
      });
    }
  }
  const next = new Map(openEdges.values());
  let outer: Vector2[] = [];
  const holes: Vector2[][] = [];
  while (next.size) {
    const start = next.keys().next().value!;
    const loop: Vector2[] = [];
    let i = start;
    do {
      loop.push(points[i]);
      const to = next.get(i)!;
      next.delete(i);
      i = to;
    } while (i !== start);
    if (signedArea(loop) > 0) outer = loop;
    else holes.push(loop);
  }

  const root = (star ? fold.outer : fold.inner)(new Vector2(rootX, ySlot));
  const sites = Array.from({ length: 4 }, (_, k) => {
    const side = (y: number) => {
      const xy = symmetry(root.x, y, 2 * k);
      return new Vector3(xy.x, xy.y, root.z);
    };
    const pair = { left: side(root.y), right: side(-root.y) };
    return { arm: pair, portal: pair };
  });
  return { mesh: { points, faces }, folded, outer, holes, scores, radius, holeRadius: h,
    labelBox, sites, pitchFactor: Math.max(.350001, 2 * root.x / radius), twist: 0 };
}
