import { Box3, Matrix3, Matrix4, Vector3 } from 'three';
import type {
  DesignState, LaserPart2D, OrigamiAssemblyInfo, OrigamiConfig, OrigamiConnectionPort,
  OrigamiConnectorKind, OrigamiPortAnchor3D, OrigamiSnappedUnit, PipelineOutput,
} from '../types/design';
import type { FoldMesh } from './origamiKinematics';
import type { SurfaceEvaluator } from './surfaces';
import { bounded } from './geometry';

type Anchor = OrigamiPortAnchor3D;
type XYZ = Anchor['position'];
type Unit = Pick<PipelineOutput, 'parts2D' | 'parts3D'> & {
  origamiCreases3D: NonNullable<PipelineOutput['origamiCreases3D']>;
  origamiAssembly: OrigamiAssemblyInfo;
  origamiSheetWidth?: number;
};
const vec = (p: XYZ) => new Vector3(...p);
const up = new Vector3(0, 1, 0);
const eps = 1e-12;

function perpendicular(direction: Vector3, normal: Vector3) {
  const t = direction.clone().addScaledVector(normal, -direction.dot(normal));
  if (t.lengthSq() < eps) {
    const axis = Math.abs(normal.y) < .9 ? up : new Vector3(1, 0, 0);
    t.copy(axis).addScaledVector(normal, -axis.dot(normal));
  }
  return t.normalize();
}

// Walk the cut-sheet perimeter in rest coordinates, so folding cannot change the picking set.
function boundaryVertices(mesh: FoldMesh) {
  const edges = new Map<number, [number, number]>();
  for (const face of mesh.facets) face.forEach((a, i) => {
    const b = face[(i + 1) % face.length];
    const key = Math.min(a, b) * mesh.flat.length + Math.max(a, b);
    if (!edges.delete(key)) edges.set(key, [a, b]);
  });
  const neighbors = new Map<number, number[]>();
  for (const [a, b] of edges.values()) {
    for (const [u, v] of [[a,b], [b,a]]) {
      const list = neighbors.get(u) ?? [];
      list.push(v);
      neighbors.set(u, list);
    }
  }
  const visited = new Set<number>();
  for (let v of neighbors.keys()) {
    while (!visited.has(v)) {
      visited.add(v);
      const next = neighbors.get(v)!.find(n => !visited.has(n));
      if (next === undefined) break;
      v = next;
    }
  }
  const order = [...visited];
  if (order.length <= 48) return { indices:order, neighbors };
  const keep = new Set<number>();
  for (const axis of ['x','y'] as const) for (const sign of [-1,1]) {
    keep.add(order.reduce((a,b) => sign * mesh.flat[a][axis] >= sign * mesh.flat[b][axis] ? a : b));
  }
  const corners = order.map(v => {
    const [a,b] = neighbors.get(v)!;
    const incoming = mesh.flat[v].clone().sub(mesh.flat[a]).normalize();
    const outgoing = mesh.flat[b ?? a].clone().sub(mesh.flat[v]).normalize();
    return { v, turn:1-incoming.dot(outgoing) };
  }).filter(c => c.turn > .12).sort((a,b) => b.turn-a.turn);
  for (const {v} of corners) if (keep.size < 48) keep.add(v);
  // Bisect the longest unsampled perimeter interval until the remaining budget is filled.
  while (keep.size < 48) {
    const stops = order.flatMap((v,i) => keep.has(v) ? [i] : []);
    let start = 0, longest = 0;
    stops.forEach((i,k) => {
      const gap = (stops[k+1] ?? stops[0]+order.length)-i;
      if (gap > longest) { longest = gap; start = i; }
    });
    keep.add(order[(start+Math.floor(longest/2)) % order.length]);
  }
  return { indices:order.filter(v => keep.has(v)), neighbors };
}

export function extractOrigamiPortCandidates(mesh: FoldMesh, plates = mesh.facets, shift = new Vector3()): Anchor[] {
  const points = mesh.folded.map(p => p.clone().add(shift));
  const center = points.reduce((sum,p) => sum.add(p), new Vector3()).divideScalar(points.length);
  const result: Anchor[] = [];
  function add(kind: OrigamiConnectorKind, index: number, p: Vector3, n: Vector3, t: Vector3, outline?: Vector3[]) {
    result.push({ unitId:'U1', portId:kind+'-'+index, kind, targetIndex:index,
      label:(kind === 'face' ? '连接面 ' : '连接点 ')+(index+1), position:p.toArray(),
      normal:n.toArray(), tangent:perpendicular(t,n).toArray(), ...(outline && { faceOutline:outline.map(q => q.toArray()) }) });
  }
  plates.forEach((face,idx) => {
    const polygon = face.map(i => points[i]), start = polygon[0];
    const n = new Vector3(), p = new Vector3();
    let area = 0;
    for (let i=1; i+1<polygon.length; i++) {
      const a = polygon[i], b = polygon[i+1];
      const cross = a.clone().sub(start).cross(b.clone().sub(start));
      const weight = cross.length();
      n.add(cross);
      p.addScaledVector(start.clone().add(a).add(b), weight/3);
      area += weight;
    }
    if (n.lengthSq() < eps) return;
    p.divideScalar(area);
    n.normalize();
    const outward = n.dot(p.clone().sub(center));
    if (outward < -1e-8 || (Math.abs(outward) <= 1e-8 && n.y < 0)) n.negate();
    const edge = polygon.find(q => q.distanceToSquared(start) > eps)!;
    add('face', idx, p, n, edge.clone().sub(start), polygon);
  });
  const {indices, neighbors} = boundaryVertices(mesh);
  for (const v of indices) {
    const p = points[v], n = p.clone().sub(center).setY(0);
    if (n.lengthSq() < eps) n.copy(up);
    const [a,b] = neighbors.get(v)!;
    const t = p.clone().sub(points[a]).normalize().add(points[b ?? a].clone().sub(p).normalize());
    add('point', v, p, n.normalize(), t);
  }
  return result;
}

export function suggestDefaultOrigamiPorts(candidates: Anchor[], kind: OrigamiConnectorKind): OrigamiConnectionPort[] {
  const options = candidates.filter(c => c.kind === kind), picked = new Set<Anchor>();
  if (options.length) {
    for (const axis of [0,2]) for (const sign of [-1,1]) {
      picked.add(options.reduce((a,b) => sign*a.position[axis] >= sign*b.position[axis] ? a : b));
    }
    if (picked.size === 1 && options.length > 1) {
      const p = vec(options[0].position);
      picked.add(options.slice(1).reduce((a,b) => p.distanceToSquared(vec(a.position)) > p.distanceToSquared(vec(b.position)) ? a : b));
    }
  }
  return [...picked].map(({portId:id,kind,targetIndex,label}) => ({id,kind,targetIndex,label}));
}

export function resolveOrigamiPorts(cfg: OrigamiConfig, candidates: Anchor[]): Anchor[] {
  const kind = cfg.connectorKind ?? 'face';
  const byIndex = new Map(candidates.filter(c => c.kind === kind).map(c => [c.targetIndex,c]));
  let list = cfg.connectionPorts?.filter(p => p.kind === kind && byIndex.has(p.targetIndex));
  if (!list || (!list.length && cfg.assemblyMode && cfg.assemblyMode !== 'single')) list = suggestDefaultOrigamiPorts(candidates,kind);
  return list.map(p => {
    const anchor = byIndex.get(p.targetIndex)!;
    return {...anchor, portId:p.id, label:p.label ?? anchor.label, selected:true};
  });
}

export function portBasis(normal: Vector3, tangent: Vector3) {
  const u = perpendicular(tangent,normal);
  return new Matrix4().makeBasis(u, normal.clone().cross(u), normal);
}

export function computeDockingMatrix(parent: Anchor, child: Anchor, rollDeg = 0, tiltDeg = 0,
  kind = parent.kind, thickness = 0) {
  const n = vec(parent.normal).negate();
  const t = vec(parent.tangent).applyAxisAngle(n,rollDeg*Math.PI/180);
  if (kind === 'point') n.applyAxisAngle(t,tiltDeg*Math.PI/180);
  const m = portBasis(n,t).multiply(portBasis(vec(child.normal),vec(child.tangent)).transpose());
  const contact = vec(parent.position).addScaledVector(vec(parent.normal),kind === 'face' ? thickness/2 : 0);
  return m.setPosition(contact.sub(vec(child.position).applyMatrix4(m)));
}

function opposite(parent: Anchor, local: Anchor[]) {
  const others = local.filter(p => p.portId !== parent.portId);
  if (!others.length) return parent;
  return others.reduce((best,p) => vec(p.position).distanceToSquared(vec(parent.position)) >
    vec(best.position).distanceToSquared(vec(parent.position)) ? p : best);
}

// Replay the same topology for the planner and renderer, including invalid persisted references.
function snapTree(local: Anchor[], requested: OrigamiSnappedUnit[]) {
  const occupied = new Map<string,Set<string>>([['U1',new Set()]]);
  const accepted: OrigamiSnappedUnit[] = [];
  const ports = new Map(local.map(p => [p.portId,p]));
  for (const unit of requested) {
    if (occupied.size >= 24) break;
    const parent = ports.get(unit.parentPortId), used = occupied.get(unit.parentId);
    if (!parent || !used || used.has(parent.portId) || !unit.id || occupied.has(unit.id)) continue;
    const child = ports.get(unit.childPortId) ?? opposite(parent,local);
    used.add(parent.portId);
    occupied.set(unit.id,new Set([child.portId]));
    accepted.push({...unit,childPortId:child.portId});
  }
  return {occupied,accepted};
}

export function findNextSnapAttachment(ports: Anchor[], activePorts: OrigamiConnectionPort[], existingUnits: OrigamiSnappedUnit[],
  target?: Pick<Anchor, 'unitId' | 'portId'>): OrigamiSnappedUnit | undefined {
  const root = ports.filter(p => p.unitId === 'U1');
  const local = activePorts.flatMap(a => {
    const p = root.find(p => p.kind === a.kind && p.targetIndex === a.targetIndex);
    return p ? [{...p,portId:a.id}] : [];
  });
  const {occupied} = snapTree(local,existingUnits);
  if (occupied.size >= 24) return;
  let number = 2;
  const ids = new Set(existingUnits.map(u => u.id));
  while (ids.has('U'+number)) number++;
  for (const [parentId,used] of occupied) {
    if (target && target.unitId !== parentId) continue;
    const parent = local.find(p => (!target || target.portId === p.portId) && !used.has(p.portId) && !ports.some(a => a.unitId === parentId && a.portId === p.portId && a.occupied));
    if (parent) return { id:'U'+number, parentId, parentPortId:parent.portId, childPortId:opposite(parent,local).portId };
  }
}

export function transformAnchor(p: Anchor, matrix: Matrix4, unitId: string): Anchor {
  return {...p, unitId, position:vec(p.position).applyMatrix4(matrix).toArray(),
    tangent:vec(p.tangent).transformDirection(matrix).toArray(), normal:vec(p.normal).transformDirection(matrix).toArray(),
    ...(p.faceOutline && {faceOutline:p.faceOutline.map(v => vec(v).applyMatrix4(matrix).toArray())})};
}

function bedScale(parts: LaserPart2D[], {bedWidth:w, bedHeight:h}: DesignState['material']) {
  return parts.reduce((s,p) => Math.min(s, Math.max(Math.min(w/p.width,h/p.height),Math.min(h/p.width,w/p.height))), Infinity);
}

function scaledPart(p: LaserPart2D, id: string, s: number, stepIndex: number): LaserPart2D {
  const point = ({x,y}: {x:number;y:number}) => ({x:x*s,y:y*s});
  return {...p, id, label:id, stepIndex, width:p.width*s, height:p.height*s,
    cutPolygons:p.cutPolygons.map(r => r.map(point)), cutHoles:p.cutHoles.map(r => r.map(point)),
    ...(p.cutPaths && {cutPaths:p.cutPaths.map(r => r.map(point))}),
    scoreLines:p.scoreLines.map(l => ({x1:l.x1*s,x2:l.x2*s,y1:l.y1*s,y2:l.y2*s})),
    cutCircles:p.cutCircles.map(c => ({cx:c.cx*s,cy:c.cy*s,r:c.r*s})),
    engraveTexts:p.engraveTexts.map(t => ({...point(t),text:id,size:Math.min((t.size ?? 3)*s,(t.size ?? 3)*s*t.text.length/id.length)}))};
}

type Placement = { id:string; matrix:Matrix4; scale:number };
function instantiate(unit: Unit, placements: Placement[], info: OrigamiAssemblyInfo, occupied?: Map<string,Set<string>>) {
  const out: Unit = {...unit,parts2D:[],parts3D:[],origamiCreases3D:[],origamiAssembly:info};
  for (const [index,{id,matrix,scale}] of placements.entries()) {
    const partId = (local: string) => info.mode === 'surface' && unit.parts2D.length === 1 && local === unit.parts2D[0].id ? id : id+'-'+local;
    for (const p of unit.parts2D) out.parts2D.push(scaledPart(p,partId(p.id),scale,index+1));
    for (const p of unit.parts3D) {
      const center = vec(p.centroid).applyMatrix4(matrix);
      const geometry = p.geometry.clone().applyMatrix4(matrix);
      const {flatAreaMm2} = p.geometry.userData;
      if (flatAreaMm2 !== undefined) geometry.userData = {...p.geometry.userData,flatAreaMm2:flatAreaMm2*scale*scale};
      out.parts3D.push({...p,id:partId(p.id),label:partId(p.id),stepIndex:index+1,
        geometry,centroid:center.toArray(),
        explodeDir:center.setY(Math.max(10,center.y*.3)).normalize().toArray()});
    }
    const linear = new Matrix3().setFromMatrix4(matrix);
    for (const c of unit.origamiCreases3D) out.origamiCreases3D.push({...c,partId:partId(c.partId ?? unit.parts3D[0].id),
      ...(c.perforation && {perforation:{ ...c.perforation,radius:c.perforation.radius*scale }}),
      p1:vec(c.p1).applyMatrix4(matrix).toArray(),p2:vec(c.p2).applyMatrix4(matrix).toArray(),
      ...(c.offsets && {offsets:[vec(c.offsets[0]).applyMatrix3(linear).toArray(),vec(c.offsets[1]).applyMatrix3(linear).toArray()]})});
    for (const field of ['ports','candidates'] as const) for (const p of unit.origamiAssembly[field]) {
      const anchor = transformAnchor(p,matrix,id);
      anchor.occupied = occupied?.get(id)?.has(p.portId) ?? false;
      info[field].push(anchor);
    }
  }
  unit.parts3D.forEach(p => p.geometry.dispose());
  info.unitCount = placements.length;
  info.meanGapMm = info.joints.reduce((sum,j) => sum+j.gapMm,0)/(info.joints.length || 1);
  return out;
}

function assemblyInfo(unit: Unit, mode: OrigamiAssemblyInfo['mode']): OrigamiAssemblyInfo {
  return {...unit.origamiAssembly,mode,candidates:[],ports:[],joints:[],meanGapMm:0};
}

function joint(a: XYZ,b: XYZ) {
  return {from:[...a] as XYZ,to:[...b] as XYZ,gapMm:vec(a).distanceTo(vec(b))};
}

export function buildSnappedOrigami(state: DesignState, unit: Unit) {
  const local = unit.origamiAssembly.ports, info = assemblyInfo(unit,'snap');
  const {accepted,occupied} = snapTree(local,state.origami.snappedUnits ?? []);
  const matrices = new Map([['U1',new Matrix4()]]);
  for (const u of accepted) {
    const parent = transformAnchor(local.find(p => p.portId === u.parentPortId)!,matrices.get(u.parentId)!,u.parentId);
    const child = local.find(p => p.portId === u.childPortId)!;
    const dock = computeDockingMatrix(parent,child,u.rollDeg,u.tiltDeg,parent.kind,state.material.thickness);
    info.joints.push(joint(parent.position,vec(child.position).applyMatrix4(dock).toArray()));
    matrices.set(u.id,dock);
  }
  return instantiate(unit,Array.from(matrices,([id,matrix]) => ({id,matrix,scale:1})),info,occupied);
}

export function surfaceGrid(cfg: OrigamiConfig) {
  return {cols:Math.round(bounded(cfg.surfaceCols ?? 6,2,14,6)),rows:Math.round(bounded(cfg.surfaceRows ?? 3,1,8,3))};
}

function surfaceFrame(unit: Unit) {
  const ports = unit.origamiAssembly.ports;
  const points = ports.map(p => vec(p.position));
  const center = points.reduce((s,p) => s.add(p),new Vector3()).divideScalar(points.length);
  const box = new Box3();
  for (const p of unit.parts3D) box.union(p.geometry.boundingBox!);
  const size = box.getSize(new Vector3());
  const u = (points[1]?.clone().sub(points[0]) ?? vec(ports[0].tangent));
  const primarySpan = u.length();
  if (primarySpan < eps) u.copy(vec(ports[0].tangent));
  u.normalize();
  const offset = points.slice(2).map(p => p.clone().sub(points[0])).map(d => d.addScaledVector(u,-d.dot(u)))
    .reduce((a,b) => a.lengthSq() > b.lengthSq() ? a : b,new Vector3());
  const across = offset.length(), v = across > 1e-6 ? offset.normalize() : perpendicular(up.clone().cross(u),u);
  let n = u.clone().cross(v).normalize();
  if (n.y < 0) n.negate();
  if (ports.length === 1) n = vec(ports[0].normal);
  else if (ports[0].kind === 'face') {
    const mean = ports.reduce((s,p) => s.add(vec(p.normal)),new Vector3());
    mean.addScaledVector(u,-mean.dot(u));
    if (mean.lengthSq() > eps) n = mean.normalize();
  }
  const extent = (axis: Vector3) => Math.abs(axis.x)*size.x+Math.abs(axis.y)*size.y+Math.abs(axis.z)*size.z;
  const spanU = Math.max(1e-6,ports.length > 1 ? Math.max(primarySpan,.45*size.x) : extent(u));
  const spanV = Math.max(1e-6,across || extent(n.clone().cross(u)));
  return {center,spanU,spanV,inverse:portBasis(n,u).transpose()};
}

export function buildSurfaceOrigami(state: DesignState, evaluator: SurfaceEvaluator, unit: Unit) {
  const cfg = state.origami, {cols,rows} = surfaceGrid(cfg);
  const info = assemblyInfo(unit,'surface'), frame = surfaceFrame(unit);
  const placements: Placement[] = [], cells: Anchor[][] = [];
  const fit = bedScale(unit.parts2D,state.material)*(1-1e-12);
  const factor = bounded(cfg.surfaceUnitScale ?? 1,.5,1.6,1);
  for (let j=0;j<rows;j++) for (let i=0;i<cols;i++) {
    const u = (i+(state.surface.type === 'mobius' ? 0 : .5))/cols, v = (j+.5)/rows;
    const sample = evaluator.samplePoint(u,v);
    // Use adjacent cell centers. A single row uses the local differential to avoid a zero torus seam chord.
    const nextU = u+(i+1 < cols ? 1 : -1)/cols, nextV = v+(j+1 < rows ? 1 : -1)/rows;
    const duLen = sample.pos.distanceTo(evaluator.pointAt(nextU,v));
    const dvLen = rows > 1 ? sample.pos.distanceTo(evaluator.pointAt(u,nextV)) : sample.dv.length();
    const s = Math.min(fit,bounded(Math.min(duLen/frame.spanU,dvLen/frame.spanV)*factor,.12,2.5,1));
    const matrix = portBasis(sample.normal,sample.du).multiply(frame.inverse).scale(new Vector3(s,s,s));
    matrix.setPosition(sample.pos.clone().sub(frame.center.clone().applyMatrix4(matrix)));
    const id = 'S'+String(placements.length+1).padStart(2,'0');
    placements.push({id,matrix,scale:s});
    cells.push(unit.origamiAssembly.ports.map(p => transformAnchor(p,matrix,id)));
  }
  const linked = new Set<number>();
  const connect = (a:number,b:number) => {
    const key = Math.min(a,b)*cells.length+Math.max(a,b);
    if (a === b || linked.has(key)) return;
    linked.add(key);
    let distance = Infinity, from = cells[a][0], to = cells[b][0];
    for (const p of cells[a]) for (const q of cells[b]) {
      const [x,y,z] = p.position, [qx,qy,qz] = q.position;
      const squared = (x-qx)**2+(y-qy)**2+(z-qz)**2;
      if (squared < distance) { distance = squared; from = p; to = q; }
    }
    info.joints.push(joint(from.position,to.position));
  };
  surfaceNeighbors(state,cols,rows,connect);
  return instantiate(unit,placements,info);
}

export function surfaceNeighbors(state: DesignState, cols: number, rows: number, connect: (a: number,b: number) => void) {
  for (let j=0;j<rows;j++) for (let i=0;i<cols;i++) {
    const a = j*cols+i;
    if (i+1<cols) connect(a,a+1);
    else if (state.surface.type === 'mobius') connect(a,(Math.max(1,Math.round(state.surface.twist))%2 ? rows-1-j : j)*cols);
    else if (state.surface.type === 'torus' && state.surface.arcSpan === 1) connect(a,j*cols);
    if (j+1<rows) connect(a,a+cols);
    else if (state.surface.type === 'torus') connect(a,i);
  }
}
