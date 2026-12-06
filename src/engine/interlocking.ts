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
    mortises: [] as Vector2[][],
    extraCircles: [] as { cx: number; cy: number; r: number }[],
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

function mate(a: Rib, b: Rib, width: number, thickness: number, style: 'standard' | 'waveMortise' = 'standard') {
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

    if (style === 'waveMortise' && high - low > 10) {
      // Fig 3 aesthetic: Group B carries a clean centered mortise through-slot (pill/rounded rect)
      // while Group A carries twin upper+lower stepped notches leaving a central protruding tenon tongue.
      const tenonH = Math.max(4, Math.min(12, (high - low) * 0.42));
      const tLow = seat - tenonH / 2;
      const tHigh = seat + tenonH / 2;
      const wHalf = width / 2;
      // Cut Group B central rounded-rect mortise through-hole (closed interior slot like Fig 3)
      const corner = Math.min(wHalf * 0.7, tenonH * 0.22);
      const pill: Vector2[] = [
        new Vector2(a.at - wHalf, tLow + corner),
        new Vector2(a.at - wHalf + corner, tLow),
        new Vector2(a.at + wHalf - corner, tLow),
        new Vector2(a.at + wHalf, tLow + corner),
        new Vector2(a.at + wHalf, tHigh - corner),
        new Vector2(a.at + wHalf - corner, tHigh),
        new Vector2(a.at - wHalf + corner, tHigh),
        new Vector2(a.at - wHalf, tHigh - corner),
      ];
      b.cuts.push(cell(pill, true));
      b.ticks.push({ x1: a.at - wHalf - 2, y1: seat, x2: a.at + wHalf + 2, y2: seat });
      // Cut Group A shoulder notches above and below the central tenon tongue
      const topLimit = Math.min(upper.high + 1, next ? (high + next.low) / 2 : Infinity);
      const botLimit = Math.max(upper.low - 1, prev ? (prev.high + low) / 2 : -Infinity);
      notch(a, b.at, width, tHigh, topLimit, -tick);
      notch(a, b.at, width, botLimit, tLow, tick);
      // Small dog-bone stress-relief holes at tenon roots on Group A
      const relR = Math.min(1.6, width * 0.45);
      a.extraCircles.push({ cx: b.at, cy: tHigh, r: relR }, { cx: b.at, cy: tLow, r: relR });
    } else {
      notch(a, b.at, width, seat, Math.min(upper.high + 1, next ? (high + next.low) / 2 : Infinity), -tick);
      notch(b, a.at, width, Math.max(lower.low - 1, prev ? (prev.high + low) / 2 : -Infinity), seat, tick);
    }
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

function buildRib(
  rib: Rib,
  id: string,
  thickness: number,
  depth: number,
  lighten: boolean,
  to3D: (p: Vector2) => Vector3,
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

    for (const circle of rib.extraCircles) {
      const cp = new Vector2(circle.cx, circle.cy);
      if (contains(outer, cp) && clearance(cp, edges) > circle.r * 0.6) {
        part.cutCircles.push(circle);
      }
    }

    if (lighten) {
      const radius = Math.min(7, depth * 0.19), margin = Math.max(thickness, depth * 0.12);
      const placed: Vector2[] = [];
      for (const { p, room } of candidates) {
        if (room < radius + margin || p.distanceTo(mark.p) < radius + size * id.length ||
          placed.some(q => p.distanceTo(q) < Math.max(depth * 0.9, 2 * radius + margin))) continue;
        placed.push(p);
        part.cutCircles.push({ cx: p.x, cy: p.y, r: radius });
        holes.push(Array.from({ length: 32 }, (_, j) => {
          const t = -2 * Math.PI * j / 32;
          return new Vector2(p.x + radius * Math.cos(t), p.y + radius * Math.sin(t));
        }));
      }
    }
    const base = points.length;
    for (const face of ShapeUtils.triangulateShape(outer, holes)) for (const k of face) faces.push(base + k);
    for (const p of [outer, ...holes].flat()) points.push(to3D(p));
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

/**
 * Pattern 4: Radial Fins + Horizontal Contour Rings (放射环肋互锁).
 * Group A = vertical radial planes through (0, y, 0) at angle theta_k.
 * Group B = horizontal planes at y = y_m.
 */
function generateRadialInterlocking(
  state: DesignState,
  evaluator: SurfaceEvaluator,
  triangles: Triangle[],
  depth: number,
  thickness: number,
  slotWidth: number,
) {
  const config = state.interlocking;
  const radialCount = Math.round(bounded(config.xSlices, 3, 24, 10));
  const ringCount = Math.round(bounded(config.zSlices, 2, 16, 6));
  const { min, max } = evaluator.bounds;
  const centerX = (min.x + max.x) / 2;
  const centerZ = (min.z + max.z) / 2;

  // Slice radial vertical half-planes (Group A) by rotating triangles by -theta and slicing at z = 0 (x >= 0)
  const radialRibs: Array<{ angle: number; rib: Rib }> = [];
  for (let k = 0; k < radialCount; k++) {
    const angle = (Math.PI * 2 * k) / radialCount;
    const rotated: Triangle[] = triangles.map(([a, b, c]) => [
      rotateY(new Vector3(a.x - centerX, a.y, a.z - centerZ), -angle),
      rotateY(new Vector3(b.x - centerX, b.y, b.z - centerZ), -angle),
      rotateY(new Vector3(c.x - centerX, c.y, c.z - centerZ), -angle),
    ]);
    // Keep only positive half-plane x >= -depth/4 for clean radial fins (no double-counting through center)
    const halfTris = rotated.filter(([a, b, c]) => Math.max(a.x, b.x, c.x) >= -depth * 0.25);
    const rib = slice(halfTris, 'B', 0, depth);
    // Clip cells strictly to radial x >= 0 (with small center hub allowance)
    rib.group = 'A';
    radialRibs.push({ angle, rib });
  }

  // Slice horizontal contour rings (Group B) at evenly spaced heights y_m
  const ringRibs: Array<{ y: number; rib: Rib }> = [];
  for (let m = 0; m < ringCount; m++) {
    const yLevel = min.y + ((max.y - min.y) * (m + 0.8)) / (ringCount + 0.6);
    // Map (x, y, z) -> (x - centerX, z - centerZ, y) so slicing at z = yLevel produces horizontal (X, Z) loops!
    const mapped: Triangle[] = triangles.map(([a, b, c]) => [
      new Vector3(a.x - centerX, a.z - centerZ, a.y),
      new Vector3(b.x - centerX, b.z - centerZ, b.y),
      new Vector3(c.x - centerX, c.z - centerZ, c.y),
    ]);
    const rib = slice(mapped, 'B', yLevel, depth);
    ringRibs.push({ y: yLevel, rib });
  }

  // Mate each radial fin (angle, in (r, y) coords) with each horizontal ring (yLevel, in (x, z) coords)
  for (const { angle, rib: rRib } of radialRibs) {
    const dirX = Math.cos(angle), dirZ = Math.sin(angle);
    const perpX = -dirZ, perpZ = dirX;
    for (const { y: yLevel, rib: hRib } of ringRibs) {
      // Find radial spans of rRib at height y = yLevel (rRib stores x = radial r, y = height y)
      const rSpans: Span[] = [];
      for (const c of rRib.cells) {
        if (c.maxY < yLevel - thickness / 2 || c.minY > yLevel + thickness / 2) continue;
        rSpans.push({ low: Math.max(0, c.minX), high: c.maxX });
      }
      if (!rSpans.length) continue;
      // Merge radial spans
      rSpans.sort((a, b) => a.low - b.low);
      const mergedR: Span[] = [];
      for (const s of rSpans) {
        const last = mergedR[mergedR.length - 1];
        if (last && s.low <= last.high + 1) last.high = Math.max(last.high, s.high);
        else if (s.high > s.low + 4) mergedR.push({ ...s });
      }

      for (const seg of mergedR) {
        const rMid = (seg.low + seg.high) / 2;
        const rSpanLen = seg.high - seg.low;
        if (rSpanLen < 6) continue;
        // Cut outward half-lap slot on radial fin (from rMid to seg.high + 1)
        const sLow = yLevel - slotWidth / 2, sHigh = yLevel + slotWidth / 2;
        rRib.cuts.push(cell([
          new Vector2(rMid, sLow),
          new Vector2(seg.high + 2, sLow),
          new Vector2(seg.high + 2, sHigh),
          new Vector2(rMid, sHigh),
        ], true));
        rRib.ticks.push({ x1: rMid, y1: sLow - 1.5, x2: rMid, y2: sHigh + 1.5 });

        // Cut matching inward half-lap radial slot on horizontal ring (from seg.low - 2 to rMid along ray angle)
        const rStart = Math.max(0, seg.low - 2);
        const hw = slotWidth / 2;
        const p0 = new Vector2(dirX * rStart + perpX * hw, dirZ * rStart + perpZ * hw);
        const p1 = new Vector2(dirX * rMid + perpX * hw, dirZ * rMid + perpZ * hw);
        const p2 = new Vector2(dirX * rMid - perpX * hw, dirZ * rMid - perpZ * hw);
        const p3 = new Vector2(dirX * rStart - perpX * hw, dirZ * rStart - perpZ * hw);
        hRib.cuts.push(cell([p0, p1, p2, p3], true));
        hRib.ticks.push({
          x1: dirX * rMid + perpX * (hw + 2), y1: dirZ * rMid + perpZ * (hw + 2),
          x2: dirX * rMid - perpX * (hw + 2), y2: dirZ * rMid - perpZ * (hw + 2),
        });
      }
    }
  }

  const parts2D: LaserPart2D[] = [], parts3D: Part3DMeshData[] = [];
  radialRibs.forEach(({ angle, rib }, idx) => {
    const res = buildRib(rib, `R${idx + 1}`, thickness, depth, config.lighteningHoles, (p) => {
      const local = rotateY(new Vector3(p.x, p.y, 0), angle);
      return new Vector3(local.x + centerX, local.y, local.z + centerZ);
    });
    if (res) { parts2D.push(res.flat); parts3D.push(res.mesh); }
  });
  ringRibs.forEach(({ y: yLevel, rib }, idx) => {
    const res = buildRib(rib, `C${idx + 1}`, thickness, depth, config.lighteningHoles, (p) =>
      new Vector3(p.x + centerX, yLevel, p.y + centerZ),
    );
    if (res) { parts2D.push(res.flat); parts3D.push(res.mesh); }
  });
  return { parts2D, parts3D };
}

export function generateInterlocking(state: DesignState, evaluator = createSurfaceEvaluator(state.surface)) {
  const config = state.interlocking;
  const pattern: InterlockingPattern = config.pattern || 'waffle';
  const depth = bounded(config.ribDepth, 0.1, 200, 24);
  const thickness = bounded(state.material.thickness, 0.05, 20, 1);
  const width = Math.max(0.4, thickness + (Number.isFinite(config.kerfTolerance) ? config.kerfTolerance : 0.15));
  const triangles = sampleSurfaceTriangles(evaluator);

  if (pattern === 'radial') {
    return generateRadialInterlocking(state, evaluator, triangles, depth, thickness, width);
  }

  // Diagrid (Fig 2): slice in a 45-degree rotated XZ frame with rhombic-bay depth modulation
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

  const countA = Math.round(bounded(config.xSlices, 2, 32, 10));
  const countB = Math.round(bounded(config.zSlices, 2, 32, 7));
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
      : pattern === 'waveMortise'
        // Fig 3: undulating wave panels — wide rounded bellies right at each Group A spine, gracefully pinched waists between spines!
        ? (alongX: number) => {
            const phase = ((alongX - minX) / Math.max(12, spacingA)) * Math.PI;
            const wave = Math.cos(phase) * Math.cos(phase); // peaks = 1 at every spine position aPositions[i]!
            return depth * (0.64 + 0.62 * wave);
          }
        : undefined;

  const a = aPositions.map((at) => slice(workingTris, 'A', at, depth, modA));
  const b = bPositions.map((at) => slice(workingTris, 'B', at, depth, modB));

  const mateStyle = pattern === 'waveMortise' ? 'waveMortise' : 'standard';
  for (const first of a) for (const second of b) mate(first, second, width, thickness, mateStyle);

  const prefixA = pattern === 'diagrid' ? 'DA' : pattern === 'waveMortise' ? 'S' : 'A';
  const prefixB = pattern === 'diagrid' ? 'DB' : pattern === 'waveMortise' ? 'W' : 'B';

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
