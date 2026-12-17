import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three';

export const MAX_PARTS = 512;
export const MAX_TRIANGLES = 1_200_000;

/** Join triangles across geometric edges, ignoring normal/UV seams. A shared corner alone is
 * not sufficient. Never run this across different CAD occurrences or source objects. */
export function splitMeshIslands(geometry: BufferGeometry, limit = MAX_PARTS): BufferGeometry[] {
  const pos = geometry.getAttribute('position');
  const index = geometry.index;
  const count = (index?.count ?? pos.count) / 3;
  const vertex = (i: number) => index ? index.getX(i) : i;
  const box = geometry.boundingBox!;
  const grid = 1e7 / box.getSize(new Vector3()).length();
  const points = new Map<string, number>();
  const ids = new Uint32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const x = Math.round((pos.getX(i) - box.min.x) * grid);
    const y = Math.round((pos.getY(i) - box.min.y) * grid);
    const z = Math.round((pos.getZ(i) - box.min.z) * grid);
    const key = x + ',' + y + ',' + z;
    let id = points.get(key);
    if (id === undefined) {
      id = points.size;
      points.set(key, id);
    }
    ids[i] = id;
  }
  const stride = points.size;
  points.clear();
  const edges = new Map<number, number>();
  const parents = Uint32Array.from({ length: count }, (_, i) => i);
  function root(i: number) {
    while (parents[i] !== i) {
      parents[i] = parents[parents[i]];
      i = parents[i];
    }
    return i;
  }
  function join(face: number, a: number, b: number) {
    const key = Math.min(a, b) * stride + Math.max(a, b);
    const neighbor = edges.get(key);
    if (neighbor === undefined) edges.set(key, face);
    else parents[root(face)] = root(neighbor);
  }
  for (let i = 0; i < count; i++) {
    const a = ids[vertex(i * 3)], b = ids[vertex(i * 3 + 1)], c = ids[vertex(i * 3 + 2)];
    if (a === b || b === c || a === c) { parents[i] = count; continue; }
    join(i, a, b);
    join(i, b, c);
    join(i, c, a);
  }
  edges.clear();
  const islands = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    if (parents[i] === count) continue;
    const key = root(i);
    let faces = islands.get(key);
    if (!faces) {
      if (islands.size >= limit) throw new Error('独立网格过多，请选择「保留原对象」或先在建模软件中整理零件。');
      faces = [];
      islands.set(key, faces);
    }
    faces.push(i);
  }
  if (!islands.size) throw new Error('没有可用的三角面，请检查模型。');
  if (islands.size === 1) return [geometry];

  // Compact the vertex buffers as well as the index. Unused vertices otherwise
  // enlarge every bounding box to the entire assembly and break the grab pivots.
  return Array.from(islands.values(), faces => {
    const local = new Map<number, number>();
    const indices: number[] = [];
    for (const face of faces) for (let k = 0; k < 3; k++) {
      const src = vertex(face * 3 + k);
      if (!local.has(src)) local.set(src, local.size);
      indices.push(local.get(src)!);
    }
    const part = new BufferGeometry().setIndex(indices);
    for (const name of ['position', 'normal', 'uv', 'color']) {
      const source = geometry.getAttribute(name);
      if (!source) continue;
      const values = new Float32Array(local.size * source.itemSize);
      for (const [src, dst] of local) {
        for (let j = 0; j < source.itemSize; j++) values[dst * source.itemSize + j] = source.getComponent(src, j);
      }
      part.setAttribute(name, new Float32BufferAttribute(values, source.itemSize));
    }
    part.computeBoundingBox();
    return part;
  });
}
