import { Vector3, type BufferGeometry } from 'three';
import type { ImportedUnitMesh3D, UnitModelConnectLayout, UnitModelConnectorKind,
  UnitModelPortAnchor3D as Anchor, UnitModelPortDef } from '../types/design';
import { signedArea } from './planarGraph';
import { convexHull } from './stability';

const up = new Vector3(0,1,0), right = new Vector3(1,0,0);
const directions = [right, up, new Vector3(0,0,1)].flatMap(n => [n, n.clone().negate()]);

export function portTangent(n: Vector3, preferred = up) {
  const t = preferred.clone().projectOnPlane(n);
  if (t.lengthSq() < 1e-12) t.copy(Math.abs(n.y) < .9 ? up : right).projectOnPlane(n);
  return t.normalize();
}

interface Triangle {
  ids: number[];
  normal: Vector3;
  center: Vector3;
  area: number;
}
interface Patch { triangles: number[]; area: number }

function clusters(tris: Triangle[], vertexCount: number, dim: number) {
  const edges = new Map<number,number>(), neighbors = tris.map(() => [] as number[]);
  tris.forEach(({ids},i) => {
    for (let k = 0; k < 3; k++) {
      const a = ids[k], b = ids[(k+1)%3], key = Math.min(a,b)*vertexCount+Math.max(a,b);
      const j = edges.get(key);
      if (j === undefined) edges.set(key,i);
      else { neighbors[i].push(j); neighbors[j].push(i); edges.delete(key); }
    }
  });
  const patches: Patch[] = [], used = new Uint8Array(tris.length);
  const delta = new Vector3();
  tris.forEach((seed,i) => {
    if (used[i] || !seed.area) return;
    const triangles = [i];
    let area = seed.area;
    used[i] = 1;
    for (let k = 0; k < triangles.length; k++) {
      const current = triangles[k];
      for (const j of neighbors[current]) {
        if (used[j] || tris[current].normal.dot(tris[j].normal) < .965 ||
            Math.abs(delta.subVectors(tris[j].center,seed.center).dot(seed.normal)) > dim*.015) continue;
        used[j] = 1;
        triangles.push(j);
        area += tris[j].area;
      }
    }
    patches.push({triangles,area});
  });
  return patches;
}

export function extractUnitModelCandidates(geometry: BufferGeometry, brepFaces?: ImportedUnitMesh3D['brepFaces'],
  onGroupCount?: (count: number) => void): Anchor[] {
  const attr = geometry.getAttribute('position');
  if (!attr?.count) return [];
  geometry.computeBoundingBox();
  const box = geometry.boundingBox!, center = box.getCenter(new Vector3());
  const dim = Math.max(...box.getSize(new Vector3()).toArray());
  if (!(dim > 0)) return [];
  // OCCT duplicates positions across face boundaries. Keep the triangle order,
  // but accumulate incident normals at the same geometric corner.
  const points: Vector3[] = [], lookup = new Map<string,number>();
  const ids = new Uint32Array(attr.count);
  for (let i = 0; i < attr.count; i++) {
    const p = new Vector3().fromBufferAttribute(attr,i), key = p.toArray().map(x => Math.round(x*1e7/dim)).join(',');
    let id = lookup.get(key);
    if (id === undefined) { id = points.length; points.push(p); lookup.set(key,id); }
    ids[i] = id;
  }
  const normals = points.map(() => new Vector3()), weights = new Float64Array(points.length);
  const index = geometry.index, tris: Triangle[] = [];
  const a = new Vector3(), b = new Vector3();
  let volume = 0, totalArea = 0;
  for (let i = 0; i+2 < (index?.count ?? attr.count); i += 3) {
    const tri = [i,i+1,i+2].map(k => ids[index ? index.getX(k) : k]);
    const [p,q,r] = tri.map(k => points[k]);
    const n = a.subVectors(q,p).cross(b.subVectors(r,p)).clone();
    const area = n.length()/2;
    volume += n.dot(a.subVectors(p,center));
    totalArea += area;
    tris.push({ids:tri,normal:n.normalize(),area,center:p.clone().add(q).add(r).divideScalar(3)});
    if (!area) continue;
    // Corner-angle weighting removes the bias from a diagonal through a quad.
    tri.forEach((id,k) => {
      const angle = a.subVectors(points[tri[(k+1)%3]],points[id]).angleTo(b.subVectors(points[tri[(k+2)%3]],points[id]));
      normals[id].addScaledVector(n,angle);
      weights[id] += angle;
    });
  }
  if (!totalArea) return [];
  if (volume < -1e-9 * dim ** 3) {
    tris.forEach(t => t.normal.negate());
    normals.forEach(n => n.negate());
  }
  const result: Anchor[] = [], counts = {face:0,point:0};
  function add(kind: UnitModelConnectorKind, p: Vector3, n: Vector3, outline?: Anchor['faceOutline']) {
    const targetIndex = counts[kind]++;
    const anchor: Anchor = {unitId:'M1', portId:kind+'-'+targetIndex, kind, targetIndex,
      label:(kind === 'face' ? '连接面 ' : '连接点 ')+(targetIndex+1),
      position:p.toArray(), normal:n.toArray(), tangent:portTangent(n).toArray(), faceOutline:outline};
    result.push(anchor);
    return anchor;
  }
  function face({triangles,area}: Patch, direction?: Vector3) {
    if (!area) return;
    const p = new Vector3(), n = new Vector3(), vertices = new Set<number>();
    for (const i of triangles) {
      const t = tris[i];
      p.addScaledVector(t.center,t.area);
      n.addScaledVector(t.normal,t.area);
      for (const id of t.ids) vertices.add(id);
    }
    p.divideScalar(area);
    if (direction) n.copy(direction);
    if (n.length() < area*1e-7 && !direction) return;
    n.normalize();
    const u = portTangent(n), w = n.clone().cross(u);
    const hull = convexHull([...vertices].map(id => ({x:points[id].dot(u),y:points[id].dot(w),id})));
    if (hull.length < 3) return;
    const count = Math.min(32,hull.length);
    const anchor = add('face',p,n,Array.from({length:count},(_,i) => points[hull[Math.floor(i*hull.length/count)].id].toArray()));
    // A convex fan would fill holes or cut through a curved skin (e.g. the arched tile).
    // Cache only these exceptions, once per base unit. Rigid copies share the same array.
    if (!direction && (Math.abs(signedArea(hull)-area) > area*1e-5 ||
        triangles.some(i => tris[i].normal.dot(n) < .99999))) {
      const coords = new Float32Array(triangles.length*9), delta = new Vector3();
      let k = 0;
      for (const i of triangles) for (const id of tris[i].ids) {
        delta.subVectors(points[id],p);
        coords[k++] = delta.dot(u);
        coords[k++] = delta.dot(w);
        coords[k++] = delta.dot(n);
      }
      anchor.localFaceTriangles = coords;
    }
  }
  const cad = !!brepFaces?.length;
  const patches = cad ? brepFaces.flatMap(({first,last}) => {
    if (first < 0 || last < first || last >= tris.length) return [];
    const triangles = Array.from({length:last-first+1},(_,k) => k+first);
    return [{triangles,area:triangles.reduce((s,i) => s+tris[i].area,0)}];
  }) : clusters(tris,points.length,dim);
  onGroupCount?.(patches.length);
  patches.sort((a,b) => b.area-a.area);
  for (const [i,patch] of patches.slice(0,cad ? 32 : 28).entries()) {
    if (i < 28 || patch.area >= .008*totalArea) face(patch);
  }
  if (counts.face < 4 || (!cad && patches.filter(p => p.area >= .008*totalArea).length < 4)) {
    result.splice(22);
    counts.face = result.length;
    for (const direction of directions) {
      let extreme = -Infinity;
      const triangles: number[] = [];
      tris.forEach(t => { if (t.area) extreme = Math.max(extreme,t.center.dot(direction)); });
      let area = 0;
      tris.forEach((t,i) => {
        if (t.area && extreme-t.center.dot(direction) <= .04*dim && Math.abs(t.normal.dot(direction)) > .25) {
          triangles.push(i); area += t.area;
        }
      });
      face({triangles,area},direction);
    }
  }

  const picked: Vector3[] = [];
  function pick(id: number) {
    const p = points[id];
    if (!weights[id] || picked.some(q => q.distanceToSquared(p) < (.08*dim)**2)) return;
    const n = normals[id].clone();
    if (n.lengthSq() < 1e-12) n.subVectors(p,center);
    if (!n.lengthSq()) n.copy(up);
    picked.push(p);
    add('point',p,n.normalize());
  }
  function nearest(target: Vector3) {
    let best = Infinity, id = 0;
    points.forEach((p,i) => {
      const d = p.distanceToSquared(target);
      if (weights[i] && d < best) { best = d; id = i; }
    });
    pick(id);
  }
  for (const y of [box.min.y,box.max.y]) for (const z of [box.min.z,box.max.z])
    for (const x of [box.min.x,box.max.x]) nearest(new Vector3(x,y,z));
  for (const d of directions) {
    let best = -Infinity, id = 0;
    points.forEach((p,i) => {
      const value = p.dot(d);
      if (weights[i] && (value > best || (value === best && p.distanceToSquared(center) < points[id].distanceToSquared(center)))) {
        best = value; id = i;
      }
    });
    pick(id);
  }
  const sharpness = normals.map((n,i) => weights[i] ? 1-n.length()/weights[i] : -1);
  const order = points.map((_,i) => i).sort((i,j) => sharpness[j]-sharpness[i]);
  for (const id of order) {
    if (picked.length >= 28) break;
    pick(id);
  }
  return result;
}

export function suggestDefaultUnitPorts(candidates: Anchor[], kind: UnitModelConnectorKind,
  layout: UnitModelConnectLayout | 'surface' | 'single' = 'single'): UnitModelPortDef[] {
  const options = candidates.filter(p => p.kind === kind);
  const picked: Anchor[] = [];
  const two = layout === 'chain' || layout === 'ring';
  const corners = layout === 'staggeredGrid' || layout === 'hingeStrip';
  function rectangle(horizontal: number, vertical: number, fixed: number) {
    const minSpan = layout === 'hingeStrip' ? 1e-3 : 0;
    let area = 0;
    for (const a of options) for (const b of options) {
      const x = a.position[horizontal], y = a.position[vertical], level = a.position[fixed];
      const u = b.position[horizontal], v = b.position[vertical];
      if (u-x <= minSpan || v-y <= minSpan || Math.abs(b.position[fixed]-level) > 1e-5 || (u-x)*(v-y) <= area) continue;
      const at = (s: number,t: number) => options.find(p =>
        Math.hypot(p.position[horizontal]-s,p.position[vertical]-t,p.position[fixed]-level) < 1e-5);
      const c = at(u,y), d = at(x,v);
      if (c && d) { area = (u-x)*(v-y); picked.splice(0,4,a,c,d,b); }
    }
  }
  if (corners) rectangle(0,2,1);
  // Some shells (tetArch) have a trapezoidal footprint but rectangular side edges.
  if (layout === 'hingeStrip' && !picked.length) rectangle(0,1,2);
  if (layout === 'hingeStrip' && !picked.length) rectangle(2,1,0);
  const goals = corners ? [[-1,-1],[1,-1],[-1,1],[1,1]] : [[-1,0],[1,0],[0,-1],[0,1]];
  for (const [x,z] of goals) {
    if (picked.length >= (two ? 2 : 4)) break;
    const choices = options.filter(p => !picked.some(q => p === q || (layout === 'hingeStrip' &&
      Math.hypot(...p.position.map((v,i) => v-q.position[i])) < 1e-6)));
    if (!choices.length) break;
    const score = ({position:[a,b,c]}: Anchor) =>
      x*a+z*c - .1*Math.abs(z*a-x*c) - .01*Math.abs(b-(picked[0]?.position[1] ?? 0));
    picked.push(choices.reduce((a,b) => score(a) >= score(b) ? a : b));
  }
  return picked.map(({targetIndex,label},i) => ({id:'P'+(i+1),kind,targetIndex,label}));
}
