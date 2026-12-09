import { Box3, Quaternion, ShapeUtils, Vector2, Vector3 } from 'three';
import type { ImportedOrigami2D, OrigamiConfig, OrigamiCreaseKind, Point2D } from '../types/design';
import { projectBars, type FoldEdge, type FoldMesh } from './origamiKinematics';
import { faceRings, PlanarVertices, signedArea } from './planarGraph';
import { pointInPolygon } from './vectorImport';

type Kind = 'B' | OrigamiCreaseKind;
type Segment = { a: Vector2; b: Vector2; delta: Vector2; length: number; cuts: number[]; kind: Kind; strength: number };
type PlanarEdge = { a: number; b: number; kind: Kind; strength: number };
type Hinge = FoldEdge & { strength: number; c: number; d: number };
type ScoreEdge = Pick<FoldEdge, 'a' | 'b' | 'kind'> & { face: number };
const edgeKey = (a: number, b: number, count: number) => Math.min(a, b)*count + Math.max(a, b);
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function subdivide(pattern: ImportedOrigami2D, width: number) {
  const scale = width / pattern.origWidth, tol = Math.max(.25, width*.002);
  const outerLoop = pattern.outerLoop.map(p => new Vector2(p.x*scale, p.y*scale));
  const pool = new PlanarVertices(tol);
  const outerIds = outerLoop.map(p => pool.index(p));
  const segments: Segment[] = [];
  function segment(a: Vector2, b: Vector2, kind: Kind, strength = 1) {
    const delta = b.clone().sub(a), length = delta.length();
    if (length > 1e-9) segments.push({ a, b, delta, length, cuts: [0, 1], kind, strength });
  }
  outerLoop.forEach((p, i) => segment(p, outerLoop[(i+1)%outerLoop.length], 'B'));
  for (const c of pattern.creases) segment(new Vector2(c.x1*scale, c.y1*scale), new Vector2(c.x2*scale, c.y2*scale), c.kind, c.foldStrength);

  // Project endpoints as well as proper crossings: this splits collinear overlaps,
  // exact T-junctions, and the tiny gaps commonly left by drawing software.
  function project(p: Vector2, s: Segment) {
    const dx = p.x - s.a.x, dy = p.y - s.a.y;
    const t = (dx*s.delta.x + dy*s.delta.y) / (s.length*s.length);
    if (t > 0 && t < 1 && Math.abs(dx*s.delta.y - dy*s.delta.x) <= tol*s.length) s.cuts.push(t);
  }
  const sweep = segments.map(s => ({ s, lo: Math.min(s.a.x,s.b.x), hi: Math.max(s.a.x,s.b.x),
    bottom: Math.min(s.a.y,s.b.y), top: Math.max(s.a.y,s.b.y) })).sort((a,b) => a.lo-b.lo);
  for (let i = 0; i < sweep.length; i++) {
    const { s, hi, bottom, top } = sweep[i];
    for (let j = i+1; j < sweep.length && sweep[j].lo <= hi+tol; j++) {
      if (sweep[j].bottom > top+tol || sweep[j].top < bottom-tol) continue;
      const t = sweep[j].s, det = s.delta.cross(t.delta);
      project(s.a,t); project(s.b,t); project(t.a,s); project(t.b,s);
      if (Math.abs(det) < 1e-12*s.length*t.length) continue;
      const diff = t.a.clone().sub(s.a), u = diff.cross(t.delta)/det, v = diff.cross(s.delta)/det;
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) { s.cuts.push(u); t.cuts.push(v); }
    }
  }
  const pieces: PlanarEdge[] = [];
  for (const s of segments) {
    let a = pool.index(s.a);
    for (const t of s.cuts.sort((a,b) => a-b)) {
      const b = pool.index(s.a.clone().addScaledVector(s.delta,t));
      if (a !== b) pieces.push({ a, b, kind: s.kind, strength: s.strength });
      a = b;
    }
  }
  const flat = pool.points.map(p => new Vector2(p.x,p.y)), graph = new Map<number, PlanarEdge>();
  for (const e of pieces) {
    const key = edgeKey(e.a,e.b,flat.length);
    if (graph.has(key) || (e.kind !== 'B' && !pointInPolygon(flat[e.a].clone().lerp(flat[e.b],.5), outerLoop))) continue;
    graph.set(key,e); // Border segments were inserted first.
  }
  return { flat, graph, outerLoop, outerIds, tol };
}

/** Earcut a planar region (possibly with islands), preserving collinear hinge vertices. */
function triangulate(flat: Vector2[], outer: number[], holes: number[][]) {
  const ids = outer.concat(...holes);
  const triangles = ShapeUtils.triangulateShape(outer.map(i => flat[i]), holes.map(h => h.map(i => flat[i])))
    .map(tri => tri.map(i => ids[i]));
  const used = new Set(triangles.flat());
  for (const id of ids) if (!used.has(id)) {
    const p = flat[id];
    for (const [k, tri] of triangles.entries()) {
      const side = tri.findIndex((a,i) => {
        const b = tri[(i+1)%3], ab = flat[b].clone().sub(flat[a]), ap = p.clone().sub(flat[a]);
        return Math.abs(ab.cross(ap)) < 1e-8*ab.length() && ap.dot(ab) > 0 && ap.dot(ab) < ab.lengthSq();
      });
      if (side < 0) continue;
      const a = tri[side], b = tri[(side+1)%3], c = tri[(side+2)%3];
      triangles[k] = [a,id,c]; triangles.push([id,b,c]); break;
    }
  }
  // CW in the drawing gives the upper skin a +Y normal under (x,y) -> (x,0,y).
  return triangles.filter(tri => Math.abs(signedArea(tri.map(i => flat[i]))) > 1e-10)
    .map(tri => signedArea(tri.map(i => flat[i])) > 0 ? tri.reverse() : tri);
}

function prepare(pattern: ImportedOrigami2D, width: number) {
  const { flat: nodes, graph, outerLoop, outerIds, tol } = subdivide(pattern,width);
  const rings = faceRings(nodes, graph.values()).map(ids => {
    const points = ids.map(i => nodes[i]);
    return { ids, points, area: signedArea(points), holes: [] as number[][] };
  });
  const faces = rings.filter(r => r.area > 1e-9).sort((a,b) => a.area-b.area);
  for (const ring of rings.filter(r => r.area < -1e-9)) {
    const [a,b] = ring.points, d = b.clone().sub(a).normalize();
    const outside = a.clone().lerp(b,.5).addScaledVector(new Vector2(-d.y,d.x), tol*1e-4);
    faces.find(f => f.area > -ring.area + 1e-8 && pointInPolygon(outside,f.points))?.holes.push(ring.ids);
  }
  const triangles: number[][] = [], plates: number[][] = [], plateOfTriangle: number[] = [];
  function addRegion(outer: number[], holes: number[][]) {
    const tris = triangulate(nodes,outer,holes);
    const convex = !holes.length && outer.every((id,i) => {
      const a = nodes[outer[(i+outer.length-1)%outer.length]], b = nodes[id], c = nodes[outer[(i+1)%outer.length]];
      return (b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x) >= -1e-9;
    });
    const plate = plates.length;
    if (convex && tris.length) plates.push(outer);
    for (const tri of tris) {
      triangles.push(tri);
      plateOfTriangle.push(convex ? plate : plates.push([...tri].reverse())-1);
    }
  }
  for (const f of faces) addRegion(f.ids,f.holes);
  if (!triangles.length) addRegion(outerIds,[]);

  const flat: Vector2[] = [], ids = new Map<number,number>();
  function index(node: number) {
    const known = ids.get(node);
    if (known !== undefined) return known;
    const i = flat.push(nodes[node])-1; ids.set(node,i); return i;
  }
  const facets = triangles.map(tri => tri.map(index));
  const usedEdges = new Set<number>(), hinges: Hinge[] = [];
  const open = new Map<number,{ a: number; b: number; left: number; c: number }>();
  triangles.forEach((tri,right) => tri.forEach((from,i) => {
    const to = tri[(i+1)%3], key = edgeKey(from,to,nodes.length), edge = open.get(key);
    const opposite = index(tri[(i+2)%3]);
    if (!edge) { open.set(key,{ a: index(from), b: index(to), left: right, c: opposite }); return; }
    open.delete(key); usedEdges.add(key);
    const crease = graph.get(key);
    const kind = crease?.kind;
    hinges.push({ ...edge, right, d: opposite, kind: kind === 'V' ? 'V' : 'M',
      auxiliary: kind !== 'V' && kind !== 'M', strength: crease?.strength ?? 1 });
  }));

  // A score ending within a face moves with that face but cannot drive a rigid hinge.
  // Barycentric weights also transport its endpoints to the two visible skins.
  const attachments: { id: number; tri: number[]; weights: number[] }[] = [], scoreOnly: ScoreEdge[] = [];
  function weightsAt(p: Vector2, tri: number[]) {
    const [a,b,c] = tri.map(i => flat[i]);
    const ab = b.clone().sub(a), ac = c.clone().sub(a), ap = p.clone().sub(a);
    const det = ab.cross(ac), u = ap.cross(ac)/det, v = ab.cross(ap)/det;
    return [1-u-v,u,v];
  }
  function attach(p: Vector2, tri: number[]) {
    const weights = weightsAt(p,tri);
    const corner = weights.findIndex(w => Math.abs(1-w) < 1e-10);
    if (corner >= 0) return tri[corner];
    const id = flat.push(p)-1;
    attachments.push({ id, tri, weights });
    return id;
  }
  for (const [key,e] of graph) if (e.kind !== 'B' && !usedEdges.has(key)) {
    const start = nodes[e.a], end = nodes[e.b];
    // Split at triangle boundaries so both skins and individual plates carry the mark.
    for (const [face,tri] of facets.entries()) {
      const w = weightsAt(start,tri), v = weightsAt(end,tri);
      let lo = 0, hi = 1;
      for (let i = 0; i < 3; i++) {
        if (w[i] < -1e-10 && v[i] < -1e-10) { hi = -1; break; }
        if (w[i] < -1e-10) lo = Math.max(lo,w[i]/(w[i]-v[i]));
        if (v[i] < -1e-10) hi = Math.min(hi,w[i]/(w[i]-v[i]));
      }
      if (hi-lo <= 1e-10) continue;
      const a = attach(start.clone().lerp(end,lo),tri);
      const b = attach(start.clone().lerp(end,hi),tri);
      scoreOnly.push({ a,b,kind:e.kind,face });
    }
  }
  function placeScoreVertices(values: Vector3[]) {
    for (const {id,tri,weights} of attachments) {
      values[id].set(0,0,0);
      tri.forEach((v,i) => values[id].addScaledVector(values[v],weights[i]));
    }
  }
  const diagonals = new Set(hinges.filter(h => h.auxiliary).map(h => edgeKey(h.a,h.b,flat.length)));
  const bars = [...open.values(), ...hinges].map(({a,b}) => ({ a,b,length:flat[a].distanceTo(flat[b]) }));
  return { flat, facets, hinges, bars, diagonals, outerLoop, scoreOnly, placeScoreVertices,
    plates: plates.map(face => face.map(index)), plateOfTriangle };
}

type Topology = ReturnType<typeof prepare>;
const cache = new WeakMap<ImportedOrigami2D,{ width: number; topology: Topology }>();

function rigidPose(t: Topology, rest: Vector3[], angle: number, center: Vector2) {
  const adjacent = t.facets.map(() => [] as Hinge[]);
  for (const h of t.hinges) { adjacent[h.left].push(h); adjacent[h.right].push(h); }
  const roots = t.facets.map((tri,i) => {
    const centroid = tri.reduce((p,v) => p.add(t.flat[v]), new Vector2()).multiplyScalar(1/3);
    return { i, distance: centroid.distanceToSquared(center) };
  }).sort((a,b) => a.distance-b.distance);
  const rotations: Quaternion[] = [], origins: Vector3[] = [];
  const folded = rest.map(() => new Vector3()), count = new Uint32Array(rest.length);
  const axis = new Vector3(), anchor = new Vector3(), p = new Vector3(), turn = new Quaternion();
  for (const root of roots) {
    if (rotations[root.i]) continue;
    rotations[root.i] = new Quaternion(); origins[root.i] = new Vector3();
    const queue = [root.i];
    for (let i = 0; i < queue.length; i++) {
      const parent = queue[i], q = rotations[parent], origin = origins[parent];
      for (const v of t.facets[parent]) {
        folded[v].add(p.copy(rest[v]).applyQuaternion(q).add(origin)); count[v]++;
      }
      for (const h of adjacent[parent]) {
        const left = h.left === parent, child = left ? h.right : h.left;
        if (rotations[child]) continue;
        axis.subVectors(rest[h.b],rest[h.a]).normalize().applyQuaternion(q);
        anchor.copy(rest[h.a]).applyQuaternion(q).add(origin);
        const signed = (left ? 1 : -1) * (h.kind === 'M' ? 1 : -1);
        turn.setFromAxisAngle(axis, h.auxiliary ? 0 : signed*angle*h.strength);
        rotations[child] = turn.clone().multiply(q).normalize();
        origins[child] = origin.clone().sub(anchor).applyQuaternion(turn).add(anchor);
        queue.push(child);
      }
    }
  }
  folded.forEach((p,i) => { if (count[i]) p.divideScalar(count[i]); });
  return folded;
}

/** Damped position-based bar and signed dihedral constraints on a cyclic triangulation. */
function relax(t: Topology, folded: Vector3[], angle: number, seed: number) {
  const axis = new Vector3(), ac = new Vector3(), ad = new Vector3(), cross = new Vector3();
  const nc = new Vector3(), nd = new Vector3(), ga = new Vector3(), gb = new Vector3();
  const delta = new Vector3();
  function bars() {
    for (const {a,b,length} of t.bars) {
      delta.subVectors(folded[b],folded[a]);
      const actual = delta.length();
      if (actual < 1e-12) continue;
      delta.multiplyScalar(clamp((actual-length)*.49, -length*.15, length*.15)/actual);
      folded[a].add(delta); folded[b].sub(delta);
    }
  }
  for (let iter = 0; iter < 120; iter++) {
    // Gradually close the cycles on the flat branch before imposing the full target.
    const target = seed + (angle-seed)*Math.min(1,(iter+1)/80);
    for (let k = 0; k < t.hinges.length; k++) {
      const h = t.hinges[iter%2 ? t.hinges.length-1-k : k];
      const a = folded[h.a], b = folded[h.b], c = folded[h.c], d = folded[h.d];
      axis.subVectors(b,a);
      const len = axis.length();
      if (len < 1e-10) continue;
      axis.divideScalar(len); ac.subVectors(c,a); ad.subVectors(d,a);
      nc.crossVectors(axis,ac); nd.crossVectors(ad,axis);
      const hc = nc.length(), hd = nd.length();
      if (Math.min(hc,hd) < 1e-9) continue;
      nc.divideScalar(hc); nd.divideScalar(hd);
      const theta = Math.atan2(axis.dot(cross.crossVectors(nc,nd)),nc.dot(nd));
      const goal = h.auxiliary ? 0 : (h.kind === 'M' ? 1 : -1)*target*h.strength;
      const error = Math.atan2(Math.sin(goal-theta),Math.cos(goal-theta));
      // Opposite gradients are -n/altitude. The axial barycentric coordinates
      // distribute their reactions to both hinge endpoints (zero net translation).
      nc.multiplyScalar(-1/hc); nd.multiplyScalar(-1/hd);
      const u = ac.dot(axis)/len, v = ad.dot(axis)/len;
      ga.copy(nc).multiplyScalar(u-1).addScaledVector(nd,v-1);
      gb.copy(nc).multiplyScalar(-u).addScaledVector(nd,-v);
      const weight = ga.lengthSq()+gb.lengthSq()+nc.lengthSq()+nd.lengthSq();
      const step = clamp(error,-.35,.35)*(h.auxiliary ? .9 : .24)/weight;
      a.addScaledVector(ga,step); b.addScaledVector(gb,step);
      c.addScaledVector(nc,step); d.addScaledVector(nd,step);
    }
    bars(); bars();
  }
  for (let i = 0; i < 8; i++) bars();
}

export function buildCustomOrigamiFold(cfg: OrigamiConfig) {
  const pattern = cfg.customPattern;
  if (!pattern) throw new Error('请先导入折纸图案。');
  const cached = cache.get(pattern), width = cfg.sheetWidth;
  const t = cached?.width === width ? cached.topology : prepare(pattern,width);
  if (t !== cached?.topology) cache.set(pattern,{ width,topology:t });
  const rest = t.flat.map(p => new Vector3(p.x,0,p.y));
  const progress = clamp(cfg.foldProgress,0,1), angle = clamp(cfg.customFoldAngle ?? 115,30,165)*Math.PI/180*progress;
  const mesh: FoldMesh = { flat:t.flat, facets:t.facets, diagonals:t.diagonals, folded:rest };
  if (progress > 1e-4 && t.hinges.length) {
    const cyclic = t.hinges.length >= t.facets.length;
    const seed = cyclic ? Math.min(angle,.28) : angle;
    mesh.folded = rigidPose(t,rest,seed,new Vector2(width/2,width*pattern.origHeight/pattern.origWidth/2));
    if (cyclic) {
      relax(t,mesh.folded,angle,seed);
      projectBars(mesh,undefined,2e-7);
    }
    t.placeScoreVertices(mesh.folded);
    if (mesh.folded.some(p => !Number.isFinite(p.x+p.y+p.z))) mesh.folded = rest;
  }
  const bounds = new Box3().setFromPoints(mesh.folded), shift = bounds.getCenter(new Vector3()).negate();
  shift.y = -bounds.min.y;
  mesh.folded.forEach(p => p.add(shift));
  return { mesh, plates:t.plates, plateOfTriangle:t.plateOfTriangle, edges:t.hinges, outerLoop:t.outerLoop, scoreOnly:t.scoreOnly, placeScoreVertices:t.placeScoreVertices };
}
