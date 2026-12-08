import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three';
import type { LaserPart2D, Part3DMeshData, Point2D } from '../types/design';

export function bounded(value: number, low: number, high: number, fallback: number) {
  return Math.max(low, Math.min(high, Number.isFinite(value) ? value : fallback));
}

export function signedArea(loop: Point2D[]) {
  let twiceArea = 0;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    twiceArea += loop[j].x * loop[i].y - loop[i].x * loop[j].y;
  }
  return twiceArea / 2;
}

export function openLoop(loop: Point2D[]) {
  const first = loop[0], last = loop[loop.length - 1];
  return first && first.x === last.x && first.y === last.y ? loop.slice(0, -1) : loop;
}

export function newLaserPart(id: string, group: LaserPart2D['group'], stepIndex: number): LaserPart2D {
  return { id, label: id, group, stepIndex, cutPolygons: [], cutHoles: [], cutCircles: [],
    scoreLines: [], engraveTexts: [], width: 0, height: 0 };
}

/** Close each contour and move every layer into a common lower-left part coordinate system. */
export function normalizePart(part: LaserPart2D) {
  let x = Infinity, y = Infinity, right = -Infinity, top = -Infinity;
  for (const loop of part.cutPolygons) for (const p of loop) {
    x = Math.min(x, p.x); y = Math.min(y, p.y);
    right = Math.max(right, p.x); top = Math.max(top, p.y);
  }
  if (!Number.isFinite(x)) return part;
  const closed = (loop: Point2D[]) => {
    const pts = openLoop(loop).map(p => ({ x: p.x - x, y: p.y - y }));
    return pts.length ? [...pts, { ...pts[0] }] : [];
  };
  part.cutPolygons = part.cutPolygons.map(closed);
  part.cutHoles = part.cutHoles.map(closed);
  if (part.cutPaths) {
    part.cutPaths = part.cutPaths
      .filter(path => path.length >= 2)
      .map(path => path.map(p => ({ x: p.x - x, y: p.y - y })));
  }
  part.cutCircles = part.cutCircles.map(c => ({ ...c, cx: c.cx - x, cy: c.cy - y }));
  part.scoreLines = part.scoreLines.map(l => ({ x1: l.x1 - x, x2: l.x2 - x, y1: l.y1 - y, y2: l.y2 - y }));
  part.engraveTexts = part.engraveTexts.map(t => ({ ...t, x: t.x - x, y: t.y - y }));
  part.width = right - x; part.height = top - y;
  return part;
}

/** Symmetric skins about the neutral sheet. Only free edges get side walls, including holes. */
export function thickenSheet(points: Vector3[], triangles: number[], thickness: number, faceted = false, skinOffsets?: Vector3[]) {
  const normals = points.map(() => new Vector3());
  const faces: number[] = [];
  const edges = new Map<number, [number, number]>();
  const ab = new Vector3(), ac = new Vector3();
  for (let i = 0; i < triangles.length; i += 3) {
    const a = triangles[i], b = triangles[i + 1], c = triangles[i + 2];
    const normal = ab.subVectors(points[b], points[a]).cross(ac.subVectors(points[c], points[a]));
    if (normal.lengthSq() < 1e-20) continue;
    faces.push(a, b, c);
    normals[a].add(normal); normals[b].add(normal); normals[c].add(normal);
    for (const [from, to] of [[a, b], [b, c], [c, a]]) {
      const key = Math.min(from, to) * points.length + Math.max(from, to);
      if (!edges.delete(key)) edges.set(key, [from, to]);
    }
  }
  const offsets = normals.map(n => n.normalize().multiplyScalar(thickness / 2));
  if (skinOffsets) offsets.forEach(offset => skinOffsets.push(offset));
  const positions: number[] = [], indices: number[] = [];
  const skin = faceted ? faces : points.map((_, i) => i);
  function vertex(i: number, sign: number) {
    const p = points[i], d = offsets[i];
    positions.push(p.x + sign * d.x, p.y + sign * d.y, p.z + sign * d.z);
    return positions.length / 3 - 1;
  }
  for (const sign of [1, -1]) for (const i of skin) vertex(i, sign);
  for (let i = 0; i < faces.length; i++) indices.push(faceted ? i : faces[i]);
  for (let i = 0; i < faces.length; i += 3) {
    indices.push(skin.length + indices[i], skin.length + indices[i + 2], skin.length + indices[i + 1]);
  }
  for (const [a, b] of edges.values()) {
    const at = vertex(a, 1), ab = vertex(a, -1), bb = vertex(b, -1), bt = vertex(b, 1);
    indices.push(at, ab, bb, at, bb, bt);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  // The two indexed skins let mass calculations recover the neutral triangles even after posing.
  geometry.userData.sheetTopology = { skinVertices: skin.length, faceIndices: faces.length };
  return geometry;
}

/** Integrate each neutral triangle once; also accepts ordinary indexed or triangle-soup surfaces. */
export function sheetMoments(geometry: BufferGeometry) {
  const pos = geometry.getAttribute('position'), index = geometry.index;
  const topology = geometry.userData.sheetTopology as { skinVertices: number; faceIndices: number } | undefined;
  const moment = new Vector3(), a = new Vector3(), b = new Vector3(), c = new Vector3();
  const ab = new Vector3(), ac = new Vector3(), opposite = new Vector3();
  let area = 0;
  const count = topology?.faceIndices ?? index?.count ?? pos?.count ?? 0;
  function read(i: number, out: Vector3) {
    const k = index ? index.getX(i) : i;
    out.fromBufferAttribute(pos, k);
    if (topology) out.lerp(opposite.fromBufferAttribute(pos, k + topology.skinVertices), 0.5);
  }
  for (let i = 0; i + 2 < count; i += 3) {
    read(i, a); read(i + 1, b); read(i + 2, c);
    const weight = ab.subVectors(b, a).cross(ac.subVectors(c, a)).length() / 2;
    area += weight;
    moment.addScaledVector(a.add(b).add(c), weight / 3);
  }
  return { area, moment };
}

export function meshPart(id: string, group: Part3DMeshData['group'], stepIndex: number, geometry: BufferGeometry): Part3DMeshData {
  const { area, moment } = sheetMoments(geometry);
  const center = area ? moment.divideScalar(area) : moment;
  const direction = new Vector3(center.x, Math.max(10, center.y * 0.3), center.z).normalize();
  return { id, label: id, group, stepIndex, geometry, centroid: center.toArray(), explodeDir: direction.toArray() };
}

export function groundParts(parts: Part3DMeshData[]): number {
  let floor = Infinity;
  for (const { geometry } of parts) {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    floor = Math.min(floor, geometry.boundingBox!.min.y);
  }
  if (!Number.isFinite(floor) || floor === 0) return 0;
  for (const part of parts) {
    part.geometry.translate(0, -floor, 0);
    part.centroid[1] -= floor;
  }
  return floor;
}
