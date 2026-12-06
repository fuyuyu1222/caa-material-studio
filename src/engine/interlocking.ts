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
) {
  const step = rib.group === 'A' ? 1 : 2, part = newLaserPart(id, rib.group, step);
  const loops = contours([...rib.cells, ...rib.cuts]);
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
  return { flat: normalizePart(part), mesh: meshPart(id, rib.group, step, thickenSheet(points, faces, thickness)) };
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

type Section = { x: number; low: number; high: number };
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

function band(rib: Rib, sections: Section[]) {
  for (let i = 1; i < sections.length; i++) {
    const a = sections[i - 1], b = sections[i];
    if (b.x - a.x < EPS) continue;
    const points = [new Vector2(a.x, a.low), new Vector2(b.x, b.low)];
    if (b.high - b.low > EPS) points.push(new Vector2(b.x, b.high));
    if (a.high - a.low > EPS) points.push(new Vector2(a.x, a.high));
    if (points.length < 3) continue;
    rib.cells.push(cell(points));
    rib.samples.push(new Vector2((a.x + b.x) / 2, (a.low + a.high + b.low + b.high) / 4));
  }
}

function rectangle(left: number, right: number, low: number, high: number, cut = false) {
  return cell([new Vector2(left, low), new Vector2(right, low), new Vector2(right, high), new Vector2(left, high)], cut);
}

function spacedAxis(min: number, max: number, requested: number, minPitch: number) {
  const count = Math.max(1, Math.min(requested, Math.floor((max - min) / minPitch)));
  const pitch = (max - min) / count;
  return { pitch, positions: Array.from({ length: count }, (_, i) => min + (i + 0.5) * pitch) };
}
type Axis = ReturnType<typeof spacedAxis>;

/** Cast vertical rays onto the deformed skin. At a silhouette, the nearest edge within
 * half a grid diagonal can carry the edge joint. Larger voids stay open, including the Möbius eye. */
function skinStations(triangles: Triangle[], xs: number[], zs: number[], pitchX: number, pitchZ: number) {
  const grid = xs.map(() => zs.map(() => ({ distance: Infinity, y: -Infinity })));
  const reach = Math.SQRT1_2;
  for (const tri of triangles) {
    const [a, b, c] = tri;
    const ux = (b.x - a.x) / pitchX, uz = (b.z - a.z) / pitchZ;
    const vx = (c.x - a.x) / pitchX, vz = (c.z - a.z) / pitchZ;
    const det = ux * vz - uz * vx;
    const left = Math.min(a.x, b.x, c.x) - reach * pitchX, right = Math.max(a.x, b.x, c.x) + reach * pitchX;
    const near = Math.min(a.z, b.z, c.z) - reach * pitchZ, far = Math.max(a.z, b.z, c.z) + reach * pitchZ;
    for (let i = 0; i < xs.length; i++) {
      if (xs[i] < left || xs[i] > right) continue;
      for (let j = 0; j < zs.length; j++) {
        if (zs[j] < near || zs[j] > far) continue;
        const hit = grid[i][j], dx = (xs[i] - a.x) / pitchX, dz = (zs[j] - a.z) / pitchZ;
        const invDet = Math.abs(det) > 1e-14 ? 1 / det : 0;
        const u = (dx * vz - dz * vx) * invDet, v = (ux * dz - uz * dx) * invDet;
        if (invDet && u >= -EPS && v >= -EPS && u + v <= 1 + EPS) {
          const y = a.y + u * (b.y - a.y) + v * (c.y - a.y);
          hit.y = hit.distance === 0 ? Math.max(y, hit.y) : y;
          hit.distance = 0;
        } else if (hit.distance > 0) {
          for (let k = 0; k < 3; k++) {
            const p = tri[k], q = tri[(k + 1) % 3];
            const ex = (q.x - p.x) / pitchX, ez = (q.z - p.z) / pitchZ;
            const px = (xs[i] - p.x) / pitchX, pz = (zs[j] - p.z) / pitchZ;
            const t = Math.max(0, Math.min(1, (px * ex + pz * ez) / (ex * ex + ez * ez || 1)));
            const distance = (px - t * ex) ** 2 + (pz - t * ez) ** 2, y = p.y + t * (q.y - p.y);
            if (distance <= 0.5 && (distance < hit.distance - 1e-12 || (Math.abs(distance - hit.distance) <= 1e-12 && y > hit.y))) {
              hit.distance = distance;
              hit.y = y;
            }
          }
        }
      }
    }
  }
  return grid.map(row => row.map(hit => hit.y));
}

function connectedStock(pieces: Stock[], thickness: number, depth: number, lighten: boolean, angle: number) {
  const seen = new Set<Stock>();
  let largest: Stock[] = [];
  for (const piece of pieces) {
    if (seen.has(piece) || !piece.mates.size) continue;
    const connected = [piece];
    seen.add(piece);
    for (let i = 0; i < connected.length; i++) for (const other of connected[i].mates) {
      if (!seen.has(other)) { seen.add(other); connected.push(other); }
    }
    if (connected.length > largest.length) largest = connected;
  }
  const keep = new Set(largest), parts2D: LaserPart2D[] = [], parts3D: Part3DMeshData[] = [];
  for (const piece of pieces) {
    if (!keep.has(piece)) continue;
    const { rib, id } = piece;
    const to3D = (p: Vector2) => rotateY(rib.group === 'A'
      ? new Vector3(rib.at, p.y, p.x) : new Vector3(p.x, p.y, rib.at), -angle);
    const result = buildRib(rib, id, thickness, depth, lighten && !id.startsWith('W'), to3D, piece);
    if (result) { parts2D.push(result.flat); parts3D.push(result.mesh); }
  }
  return { parts2D, parts3D };
}

function runs(count: number, occupied: (i: number) => boolean) {
  const result: { first: number; last: number }[] = [];
  for (let i = 0; i < count; i++) {
    if (!occupied(i)) continue;
    const first = i;
    while (i + 1 < count && occupied(i + 1)) i++;
    result.push({ first, last: i });
  }
  return result;
}

function bondCenters(first: number, last: number, row: number) {
  if (first === last) return [first];
  const centers: number[] = [];
  for (let i = first + ((first + row) % 2); i <= last; i += 2) centers.push(i);
  return centers;
}

function baffleCenters(count: number, row: number) {
  // With just two crossing planes, keep the supported half-brick at the perimeter
  // so the two rows still have alternating seams and projecting ears.
  if (count === 2) return row % 2 ? [-1, 1] : [0, 2];
  return bondCenters(0, count - 1, row);
}

function staggeredBaffles(triangles: Triangle[], x: Axis, z: Axis, width: number, thickness: number, depth: number, lighten: boolean) {
  // Overlapping ears occupy alternate parallel planes. The solid web between their
  // two slots is preserved on the crossing piece, even at a four-ear intersection.
  const gauge = Math.max(width, thickness), offset = (gauge + Math.max(1.2, thickness * 0.65)) / 2;
  const lanes = (axis: Axis) => axis.positions.flatMap(at => [at - offset, at + offset]);
  const laneOf = (center: number, row: number) => (Math.floor(center / 2) + row) & 1;
  const xs = lanes(x), zs = lanes(z), heights = skinStations(triangles, xs, zs, x.pitch, z.pitch);
  const a: Stock[] = [], b: Stock[] = [];
  for (const group of ['A', 'B'] as const) {
    const primary = group === 'A' ? x : z, cross = group === 'A' ? z : x;
    const crossPlanes = group === 'A' ? zs : xs, parts = group === 'A' ? a : b;
    primary.positions.forEach((_, row) => {
      let serial = 0;
      for (const center of baffleCenters(cross.positions.length, row)) {
        const lane = laneOf(center, row), index = 2 * row + lane;
        const at = (group === 'A' ? xs : zs)[index];
        const first = Math.max(0, center - 1), last = Math.min(cross.positions.length - 1, center + 1);
        const seats = Array.from({ length: last - first + 1 }, (_, k) => {
          const crossingRow = first + k;
          return baffleCenters(primary.positions.length, crossingRow)
            .filter(c => Math.abs(c - row) <= 1)
            .map(c => 2 * crossingRow + laneOf(c, crossingRow))
            .sort((l, r) => l - r)
            .map(n => ({ x: crossPlanes[n], y: group === 'A' ? heights[index][n] : heights[n][index] }))
            .filter(s => Number.isFinite(s.y));
        });
        for (const run of runs(seats.length, i => seats[i].length > 0)) {
          const joints = seats.slice(run.first, run.last + 1).flat(), left = joints[0], right = joints[joints.length - 1];
          const piece = stock('F' + group + (row + 1) + '-' + (++serial), group, at);
          const ear = Math.max(gauge / 2 + 1.8, cross.pitch * 0.24);
          const bevel = (ear - gauge / 2) * 0.85, h = depth / 2;
          const sections: Section[] = [];
          const full = (x: number, y: number) => sections.push({ x, low: y - h, high: y + h });
          const tip = (x: number, y: number, top: boolean) => sections.push({
            x, low: y + (top ? 0.4 : -1) * h, high: y + (top ? 1 : -0.4) * h,
          });
          tip(left.x - ear, left.y, lane === 1);
          full(left.x - ear + bevel, left.y);
          for (const joint of joints) {
            full(joint.x - gauge / 2, joint.y);
            full(joint.x + gauge / 2, joint.y);
          }
          full(right.x + ear - bevel, right.y);
          tip(right.x + ear, right.y, lane === 0);
          band(piece.rib, sections);
          parts.push(piece);
        }
      }
    });
  }
  for (const first of a) for (const second of b) {
    const before = first.rib.ticks.length;
    mate(first.rib, second.rib, width, thickness);
    if (first.rib.ticks.length > before) connect(first, second);
  }
  return connectedStock([...a, ...b], thickness, depth, lighten, Math.PI / 4);
}

function waveFit(thickness: number, width: number, depth: number) {
  const gauge = Math.max(thickness, width), nose = bounded(depth * 0.13, 2, 4, 3);
  const post = Math.max(1.6, thickness * 0.8), drop = Math.min(1.5, depth * 0.06);
  const relief = bounded(depth * 0.058, 1.2, 1.6, 1.4);
  // A whole panel must fit between this nose and the following post before it slides home.
  const runway = thickness * 1.5 + nose + 0.45;
  return { thickness, width, gauge, depth, nose, post, drop, relief, runway,
    tongue: depth * 0.32, minX: gauge + 4 * relief + 2.4, minZ: runway + gauge / 2 + post + 0.5 };
}
type WaveFit = ReturnType<typeof waveFit>;
type WaveJoint = { x: number; y: number; z: number; tenon: boolean; spine: Stock };

function waveSpine(piece: Stock, joints: WaveJoint[], fit: WaveFit) {
  const { gauge, thickness, width, post, drop, depth, nose, tongue, runway } = fit;
  const rail: Section[] = [];
  joints.forEach(({ z, y, tenon }, j) => {
    const back = z - (tenon ? thickness : width) / 2, front = z + width / 2;
    const top = y - depth * 0.59 - Math.max(1.2, gauge * 0.5);
    const low = top - Math.max(depth * 0.28, gauge * 1.4)
      + Math.min(0, (joints[j - 1]?.y ?? y) - y, (joints[j + 1]?.y ?? y) - y);
    rail.push({ x: z - gauge / 2 - post, low, high: top }, { x: z + runway, low, high: top });
    // The uninterrupted lower rail bypasses the closed mortise. Only the free finger
    // crosses the panel there; both shoulders stop at the back face.
    const root = back - post;
    piece.rib.cells.push(rectangle(root, back, top - 0.5, y + depth * 0.30));
    if (tenon) {
      const cy = y + drop / 2, tip = z + thickness / 2 + nose;
      const radius = Math.min(nose * 0.7, tongue * 0.34);
      const finger = [{ x: back - post / 2, low: cy - tongue / 2, high: cy + tongue / 2 }];
      for (let k = 0; k <= 10; k++) {
        const t = k * Math.PI / 20, half = tongue / 2 - radius * (1 - Math.cos(t));
        finger.push({ x: tip - radius + radius * Math.sin(t), low: cy - half, high: cy + half });
      }
      band(piece.rib, finger);
    } else {
      // The front lip captures the edge after the panel drops. Its throat is the
      // same nominal width as the mating half-lap on the panel.
      piece.rib.cells.push(rectangle(root, front + Math.min(nose, post), top - 0.5, y + drop));
      notch(piece.rib, z, width, y, y + depth, -Math.min(2, depth * 0.1));
    }
  });
  band(piece.rib, rail);
}

function obround(x: number, y: number, width: number, straight: number) {
  const points: Vector2[] = [];
  for (let end = 0; end < 2; end++) for (let k = 0; k <= 16; k++) {
    const angle = Math.PI * (end + k / 16);
    points.push(new Vector2(x + width * 0.5 * Math.cos(angle),
      y + (end ? -1 : 1) * straight / 2 + width * 0.5 * Math.sin(angle)));
  }
  return cell(points, true);
}

function wavePanel(id: string, center: WaveJoint, left: WaveJoint | undefined, right: WaveJoint | undefined,
  outerLeft: boolean, outerRight: boolean, pitch: number, fit: WaveFit) {
  const { width, depth, gauge, relief, tongue, drop } = fit;
  const piece = stock(id, 'B', center.z), rib = piece.rib;
  const sections: Section[] = [];
  for (const direction of [-1, 1]) {
    const end = direction < 0 ? left : right, outer = direction < 0 ? outerLeft : outerRight;
    const endY = end?.y ?? center.y, span = end ? Math.abs(end.x - center.x) : pitch * 0.46;
    const seam = center.x + direction * span;
    const radius = outer ? Math.min(depth * 0.34, pitch * 0.36) : depth * 0.34;
    const plateau = Math.min(span * 0.44, gauge / 2 + 2 * relief + 0.8);
    const middle = (d: number) => {
      const t = Math.max(0, Math.min(1, (d - plateau) / (span - 2 * plateau)));
      return center.y + (endY - center.y) * t * t * (3 - 2 * t);
    };
    const side: Section[] = [];
    // Leave a small butt clearance between neighboring coplanar panels.
    const length = outer ? span : span - 0.10;
    for (let k = 0; k <= 20; k++) {
      const d = length * k / 20, y = middle(d);
      const half = radius + (depth * 0.59 - radius) * (1 + Math.cos(Math.PI * d / span)) / 2;
      side.push({ x: center.x + direction * d, low: y - half, high: y + half });
    }
    if (outer) {
      const root = seam + direction * (end ? gauge / 2 + 0.8 : 0);
      for (let k = end ? 0 : 1; k <= 16; k++) {
        const t = k * Math.PI / 32, half = radius * Math.cos(t);
        side.push({ x: root + direction * radius * Math.sin(t), low: endY - half, high: endY + half });
      }
    }
    if (end) {
      rib.cuts.push(rectangle(end.x - width / 2, end.x + width / 2, endY - depth, endY, true));
      const tickX = end.x - direction * (gauge / 2 + 0.3);
      rib.ticks.push({ x1: tickX, y1: endY, x2: tickX, y2: endY + 1.6 });
      connect(piece, end.spine);
    }
    const d = end ? span - gauge / 2 - relief - 0.7 : span;
    piece.circles.push({ cx: center.x + direction * d, cy: middle(d), r: relief });
    if (direction < 0) sections.push(...side.reverse());
    else sections.push(...side.slice(1));
  }
  band(rib, sections);
  // A laser-cut tab has square edges across the stock thickness. The straight part
  // clears all four corners through the entire lift/drop stroke; the caps add end relief.
  rib.cuts.push(obround(center.x, center.y, width, tongue + drop + 0.3));
  const markY = center.y + (tongue + drop + 0.3 + width) / 2 + 0.3;
  rib.ticks.push({ x1: center.x, y1: markY, x2: center.x, y2: Math.min(center.y + depth * 0.55, markY + 1.5) });
  connect(piece, center.spine);
  return piece;
}

function waveTenons(triangles: Triangle[], x: Axis, z: Axis, fit: WaveFit, lighten: boolean) {
  const heights = skinStations(triangles, x.positions, z.positions, x.pitch, z.pitch);
  const joints: (WaveJoint | undefined)[][] = x.positions.map(() => []);
  const pieces: Stock[] = [];
  let serial = 0;
  x.positions.forEach((at, i) => {
    // A plane through the Möbius eye has two separate stock lengths.
    for (const { first, last } of runs(z.positions.length, j => Number.isFinite(heights[i][j]))) {
      const spine = stock('S' + (++serial), 'A', at), chain: WaveJoint[] = [];
      for (let j = first; j <= last; j++) {
        const isolated = !Number.isFinite(heights[i - 1]?.[j]) && !Number.isFinite(heights[i + 1]?.[j]);
        const joint = { x: at, y: heights[i][j], z: z.positions[j], tenon: (i + j) % 2 === 0 || isolated, spine };
        joints[i][j] = joint;
        chain.push(joint);
      }
      waveSpine(spine, chain, fit);
      pieces.push(spine);
    }
  });
  z.positions.forEach((_, j) => {
    let n = 0;
    for (const { first, last } of runs(x.positions.length, i => !!joints[i][j])) {
      for (const i of bondCenters(first, last, j)) {
        pieces.push(wavePanel('W' + (j + 1) + '-' + (++n), joints[i][j]!,
          i > first ? joints[i - 1][j] : undefined, i < last ? joints[i + 1][j] : undefined,
          i - 1 <= first, i + 1 >= last, x.pitch, fit));
      }
    }
  });
  return connectedStock(pieces, fit.thickness, fit.depth, lighten, 0);
}

export function generateInterlocking(state: DesignState, evaluator = createSurfaceEvaluator(state.surface)) {
  const config = state.interlocking;
  const pattern: InterlockingPattern = config.pattern;
  const depth = bounded(config.ribDepth, 0.1, 200, 24);
  const thickness = bounded(state.material.thickness, 0.05, 20, 1);
  const width = Math.max(0.4, thickness + (Number.isFinite(config.kerfTolerance) ? config.kerfTolerance : 0.15));
  const triangles = sampleSurfaceTriangles(evaluator);

  // Diagrid Waffle (斜交华夫格): slice in a 45-degree rotated XZ frame with rhombic-bay depth modulation
  const rotAngle = pattern === 'diagrid' || pattern === 'staggeredBaffle' ? Math.PI / 4 : 0;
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

  const countA = Math.round(bounded(config.xSlices, 2, 32, 10));
  const countB = Math.round(bounded(config.zSlices, 2, 32, 7));
  if (pattern === 'staggeredBaffle' || pattern === 'waveTenon') {
    const slot = Math.max(0.05, thickness + (Number.isFinite(config.kerfTolerance) ? config.kerfTolerance : 0.15));
    const fit = pattern === 'waveTenon' ? waveFit(thickness, slot, depth) : undefined;
    const bafflePitch = 2 * (Math.max(thickness, slot) + Math.max(1.2, thickness * 0.65)) + 1;
    const x = spacedAxis(minX, maxX, countA, fit?.minX ?? bafflePitch);
    const z = spacedAxis(minZ, maxZ, countB, fit?.minZ ?? bafflePitch);
    const assembly = fit ? waveTenons(workingTris, x, z, fit, config.lighteningHoles)
      : staggeredBaffles(workingTris, x, z, slot, thickness, depth, config.lighteningHoles);
    return { ...assembly, interlockingGrid: { xRows: x.positions.length, zRows: z.positions.length } };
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
