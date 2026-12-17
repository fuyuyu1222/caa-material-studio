import { BufferGeometry, Float32BufferAttribute, ShapeUtils, Vector2, Vector3 } from 'three';
import type { DesignState, LaserPart2D, OrigamiCrease3D, Part3DMeshData, Point2D } from '../types/design';
import { meshPart, newLaserPart, normalizePart, signedArea, thickenSheet } from './geometry';
import type { FoldEdge, FoldMesh } from './origamiKinematics';
import { faceRings } from './planarGraph';
import { pointInPolygon } from './vectorImport';

type Stroke = Pick<FoldEdge,'a'|'b'|'kind'> & { face:number };
type Stitch = { left:Vector3; right:Vector3; center:Vector3; axis:Vector3 };
const edgeKey = (a:number,b:number,n:number) => Math.min(a,b)*n+Math.max(a,b);

// A simulation diagonal inside a flexible face must not become a cut or a seam.
// Joining across these edges also preserves concave imported panels and islands.
function panelGroups(mesh: FoldMesh, edges: FoldEdge[]) {
  const parent = mesh.facets.map((_,i) => i);
  function root(i:number) {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  }
  for (const e of edges) if (e.auxiliary) parent[root(e.right)] = root(e.left);
  const groups = new Map<number,number[]>();
  const panelIndex = new Map<number,number>();
  const panelOf = mesh.facets.map((_,i) => {
    const r = root(i);
    if (!groups.has(r)) { panelIndex.set(r,groups.size); groups.set(r,[]); }
    groups.get(r)!.push(i);
    return panelIndex.get(r)!;
  });
  return { groups:[...groups.values()], panelOf };
}

function panelOutline(mesh: FoldMesh, group:number[]) {
  const face = (i:number) => mesh.facets[i].map(v => mesh.flat[v]);
  if (group.length === 1) return [face(group[0])];
  const boundary = new Map<number,{a:number;b:number}>();
  for (const i of group) {
    const f = mesh.facets[i];
    f.forEach((a,k) => {
      const b = f[(k+1)%f.length], key = edgeKey(a,b,mesh.flat.length);
      if (!boundary.delete(key)) boundary.set(key,{a,b});
    });
  }
  const loops = faceRings(mesh.flat,boundary.values()).map(r => r.map(i => mesh.flat[i]))
    .filter(r => signedArea(r)>0).sort((a,b) => signedArea(b)-signedArea(a));
  return loops;
}

// Transport arbitrary hole centres and rim vertices onto the original folded triangles.
function panelMap(mesh:FoldMesh, group:number[]) {
  const triangles = group.flatMap(i => {
    const f = mesh.facets[i];
    return f.slice(2).map((c,k) => {
      const a = f[0], b = f[k+1], o = mesh.flat[a];
      const u = mesh.flat[b].clone().sub(o), v = mesh.flat[c].clone().sub(o);
      const p = mesh.folded[a], du = mesh.folded[b].clone().sub(p), dv = mesh.folded[c].clone().sub(p);
      const det = u.cross(v);
      return { o,u,v,det,p,du,dv };
    });
  }).filter(t => Math.abs(t.det)>1e-12);
  return (q:Point2D) => {
    const out = new Vector3();
    let best = -Infinity;
    for (const {o,u,v,det,p,du,dv} of triangles) {
      const x = q.x-o.x, y = q.y-o.y;
      const a = (x*v.y-y*v.x)/det, b = (u.x*y-u.y*x)/det, inside = Math.min(a,b,1-a-b);
      if (inside <= best) continue;
      out.copy(p).addScaledVector(du,a).addScaledVector(dv,b);
      if (inside >= -1e-8) break;
      best = inside;
    }
    return out;
  };
}

// Earcut can reconnect points on opposite sides of a simulated quad's diagonal.
// Split those triangles at the original hinge before mapping, welding each new
// vertex once. The bending line stays in 3D only, never in the cutting paths.
function followDiagonal(points:Vector2[], triangles:number[], mesh:FoldMesh, faces:number[]) {
  if (faces.length !== 2) return triangles;
  const diagonal = mesh.facets[faces[0]].filter(i => mesh.facets[faces[1]].includes(i));
  if (diagonal.length !== 2) return triangles;
  const a = mesh.flat[diagonal[0]], direction = mesh.flat[diagonal[1]].clone().sub(a).normalize();
  const distances = points.map(p => direction.cross(p.clone().sub(a)));
  const intersections = new Map<number,number>(), n = points.length;
  const indices:number[] = [];
  for (let k=0;k<triangles.length;k+=3) {
    const tri = triangles.slice(k,k+3);
    if (!tri.some(i => distances[i]>1e-8) || !tri.some(i => distances[i]<-1e-8)) {
      indices.push(...tri);
      continue;
    }
    const left:number[] = [], right:number[] = [];
    tri.forEach((i,s) => {
      const j = tri[(s+1)%3], d = distances[i], t = distances[j];
      if (d >= -1e-8) left.push(i);
      if (d <= 1e-8) right.push(i);
      if (!((d>1e-8 && t< -1e-8) || (d< -1e-8 && t>1e-8))) return;
      const key = edgeKey(i,j,n);
      let id = intersections.get(key);
      if (id === undefined) {
        id = points.push(points[i].clone().lerp(points[j],d/(d-t)))-1;
        intersections.set(key,id);
      }
      left.push(id); right.push(id);
    });
    for (const ring of [left,right]) for (let j=2;j<ring.length;j++) indices.push(ring[0],ring[j-1],ring[j]);
  }
  return indices;
}

function distance(p:Point2D, a:Point2D, b:Point2D) {
  const x = b.x-a.x, y = b.y-a.y;
  const t = Math.max(0,Math.min(1,((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y || 1)));
  return Math.hypot(p.x-a.x-t*x,p.y-a.y-t*y);
}

function clearance(p: Point2D, part: LaserPart2D) {
  const outer = part.cutPolygons[0];
  if (!pointInPolygon(p,outer) || part.cutHoles.some(h => pointInPolygon(p,h))) return -1;
  let d = Infinity;
  for (const loop of [outer,...part.cutHoles]) {
    for (let k=0;k<loop.length;k++) d = Math.min(d,distance(p,loop[k],loop[(k+1)%loop.length]));
  }
  for (const c of part.cutCircles) d = Math.min(d,Math.hypot(p.x-c.cx,p.y-c.cy)-c.r);
  for (const s of part.scoreLines) d = Math.min(d,distance(p,{x:s.x1,y:s.y1},{x:s.x2,y:s.y2}));
  return d;
}

function markPanel(part:LaserPart2D, mesh:FoldMesh, faces:number[]) {
  let best = 0;
  function tryPoint(p:Vector2) {
    const available = clearance(p,part);
    if (available <= best) return;
    best = available;
    const size = Math.min(3,available/(.4*part.id.length+1));
    part.engraveTexts = [{ text:part.id,x:p.x-size*.3*part.id.length,y:p.y-size*.35,size }];
  }
  const loop = part.cutPolygons[0];
  tryPoint(loop.reduce<Vector2>((s,p) => s.add(p),new Vector2()).divideScalar(loop.length));
  for (const i of faces) {
    const f = mesh.facets[i];
    for (let j=2;j<f.length;j++) {
      const [a,b,c] = [f[0],f[j-1],f[j]].map(v => mesh.flat[v]);
      const x = b.distanceTo(c), y = c.distanceTo(a), z = a.distanceTo(b);
      tryPoint(a.clone().multiplyScalar(x).addScaledVector(b,y).addScaledVector(c,z).divideScalar(x+y+z));
    }
  }
}

// Batch the closed thread loops for one assembly step. Each passes down both holes
// and over both skins. The outer bend follows the ridge instead of cutting through it.
function cordMesh(stitches:Stitch[], step:number, thickness:number, radius:number, sides:number):Part3DMeshData {
  const vertices:number[] = [], indices:number[] = [];
  const lift = thickness/2 + radius*1.15;
  for (const {left,right,axis,center} of stitches) {
    const u = left.clone().sub(center), v = right.clone().sub(center);
    const nl = axis.clone().cross(u).normalize(), nr = v.clone().cross(axis).normalize();
    const bisector = nl.clone().add(nr).normalize();
    const path:Vector3[] = [];
    for (const sign of [1,-1]) {
      const a = left.clone().addScaledVector(nl,sign*lift), b = right.clone().addScaledVector(nr,sign*lift);
      const outer = sign*u.dot(bisector) < 0;
      const mid = outer ? center.clone().addScaledVector(bisector,sign*(lift+radius)) :
        a.clone().lerp(b,.5).addScaledVector(bisector,sign*radius);
      const from = sign === 1 ? a : b, to = sign === 1 ? b : a;
      path.push(from,from.clone().lerp(mid,.68),mid,mid.clone().lerp(to,.32),to);
    }
    const base = vertices.length/3;
    path.forEach((p,k) => {
      const next = (k+1)%path.length, prev = (k+path.length-1)%path.length;
      const lateral = path[next].clone().sub(path[prev]).cross(axis).normalize();
      for (let i=0;i<sides;i++) {
        const angle = i*2*Math.PI/sides, j = (i+1)%sides;
        const q = p.clone().addScaledVector(axis,radius*Math.cos(angle)).addScaledVector(lateral,radius*Math.sin(angle));
        vertices.push(q.x,q.y,q.z);
        const a = base+k*sides, b = base+next*sides;
        indices.push(a+i,a+j,b+i,b+i,a+j,b+j);
      }
    });
  }
  const g = new BufferGeometry().setAttribute('position',new Float32BufferAttribute(vertices,3));
  g.setIndex(indices); g.computeVertexNormals(); g.computeBoundingBox();
  return { ...meshPart('L'+step,'RIVET',step,g),label:'穿线 '+step, hardwareKind:'cord',accentTint:'#0877E8' };
}

export function lacePanels(mesh:FoldMesh, edges:FoldEdge[], marks:Stroke[], state:DesignState) {
  const {origami:cfg,material:{thickness}} = state;
  const r = cfg.laceHoleMm/2, inset = Math.max(r+.5,cfg.laceInsetMm), pitch = Math.max(2*r+1,cfg.lacePitchMm);
  const {groups,panelOf} = panelGroups(mesh,edges);
  const panels = groups.map((faces,i) => {
    const [outline,...holes] = panelOutline(mesh,faces);
    const part = newLaserPart('F'+String(i+1).padStart(2,'0'),'PANEL',1+Math.floor(i*Math.min(4,groups.length)/groups.length));
    part.cutPolygons = [outline]; part.cutHoles = holes;
    return { part,outline,holes,faces,map:panelMap(mesh,faces) };
  });
  const creaseLines: OrigamiCrease3D[] = [];
  // A dangling imported stroke does not separate two panels. Retain its score.
  for (const m of marks) {
    const {part,map} = panels[panelOf[m.face]], a = mesh.flat[m.a], b = mesh.flat[m.b];
    part.scoreLines.push({x1:a.x,y1:a.y,x2:b.x,y2:b.y});
    const [u,v,w] = mesh.facets[m.face].map(i => mesh.folded[i]);
    const offset = v.clone().sub(u).cross(w.clone().sub(u)).normalize().multiplyScalar(thickness/2).toArray();
    creaseLines.push({partId:part.id,p1:map(a).toArray(),p2:map(b).toArray(),offsets:[offset,offset],kind:m.kind});
  }
  const stitches = new Map<number,Stitch[]>();
  let skipped = 0, pairs = 0;
  function seam(a:number,b:number,left:number,right:number,wrap = 0) {
    const l = panels[panelOf[left]], q = panels[panelOf[right]];
    if (l === q) return;
    const start = mesh.flat[a], axis = mesh.flat[b].clone().sub(start), length = axis.length();
    axis.normalize();
    const inward = new Vector2(-axis.y,axis.x);
    if (signedArea(mesh.facets[left].map(v => mesh.flat[v])) < 0) inward.negate();
    const margin = inset+r+.5;
    const count = Math.max(1,Math.floor((length-2*margin)/pitch)+1);
    const step = Math.max(l.part.stepIndex,q.part.stepIndex);
    const before = pairs;
    function candidate(t:number) {
      const center = start.clone().addScaledVector(axis,t);
      const p = center.clone().addScaledVector(inward,inset), other = center.clone().addScaledVector(inward,-inset);
      other.x += wrap;
      return { t,p,other,free:Math.min(clearance(p,l.part),clearance(other,q.part)) };
    }
    function punch({t,p,other,free}: ReturnType<typeof candidate>) {
      // Pair atomically, so a tight corner can never leave a single unmatched hole.
      if (free<r+.5-1e-7) return;
      l.part.cutCircles.push({cx:p.x,cy:p.y,r});
      q.part.cutCircles.push({cx:other.x,cy:other.y,r});
      pairs++;
      if (!cfg.showLacing || (wrap && !mesh.closedSeam)) return;
      const row = stitches.get(step) ?? [];
      row.push({left:l.map(p), right:q.map(other), center:mesh.folded[a].clone().lerp(mesh.folded[b],t/length),
        axis:mesh.folded[b].clone().sub(mesh.folded[a]).normalize()});
      stitches.set(step,row);
    }
    for (let i=0;i<count;i++) punch(candidate((length+(2*i-count+1)*pitch)/2));
    // On a tapered face the centre may be the only place wide enough for a pair.
    if (before === pairs && length>2*r+1) {
      let best = candidate(length/2);
      for (let k=1;k<20;k++) {
        const p = candidate(r+.5+(length-2*r-1)*k/20);
        if (p.free > best.free) best = p;
      }
      punch(best);
    }
    if (before === pairs) skipped++;
  }
  // Reserve the most constrained (shortest) seams first.
  const length = (e:FoldEdge) => mesh.flat[e.a].distanceToSquared(mesh.flat[e.b]);
  for (const e of edges.filter(e => !e.auxiliary).sort((a,b) => length(a)-length(b))) seam(e.a,e.b,e.left,e.right);
  // The two ends of a cylindrical pattern have matching cut edges even while open.
  if (cfg.pattern === 'cylindricalV' && !(cfg.sourceMode === 'custom' && cfg.customPattern)) {
    const ends = new Map<number,{a:number;b:number;face:number}>();
    mesh.facets.forEach((face,i) => face.forEach((a,k) => {
      const b = face[(k+1)%face.length], p = mesh.flat[a], q = mesh.flat[b];
      if (Math.abs(p.x-q.x)>1e-7 || (p.x>1e-7 && p.x<cfg.sheetWidth-1e-7)) return;
      const y = Math.round(Math.min(p.y,q.y)*1e6), prior = ends.get(y);
      if (!prior) ends.set(y,{a,b,face:i});
      else seam(prior.a,prior.b,prior.face,i,p.x-mesh.flat[prior.a].x);
    }));
  }
  const dense = cfg.assemblyMode === 'surface' || cfg.assemblyMode === 'snap';
  const sides = dense ? 8 : 16;
  const parts2D:LaserPart2D[] = [], parts3D:Part3DMeshData[] = [];
  for (const {part,outline,holes,faces,map} of panels) {
    markPanel(part,mesh,faces);
    const rims = part.cutCircles.map(({cx,cy,r}) => Array.from({length:sides},(_,i) => {
      const a = -i*2*Math.PI/sides;
      return new Vector2(cx+r*Math.cos(a),cy+r*Math.sin(a));
    }));
    const cutouts = holes.concat(rims);
    const triangles = ShapeUtils.triangulateShape(outline,cutouts).flat();
    const points = outline.concat(...cutouts);
    const indices = followDiagonal(points,triangles,mesh,faces);
    parts3D.push(meshPart(part.id,'PANEL',part.stepIndex,thickenSheet(points.map(map),indices,thickness,true)));
    parts2D.push(normalizePart(part));
  }
  for (const [step,row] of stitches) parts3D.push(cordMesh(row,step,thickness,Math.min(.68,r*.54),dense ? 5 : 8));
  const warning = !pairs ? '未生成成对边孔，请检查共边、孔径和孔心边距。'
    : skipped ? `有 ${skipped} 条共边无法成对开孔。请缩小孔径或孔心边距，检查接缝后再加工。` : undefined;
  return { parts2D,parts3D,creaseLines,warning };
}
