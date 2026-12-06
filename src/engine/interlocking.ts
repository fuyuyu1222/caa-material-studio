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

type Scale = Stock & {
  origin: Vector3; ex: Vector3; ey: Vector3; normal: Vector3; outline: Vector2[][];
};

function makeScale(evaluator: SurfaceEvaluator, u: number, v: number, duStep: number, dvStep: number,
  row: number, column: number, pitch: number, thickness: number, rollDegrees: number): Scale {
  const { pos, du, dv, normal } = evaluator.samplePoint(u, v);
  const n = normal.clone().normalize();
  const tu = du.clone().normalize();
  if (tu.clone().cross(n).lengthSq() < EPS) {
    tu.copy(dv).cross(n);
    if (tu.lengthSq() < EPS) tu.set(Math.abs(n.x) < 0.9 ? 1 : 0, Math.abs(n.x) < 0.9 ? 0 : 1, 0);
  }
  const tv = n.clone().cross(tu).normalize();
  tu.crossVectors(tv, n).normalize();
  const roll = (row % 2 ? -1 : 1) * rollDegrees * Math.PI / 180;
  const ex = tu.clone().applyAxisAngle(tv, roll);
  const ey = tv.clone().applyAxisAngle(tu, pitch).applyAxisAngle(tv, roll);
  const stepU = du.length() * duStep, stepV = dv.length() * dvStep;
  // The crossing shifts sideways with pitch. Allow enough shoulder even on tall, narrow UV cells.
  const w = Math.max(3 * thickness, stepU * 0.79, (stepU * 0.28 + stepV * Math.tan(pitch) / (2 * Math.tan(Math.abs(roll)))) / 0.66);
  const h = Math.max(3 * thickness, stepV * 0.99);
  const points = [[0.96,-0.16],[1,-0.03],[0.98,0.10],[0.60,0.70],[0.08,0.98],
    [0,1],[-0.08,0.98],[-0.60,0.70],[-0.98,0.10],[-1,-0.03],[-0.96,-0.16],
    [-0.55,-0.68],[-0.05,-0.98],[0,-1],[0.05,-0.98],[0.55,-0.68]].map(([x, y]) => new Vector2(x * w, y * h));
  const piece = stock(`SC${row + 1}-${column + 1}`, row % 2 ? 'B' : 'A', 0);
  piece.rib.cells.push(cell(points));
  for (const x of [0, -0.35, 0.35]) for (const y of [0, -0.4, 0.4]) piece.rib.samples.push(new Vector2(x * w, y * h));
  return { ...piece, origin: pos, ex, ey, normal: ex.clone().cross(ey).normalize(), outline: [points] };
}

// Clip in the shared world-distance parameter so intervals on the two sheets are directly comparable.
function scaleInterval(scale: Scale, point: Vector3, direction: Vector3) {
  const delta = point.clone().sub(scale.origin);
  const base = new Vector2(delta.dot(scale.ex), delta.dot(scale.ey));
  const axis = new Vector2(direction.dot(scale.ex), direction.dot(scale.ey));
  const hull = scale.rib.cells[0];
  let low = -Infinity, high = Infinity;
  for (let i = 0; i < hull.points.length; i++) {
    const normal = hull.normals[i], speed = axis.dot(normal);
    const distance = base.clone().sub(hull.points[i]).dot(normal);
    if (Math.abs(speed) < EPS) {
      if (distance < -EPS) return;
    } else if (speed > 0) low = Math.max(low, -distance / speed);
    else high = Math.min(high, -distance / speed);
  }
  if (high > low) return { base, axis, low, high };
}

function scaleSlot(piece: Scale, line: NonNullable<ReturnType<typeof scaleInterval>>,
  mouth: number, seat: number, width: number, tickLength: number) {
  const at = (s: number) => line.base.clone().addScaledVector(line.axis, s);
  const end = at(seat), start = at(mouth);
  const along = end.clone().sub(start).normalize();
  const side = new Vector2(-along.y, along.x).multiplyScalar(width / 2);
  const cut = cell([start.clone().sub(side), end.clone().sub(side), end.clone().add(side), start.clone().add(side)], true);
  // A crossing slot must not remove the seat of a joint already accepted.
  for (const existing of piece.rib.cuts) {
    if (cut.points.some((p, i) => clipEdge(p, cut.points[(i + 1) % 4], existing)) ||
      contains(cut.points, existing.points[0])) return;
  }
  const outline = contours([...piece.rib.cells, ...piece.rib.cuts, cut]);
  if (outline.length !== 1 || !(signedArea(outline[0]) > EPS) ||
    outline[0].some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) return;
  const tip = end.clone().addScaledVector(along, tickLength);
  if (!contains(outline[0], tip)) return;
  return { cut, outline, tick: { x1: end.x, y1: end.y, x2: tip.x, y2: tip.y } };
}

function joinScales(a: Scale, b: Scale, slot: number, thickness: number) {
  const theta = Math.acos(Math.min(1, Math.abs(a.normal.dot(b.normal))));
  if (theta < 8 * Math.PI / 180 || theta > 72 * Math.PI / 180 || Math.sin(theta) <= 0.14) return;
  const cross = a.normal.clone().cross(b.normal), sin2 = cross.lengthSq();
  // Start in plane A and correct along B's normal projected into A.
  const point = a.origin.clone().addScaledVector(cross.clone().cross(a.normal),
    b.normal.dot(b.origin.clone().sub(a.origin)) / sin2);
  const direction = cross.normalize();
  const la = scaleInterval(a, point, direction), lb = scaleInterval(b, point, direction);
  if (!la || !lb) return;
  const low = Math.max(la.low, lb.low), high = Math.min(la.high, lb.high);
  if (high - low < Math.max(2.2, thickness * 1.4)) return;
  const mid = (low + high) / 2, tick = Math.min(1.5, (high - low) / 4);
  const width = Math.min(thickness / Math.sin(theta), 3.2 * thickness) + Math.max(0, slot - thickness);
  // Prefer the two nearer mouths. Reversing both slots gives the same complementary half-lap.
  const shortFirst = lb.high - la.low <= la.high - lb.low;
  for (const forward of [shortFirst, !shortFirst]) {
    const ca = scaleSlot(a, la, forward ? la.low - 1.5 : la.high + 1.5, mid, width, tick);
    if (!ca) continue;
    const cb = scaleSlot(b, lb, forward ? lb.high + 1.5 : lb.low - 1.5, mid, width, tick);
    if (!cb) continue;
    for (const [piece, joint] of [[a, ca], [b, cb]] as const) {
      piece.rib.cuts.push(joint.cut);
      piece.rib.ticks.push(joint.tick);
      piece.outline = joint.outline;
    }
    connect(a, b);
    return true;
  }
}

function shingleScales(evaluator: SurfaceEvaluator, surfaceType: DesignState['surface']['type'],
  columns: number, rows: number, slot: number, thickness: number, depth: number, lighten: boolean) {
  const periodicU = surfaceType === 'mobius', periodicV = surfaceType === 'torus';
  const du = periodicU ? 1 / columns : 0.88 / (columns - 1);
  const dv = periodicV ? 1 / rows : 0.88 / (rows - 1);
  const pitch = bounded(14 + (depth - 10) * 0.25, 14, 28, 20) * Math.PI / 180;
  // On coarse circular sections the surface itself turns by 360 / rows degrees.
  // Varying pitch within the shingle range gives neighboring rows shallower seating options.
  const coarseRing = periodicV && rows <= 8;
  const localPitch = (r: number) => coarseRing
    ? bounded(pitch * 180 / Math.PI + (r % 2 ? 11 : -9), 14, 28, 20) * Math.PI / 180 : pitch;
  const grid = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: columns - (periodicU ? 0 : r % 2) }, (_, c) =>
      makeScale(evaluator, (periodicU ? 0 : 0.06) + (c + 0.5 * (r % 2)) * du,
        (periodicV ? 0 : 0.06) + r * dv, du, dv, r, c, localPitch(r), thickness, coarseRing ? 13 : 15)));
  // An odd half-twist identifies (1,v) with (0,1-v). Even half-twists close directly.
  const reflected = periodicU && evaluator.pointAt(1, 0).distanceToSquared(evaluator.pointAt(0, 1)) <
    evaluator.pointAt(1, 0).distanceToSquared(evaluator.pointAt(0, 0));
  const pairs: { a: Scale; b: Scale; angle: number }[] = [];
  for (let r = 0; r < (periodicV ? rows : rows - 1); r++) {
    const next = (r + 1) % rows;
    grid[r].forEach((a, c) => {
      const shift = ((r % 2) - (next % 2)) / 2;
      for (const col of new Set([Math.floor(c + shift), Math.ceil(c + shift)])) {
        const wrap = periodicU && (col < 0 || col >= columns);
        const b = grid[wrap && reflected ? rows - 1 - next : next][wrap ? (col + columns) % columns : col];
        if (b && b !== a) pairs.push({ a, b, angle: Math.acos(Math.min(1, Math.abs(a.normal.dot(b.normal)))) });
      }
    });
  }
  // Prefer shallow joints before scarce shoulder space is consumed by wider crossings.
  if (coarseRing) pairs.sort((p, q) => p.angle - q.angle);
  const roots = new Map<Scale, Scale>();
  function root(s: Scale) {
    let current = s;
    while (roots.has(current)) current = roots.get(current)!;
    if (current !== s) roots.set(s, current);
    return current;
  }
  let angularMargin = 0;
  let hasShallowJoint = false;
  for (const { a, b, angle } of pairs) {
    const excess = angle - 50 * Math.PI / 180;
    if (coarseRing && excess > 0 && (root(a) === root(b) || (hasShallowJoint && excess > angularMargin))) continue;
    if (!a.mates.has(b) && joinScales(a, b, slot, thickness) && coarseRing) {
      if (excess <= 0) hasShallowJoint = true;
      angularMargin -= excess;
      const first = root(a), second = root(b);
      if (first !== second) roots.set(first, second);
    }
  }
  const pieces = grid.flat(), seen = new Set<Stock>();
  let largest: Stock[] = [];
  for (const piece of pieces) {
    if (seen.has(piece) || !piece.mates.size) continue;
    const component: Stock[] = [piece];
    seen.add(piece);
    for (const current of component) for (const other of current.mates) {
      if (!seen.has(other)) { seen.add(other); component.push(other); }
    }
    if (component.length > largest.length) largest = component;
  }
  const keep = new Set(largest.length ? largest : pieces);
  const parts2D: LaserPart2D[] = [], parts3D: Part3DMeshData[] = [];
  for (const piece of pieces) {
    if (!keep.has(piece)) continue;
    const to3D = (p: Vector2) => piece.origin.clone().addScaledVector(piece.ex, p.x).addScaledVector(piece.ey, p.y);
    const result = buildRib(piece.rib, piece.id, thickness, depth, lighten, to3D, piece, piece.outline);
    if (result) { parts2D.push(result.flat); parts3D.push(result.mesh); }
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
  const thickness = bounded(state.material.thickness, 0.05, 20, 1);
  const width = Math.max(0.4, thickness + (Number.isFinite(config.kerfTolerance) ? config.kerfTolerance : 0.15));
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
