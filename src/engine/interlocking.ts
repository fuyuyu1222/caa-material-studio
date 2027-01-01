import { ShapeUtils, Vector2, Vector3 } from 'three';
import type { DesignState, InterlockingPattern, LaserPart2D, Part3DMeshData } from '../types/design';
import { bounded, meshPart, newLaserPart, normalizePart, signedArea, thickenSheet } from './geometry';
import { createSurfaceEvaluator, type SurfaceEvaluator } from './surfaces';

type Group = 'A' | 'B';
type Triangle = [Vector3, Vector3, Vector3];
type Span = { low: number; high: number };
const EPS = 1e-8;
const key = (p: Vector2) => Math.round(p.x * 1e6) + ',' + Math.round(p.y * 1e6);

function cell(points: Vector2[], cut = false) {
  const x = points.map(p => p.x), y = points.map(p => p.y);
  const normals = points.map((p, i) => {
    const q = points[(i + 1) % points.length];
    return new Vector2(p.y - q.y, q.x - p.x).normalize();
  });
  return {
    points, normals, cut,
    minX: Math.min(...x), maxX: Math.max(...x),
    minY: Math.min(...y), maxY: Math.max(...y),
  };
}

type Cell = ReturnType<typeof cell>;

function slice(
  triangles: Triangle[],
  group: Group,
  at: number,
  depth: number,
  depthModulator?: (alongCoord: number, yCoord: number) => number,
) {
  const axis = group === 'A' ? 'x' : 'z', along = group === 'A' ? 'z' : 'x';
  const cells: Cell[] = [], samples: Vector2[] = [], segments = new Set<string>();
  const joins = new Map<string, { center: Vector2; rim: Map<string, Vector2> }>();
  function intersect(p: Vector3, q: Vector3) {
    const t = (at - p[axis]) / (q[axis] - p[axis]);
    return new Vector2(p[along] + t * (q[along] - p[along]), p.y + t * (q.y - p.y));
  }
  function end(p: Vector2, n: Vector2) {
    const k = key(p), join = joins.get(k) ?? { center: p, rim: new Map<string, Vector2>() };
    const l = p.clone().add(n), r = p.clone().sub(n);
    join.rim.set(key(l), l); join.rim.set(key(r), r); joins.set(k, join);
    return [l, r];
  }
  for (const [a, b, c] of triangles) {
    const sa = a[axis] < at, sb = b[axis] < at, sc = c[axis] < at;
    if (sa === sb && sb === sc) continue;
    const [p, q, r] = sa === sb ? [c, a, b] : sb === sc ? [a, b, c] : [b, c, a];
    const start = intersect(p, q), finish = intersect(p, r);
    const ka = key(start), kb = key(finish), edge = ka < kb ? ka + ':' + kb : kb + ':' + ka;
    if (ka === kb || segments.has(edge)) continue;
    segments.add(edge);
    const mid = start.clone().lerp(finish, 0.5);
    const localDepth = depthModulator ? depthModulator(mid.x, mid.y) : depth;
    const n = new Vector2(start.y - finish.y, finish.x - start.x).normalize().multiplyScalar(localDepth / 2);
    const [al, ar] = end(start, n), [bl, br] = end(finish, n);
    cells.push(cell([ar, br, bl, al]));
    samples.push(mid);
  }
  for (const { center, rim } of joins.values()) {
    if (rim.size < 3) continue;
    const angle = (p: Vector2) => Math.atan2(p.y - center.y, p.x - center.x);
    const loop = [...rim.values()].sort((a, b) => angle(a) - angle(b));
    if (signedArea(loop) > EPS) cells.push(cell(loop));
  }
  return {
    group,
    at,
    cells,
    samples,
    cuts: [] as Cell[],
    ticks: [] as LaserPart2D['scoreLines'],
  };
}

type Rib = ReturnType<typeof slice>;

function spans(cells: Cell[], x: number, halfWidth: number) {
  const left = x - halfWidth, right = x + halfWidth, intervals: Span[] = [];
  for (const c of cells) {
    if (c.maxX < left || c.minX > right) continue;
    let low = Infinity, high = -Infinity;
    function include(y: number) { low = Math.min(low, y); high = Math.max(high, y); }
    for (let i = 0; i < c.points.length; i++) {
      const p = c.points[i], q = c.points[(i + 1) % c.points.length];
      if (p.x >= left && p.x <= right) include(p.y);
      for (const side of [left, right]) if ((p.x < side) !== (q.x < side)) {
        include(p.y + (q.y - p.y) * ((side - p.x) / (q.x - p.x)));
      }
    }
    if (high - low > EPS) intervals.push({ low, high });
  }
  const merged: Span[] = [];
  for (const interval of intervals.sort((a, b) => a.low - b.low)) {
    const last = merged[merged.length - 1];
    if (last && interval.low <= last.high + EPS) last.high = Math.max(last.high, interval.high);
    else merged.push(interval);
  }
  return merged;
}

function overlaps(a: Span[], b: Span[]) {
  const result: Span[] = [];
  for (const p of a) for (const q of b) {
    const low = Math.max(p.low, q.low), high = Math.min(p.high, q.high);
    if (high - low > EPS) result.push({ low, high });
  }
  return result;
}

function notch(rib: Rib, x: number, width: number, low: number, high: number, tick: number) {
  const l = x - width / 2, r = x + width / 2;
  rib.cuts.push(cell([new Vector2(l, low), new Vector2(r, low), new Vector2(r, high), new Vector2(l, high)], true));
  const seat = rib.group === 'A' ? low : high;
  rib.ticks.push({ x1: x, y1: seat, x2: x, y2: seat + tick });
}

function mate(a: Rib, b: Rib, width: number, thickness: number) {
  const half = Math.min(width, thickness) / 2;
  const contact = overlaps(spans(a.cells, b.at, half), spans(b.cells, a.at, half));
  if (!contact.length) return;
  const centers = overlaps(spans(a.cells, b.at, 0), spans(b.cells, a.at, 0));
  const joints = contact.flatMap(range => {
    const hits = centers.filter(hit => hit.low < range.high && hit.high > range.low);
    return hits.length ? hits : [range];
  });
  const mouthsA = spans(a.cells, b.at, width / 2), mouthsB = spans(b.cells, a.at, width / 2);

  joints.forEach(({ low, high }, i) => {
    const seat = (low + high) / 2, tick = Math.min(3, (high - low) / 4);
    const upper = mouthsA.find(s => s.low <= seat && s.high >= seat);
    const lower = mouthsB.find(s => s.low <= seat && s.high >= seat);
    if (!upper || !lower) return;
    const next = joints[i + 1], prev = joints[i - 1];
    notch(a, b.at, width, seat, Math.min(upper.high + 1, next ? (high + next.low) / 2 : Infinity), -tick);
    notch(b, a.at, width, Math.max(lower.low - 1, prev ? (prev.high + low) / 2 : -Infinity), seat, tick);
  });
}

function clipEdge(a: Vector2, b: Vector2, c: Cell) {
  let from = 0, to = 1, sides = 3;
  for (let i = 0; i < c.points.length; i++) {
    const p = c.points[i], n = c.normals[i];
    let da = (a.x - p.x) * n.x + (a.y - p.y) * n.y;
    let db = (b.x - p.x) * n.x + (b.y - p.y) * n.y;
    if (Math.abs(da) < EPS) da = 0;
    if (Math.abs(db) < EPS) db = 0;
    if (da < 0 && db < 0) return;
    if (da === 0 && db === 0) sides &= (a.y - b.y) * n.x + (b.x - a.x) * n.y >= 0 ? 1 : 2;
    else if (da < 0) from = Math.max(from, da / (da - db));
    else if (db < 0) to = Math.min(to, da / (da - db));
    if (to <= from) return;
  }
  return { from, to, sides: c.cut ? sides << 2 : sides };
}

function contours(cells: Cell[]) {
  const nodes = new Map<string, { p: Vector2; next: Set<string> }>();
  function node(p: Vector2) {
    const k = key(p);
    if (!nodes.has(k)) nodes.set(k, { p, next: new Set() });
    return k;
  }
  for (const c of cells) {
    const neighbors = cells.filter(d => d.minX <= c.maxX + EPS && d.maxX >= c.minX - EPS &&
      d.minY <= c.maxY + EPS && d.maxY >= c.minY - EPS);
    c.points.forEach((a, i) => {
      const b = c.points[(i + 1) % c.points.length];
      const events: { t: number; sides: number; delta: number }[] = [];
      for (const d of neighbors) {
        const hit = d === c ? { from: 0, to: 1, sides: c.cut ? 4 : 1 } : clipEdge(a, b, d);
        if (hit) events.push({ t: hit.from, sides: hit.sides, delta: 1 }, { t: hit.to, sides: hit.sides, delta: -1 });
      }
      events.sort((p, q) => p.t - q.t);
      const count = [0, 0, 0, 0];
      for (let j = 0; j + 1 < events.length; j++) {
        const { t, sides, delta } = events[j], end = events[j + 1].t;
        for (let side = 0; side < 4; side++) if (sides & (1 << side)) count[side] += delta;
        const left = count[0] > 0 && !count[2], right = count[1] > 0 && !count[3];
        if (left === right || end - t < 1e-12) continue;
        const u = node(a.clone().lerp(b, left ? t : end)), v = node(a.clone().lerp(b, left ? end : t));
        if (u !== v) nodes.get(u)!.next.add(v);
      }
    });
  }
  const loops: Vector2[][] = [];
  for (const [start, first] of nodes) while (first.next.size) {
    const loop: Vector2[] = [];
    let here = start;
    do {
      const { p, next } = nodes.get(here)!;
      let exit = next.values().next().value;
      if (exit === undefined) break;
      if (next.size > 1 && loop.length) {
        const incoming = p.clone().sub(loop[loop.length - 1]);
        let best = -Infinity;
        for (const k of next) {
          const out = nodes.get(k)!.p.clone().sub(p), turn = Math.atan2(incoming.cross(out), incoming.dot(out));
          if (turn > best) { best = turn; exit = k; }
        }
      }
      loop.push(p); next.delete(exit); here = exit;
    } while (here !== start);
    if (here !== start || loop.length < 3) continue;
    const corners = loop.filter((p, i) => {
      const a = loop[(i + loop.length - 1) % loop.length], b = loop[(i + 1) % loop.length];
      return Math.abs((p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x)) > EPS * a.distanceTo(b);
    });
    if (corners.length >= 3 && Math.abs(signedArea(corners)) > EPS) loops.push(corners);
  }
  return loops;
}

function contains(loop: Vector2[], p: Vector2) {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i], b = loop[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < a.x + (p.y - a.y) * (b.x - a.x) / (b.y - a.y)) inside = !inside;
  }
  return inside;
}

function clearance(p: Vector2, loops: Vector2[][]) {
  let distance = Infinity;
  for (const loop of loops) for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[j], b = loop[i], dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
    distance = Math.min(distance, (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2);
  }
  return Math.sqrt(distance);
}

function circleLoop(cx: number, cy: number, radius: number) {
  return Array.from({ length: 32 }, (_, j) => {
    const t = -2 * Math.PI * j / 32;
    return new Vector2(cx + radius * Math.cos(t), cy + radius * Math.sin(t));
  });
}

/** Earcut can bridge aligned slots/holes with one long triangle edge opposite two
 * short edges. Split those T-junctions before thickenSheet identifies free edges,
 * otherwise it extrudes a spurious internal wall along the bridge. */
function conformSkin(vertices: Vector2[], loops: Vector2[][], triangles: number[][]) {
  const n = vertices.length, edge = (a: number, b: number) => Math.min(a, b) * n + Math.max(a, b);
  const rim = new Set<number>(), free = new Map<number, [number, number]>();
  let base = 0;
  for (const loop of loops) {
    for (let i = 0; i < loop.length; i++) rim.add(edge(base + i, base + (i + 1) % loop.length));
    base += loop.length;
  }
  const faces = triangles.filter(([a, b, c]) => {
    const ab = vertices[b].clone().sub(vertices[a]), ac = vertices[c].clone().sub(vertices[a]);
    return Math.abs(ab.cross(ac)) > EPS * Math.max(ab.length(), ac.length());
  });
  for (const face of faces) for (let i = 0; i < 3; i++) {
    const a = face[i], b = face[(i + 1) % 3], k = edge(a, b);
    if (!free.delete(k)) free.set(k, [Math.min(a, b), Math.max(a, b)]);
  }
  const splits = new Map<number, number[]>();
  for (const [k, [a, b]] of free) {
    if (rim.has(k)) continue;
    const line = vertices[b].clone().sub(vertices[a]), len = line.length();
    const middle: { i: number; t: number }[] = [];
    vertices.forEach((v, i) => {
      if (i === a || i === b) return;
      const delta = v.clone().sub(vertices[a]), t = delta.dot(line) / len;
      if (t > EPS && t < len - EPS && Math.abs(delta.cross(line)) <= EPS * len) middle.push({ i, t });
    });
    if (middle.length) splits.set(k, middle.sort((p, q) => p.t - q.t).map(p => p.i));
  }
  if (!splits.size) return faces;
  return faces.flatMap(face => {
    const perimeter: number[] = [];
    for (let i = 0; i < 3; i++) {
      const a = face[i], b = face[(i + 1) % 3], extra = splits.get(edge(a, b));
      perimeter.push(a);
      if (extra) perimeter.push(...(a < b ? extra : [...extra].reverse()));
    }
    if (perimeter.length === 3) return [face];
    const center = vertices[face[0]].clone().add(vertices[face[1]]).add(vertices[face[2]]).divideScalar(3);
    const index = vertices.push(center) - 1;
    return perimeter.map((a, i) => [a, perimeter[(i + 1) % perimeter.length], index]);
  });
}

function buildRib(
  rib: Rib,
  id: string,
  thickness: number,
  depth: number,
  lighten: boolean,
  to3D: (p: Vector2) => Vector3,
  stockPiece?: Pick<Stock, 'circles'>,
  shingleOutline?: Vector2[][],
) {
  const step = rib.group === 'A' ? 1 : 2, part = newLaserPart(id, rib.group, step);
  const loops = shingleOutline ?? contours([...rib.cells, ...rib.cuts]);
  const regions = loops.filter(loop => signedArea(loop) > 0).sort((a, b) => signedArea(a) - signedArea(b))
    .map(outer => ({ outer, holes: [] as Vector2[][] }));
  for (const hole of loops.filter(loop => signedArea(loop) < 0)) {
    regions.find(region => contains(region.outer, hole[0]))?.holes.push(hole);
  }
  const points: Vector3[] = [], faces: number[] = [];
  for (const { outer, holes } of regions) {
    part.cutPolygons.push(outer); part.cutHoles.push(...holes);
    for (const circle of stockPiece?.circles ?? []) {
      const { cx, cy, r } = circle, p = new Vector2(cx, cy);
      if (contains(outer, p) && !holes.some(h => contains(h, p)) && clearance(p, [outer, ...holes]) > r) {
        part.cutCircles.push(circle);
        holes.push(circleLoop(cx, cy, r));
      }
    }
    const edges = [outer, ...holes];
    const candidates = rib.samples.filter(p => contains(outer, p) && !holes.some(h => contains(h, p)))
      .map(p => ({ p, room: clearance(p, edges) })).sort((a, b) => b.room - a.room);
    let mark = candidates[0];
    if (!mark || mark.room < EPS) {
      const vertices = edges.flat();
      for (const [a, b, c] of ShapeUtils.triangulateShape(outer, holes)) {
        const p = vertices[a].clone().add(vertices[b]).add(vertices[c]).divideScalar(3), room = clearance(p, edges);
        if (!mark || room > mark.room) mark = { p, room };
      }
    }
    if (!mark) continue;
    const size = Math.min(2.8, mark.room / (1 + id.length * 0.4));
    part.engraveTexts.push({ x: mark.p.x - size * id.length * 0.3, y: mark.p.y - size * 0.3, text: id, size });

    if (lighten) {
      const radius = Math.min(7, depth * 0.19), margin = Math.max(thickness, depth * 0.12);
      const placed: Vector2[] = [];
      for (const { p, room } of candidates) {
        if (room < radius + margin || p.distanceTo(mark.p) < radius + size * id.length ||
          placed.some(q => p.distanceTo(q) < Math.max(depth * 0.9, 2 * radius + margin))) continue;
        placed.push(p);
        part.cutCircles.push({ cx: p.x, cy: p.y, r: radius });
        holes.push(circleLoop(p.x, p.y, radius));
      }
    }
    const base = points.length;
    const triangles = ShapeUtils.triangulateShape(outer, holes), rings = [outer, ...holes], vertices = rings.flat();
    const skin = stockPiece ? conformSkin(vertices, rings, triangles) : triangles;
    for (const face of skin) for (const k of face) faces.push(base + k);
    for (const p of vertices) points.push(to3D(p));
  }
  if (!faces.length) return;
  part.scoreLines.push(...rib.ticks);
  return { flat: normalizePart(part), mesh: meshPart(id, rib.group, step, thickenSheet(points, faces, thickness, !!shingleOutline)) };
}

function rotateY(v: Vector3, angle: number): Vector3 {
  const c = Math.cos(angle), s = Math.sin(angle);
  return new Vector3(v.x * c + v.z * s, v.y, -v.x * s + v.z * c);
}

/** Build planar surface triangles once for slicing engines. */
function sampleSurfaceTriangles(evaluator: SurfaceEvaluator, nu = 76, nv = 52): Triangle[] {
  const triangles: Triangle[] = [];
  const grid = Array.from({ length: nu + 1 }, (_, i) =>
    Array.from({ length: nv + 1 }, (_, j) => evaluator.pointAt(i / nu, j / nv)));
  for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
    const a = grid[i][j], b = grid[i + 1][j], c = grid[i][j + 1], d = grid[i + 1][j + 1];
    triangles.push([a, b, c], [b, d, c]);
  }
  return triangles;
}

type Stock = {
  id: string; rib: Rib; mates: Set<Stock>; circles: LaserPart2D['cutCircles'];
};

function stock(id: string, group: Group, at: number): Stock {
  return { id, rib: { at, group, cells: [], cuts: [], ticks: [], samples: [] }, mates: new Set(), circles: [] };
}

function connect(a: Stock, b: Stock) {
  a.mates.add(b);
  b.mates.add(a);
}

function addConvexPatch(rib: Rib, pts: Vector2[]) {
  const area = signedArea(pts);
  if (Math.abs(area) > EPS) rib.cells.push(cell(area > 0 ? pts : [...pts].reverse()));
}

function addQuadTriangles(rib: Rib, a: Vector2, b: Vector2, c: Vector2, d: Vector2) {
  addConvexPatch(rib, [a, b, c]);
  addConvexPatch(rib, [a, c, d]);
}

function makeSlotCut(start: Vector2, end: Vector2, width: number) {
  const along = end.clone().sub(start).normalize();
  const side = new Vector2(-along.y, along.x).multiplyScalar(width / 2);
  return cell([start.clone().sub(side), end.clone().sub(side), end.clone().add(side), start.clone().add(side)], true);
}

function cutsOverlap(cut: Cell, existingCuts: Cell[]) {
  for (const existing of existingCuts) {
    if (cut.points.some((p, i) => clipEdge(p, cut.points[(i + 1) % 4], existing)) ||
      contains(cut.points, existing.points[0]) || contains(existing.points, cut.points[0])) return true;
  }
  return false;
}

function intersectCellsHoriz(cells: Cell[], y: number): Span[] {
  const intervals: Span[] = [];
  for (const c of cells) {
    if (c.maxY < y - EPS || c.minY > y + EPS) continue;
    let low = Infinity, high = -Infinity;
    for (let i = 0; i < c.points.length; i++) {
      const p = c.points[i], q = c.points[(i + 1) % c.points.length];
      if (Math.abs(p.y - y) <= EPS) { low = Math.min(low, p.x); high = Math.max(high, p.x); }
      if ((p.y < y) !== (q.y < y)) {
        const x = p.x + (q.x - p.x) * ((y - p.y) / (q.y - p.y));
        low = Math.min(low, x); high = Math.max(high, x);
      }
    }
    if (high - low > EPS) intervals.push({ low, high });
  }
  const merged: Span[] = [];
  for (const iv of intervals.sort((a, b) => a.low - b.low)) {
    const last = merged[merged.length - 1];
    if (last && iv.low <= last.high + 1e-4) last.high = Math.max(last.high, iv.high);
    else merged.push(iv);
  }
  return merged;
}

function buildFishScaleOutline(w: number, hBack: number, hFront: number): Vector2[] {
  // Iconic pointed fish-scale / willow-leaf shield with broad solid cheeks at the tucked-under root.
  const pts: [number, number][] = [
    [0.54 * w, -hBack],
    [0.84 * w, -0.58 * hBack],
    [1.00 * w, -0.04 * hFront],
    [0.95 * w, 0.14 * hFront],
    [0.64 * w, 0.56 * hFront],
    [0.24 * w, 0.86 * hFront],
    [0, hFront],
    [-0.24 * w, 0.86 * hFront],
    [-0.64 * w, 0.56 * hFront],
    [-0.95 * w, 0.14 * hFront],
    [-1.00 * w, -0.04 * hFront],
    [-0.84 * w, -0.58 * hBack],
    [-0.54 * w, -hBack],
  ];
  return pts.map(([x, y]) => new Vector2(x, y));
}

function sampleCurveAtAxis(pts: Vector2[], targetX: number): number | undefined {
  let bestY: number | undefined;
  let bestDist = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const lo = Math.min(a.x, b.x), hi = Math.max(a.x, b.x);
    if (targetX >= lo - 1e-5 && targetX <= hi + 1e-5) {
      const t = Math.abs(b.x - a.x) < EPS ? 0.5 : Math.max(0, Math.min(1, (targetX - a.x) / (b.x - a.x)));
      return a.y + (b.y - a.y) * t;
    }
    const mid = (a.x + b.x) / 2;
    const dist = Math.abs(mid - targetX);
    if (dist < bestDist) { bestDist = dist; bestY = (a.y + b.y) / 2; }
  }
  return bestY;
}

type ShingleSpine = {
  index: number;
  u: number;
  piece: Stock;
  origin: Vector3;
  ax: Vector3;
  ay: Vector3;
  planeNormal: Vector3;
  project: (p: Vector3) => Vector2;
  lift: (v: Vector2) => Vector3;
  world: (p: Vector2) => Vector3;
  spineDepth: number;
  flipNormal: boolean;
  outerCurve: Vector2[];
  maxLoops: number;
  pedestalR?: number;
  pedestalTopY?: number;
};

type RailJoint = {
  pIn3D: Vector3;
  pOut3D: Vector3;
  pSeat3D: Vector3;
  dir3D: Vector3;
  spineIndex: number;
};

/**
 * 90°-orthogonal sawtooth-spine + backbone-rail + staggered fish-scale generator.
 * Every single joint (R ↔ S skeleton and S ↔ SC fish scale) meets at strictly 90°
 * so standard vertical 2D laser cutting needs zero bevel sanding and stands solidly.
 */
function shingleScales(evaluator: SurfaceEvaluator, surfaceType: DesignState['surface']['type'],
  columns: number, rows: number, slot: number, thickness: number, depth: number, lighten: boolean) {
  const periodicU = surfaceType === 'mobius', periodicV = surfaceType === 'torus';
  const us = Array.from({ length: columns }, (_, c) =>
    periodicU ? c / columns : (periodicV ? 0.04 + 0.92 * c / (columns - 1) : 0.06 + 0.88 * c / (columns - 1)));
  const basePitch = bounded(18 + (depth - 14) * 0.22, 16, 28, 22) * Math.PI / 180;

  // 1. Build orthogonal planar spines S1..S_columns (Group A)
  const spines: ShingleSpine[] = us.map((u, c) => {
    const sampleCount = periodicV ? 48 : 32;
    const samples = Array.from({ length: periodicV ? sampleCount : sampleCount + 1 }, (_, k) =>
      evaluator.samplePoint(u, k / sampleCount));
    const centroid = samples.reduce((acc, s) => acc.add(s.pos), new Vector3()).divideScalar(samples.length);
    const meanDu = samples.reduce((acc, s) => acc.add(s.du), new Vector3());

    let origin: Vector3, ax: Vector3, ay: Vector3, planeNormal: Vector3;
    if (surfaceType === 'saddle') {
      planeNormal = new Vector3(1, 0, 0);
      origin = new Vector3(centroid.x, 0, 0);
      ax = new Vector3(0, 0, 1);
      ay = new Vector3(0, 1, 0);
    } else if (surfaceType === 'torus') {
      planeNormal = new Vector3(meanDu.x, meanDu.y, 0);
      if (planeNormal.lengthSq() < EPS) planeNormal.set(1, 0, 0);
      planeNormal.normalize();
      ay = new Vector3(0, 0, 1);
      ax = ay.clone().cross(planeNormal).normalize();
      if (samples[0].pos.clone().sub(centroid).dot(ax) < 0) {
        planeNormal.negate();
        ax.negate();
      }
      origin = centroid.clone();
    } else {
      // mobius: strictly vertical radial planes containing global Y so horizontal XZ ring R1 meets all spines at 90°
      planeNormal = new Vector3(meanDu.x, 0, meanDu.z);
      if (planeNormal.lengthSq() < EPS) {
        const angle = 2 * Math.PI * u;
        planeNormal.set(-Math.sin(angle), 0, Math.cos(angle));
      }
      planeNormal.normalize();
      ay = new Vector3(0, 1, 0);
      ax = ay.clone().cross(planeNormal).normalize();
      if (ax.x * centroid.x + ax.z * centroid.z < 0) {
        planeNormal.negate();
        ax.negate();
      }
      origin = new Vector3(centroid.x, 0, centroid.z);
    }

    const project = (p: Vector3) => {
      const d = p.clone().sub(origin);
      return new Vector2(d.dot(ax), d.dot(ay));
    };
    const lift = (v: Vector2) => ax.clone().multiplyScalar(v.x).addScaledVector(ay, v.y);
    const world = (p: Vector2) => lift(p).add(origin);
    const piece = stock(`S${c + 1}`, 'A', u);
    const outerCurve = samples.map(s => project(s.pos));
    let spineDepth = bounded(depth, Math.max(thickness * 4.2, 13), 42, 22);
    let flipNormal = false;
    let maxLoops = 1;
    let pedestalR: number | undefined;
    let pedestalTopY: number | undefined;

    if (surfaceType === 'torus') {
      const c2 = outerCurve.reduce((acc, p) => acc.add(p), new Vector2()).divideScalar(outerCurve.length);
      const radii = outerCurve.map(p => p.distanceTo(c2));
      const minR = Math.min(...radii);
      spineDepth = bounded(depth, Math.max(thickness * 4, 12), Math.max(12, minR * 1.4), 20);
      const hollow = minR > spineDepth * 1.32 && minR - spineDepth >= 6;
      maxLoops = hollow ? 2 : 1;
      for (let k = 0; k < outerCurve.length; k++) {
        const a = outerCurve[k], b = outerCurve[(k + 1) % outerCurve.length];
        if (hollow) {
          const ia = c2.clone().addScaledVector(a.clone().sub(c2), 1 - spineDepth / Math.max(EPS, a.distanceTo(c2)));
          const ib = c2.clone().addScaledVector(b.clone().sub(c2), 1 - spineDepth / Math.max(EPS, b.distanceTo(c2)));
          addQuadTriangles(piece.rib, ia, a, b, ib);
          if (k % 4 === 0) piece.rib.samples.push(a.clone().lerp(ia, 0.5));
        } else {
          addConvexPatch(piece.rib, [c2, a, b]);
          if (k % 4 === 0) piece.rib.samples.push(a.clone().lerp(c2, 0.45));
        }
      }
      if (!hollow) piece.rib.samples.push(c2);
    } else if (surfaceType === 'saddle') {
      spineDepth = bounded(depth, Math.max(thickness * 4.5, 14), 46, 24);
      for (let k = 0; k + 1 < outerCurve.length; k++) {
        const a = outerCurve[k], b = outerCurve[k + 1];
        const ba = new Vector2(a.x, a.y - spineDepth), bb = new Vector2(b.x, b.y - spineDepth);
        addQuadTriangles(piece.rib, ba, bb, b, a);
        if (k % 3 === 0) piece.rib.samples.push(a.clone().lerp(bb, 0.5));
      }
    } else {
      // mobius: orient normal consistently upward/outward so all scales sit visibly on top/outside
      spineDepth = bounded(depth, Math.max(thickness * 4, 13), 30, 18);
      const meanN2 = samples.reduce((acc, s) => acc.add(new Vector2(s.normal.dot(ax), s.normal.dot(ay))), new Vector2()).normalize();
      if (meanN2.y < -0.15 || (Math.abs(meanN2.y) <= 0.15 && meanN2.x < 0)) flipNormal = true;
      const normals2 = samples.map(s => {
        const n = new Vector2(s.normal.dot(ax), s.normal.dot(ay));
        if (flipNormal) n.negate();
        if (n.lengthSq() < EPS) n.set(0, 1);
        return n.normalize();
      });
      for (let k = 0; k + 1 < outerCurve.length; k++) {
        const a = outerCurve[k], b = outerCurve[k + 1];
        const ba = a.clone().addScaledVector(normals2[k], -spineDepth);
        const bb = b.clone().addScaledVector(normals2[k + 1], -spineDepth);
        addQuadTriangles(piece.rib, ba, bb, b, a);
        if (k % 3 === 0) piece.rib.samples.push(a.clone().lerp(bb, 0.5));
      }
      const midIdx = Math.floor(outerCurve.length / 2);
      const midPt = outerCurve[midIdx];
      const midBot = midPt.clone().addScaledVector(normals2[midIdx], -spineDepth);
      pedestalR = (midPt.x + midBot.x) / 2;
      pedestalTopY = Math.min(midPt.y, midBot.y) + Math.min(spineDepth * 0.45, 7);
    }

    return {
      index: c, u, piece, origin, ax, ay, planeNormal,
      project, lift, world, spineDepth, flipNormal, outerCurve, maxLoops, pedestalR, pedestalTopY,
    };
  });

  // 2. Build orthogonal Backbone Rail(s) R1..Rm (Group A) and cut exact 90° R ↔ S half-lap joints FIRST
  const rails: { piece: Stock; to3D: (p: Vector2) => Vector3 }[] = [];

  if (surfaceType === 'saddle') {
    let zMin = -Infinity, zMax = Infinity;
    for (const sp of spines) {
      const xs = sp.outerCurve.map(p => p.x);
      zMin = Math.max(zMin, Math.min(...xs));
      zMax = Math.min(zMax, Math.max(...xs));
    }
    const zMid = (zMin + zMax) / 2;
    const halfZ = Math.max(0, (zMax - zMin) / 2);
    const zStations = halfZ > 20 ? [zMid - halfZ * 0.42, zMid + halfZ * 0.42] : [zMid];
    const spineDepth = spines[0].spineDepth;
    const railInset = Math.min(spineDepth * 0.18, 4);

    zStations.forEach((zm, m) => {
      const rail = stock(`R${m + 1}`, 'A', zm);
      const to3D = (p: Vector2) => new Vector3(p.x, p.y, zm);
      const railPts: Vector2[] = [];
      const uSteps = 44;
      for (let k = 0; k <= uSteps; k++) {
        const u = k / uSteps;
        const curve = Array.from({ length: 25 }, (_, j) => {
          const p = evaluator.pointAt(u, j / 24);
          return new Vector2(p.z, p.y);
        });
        const yTop = sampleCurveAtAxis(curve, zm);
        const xVal = evaluator.pointAt(u, 0.5).x;
        if (yTop !== undefined) railPts.push(new Vector2(xVal, yTop));
      }
      // Ensure rail passes strictly through each spine's exact (x_c, yTop)
      const stations = spines.map(sp => {
        const yTop = sampleCurveAtAxis(sp.outerCurve, zm) ?? sp.outerCurve[Math.floor(sp.outerCurve.length / 2)].y;
        return { sp, x: sp.origin.x, yTop };
      });
      const allPts = [...railPts, ...stations.map(s => new Vector2(s.x, s.yTop))].sort((a, b) => a.x - b.x);
      const dedup: Vector2[] = [];
      for (const p of allPts) if (!dedup.length || p.x - dedup[dedup.length - 1].x > 0.5) dedup.push(p);
      for (let k = 0; k + 1 < dedup.length; k++) {
        const a = dedup[k], b = dedup[k + 1];
        addQuadTriangles(rail.rib,
          new Vector2(a.x, a.y - spineDepth), new Vector2(b.x, b.y - spineDepth),
          new Vector2(b.x, b.y - railInset), new Vector2(a.x, a.y - railInset));
        if (k % 4 === 0) rail.rib.samples.push(new Vector2((a.x + b.x) / 2, (a.y + b.y) / 2 - (spineDepth + railInset) / 2));
      }
      for (const { sp, x, yTop } of stations) {
        const yBot = yTop - spineDepth;
        const yHi = yTop - railInset;
        const ySeat = (yBot + yHi) / 2;
        const tick = Math.min(2.2, (yHi - yBot) / 5);
        // Spine slot opens downward from bottom to ySeat; rail slot opens upward from ySeat to top.
        sp.piece.rib.cuts.push(makeSlotCut(new Vector2(zm, yBot - 1.5), new Vector2(zm, ySeat), slot));
        sp.piece.rib.ticks.push({ x1: zm, y1: ySeat, x2: zm, y2: ySeat + tick });
        rail.rib.cuts.push(makeSlotCut(new Vector2(x, yHi + 1.5), new Vector2(x, ySeat), slot));
        rail.rib.ticks.push({ x1: x, y1: ySeat, x2: x, y2: ySeat - tick });
      }
      rails.push({ piece: rail, to3D });
    });
  } else if (surfaceType === 'torus') {
    const zRail = spines.reduce((s, sp) => s + sp.origin.z, 0) / spines.length;
    const joints: RailJoint[] = [];
    let footFloorY = Infinity;
    for (const sp of spines) {
      const yLocal = zRail - sp.origin.z;
      const spansAtZ = intersectCellsHoriz(sp.piece.rib.cells, yLocal);
      if (!spansAtZ.length) continue;
      const innerSpan = spansAtZ[0]; // smallest x = inner arch soffit wall
      const wallW = innerSpan.high - innerSpan.low;
      const railW = Math.min(wallW * 0.88, Math.max(thickness * 4, 18), 24);
      if (railW < Math.max(thickness * 2.2, 6)) continue;
      const xIn = innerSpan.low;
      const xOut = xIn + railW;
      const xSeat = xIn + railW / 2;
      const tick = Math.min(2.0, railW / 5);
      sp.piece.rib.cuts.push(makeSlotCut(new Vector2(xIn - 1.5, yLocal), new Vector2(xSeat, yLocal), slot));
      sp.piece.rib.ticks.push({ x1: xSeat, y1: yLocal, x2: xSeat + tick, y2: yLocal });
      const pIn3D = sp.world(new Vector2(xIn, yLocal));
      const pOut3D = sp.world(new Vector2(xOut, yLocal));
      const pSeat3D = sp.world(new Vector2(xSeat, yLocal));
      joints.push({ pIn3D, pOut3D, pSeat3D, dir3D: sp.ax.clone(), spineIndex: sp.index });
      for (const p of sp.outerCurve) footFloorY = Math.min(footFloorY, sp.world(p).y);
    }
    if (joints.length >= 2) {
      const rail = stock('R1', 'A', zRail);
      const to3D = (p: Vector2) => new Vector3(p.x, p.y, zRail);
      const to2D = (v: Vector3) => new Vector2(v.x, v.y);
      const inPts = joints.map(j => to2D(j.pIn3D));
      const outPts = joints.map(j => to2D(j.pOut3D));
      // Add clean locking tails at both arch feet without crossing or dipping below the end-hoops
      const maxTail = Math.max(thickness * 2.5, 6);
      const addTail = (idx: number, neighborIdx: number, prepend: boolean) => {
        const tIn = inPts[idx].clone().sub(inPts[neighborIdx]).normalize();
        const tOut = outPts[idx].clone().sub(outPts[neighborIdx]).normalize();
        let len = maxTail;
        if (tIn.y < -EPS) len = Math.min(len, Math.max(0, (inPts[idx].y - (footFloorY + 0.5)) / -tIn.y));
        if (tOut.y < -EPS) len = Math.min(len, Math.max(0, (outPts[idx].y - (footFloorY + 0.5)) / -tOut.y));
        if (len < 1.5) return;
        const pIn = inPts[idx].clone().addScaledVector(tIn, len);
        const pOut = outPts[idx].clone().addScaledVector(tOut, len);
        if (prepend) { inPts.unshift(pIn); outPts.unshift(pOut); }
        else { inPts.push(pIn); outPts.push(pOut); }
      };
      addTail(0, 1, true);
      addTail(inPts.length - 1, inPts.length - 2, false);
      for (let k = 0; k + 1 < inPts.length; k++) {
        addQuadTriangles(rail.rib, inPts[k], outPts[k], outPts[k + 1], inPts[k + 1]);
        rail.rib.samples.push(inPts[k].clone().lerp(outPts[k + 1], 0.5));
      }
      for (const j of joints) {
        const seat2 = to2D(j.pSeat3D);
        const out2 = to2D(j.pOut3D);
        const dir2 = out2.clone().sub(seat2).normalize();
        const tick = Math.min(2.0, out2.distanceTo(seat2) * 0.4);
        rail.rib.cuts.push(makeSlotCut(out2.clone().addScaledVector(dir2, 1.5), seat2, slot));
        rail.rib.ticks.push({ x1: seat2.x, y1: seat2.y, x2: seat2.x - dir2.x * tick, y2: seat2.y - dir2.y * tick });
      }
      rails.push({ piece: rail, to3D });
    }
  } else {
    // mobius: horizontal XZ base ring R1 (or 2 overlapping C-arcs if diameter > 370 mm to fit 600×400 bed)
    let minRibbonY = Infinity;
    for (const sp of spines) {
      for (const c of sp.piece.rib.cells) minRibbonY = Math.min(minRibbonY, c.minY);
    }
    const ringPtsCheck = spines.map(sp => sp.world(new Vector2(sp.pedestalR ?? 0, 0)));
    const xsCheck = ringPtsCheck.map(p => p.x), zsCheck = ringPtsCheck.map(p => p.z);
    const pedestalW = Math.max(18, thickness * 4 + 8);
    const spanX = Math.max(...xsCheck) - Math.min(...xsCheck) + pedestalW + 8;
    const spanZ = Math.max(...zsCheck) - Math.min(...zsCheck) + pedestalW + 8;
    const splitRing = Math.max(spanX, spanZ) > 375 && spines.length >= 6;
    const pedestalH = splitRing ? Math.max(24, thickness * 6 + 12) : Math.max(15, thickness * 3.5 + 8);
    const groundY = minRibbonY - Math.max(5, thickness * 1.5 + 2) - pedestalH;
    const railLevels = splitRing
      ? [groundY + pedestalH * 0.34, groundY + pedestalH * 0.68]
      : [groundY + pedestalH * 0.5];

    for (const sp of spines) {
      const rMid = sp.pedestalR ?? 0;
      const topY = Math.max(sp.pedestalTopY ?? minRibbonY, groundY + pedestalH + 3);
      addQuadTriangles(sp.piece.rib,
        new Vector2(rMid - pedestalW / 2, groundY), new Vector2(rMid + pedestalW / 2, groundY),
        new Vector2(rMid + pedestalW / 2, topY), new Vector2(rMid - pedestalW / 2, topY));
      sp.piece.rib.samples.push(new Vector2(rMid, groundY + pedestalH * 0.25));
    }

    const arcGroups: { y: number; indices: number[]; closed: boolean }[] = splitRing
      ? [
          { y: railLevels[0], indices: Array.from({ length: Math.floor(spines.length / 2) + 1 }, (_, k) => k), closed: false },
          { y: railLevels[1], indices: Array.from({ length: spines.length - Math.floor(spines.length / 2) + 1 }, (_, k) => (Math.floor(spines.length / 2) + k) % spines.length), closed: false },
        ]
      : [{ y: railLevels[0], indices: spines.map((_, k) => k), closed: true }];

    arcGroups.forEach((grp, m) => {
      const rail = stock(`R${m + 1}`, 'A', grp.y);
      const to3D = (p: Vector2) => new Vector3(p.x, grp.y, p.y);
      const to2D = (v: Vector3) => new Vector2(v.x, v.z);
      const ringJoints: RailJoint[] = grp.indices.map(idx => {
        const sp = spines[idx];
        const rMid = sp.pedestalR ?? 0;
        const tick = Math.min(2.0, pedestalW / 5);
        sp.piece.rib.cuts.push(makeSlotCut(new Vector2(rMid - pedestalW / 2 - 1.5, grp.y), new Vector2(rMid, grp.y), slot));
        sp.piece.rib.ticks.push({ x1: rMid, y1: grp.y, x2: rMid + tick, y2: grp.y });
        return {
          pIn3D: sp.world(new Vector2(rMid - pedestalW / 2, grp.y)),
          pOut3D: sp.world(new Vector2(rMid + pedestalW / 2, grp.y)),
          pSeat3D: sp.world(new Vector2(rMid, grp.y)),
          dir3D: sp.ax.clone(),
          spineIndex: idx,
        };
      });
      const inPts = ringJoints.map(j => to2D(j.pIn3D));
      const outPts = ringJoints.map(j => to2D(j.pOut3D));
      const segCount = grp.closed ? ringJoints.length : ringJoints.length - 1;
      for (let k = 0; k < segCount; k++) {
        const next = (k + 1) % ringJoints.length;
        addQuadTriangles(rail.rib, inPts[k], outPts[k], outPts[next], inPts[next]);
        rail.rib.samples.push(inPts[k].clone().lerp(outPts[next], 0.5));
      }
      if (!grp.closed && ringJoints.length >= 2) {
        const ext = Math.max(thickness * 2.5, 6);
        const extendEnd = (idx: number, nb: number) => {
          const ti = inPts[idx].clone().sub(inPts[nb]).normalize();
          const to = outPts[idx].clone().sub(outPts[nb]).normalize();
          addQuadTriangles(rail.rib, inPts[idx], outPts[idx], outPts[idx].clone().addScaledVector(to, ext), inPts[idx].clone().addScaledVector(ti, ext));
        };
        extendEnd(0, 1);
        extendEnd(ringJoints.length - 1, ringJoints.length - 2);
      }
      for (const j of ringJoints) {
        const seat2 = to2D(j.pSeat3D);
        const out2 = to2D(j.pOut3D);
        const dir2 = out2.clone().sub(seat2).normalize();
        const tick = Math.min(2.0, out2.distanceTo(seat2) * 0.4);
        rail.rib.cuts.push(makeSlotCut(out2.clone().addScaledVector(dir2, 1.5), seat2, slot));
        rail.rib.ticks.push({ x1: seat2.x, y1: seat2.y, x2: seat2.x - dir2.x * tick, y2: seat2.y - dir2.y * tick });
      }
      rails.push({ piece: rail, to3D });
    });
  }

  // 3. Add sawtooth 90° seats along each spine's outer edge and generate staggered fish scales SC{r}-{c} (Group B)
  const scaleEntries: { piece: Stock; to3D: (p: Vector2) => Vector3; outline: Vector2[][] }[] = [];

  for (const sp of spines) {
    const c = sp.index;
    const rowCount = periodicV ? rows : (c % 2 === 0 ? rows : Math.max(1, rows - 1));
    const vs = Array.from({ length: rowCount }, (_, r) =>
      periodicV
        // (r + 0.25)/rows and (r + 0.75)/rows never equal 0.5 for any integer rows, keeping torus R1 slot 100% clear
        ? (r + (c % 2 === 0 ? 0.25 : 0.75)) / rows
        : (c % 2 === 0
          ? 0.08 + 0.84 * r / Math.max(1, rows - 1)
          : 0.08 + 0.84 * (r + 0.5) / Math.max(1, rows - 1)));

    const anchors = vs.map(v => {
      const s = evaluator.samplePoint(sp.u, v);
      const q = sp.project(s.pos);
      const n = new Vector2(s.normal.dot(sp.ax), s.normal.dot(sp.ay));
      if (sp.flipNormal) n.negate();
      if (surfaceType === 'saddle' && n.y < 0) n.negate();
      if (n.lengthSq() < EPS) n.set(0, 1);
      n.normalize();
      const along = new Vector2(-n.y, n.x);
      const dv2 = new Vector2(s.dv.dot(sp.ax), s.dv.dot(sp.ay));
      if (along.dot(dv2) < 0) along.negate();
      return { v, s, q, n, along };
    });

    for (let r = 0; r < anchors.length; r++) {
      const a = anchors[r];
      const neighbors: number[] = [];
      if (periodicV) {
        neighbors.push(a.q.distanceTo(anchors[(r + 1) % anchors.length].q));
        neighbors.push(a.q.distanceTo(anchors[(r - 1 + anchors.length) % anchors.length].q));
      } else {
        if (r > 0) neighbors.push(a.q.distanceTo(anchors[r - 1].q));
        if (r + 1 < anchors.length) neighbors.push(a.q.distanceTo(anchors[r + 1].q));
      }
      const stepV = neighbors.length ? neighbors.reduce((sum, d) => sum + d, 0) / neighbors.length : 30;
      const adjSpines = [c - 1, c + 1]
        .filter(k => periodicU || (k >= 0 && k < columns))
        .map(k => spines[(k + columns) % columns]);
      const stepU = adjSpines.length
        ? Math.min(...adjSpines.map(o => Math.max(10, a.s.pos.distanceTo(evaluator.pointAt(o.u, a.v)))))
        : 30;

      const minSin = Math.min(0.66, (thickness * 1.45) / Math.max(stepV, 6));
      const localPitch = Math.max(basePitch, Math.asin(minSin));
      const ey2 = a.along.clone().multiplyScalar(Math.cos(localPitch)).addScaledVector(a.n, Math.sin(localPitch)).normalize();
      const sn2 = a.n.clone().multiplyScalar(Math.cos(localPitch)).addScaledVector(a.along, -Math.sin(localPitch)).normalize();

      const slotLen = bounded(Math.min(stepV * 0.36, sp.spineDepth * 0.44), Math.max(thickness * 2.4, 6.5), 14, 9.5);
      const slotSeat = -slotLen * 0.35;
      const slotMouth = slotLen * 0.65;
      const toothPad = Math.max(thickness * 1.35, 3.0);
      const toothDepth = Math.min(sp.spineDepth * 0.62, 11);
      const tickLen = Math.min(1.8, slotLen * 0.24);

      const at2 = (alongS: number, normD: number) => a.q.clone().addScaledVector(ey2, alongS).addScaledVector(sn2, normD);
      const lugPts = [
        at2(-slotLen * 1.05, -toothDepth),
        at2(slotMouth, -toothDepth),
        at2(slotMouth, slot / 2 + toothPad),
        at2(-slotLen * 0.95, slot / 2 + toothPad),
      ];
      const lugArea = signedArea(lugPts);
      if (Math.abs(lugArea) <= EPS) continue;
      const lug = cell(lugArea > 0 ? lugPts : [...lugPts].reverse());
      const spineCut = makeSlotCut(at2(slotMouth + 1.5, 0), at2(slotSeat, 0), slot);
      // Keep a sturdy solid wood bridge (>= max(1.2*t, 3mm)) between any scale slot and the rail slot / adjacent slots
      const bridgeGuard = Math.max(thickness * 1.2, 3.0);
      const paddedCut = makeSlotCut(at2(slotMouth + 1.5, 0), at2(slotSeat - bridgeGuard, 0), slot + 2 * bridgeGuard);
      if (cutsOverlap(paddedCut, sp.piece.rib.cuts) || cutsOverlap(lug, sp.piece.rib.cuts)) continue;

      const nextOutline = contours([...sp.piece.rib.cells, lug, ...sp.piece.rib.cuts, spineCut]);
      const posLoops = nextOutline.filter(loop => signedArea(loop) > EPS);
      const negLoops = nextOutline.filter(loop => signedArea(loop) < -EPS);
      if (posLoops.length !== 1 || negLoops.length > sp.maxLoops - 1 ||
        nextOutline.some(loop => loop.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y)))) continue;

      const spineSeat = at2(slotSeat, 0);
      const spineTip = at2(slotSeat - tickLen, 0);
      if (!contains(posLoops[0], spineTip) || negLoops.some(h => contains(h, spineTip))) continue;

      // Build matching fish scale SC{r+1}-{c+1} strictly perpendicular (90.000°) to spine S{c+1}
      const minW = slot / 2 + Math.max(thickness * 2.2, 4.5);
      const maxW = Math.max(minW, stepU * 0.86 - thickness * 0.6);
      const w = bounded(stepU * 0.68, minW, maxW, Math.max(minW, 14));
      const hBack = Math.max(slotLen * 1.35, Math.abs(slotSeat) + Math.max(thickness * 2.5, 6.5));
      const hFront = Math.max(slotMouth + Math.max(thickness * 3, 9), stepV * 0.84);

      const scaleHull = buildFishScaleOutline(w, hBack, hFront);
      const scaleCut = makeSlotCut(new Vector2(0, -hBack - 1.5), new Vector2(0, slotSeat), slot);
      const scaleOutline = contours([cell(scaleHull), scaleCut]);
      if (scaleOutline.length !== 1 || !(signedArea(scaleOutline[0]) > EPS)) continue;
      const scaleSeat = new Vector2(0, slotSeat);
      const scaleTip = new Vector2(0, slotSeat + tickLen);
      if (!contains(scaleOutline[0], scaleTip)) continue;

      // Commit both halves of the 90° spine-scale joint atomically
      sp.piece.rib.cells.push(lug);
      sp.piece.rib.cuts.push(spineCut);
      sp.piece.rib.ticks.push({ x1: spineSeat.x, y1: spineSeat.y, x2: spineTip.x, y2: spineTip.y });

      const scalePiece = stock(`SC${r + 1}-${c + 1}`, 'B', 0);
      scalePiece.rib.cells.push(cell(scaleHull));
      scalePiece.rib.cuts.push(scaleCut);
      scalePiece.rib.ticks.push({ x1: scaleSeat.x, y1: scaleSeat.y, x2: scaleTip.x, y2: scaleTip.y });
      // Keep label & optional lightening holes strictly in the unbroken exposed front body (never near the slot!)
      for (const fy of [0.22, 0.42, 0.60]) {
        const py = slotMouth + (hFront - slotMouth) * fy;
        if (py > slotSeat + tickLen + 2) scalePiece.rib.samples.push(new Vector2(0, py));
      }
      const scaleOrigin = sp.world(a.q);
      const scaleEx = sp.planeNormal.clone();
      const scaleEy = sp.lift(ey2).normalize();
      const scaleTo3D = (p: Vector2) => scaleOrigin.clone().addScaledVector(scaleEx, p.x).addScaledVector(scaleEy, p.y);
      scaleEntries.push({ piece: scalePiece, to3D: scaleTo3D, outline: scaleOutline });
    }
  }

  // 4. Emit all 2D laser parts & 3D meshes (Group A: R rails + S spines; Group B: SC fish scales)
  const parts2D: LaserPart2D[] = [], parts3D: Part3DMeshData[] = [];
  for (const { piece, to3D } of rails) {
    const built = buildRib(piece.rib, piece.id, thickness, depth, lighten, to3D, piece);
    if (built) { parts2D.push(built.flat); parts3D.push(built.mesh); }
  }
  for (const sp of spines) {
    const built = buildRib(sp.piece.rib, sp.piece.id, thickness, depth, lighten, sp.world, sp.piece);
    if (built) { parts2D.push(built.flat); parts3D.push(built.mesh); }
  }
  for (const { piece, to3D, outline } of scaleEntries) {
    // Only allow lightening holes on scales if generous room remains far away from the central slot
    const built = buildRib(piece.rib, piece.id, thickness, depth * 0.65, lighten, to3D, piece, outline);
    if (built) { parts2D.push(built.flat); parts3D.push(built.mesh); }
  }
  return { parts2D, parts3D, interlockingGrid: { xRows: columns, zRows: rows } };
}


type WeaveAnchor = {
  q: Vector2; n: Vector2; along: Vector2;
  point: Vector3; normal: Vector3; across: Vector3; travel: Vector3;
  pitch: number; height: number; over: boolean;
};

function weaveSpine(evaluator: SurfaceEvaluator, i: number, u: number, rows: number[], ring: boolean,
  amp: number, nose: number, depth: number, thickness: number, slot: number, lighten: boolean) {
  const samples = Array.from({ length: ring ? 48 : 49 }, (_, k) => evaluator.samplePoint(u, k / 48));
  const sum = (field: 'pos' | 'du' | 'normal') => samples.reduce((v, s) => v.add(s[field]), new Vector3());
  const origin = sum('pos').divideScalar(samples.length);
  const plane = sum('du').normalize();
  if (plane.lengthSq() < EPS) plane.copy(samples[0].du).normalize();
  const x = sum('normal').projectOnPlane(plane);
  if (x.lengthSq() < EPS) x.copy(samples[0].normal).projectOnPlane(plane);
  x.normalize();
  const y = plane.clone().cross(x).normalize();
  const project = (v: Vector3) => new Vector2(v.dot(x), v.dot(y));
  const lift = (p: Vector2) => x.clone().multiplyScalar(p.x).addScaledVector(y, p.y);
  const world = (p: Vector2) => lift(p).add(origin);
  const anchors: WeaveAnchor[] = rows.map((v, j) => {
    const sample = evaluator.samplePoint(u, v);
    const q = project(sample.pos.clone().sub(origin)), n = project(sample.normal).normalize();
    const along = new Vector2(-n.y, n.x);
    if (along.dot(project(sample.dv)) < 0) along.negate();
    return {
      q, n, along, point: world(q), normal: lift(n), across: lift(along), travel: plane,
      pitch: 0, height: 0, over: (i + j) % 2 === 0
    };
  });
  // An open section can fold back in the cutting plane after a handle move.
  // Span the two ends with a straight spine in that case, keeping successive
  // seats distinct and their shoulders on the same side of the stock.
  if (!ring) {
    const first = anchors[0], last = anchors[anchors.length - 1];
    const axis = last.q.clone().sub(first.q).normalize();
    if (axis.lengthSq() > EPS && anchors.some(a => a.along.dot(axis) < 0.2)) {
      const n = new Vector2(-axis.y, axis.x);
      if (n.dot(first.n) < 0) n.negate();
      anchors.forEach((a, j) => {
        a.q.lerpVectors(first.q, last.q, j / (anchors.length - 1));
        a.along.copy(axis); a.n.copy(n);
        a.point.copy(world(a.q)); a.across.copy(lift(axis)); a.normal.copy(lift(n));
      });
    }
  }
  const piece = stock('S' + (i + 1), 'A', u);
  const back = Math.max(depth, amp + thickness + 4);
  // Union convex patches in the cutting plane, including where deep inner offsets overlap.
  function patch(points: Vector2[]) {
    const area = signedArea(points);
    if (Math.abs(area) > EPS) piece.rib.cells.push(cell(area > 0 ? points : points.reverse()));
  }
  const seats = anchors.map((a, j) => {
    const distances = [-1, 1].map(d => ring ? anchors[(j + d + rows.length) % rows.length] : anchors[j + d])
      .filter(Boolean).map(b => a.q.distanceTo(b.q));
    a.pitch = distances.reduce((s, d) => s + d, 0) / distances.length;
    const maxHeight = a.pitch * 0.44;
    a.height = bounded(a.pitch * 0.34, Math.min(maxHeight, Math.max(thickness * 2.2, 5)), maxHeight, 10);
    const at = (h: number, d: number) => a.q.clone().addScaledVector(a.along, h).addScaledVector(a.n, d);
    const shoulder = (a.over ? amp : -amp) - thickness / 2;
    const width = Math.min(...distances) * (a.over ? 0.35 : 0.32);
    const section = (h: number) => [at(h, -back), at(h, shoulder)];
    const first = section(-width), last = section(width);
    patch([first[0], first[1], last[1], last[0]]);
    piece.rib.samples.push(at(0, (shoulder - back) / 2));
    if (a.over) {
      // A constant-thickness laser-cut tongue must clear the rounded caps at BOTH stock faces.
      const straight = mortiseStraight(a.height, slot, thickness);
      const h = Math.min(a.height, straight + Math.sqrt(Math.max(0, slot ** 2 - thickness ** 2)) * 0.97) / 2;
      const tip = amp + thickness / 2 + nose, r = Math.min(nose * 0.65, h * 0.7);
      const tongue = [at(-h, shoulder - 0.2)];
      for (const sign of [-1, 1]) for (let k = 0; k <= 8; k++) {
        const t = (sign < 0 ? k : 8 - k) * Math.PI / 16;
        tongue.push(at(sign * (h - r + r * Math.cos(t)), tip - r + r * Math.sin(t)));
      }
      tongue.push(at(h, shoulder - 0.2));
      patch(tongue);
    }
    return { first, last };
  });
  seats.forEach(({ last }, j) => {
    const next = (j + 1) % rows.length;
    if (!ring && next === 0) return;
    const end = seats[next].first;
    const handles = last.map((p, k) => p.distanceTo(end[k]) / 3);
    let prev = last;
    for (let k = 1; k <= 8; k++) {
      const t = k / 8, b = 1 - t;
      const curr = last.map((p, side) => p.clone().lerp(end[side], t * t * (3 - 2 * t))
        .addScaledVector(anchors[j].along, 3 * b * b * t * handles[side])
        .addScaledVector(anchors[next].along, -3 * b * t * t * handles[side]));
      patch([prev[0], prev[1], curr[1]]);
      patch([prev[0], curr[1], curr[0]]);
      prev = curr;
    }
  });
  const built = buildRib(piece.rib, piece.id, thickness, depth, lighten, world, piece);
  return { anchors, built };
}

function mortiseStraight(height: number, slot: number, thickness: number) {
  return Math.max(1.5, height + Math.max(0.2, slot - thickness) - slot);
}

type WeaveFrame = { s: number; point: Vector3; across: Vector3 };
type WeaveEnd = { u: number; v: number; anchor?: WeaveAnchor; seam?: Vector3; beyond?: boolean; reverseNormal?: boolean; ear: boolean };

// Sample outward from the shared tenon axis. Ease into a locally planar seat at
// each joint so the whole mortise (including its walls) shares the spine frame.
function weaveHalf(evaluator: SurfaceEvaluator, u: number, v: number, a: WeaveAnchor, end: WeaveEnd,
  sign: number, amp: number, slot: number, thickness: number): WeaveFrame[] {
  const seat = a.point.clone().addScaledVector(a.normal, amp);
  const finish = end.anchor;
  const target = finish?.point.clone().addScaledVector(finish.normal, -amp) ?? end.seam;
  const raw = (t: number) => {
    const param = u + (end.u - u) * t;
    const wrapped = param < 0 || param > 1;
    const sample = evaluator.samplePoint(wrapped ? (param + 1) % 1 : param, wrapped ? end.v : v);
    // A reflected Möbius chart reverses its normal across the seam.
    const n = sample.normal.clone();
    if (wrapped && end.reverseNormal) n.negate();
    return { point: sample.pos.clone().addScaledVector(n, amp * Math.cos(Math.PI * t)), n, dv: sample.dv };
  };
  const startFix = seat.clone().sub(raw(0).point);
  const endFix = target ? target.clone().sub(raw(1).point) : new Vector3();
  const samples = Array.from({ length: 17 }, (_, k) => {
    const t = k / 16, blend = t * t * (3 - 2 * t);
    const p = raw(t);
    p.point.addScaledVector(startFix, 1 - blend).addScaledVector(endFix, blend);
    return p;
  });
  const collar = Math.min(slot / 2 + 2.1, seat.distanceTo(samples[16].point) * 0.42);
  const align = (p: Vector3, anchor: Vector3, axis: Vector3, radius: number) => {
    const delta = p.clone().sub(anchor), d = delta.length();
    const t = Math.max(0, Math.min(1, (2 * radius - d) / radius));
    return p.lerp(anchor.clone().addScaledVector(axis, delta.dot(axis)), t * t * (3 - 2 * t));
  };
  for (const p of samples) {
    align(p.point, seat, a.travel, collar);
    if (finish && target) align(p.point, target, finish.travel, thickness * 0.65);
  }
  const frames: WeaveFrame[] = [];
  let distance = 0;
  for (let k = 0; k < samples.length; k++) {
    const p = samples[k];
    if (k) distance += p.point.distanceTo(samples[k - 1].point);
    const tangent = samples[Math.min(16, k + 1)].point.clone().sub(samples[Math.max(0, k - 1)].point).normalize();
    const across = p.n.clone().cross(tangent).normalize();
    if (across.dot(frames[k - 1]?.across ?? a.across) < 0) across.negate();
    if (k === 16 && finish) {
      const orientation = across.dot(finish.across) < 0 ? -1 : 1;
      across.copy(finish.across).multiplyScalar(orientation);
    }
    frames.push({ s: sign * distance, point: p.point, across });
  }
  // Explicit collar boundary prevents long sampling chords from tilting the hole on coarse grids.
  const outside = frames.findIndex(f => Math.abs(f.s) > collar * 1.05);
  if (outside > 0) {
    // Keep opposite halves on opposite sides even when the next sample folds back.
    const flat = { s: sign * collar, point: seat.clone().addScaledVector(a.travel, sign * collar), across: a.across };
    const tail = frames.slice(outside);
    const result = [{ s: 0, point: seat, across: a.across }, flat, ...tail];
    for (let k = 2; k < result.length; k++)
      result[k].s = result[k - 1].s + sign * result[k].point.distanceTo(result[k - 1].point);
    return result;
  }
  return frames;
}

function weavePanel(id: string, frames: WeaveFrame[], a: WeaveAnchor, ends: WeaveEnd[], slot: number, thickness: number) {
  const part = newLaserPart(id, 'B', 2);
  const limits = [frames[0].s, frames[frames.length - 1].s];
  const waist = a.pitch * 0.30, belly = a.pitch * 0.58;
  const half = (s: number) => {
    const limit = limits[s < 0 ? 0 : 1], d = Math.abs(s) - Math.abs(limit);
    return d > 0 ? Math.sqrt(Math.max(0, waist * waist - d * d))
      : waist + (belly - waist) * (1 + Math.cos(Math.PI * s / limit)) / 2;
  };
  const straight = mortiseStraight(a.height, slot, thickness);
  const hole: Vector2[] = [];
  for (const side of [1, -1]) for (let k = 0; k <= 16; k++) {
    const t = Math.PI * k / 16;
    hole.push(new Vector2(side * slot / 2 * Math.cos(t), side * (straight / 2 + slot / 2 * Math.sin(t))));
  }
  part.cutHoles.push(hole);
  const collar = Math.min(slot / 2 + 2, -limits[0] * 0.42, limits[1] * 0.42);
  const cuts = new Set<number>([-collar, collar, 0]);
  for (const f of frames) if (Math.abs(f.s) > collar) cuts.add(f.s);
  const relief = bounded(a.pitch * 0.055, 1.2, 1.6, 1.35);
  ends.forEach((end, side) => {
    const sign = side ? 1 : -1, limit = limits[side];
    if (end.ear) {
      for (let k = 1; k <= 12; k++) cuts.add(limit + sign * waist * Math.sin(Math.PI * k / 24));
    } else {
      cuts.delete(limit);
      cuts.add(limit - sign * 0.075);
    }
    if (!end.ear || (ends.every(e => e.ear) && side === 0)) {
      const cx = limit - sign * (relief + 0.9);
      part.cutCircles.push({ cx, cy: 0, r: relief });
    }
    if (end.anchor) {
      const x = limit - sign * 0.6;
      part.scoreLines.push({ x1: x, x2: x, y1: waist * 0.45, y2: waist * 0.77 });
    }
  });
  for (const sign of [-1, 1]) {
    const y = (straight + slot) / 2 + 0.4;
    part.scoreLines.push({ x1: 0, x2: 0, y1: sign * y, y2: sign * Math.min(belly - 0.3, y + 1.6) });
  }
  const labelX = limits[1] * 0.42;
  const size = Math.min(2.8, half(labelX) * 0.32, (limits[1] - labelX) / (id.length * 0.8));
  part.engraveTexts.push({ x: labelX, y: half(labelX) * 0.25, size, text: id });

  const circles = part.cutCircles.map(c => {
    const lo = c.cx - c.r - 0.35, hi = c.cx + c.r + 0.35;
    return { lo, hi, loop: circleLoop(c.cx, c.cy, c.r) };
  });
  for (const c of circles) { cuts.add(c.lo); cuts.add(c.hi); }
  const xs = [...cuts].sort((p, q) => p - q).filter((s, k, all) => !k || s - all[k - 1] > EPS);
  const column = (s: number) => {
    const h = half(s);
    return h < 1e-5 ? [new Vector2(s, 0)] : Array.from({ length: 7 }, (_, k) => new Vector2(s, h * (k / 3 - 1)));
  };
  function perimeter(columns: Vector2[][]) {
    const last = columns.length - 1;
    return [...columns.map(c => c[0]), ...columns[last].slice(1),
    ...columns.slice(0, last).reverse().flatMap(c => c.length > 1 ? [c[c.length - 1]] : []),
    ...columns[0].slice(1, -1).reverse()];
  }
  const columns = xs.map(column);
  part.cutPolygons.push(perimeter(columns));
  const vertices: Vector2[] = [], index = new Map<string, number>(), triangles: number[] = [];
  function vertex(p: Vector2) {
    const k = key(p), existing = index.get(k);
    if (existing !== undefined) return existing;
    const i = vertices.push(p) - 1;
    index.set(k, i);
    return i;
  }
  for (let i = 0; i < xs.length - 1;) {
    const s = xs[i];
    const cut = Math.abs(s + collar) < EPS ? { hi: collar, loop: hole } : circles.find(c => Math.abs(c.lo - s) < EPS);
    if (cut) {
      const end = xs.findIndex(x => Math.abs(x - cut.hi) < EPS);
      const outer = perimeter(columns.slice(i, end + 1)), rings = [outer, cut.loop], pts = rings.flat();
      const faces = conformSkin(pts, rings, ShapeUtils.triangulateShape(outer, [cut.loop]));
      for (const face of faces) for (const k of face) triangles.push(vertex(pts[k]));
      i = end;
    } else {
      const l = columns[i], r = columns[i + 1];
      for (let k = 0; k < 6; k++) {
        const p = l[k] ?? l[0], q = r[k] ?? r[0];
        if (r.length > 1) triangles.push(vertex(p), vertex(q), vertex(r[k + 1]));
        if (l.length > 1) triangles.push(vertex(p), vertex(r[k + 1] ?? r[0]), vertex(l[k + 1]));
      }
      i++;
    }
  }
  const points = vertices.map(({ x: s, y: v }) => {
    let k = 1;
    while (k < frames.length - 1 && s > frames[k].s) k++;
    const l = frames[k - 1], r = frames[k], t = (s - l.s) / (r.s - l.s);
    return l.point.clone().lerp(r.point, t).addScaledVector(l.across.clone().lerp(r.across, Math.max(0, Math.min(1, t))).normalize(), v);
  });
  if (a.travel.clone().cross(a.across).dot(a.normal) < 0)
    for (let k = 0; k < triangles.length; k += 3) [triangles[k + 1], triangles[k + 2]] = [triangles[k + 2], triangles[k + 1]];
  return { flat: normalizePart(part), mesh: meshPart(id, 'B', 2, thickenSheet(points, triangles, thickness, true)) };
}

function waveWeaveTenons(evaluator: SurfaceEvaluator, surfaceType: DesignState['surface']['type'],
  numSpines: number, numRows: number, slot: number, thickness: number, depth: number, lighten: boolean) {
  const periodicU = surfaceType === 'mobius', periodicV = surfaceType === 'torus';
  const reflected = periodicU && evaluator.pointAt(1, 0).distanceToSquared(evaluator.pointAt(0, 1)) <
    evaluator.pointAt(1, 0).distanceToSquared(evaluator.pointAt(0, 0));
  const us = Array.from({ length: numSpines }, (_, i) => periodicU ? i / numSpines : 0.08 + 0.84 * i / (numSpines - 1));
  const vs = Array.from({ length: numRows }, (_, j) => periodicV ? (j + 0.5) / numRows : 0.10 + 0.80 * j / (numRows - 1));
  const amp = bounded(Math.max(thickness * 1.4, depth * 0.18), 2.5, 9, 4.5);
  const nose = bounded(depth * 0.14, 2.5, 4, 3.2);
  const spines = us.map((u, i) => weaveSpine(evaluator, i, u, vs, periodicV, amp, nose, depth, thickness, slot, lighten));
  const parts2D: LaserPart2D[] = [], parts3D: Part3DMeshData[] = [];
  for (const { built } of spines) if (built) { parts2D.push(built.flat); parts3D.push(built.mesh); }
  vs.forEach((v, j) => {
    let serial = 0;
    us.forEach((u, i) => {
      const a = spines[i].anchors[j];
      if (!a.over) return;
      const ends: WeaveEnd[] = [-1, 1].map(sign => {
        const next = i + sign, wrap = next < 0 || next >= numSpines;
        if (wrap && !periodicU) return { u: sign < 0 ? 0 : 1, v, ear: true };
        const n = (next + numSpines) % numSpines, row = wrap && reflected ? numRows - 1 - j : j;
        const anchor = spines[n].anchors[row];
        // Odd checkerboards need one phase break. Both sides use the same
        // physical butt joint, including the reflected row on a half twist.
        const boundary = periodicU && (wrap || (sign < 0 ? n === 0 : n === numSpines - 1));
        const opposite = (wrap ? n : n === 0 ? numSpines - 1 : 0);
        const otherRow = reflected ? numRows - 1 - j : j;
        if (boundary && spines[opposite].anchors[otherRow].over === wrap) {
          const seamV = (sign > 0) ? v : vs[otherRow];
          const seam = evaluator.pointAt(1 - 0.5 / numSpines, seamV);
          if (wrap) return { u: u + sign * 0.5 / numSpines, v: vs[row], seam, ear: false, reverseNormal: reflected };
          return { u: us[n], v, anchor, seam, beyond: true, ear: false };
        }
        return {
          u: us[n] + (wrap ? sign : 0), v: vs[row], anchor, reverseNormal: wrap && reflected,
          ear: !periodicU && (n === 0 || n === numSpines - 1)
        };
      });
      const halves = ends.map((end, k) => {
        const sign = k ? 1 : -1;
        const half = weaveHalf(evaluator, u, v, a, end, sign, amp, slot, thickness);
        if (end.beyond && end.seam && end.anchor) {
          const last = half[half.length - 1], delta = end.seam.clone().sub(last.point);
          const tangent = end.anchor.travel.clone().multiplyScalar(delta.dot(end.anchor.travel));
          for (let h = 1; h <= 8; h++) {
            const t = h / 8;
            const point = last.point.clone().addScaledVector(tangent, t * (1 - t)).addScaledVector(delta, t * t);
            const prev = half[half.length - 1];
            half.push({ s: prev.s + sign * point.distanceTo(prev.point), point, across: last.across });
          }
        }
        return half;
      });
      const frames = [...halves[0].reverse(), ...halves[1].slice(1)];
      const panel = weavePanel('W' + (j + 1) + '-' + (++serial), frames, a, ends, slot, thickness);
      parts2D.push(panel.flat); parts3D.push(panel.mesh);
    });
  });
  return { parts2D, parts3D, interlockingGrid: { xRows: numSpines, zRows: numRows } };
}

export function generateInterlocking(state: DesignState, evaluator = createSurfaceEvaluator(state.surface)) {
  const config = state.interlocking;
  const pattern: InterlockingPattern = config.pattern;
  const depth = bounded(config.ribDepth, 0.1, 200, 24);
  const thickness = bounded(state.material.thickness, 0.3, 5, 1);
  const width = Math.max(0.01, thickness + (Number.isFinite(config.kerfTolerance) ? config.kerfTolerance : 0.15));
  const countA = Math.round(bounded(config.xSlices, 2, 32, 10));
  const countB = Math.round(bounded(config.zSlices, 2, 32, 7));
  const slot = Math.max(0.05, thickness + (Number.isFinite(config.kerfTolerance) ? config.kerfTolerance : 0.15));
  if (pattern === 'staggeredBaffle') {
    return shingleScales(evaluator, state.surface.type, bounded(countA, 3, 24, 10), bounded(countB, 3, 24, 7),
      slot, thickness, depth, config.lighteningHoles);
  }
  if (pattern === 'waveTenon') {
    return waveWeaveTenons(evaluator, state.surface.type, bounded(countA, 3, 20, 10), bounded(countB, 3, 20, 7),
      slot, thickness, depth, config.lighteningHoles);
  }
  const triangles = sampleSurfaceTriangles(evaluator);

  // Diagrid Waffle (斜交华夫格): slice in a 45-degree rotated XZ frame with rhombic-bay depth modulation
  const rotAngle = pattern === 'diagrid' ? Math.PI / 4 : 0;
  const workingTris = rotAngle
    ? triangles.map(([a, b, c]) => [rotateY(a, rotAngle), rotateY(b, rotAngle), rotateY(c, rotAngle)] as Triangle)
    : triangles;

  // Compute working bounds
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const tri of workingTris) for (const v of tri) {
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.z < minZ) minZ = v.z;
    if (v.z > maxZ) maxZ = v.z;
  }

  const spacingA = (maxX - minX) / (countA + 1);
  const spacingB = (maxZ - minZ) / (countB + 1);

  const aPositions = Array.from({ length: countA }, (_, i) => minX + spacingA * (i + 1));
  const bPositions = Array.from({ length: countB }, (_, i) => minZ + spacingB * (i + 1));

  // Pattern-specific contour profile modulators
  const modA =
    pattern === 'diagrid'
      ? (alongZ: number) => depth * (0.82 + 0.32 * Math.abs(Math.sin((Math.PI * (alongZ - minZ)) / Math.max(12, spacingB))))
      : undefined;

  const modB =
    pattern === 'diagrid'
      ? (alongX: number) => depth * (0.82 + 0.32 * Math.abs(Math.sin((Math.PI * (alongX - minX)) / Math.max(12, spacingA))))
      : undefined;

  const a = aPositions.map((at) => slice(workingTris, 'A', at, depth, modA));
  const b = bPositions.map((at) => slice(workingTris, 'B', at, depth, modB));

  for (const first of a) for (const second of b) mate(first, second, width, thickness);

  const prefixA = pattern === 'diagrid' ? 'DA' : 'A';
  const prefixB = pattern === 'diagrid' ? 'DB' : 'B';

  const parts2D: LaserPart2D[] = [], parts3D: Part3DMeshData[] = [];
  const emit = (ribs: Rib[], prefix: string) => {
    ribs.forEach((rib, i) => {
      const to3D = (p: Vector2) => {
        const v = rib.group === 'A' ? new Vector3(rib.at, p.y, p.x) : new Vector3(p.x, p.y, rib.at);
        return rotAngle ? rotateY(v, -rotAngle) : v;
      };
      const result = buildRib(rib, `${prefix}${i + 1}`, thickness, depth, config.lighteningHoles, to3D);
      if (result) {
        parts2D.push(result.flat);
        parts3D.push(result.mesh);
      }
    });
  };
  emit(a, prefixA);
  emit(b, prefixB);
  return { parts2D, parts3D };
}
