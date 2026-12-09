import type { Point2D } from '../types/design';

export function signedArea(loop: Point2D[]) {
  let twiceArea = 0;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    twiceArea += loop[j].x * loop[i].y - loop[i].x * loop[j].y;
  }
  return twiceArea / 2;
}

/** A metric weld, including neighbours on the other side of a grid-cell boundary. */
export class PlanarVertices {
  readonly points: Point2D[] = [];
  private cells = new Map<string, number[]>();

  constructor(private tolerance: number) {}

  index(p: Point2D): number {
    const x = Math.floor(p.x / this.tolerance), y = Math.floor(p.y / this.tolerance);
    let nearest = -1, best = this.tolerance ** 2;
    for (let i = x - 1; i <= x + 1; i++) for (let j = y - 1; j <= y + 1; j++) {
      for (const id of this.cells.get(i + ',' + j) ?? []) {
        const q = this.points[id], d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2;
        if (d <= best) { nearest = id; best = d; }
      }
    }
    if (nearest >= 0) return nearest;
    const id = this.points.push(p) - 1, key = x + ',' + y;
    const bucket = this.cells.get(key);
    if (bucket) bucket.push(id);
    else this.cells.set(key, [id]);
    return id;
  }
}

/** Rings bordering the face on the left of each half-edge. Outer rings are CCW. */
export function faceRings(points: Point2D[], edges: Iterable<{ a: number; b: number }>): number[][] {
  const neighbors = points.map(() => new Set<number>());
  for (const { a, b } of edges) if (a !== b) {
    neighbors[a].add(b); neighbors[b].add(a);
  }
  const tips = points.map((_, i) => i).filter(i => neighbors[i].size === 1);
  while (tips.length) {
    const a = tips.pop()!;
    for (const b of neighbors[a]) {
      neighbors[b].delete(a);
      if (neighbors[b].size === 1) tips.push(b);
    }
    neighbors[a].clear();
  }

  const turns = new Map<number, number>(), n = points.length;
  neighbors.forEach((adjacent, at) => {
    const p = points[at];
    const angle = (i: number) => Math.atan2(points[i].y - p.y, points[i].x - p.x);
    const ccw = [...adjacent].sort((a, b) => angle(a) - angle(b));
    ccw.forEach((from, i) => turns.set(from*n + at, at*n + ccw[(i + ccw.length - 1) % ccw.length]));
  });
  const rings: number[][] = [];
  for (const start of turns.keys()) {
    let edge = start;
    const walk: number[] = [], index = new Map<number, number>();
    // A bridge or articulation can visit a vertex twice in the same face.
    // Split its walk there so triangulation receives simple contours and holes.
    do {
      const a = Math.floor(edge / n);
      index.set(a, walk.length); walk.push(a);
      const b = edge % n, repeat = index.get(b), next = turns.get(edge)!;
      if (repeat !== undefined) {
        const ring = walk.splice(repeat);
        for (const i of ring) index.delete(i);
        if (ring.length >= 3) rings.push(ring);
      }
      turns.delete(edge); edge = next;
    } while (edge !== start);
  }
  return rings;
}
