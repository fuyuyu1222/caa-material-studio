import type { Point2D as P } from '../types/design';
import { PlanarVertices } from './planarGraph';
import { dpSimplifyOpen, pointInPolygon } from './vectorImport';

export interface Drawing { outer: P[]; holes: P[][]; slits: P[][] }
export interface SheetMesh { points: P[]; faces: number[]; u: Float64Array }
type Edge = { a: number; b: number; loop: number };
const distance = (a:P,b:P) => Math.hypot(a.x-b.x,a.y-b.y);
const mix = (a:P,b:P,t:number) => ({x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
const key = (a:number,b:number) => Math.min(a,b)*0x1000000 + Math.max(a,b);
const orient = (a:P,b:P,c:P) => (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);

// Incremental Bowyer-Watson. Retire circumdisks left of the sweep front.
function delaunay(input: P[], diameter: number) {
  const n = input.length, d = diameter*64;
  const p = input.concat([{x:-d,y:-d},{x:d,y:-d},{x:0,y:d}]);
  type Triangle = {a:number; b:number; c:number; x:number; y:number; r2:number};
  const active: Triangle[] = [], faces: number[] = [];
  function add(a:number,b:number,c:number) {
    const o = p[a], det = 2*orient(o,p[b],p[c]);
    if (Math.abs(det)<1e-12) return;
    const bx = p[b].x-o.x, by = p[b].y-o.y, cx = p[c].x-o.x, cy = p[c].y-o.y;
    const l = bx*bx+by*by, m = cx*cx+cy*cy;
    const x = (l*cy-m*by)/det, y = (m*bx-l*cx)/det;
    active.push({a,b:det>0?b:c,c:det>0?c:b,x:o.x+x,y:o.y+y,r2:x*x+y*y});
  }
  const finish = ({a,b,c}:Triangle) => { if (a<n && b<n && c<n) faces.push(a,b,c); };
  add(n,n+1,n+2);
  const border = new Map<number,[number,number]>();
  const toggle = (a:number,b:number) => { if (!border.delete(key(a,b))) border.set(key(a,b),[a,b]); };
  for (const i of input.map((_,i) => i).sort((a,b) => p[a].x-p[b].x || p[a].y-p[b].y)) {
    border.clear();
    for (let j=active.length-1;j>=0;j--) {
      const t = active[j], dx = p[i].x-t.x, dy = p[i].y-t.y;
      if (dx>0 && dx*dx>t.r2+1e-10) finish(t);
      else if (dx*dx+dy*dy<=t.r2+1e-10) {
        toggle(t.a,t.b); toggle(t.b,t.c); toggle(t.c,t.a);
      } else continue;
      active[j] = active[active.length-1]; active.pop();
    }
    for (const [a,b] of border.values()) add(a,b,i);
  }
  active.forEach(finish);
  return faces;
}

// Planarize intersections and T-junctions before recovering the constraints.
function planarize(edges: Edge[], pool: PlanarVertices) {
  const p = pool.points, splits = edges.map(e => new Set([e.a,e.b]));
  const order = edges.map(({a,b},i) => ({i,x:Math.min(p[a].x,p[b].x),right:Math.max(p[a].x,p[b].x),
    y:Math.min(p[a].y,p[b].y),top:Math.max(p[a].y,p[b].y)})).sort((a,b) => a.x-b.x);
  order.forEach((e,i) => {
    const {a,b} = edges[e.i];
    for (let j=i+1;j<order.length && order[j].x<=e.right;j++) {
      const f = order[j];
      if (f.y>e.top || f.top<e.y) continue;
      const {a:c,b:d} = edges[f.i];
      const s = orient(p[a],p[b],p[c]), t = orient(p[a],p[b],p[d]);
      if (Math.abs(s-t)<1e-10) {
        if (Math.abs(s)>1e-10) continue;
        for (const v of [a,b]) if (p[v].x>=f.x && p[v].x<=f.right && p[v].y>=f.y && p[v].y<=f.top) splits[f.i].add(v);
        for (const v of [c,d]) if (p[v].x>=e.x && p[v].x<=e.right && p[v].y>=e.y && p[v].y<=e.top) splits[e.i].add(v);
      } else if (s*t<=0 && orient(p[c],p[d],p[a])*orient(p[c],p[d],p[b])<=0) {
        const id = pool.index(mix(p[c],p[d],s/(s-t)));
        splits[e.i].add(id); splits[f.i].add(id);
      }
    }
  });
  return edges.flatMap(({a,loop},i) => {
    const ids = [...splits[i]].sort((u,v) => distance(p[a],p[u])-distance(p[a],p[v]));
    return ids.slice(1).map((b,j) => ({a:ids[j],b,loop}));
  });
}

export function triangulateDrawing(drawing: Drawing, diameter: number) {
  const pool = new PlanarVertices(1e-6), p = pool.points;
  const inside = (q:P) => pointInPolygon(q,drawing.outer) && !drawing.holes.some(h => pointInPolygon(q,h));
  let constraints: Edge[] = [];
  function path(points:P[], loop:number) {
    const line = dpSimplifyOpen(loop<0 ? points : [...points,points[0]],.045);
    let a = pool.index(line[0]);
    for (let j=1;j<line.length;j++) {
      const start = line[j-1], end = line[j];
      const steps = Math.max(line.length===2 ? 2 : 1,Math.ceil(distance(start,end)/2.4));
      for (let k=1;k<=steps;k++) {
        const b = pool.index(mix(start,end,k/steps));
        if (a!==b) constraints.push({a,b,loop});
        a = b;
      }
    }
  }
  path(drawing.outer,0);
  drawing.holes.forEach((h,i) => path(h,i+1));
  drawing.slits.forEach(s => path(s,-1));
  constraints = planarize(constraints,pool);

  // Keep the staggered interior samples out of the diametral disks of cut edges.
  const step = diameter/36, count = p.length;
  for (let row=-18;row<=18;row++) for (let col=-18;col<=18;col++) {
    const q = {x:(col+(row%2)*.5)*step,y:row*step};
    if (!inside(q)) continue;
    let near = false;
    for (let i=0;i<count;i++) if ((q.x-p[i].x)**2+(q.y-p[i].y)**2 < 3.1) { near = true; break; }
    if (!near) pool.index(q);
  }

  // Conforming CDT by Steiner subdivision. Every original constraint must be
  // a complete chain of Delaunay edges before any triangle can be retained.
  for (let pass=0;pass<24;pass++) {
    const faces = delaunay(p,diameter), existing = new Set<number>();
    for (let i=0;i<faces.length;i+=3) {
      const a=faces[i], b=faces[i+1], c=faces[i+2];
      existing.add(key(a,b)); existing.add(key(b,c)); existing.add(key(c,a));
    }
    const next: Edge[] = [];
    let missing = false;
    for (const e of constraints) {
      const {a,b,loop} = e;
      if (existing.has(key(a,b))) { next.push(e); continue; }
      missing = true;
      const m = pool.index(mix(p[a],p[b],.5));
      if (m!==a) next.push({a,b:m,loop});
      if (m!==b) next.push({a:m,b,loop});
    }
    constraints = next;
    if (missing) continue;
    const kept: number[] = [];
    for (let i=0;i<faces.length;i+=3) {
      const a=faces[i],b=faces[i+1],c=faces[i+2];
      if (inside({x:(p[a].x+p[b].x+p[c].x)/3,y:(p[a].y+p[b].y+p[c].y)/3})) kept.push(a,b,c);
    }
    if (!kept.length) break;
    return separateFans(p,kept,constraints);
  }
  throw new Error('无法沿切缝划分网格，请检查重合轮廓或极窄的间隙。');
}

// Union triangle corners only through shared uncut edges. A tip still has
// one connected fan, while an interior cut vertex has two independent fans.
function separateFans(p:P[], triangles:number[], constraints:Edge[]) {
  const slit = new Set<number>(), loops = new Map<number,number>();
  for (const {a,b,loop} of constraints) {
    if (loop<0) slit.add(key(a,b));
    else { loops.set(a,loop); loops.set(b,loop); }
  }
  const parent = triangles.map((_,i) => i);
  const root = (i:number):number => parent[i]===i ? i : parent[i]=root(parent[i]);
  const next = (i:number) => i%3===2 ? i-2 : i+1;
  const half = new Map<number,number>();
  triangles.forEach((a,i) => {
    const j = next(i), id = key(a,triangles[j]);
    if (slit.has(id)) return;
    const k = half.get(id);
    if (k===undefined) half.set(id,i);
    else {
      parent[root(i)] = root(next(k));
      parent[root(j)] = root(k);
    }
  });
  const ids = new Map<number,number>(), points:P[] = [], boundary:number[] = [];
  const faces = triangles.map((a,i) => {
    const r = root(i);
    if (!ids.has(r)) {
      ids.set(r,points.length); points.push(p[a]); boundary.push(loops.get(a) ?? -1);
    }
    return ids.get(r)!;
  });
  return {points,faces,boundary};
}

// Jacobi-preconditioned conjugate gradients on the free part of the graph.
// Both lips are weighted independently, including at junctions of several cuts.
export function harmonic(mesh: ReturnType<typeof triangulateDrawing>, drawing: Drawing, center:P, diameter:number) {
  const {points,faces,boundary} = mesh, n = points.length;
  const hole = drawing.holes.findIndex(h => pointInPolygon(center,h));
  const radii = points.map(p => distance(center,p));
  const nearest = radii.reduce((v,r,i) => boundary[i]===0 ? v : Math.min(v,r), Infinity);
  const u = new Float64Array(n), free = new Uint8Array(n);
  for (let i=0;i<n;i++) {
    if (boundary[i]===0) continue;
    if (hole>=0 ? boundary[i]===hole+1 : radii[i]<=Math.max(nearest+1e-5,diameter*.019)) u[i]=1;
    else free[i]=1;
  }
  // Initialize along connected paths, so even a long spiral has a useful
  // gradient before the first CG iteration reaches its innermost turns.
  const adjacent = points.map(() => [] as number[]);
  faces.forEach((a,k) => {
    const b=faces[k%3===2?k-2:k+1];
    adjacent[a].push(b); adjacent[b].push(a);
  });
  function hops(pin:number) {
    const d = new Int32Array(n).fill(-1), queue:number[] = [];
    for (let i=0;i<n;i++) if (!free[i] && u[i]===pin) { queue.push(i); d[i]=0; }
    for (let i=0;i<queue.length;i++) {
      const a=queue[i];
      for (const b of adjacent[a]) if (d[b]===-1) { d[b]=d[a]+1; queue.push(b); }
    }
    return d;
  }
  const rim=hops(0), lift=hops(1);
  for (let i=0;i<n;i++) if (free[i] && lift[i]>=0) u[i]=rim[i]<0 ? 1 : rim[i]/(rim[i]+lift[i]);
  const diag = new Float64Array(n), weight = new Float64Array(faces.length);
  const end = new Int32Array(faces.length);
  for (let k=0;k<faces.length;k++) {
    const i=faces[k], j=end[k]=faces[k%3===2?k-2:k+1];
    const w=weight[k]=1/Math.max(.3,distance(points[i],points[j]));
    diag[i]+=w; diag[j]+=w;
  }
  const residual = new Float64Array(n), dir = new Float64Array(n), product = new Float64Array(n);
  function multiply(v:Float64Array) {
    for (let i=0;i<n;i++) product[i]=diag[i]*v[i];
    for (let k=0;k<faces.length;k++) {
      const i=faces[k],j=end[k],w=weight[k];
      product[i]-=w*v[j]; product[j]-=w*v[i];
    }
  }
  multiply(u);
  let rho = 0;
  for (let i=0;i<n;i++) if (free[i]) {
    residual[i]=-product[i]; dir[i]=residual[i]/diag[i]; rho+=dir[i]*residual[i];
  }
  for (let iter=0;iter<250 && rho>1e-10;iter++) {
    multiply(dir);
    let denom=0;
    for (let i=0;i<n;i++) denom+=dir[i]*product[i];
    if (denom<=1e-20) break;
    const step=rho/denom;
    let next=0;
    for (let i=0;i<n;i++) if (free[i]) {
      u[i]+=step*dir[i]; residual[i]-=step*product[i]; next+=residual[i]**2/diag[i];
    }
    for (let i=0;i<n;i++) dir[i]=residual[i]/diag[i]+next/rho*dir[i];
    rho=next;
  }
  return u.map(v => Math.max(0,Math.min(1,v)));
}
