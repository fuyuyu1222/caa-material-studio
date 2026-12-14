import { BufferGeometry, Float32BufferAttribute, Matrix4, Quaternion, Vector3 } from 'three';
import type { DesignState, ImportedUnitMesh3D, LaserPart2D, Part3DMeshData, UnitModelAssemblyInfo,
  UnitModelConfig, UnitModelJoint3D, UnitModelPortAnchor3D as Anchor, UnitModelPortDef } from '../types/design';
import { bounded, meshPart, newLaserPart } from './geometry';
import { pivotHardware } from './joinHardware';
import { computeDockingMatrix, portBasis, surfaceNeighbors, transformAnchor } from './origamiModular';
import { createSurfaceEvaluator, type SurfaceEvaluator } from './surfaces';
import { buildPresetUnitMesh, extractUnitModelCandidates, suggestDefaultUnitPorts } from './unitModelImport';
import { portTangent } from './unitModelPorts';

type XYZ = Anchor['position'];
const vec = (p: XYZ) => new Vector3(...p);
const up = new Vector3(0,1,0), right = new Vector3(1,0,0);
const rad = Math.PI / 180;
const integer = (n: number,min: number,max: number) => Math.round(bounded(n,min,max,min));
const yaw = (radians: number) => new Quaternion().setFromAxisAngle(up,-radians);
const validXYZ = (p: unknown): p is XYZ => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);

// Design snapshots can contain embedded files. Validate once per immutable mesh,
// keeping the original reference across motion-only patches.
const validated = new WeakSet<ImportedUnitMesh3D>();
export function validUnitMesh(mesh: ImportedUnitMesh3D | undefined): mesh is ImportedUnitMesh3D {
  if (!mesh || typeof mesh !== 'object') return false;
  if (validated.has(mesh)) return true;
  const { positions, indices, triangleCount, brepFaces } = mesh;
  if (typeof mesh.name !== 'string' || !['stl','step'].includes(mesh.format) ||
      !validXYZ(mesh.origSizeMm) || !Number.isInteger(triangleCount) || triangleCount < 1 || triangleCount > 250000 ||
      !Array.isArray(positions) || positions.length % 3 || positions.length > 2250000 ||
      !positions.every(x => Number.isFinite(x) && Math.abs(x) < 1e20) ||
      (indices ? !Array.isArray(indices) || indices.length !== triangleCount*3 ||
        !indices.every(i => Number.isInteger(i) && i >= 0 && i < positions.length/3) : positions.length !== triangleCount*9)) return false;
  if (brepFaces) {
    if (!Array.isArray(brepFaces)) return false;
    let last = -1;
    for (const face of brepFaces) {
      if (!face || !Number.isInteger(face.first) || !Number.isInteger(face.last) || face.first <= last ||
          face.last < face.first || face.last >= triangleCount) return false;
      last = face.last;
    }
  }
  validated.add(mesh);
  return true;
}

function prepareBase(cfg: UnitModelConfig, target: number) {
  const custom = cfg.sourceMode === 'custom' && validUnitMesh(cfg.customMesh);
  const mesh = custom ? cfg.customMesh! : buildPresetUnitMesh(cfg.preset);
  const geometry = new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute(mesh.positions,3));
  if (mesh.indices) geometry.setIndex(mesh.indices);
  if (cfg.orientation === 'zToY') geometry.rotateX(-Math.PI/2);
  if (cfg.orientation === 'xToY') geometry.rotateZ(Math.PI/2);
  geometry.computeBoundingBox();
  const box = geometry.boundingBox!, center = box.getCenter(new Vector3());
  const span = Math.max(...box.getSize(new Vector3()).toArray());
  if (span > 0) {
    geometry.translate(-center.x,-box.min.y,-center.z);
    geometry.scale(target/span,target/span,target/span);
  }
  const candidates = extractUnitModelCandidates(geometry,mesh.brepFaces);
  if (!candidates.length && custom) return prepareBase({...cfg,sourceMode:'preset'},target);
  const size = box.getSize(new Vector3()).toArray();
  // Preserve smooth vault skins but split normals across the sharp patch boundaries.
  if (!custom && mesh.brepFaces && mesh.indices) {
    const vertices: number[] = [], indices: number[] = [];
    const attr = geometry.getAttribute('position'), p = new Vector3();
    for (const {first,last} of mesh.brepFaces) {
      const local = new Map<number,number>();
      for (let i = first*3; i < (last+1)*3; i++) {
        const id = mesh.indices[i];
        if (!local.has(id)) {
          local.set(id,vertices.length/3);
          p.fromBufferAttribute(attr,id).toArray(vertices,vertices.length);
        }
        indices.push(local.get(id)!);
      }
    }
    geometry.setAttribute('position',new Float32BufferAttribute(vertices,3));
    geometry.setIndex(indices);
  }
  geometry.computeVertexNormals();
  return { mesh, custom, size, candidates, part:meshPart('M1','UNIT',1,geometry) };
}

type Base = ReturnType<typeof prepareBase>;
let cached: { key: string; ref?: ImportedUnitMesh3D; base: Base } | undefined;
function baseUnit(cfg: UnitModelConfig, target: number) {
  const key = [cfg.sourceMode,cfg.preset,target,cfg.orientation].join('/');
  if (cached?.key !== key || cached.ref !== cfg.customMesh) {
    cached?.base.part.geometry.dispose();
    cached = {key,ref:cfg.customMesh,base:prepareBase(cfg,target)};
  }
  return cached.base;
}

export function suggestHingePorts(cfg: UnitModelConfig) {
  const base = baseUnit(cfg,bounded(cfg.targetSizeMm,25,220,90));
  return suggestDefaultUnitPorts(base.candidates,cfg.connectorKind,'hingeStrip');
}

export function resolveUnitModelPorts(cfg: UnitModelConfig, candidates: Anchor[]): Anchor[] {
  const kind = cfg.connectorKind, target = bounded(cfg.targetSizeMm,25,220,90);
  function resolve(defs: UnitModelPortDef[]) {
    const ports: Anchor[] = [];
    for (const def of defs) {
      if (!def || def.kind !== kind || !def.id || ports.some(p => p.portId === def.id)) continue;
      let anchor = candidates.find(p => p.kind === kind && p.targetIndex === def.targetIndex);
      if (def.targetIndex === -1 && validXYZ(def.customPosition)) {
        const n = validXYZ(def.customNormal) ? vec(def.customNormal).normalize() : up.clone();
        if (!n.lengthSq()) n.copy(up);
        anchor = {kind, targetIndex:-1, unitId:'M1', portId:def.id, label:def.label ?? def.id, isCustom:true,
          position:vec(def.customPosition).multiplyScalar(target).toArray(),normal:n.toArray(),
          tangent:portTangent(n,validXYZ(def.customTangent) ? vec(def.customTangent) : up).toArray()};
      }
      if (!anchor || ports.some(p => vec(p.position).distanceToSquared(vec(anchor!.position)) < 1e-12)) continue;
      ports.push({...anchor,portId:def.id,label:def.label ?? anchor.label,selected:true});
    }
    return ports;
  }
  const layout = cfg.assemblyMode === 'connect' ? cfg.connectLayout : cfg.assemblyMode;
  const required = layout === 'single' ? 0 : layout === 'staggeredGrid' ? 4 : layout === 'snap' ? 1 : 2;
  const ports = resolve(cfg.connectionPorts ?? []);
  return ports.length >= required ? ports : resolve(suggestDefaultUnitPorts(candidates,kind,layout));
}

function footprint(id: string, step: number, scale: number, base: Base): LaserPart2D {
  const p = newLaserPart(id,'UNIT',step);
  const [x,y,z] = base.size.map(n => n*scale);
  const w = p.width = Math.max(.1,x), h = p.height = Math.max(.1,z);
  p.cutPolygons = [[{x:0,y:0},{x:w,y:0},{x:w,y:h},{x:0,y:h},{x:0,y:0}]];
  const text = id+' '+base.mesh.name+' '+[x,y,z].map(n => n.toFixed(1)).join('×')+' mm';
  p.engraveTexts.push({x:w/2,y:h/2,text,size:Math.min(3,.8*w/text.length,h/3)});
  return p;
}

function surfaceFrame(local: Anchor[], size: XYZ) {
  const pts = local.map(p => vec(p.position));
  const center = pts.reduce((s,p) => s.add(p),new Vector3()).divideScalar(pts.length);
  const u = new Vector3(), v = new Vector3();
  for (let i=0; i<pts.length; i++) for (let j=i+1; j<pts.length; j++) {
    if (pts[i].distanceToSquared(pts[j]) > u.lengthSq()) u.subVectors(pts[j],pts[i]);
  }
  u.normalize();
  for (const p of pts) {
    const d = p.clone().sub(center).projectOnPlane(u);
    if (d.lengthSq() > v.lengthSq()) v.copy(d);
  }
  const mean = local.reduce((sum,p) => sum.add(vec(p.normal)),new Vector3());
  const n = u.clone().cross(v);
  if (n.lengthSq() < 1e-10) n.copy(portTangent(u,mean.lengthSq() > 1e-8 ? mean : up));
  if (n.dot(Math.abs(n.dot(mean)) > 1e-6 ? mean : up) < 0) n.negate();
  n.normalize();
  v.crossVectors(n,u).normalize();
  function span(axis: Vector3) {
    const extent = pts.map(p => p.dot(axis));
    const distance = Math.max(...extent)-Math.min(...extent);
    return distance > 1e-5 ? distance :
      Math.max(.01,Math.abs(axis.x)*size[0]+Math.abs(axis.y)*size[1]+Math.abs(axis.z)*size[2]);
  }
  return { center, inverse:portBasis(n,u).transpose(), spanU:span(u), spanV:span(v) };
}

interface Pose {
  id: string;
  matrix: Matrix4;
  ports: Anchor[];
  depth: number;
  scale: number;
}

export function findHingePairs(ports: Anchor[]) {
  const points = ports.map(p => vec(p.position));
  const edges: { i: number; j: number; length: number; axis: Vector3; mid: Vector3 }[] = [];
  for (let i=0; i<points.length; i++) for (let j=i+1; j<points.length; j++) {
    const span = points[j].clone().sub(points[i]);
    const length = span.length();
    if (length < 1e-3) continue;
    edges.push({i,j,length,axis:span.normalize(),mid:points[i].clone().lerp(points[j],.5)});
  }
  function pair(a1: number,a2: number,b1: number,b2: number,sameEdge = false) {
    const label = ports[a1].portId+'·'+ports[a2].portId+
      (sameEdge ? ' 对折铰接' : ' ↔ '+ports[b1].portId+'·'+ports[b2].portId);
    return {a1,a2,b1,b2,label,sameEdge};
  }
  const ranked = [];
  for (let i=0; i<edges.length; i++) for (let j=i+1; j<edges.length; j++) {
    let a = edges[i], b = edges[j];
    if (a.i === b.i || a.i === b.j || a.j === b.i || a.j === b.j) continue;
    const delta = a.mid.clone().sub(b.mid);
    const sep = delta.length();
    if (sep < 1e-3) continue;
    // Each unordered pair occurs once. Prefer extension towards +X, then +Z, then +Y.
    if ((delta.x || delta.z || delta.y) < 0) [a,b] = [b,a];
    const dot = a.axis.dot(b.axis);
    const shorter = Math.min(a.length,b.length), longer = Math.max(a.length,b.length);
    const diff = longer-shorter;
    const equal = diff <= Math.max(.5,.03*longer);
    const rank = equal ? (Math.abs(dot) >= .9 ? 0 : 1) : 2;
    const area = sep*shorter*(sep < .25*shorter ? .1 : 1);
    ranked.push({rank,error:diff/longer,area,dx:Math.abs(delta.x),dz:Math.abs(delta.z),
      pair:pair(a.i,a.j,dot < 0 ? b.j : b.i,dot < 0 ? b.i : b.j)});
  }
  if (ranked.length) {
    ranked.sort((a,b) => a.rank-b.rank || a.error-b.error || b.area-a.area || b.dx-a.dx || b.dz-a.dz);
    return ranked.slice(0,6).map(entry => entry.pair);
  }
  // Three ports cannot continue a chain without reusing a pin. Offer the longest fold
  // first, and the symmetric alternatives on a triangle with equal sides.
  edges.sort((a,b) => b.length-a.length);
  return edges.filter((edge,i) => i === 0 || (ports.length === 3 && edges.some(other =>
    other !== edge && Math.abs(edge.length-other.length) <= Math.max(.5,.03*Math.max(edge.length,other.length)))))
    .map(({i,j}) => pair(i,j,i,j,true));
}

function computeTwoPointDockingMatrix(parentPose: Pose, a1: Anchor, a2: Anchor, a1Local: Anchor, a2Local: Anchor,
  b1Local: Anchor, b2Local: Anchor, baseCentroid: Vector3, hingeDeg: number, flip: boolean) {
  const matchedB1 = flip ? b2Local : b1Local, matchedB2 = flip ? b1Local : b2Local;
  const spanA = vec(a2.position).sub(vec(a1.position));
  const spanB = vec(matchedB2.position).sub(vec(matchedB1.position));
  if (spanA.lengthSq() < 1e-10 || spanB.lengthSq() < 1e-10) return null;
  const spanDiffMm = Math.abs(spanA.length()-spanB.length());
  const eA = spanA.normalize(), eB = spanB.normalize();
  const midA = vec(a1.position).lerp(vec(a2.position),.5);
  const midB = vec(matchedB1.position).lerp(vec(matchedB2.position),.5);
  const localAxis = vec(a2Local.position).sub(vec(a1Local.position)).normalize();
  const deltaMid = vec(a1Local.position).lerp(vec(a2Local.position),.5).sub(midB).projectOnPlane(localAxis);
  let xA: Vector3, xB: Vector3;
  if (Math.abs(localAxis.dot(eB)) > .95 && deltaMid.lengthSq() > 1e-6) {
    // Use the same local reference on opposite edges, even on a curved shell.
    const outward = deltaMid.normalize();
    xA = outward.clone().transformDirection(parentPose.matrix).projectOnPlane(eA).normalize();
    xB = outward.projectOnPlane(eB).normalize();
  } else {
    // For a shared edge, open the child away from the parent at zero degrees.
    xA = midA.clone().sub(baseCentroid.clone().applyMatrix4(parentPose.matrix)).projectOnPlane(eA);
    xB = baseCentroid.clone().sub(midB).projectOnPlane(eB);
    if (xA.lengthSq() < 1e-8) xA = vec(a1.normal).add(vec(a2.normal)).projectOnPlane(eA);
    if (xB.lengthSq() < 1e-8) xB = vec(matchedB1.normal).add(vec(matchedB2.normal)).negate().projectOnPlane(eB);
    xA = xA.lengthSq() < 1e-8 ? portTangent(eA) : xA.normalize();
    xB = xB.lengthSq() < 1e-8 ? portTangent(eB) : xB.normalize();
  }
  const matrix = new Matrix4().makeRotationAxis(eA,hingeDeg*rad)
    .multiply(portBasis(eA,xA)).multiply(portBasis(eB,xB).transpose());
  matrix.setPosition(midA.sub(midB.applyMatrix4(matrix)));
  return {matrix,axis:eA,matchedB1,matchedB2,spanDiffMm};
}

export function generateUnitModel(state: DesignState, evaluator?: SurfaceEvaluator) {
  const cfg = state.unitModel, mode = cfg.assemblyMode, layout = cfg.connectLayout;
  const target = bounded(cfg.targetSizeMm,25,220,90), base = baseUnit(cfg,target);
  const local = resolveUnitModelPorts(cfg,base.candidates);
  const strip = mode === 'connect' && layout === 'hingeStrip';
  const motion = strip ? bounded(cfg.pivotMotionDeg,-120,120,0) : bounded(cfg.pivotMotionDeg,-65,65,0);
  const pairs = strip ? findHingePairs(local) : [];
  const activeIdx = integer(cfg.hingePairIndex ?? 0,0,Math.max(0,pairs.length-1));
  const poses: Pose[] = [], joints: UnitModelJoint3D[] = [], warnings: string[] = [];
  if (cfg.sourceMode === 'custom' && !base.custom) warnings.push('尚无有效导入模型，暂用预设单元。');
  if (base.mesh.triangleCount > 30000) warnings.push('单元超过 3 万个三角面，建议在 CAD 中简化后再联动。');
  function place(matrix: Matrix4, depth = 0, id = 'M'+(poses.length+1), scale = 1) {
    const pose = {id,matrix,depth,scale,ports:local.map(p => transformAnchor(p,matrix,id))};
    poses.push(pose);
    return pose;
  }
  function joint(a: Anchor,b: Anchor,angleDeg: number,axis = up,grid = false,hingeGroupId?: string) {
    const delta = vec(b.position).sub(vec(a.position));
    const gapMm = grid ? delta.projectOnPlane(up).length() : delta.length();
    a.occupied = b.occupied = true;
    joints.push({id:'J'+(joints.length+1),unitA:a.unitId,portA:a.portId,unitB:b.unitId,portB:b.portId,
      from:[...a.position],to:[...b.position],axis:axis.toArray(),angleDeg,gapMm,
      ...(hingeGroupId && {hingeGroupId}),
      ...(mode === 'connect' && layout === 'snap' && {childUnitId:b.unitId})});
  }
  function dock(parent: Pose, a: Anchor, child: Anchor, id: string, roll = 0, tilt = 0, flip = false) {
    const axis = vec(a.normal), angle = bounded(roll,-180,180,0)+(parent.depth%2 ? -motion : motion);
    // The solver opposes outward normals. Flip its reference for same-side docking.
    const shared = !!flip;
    const ref = shared ? {...a,normal:axis.clone().negate().toArray()} : a;
    // Keep roll relative to the parent's outward axis in both orientations.
    const rotation = shared ? angle : -angle;
    const matrix = computeDockingMatrix(ref,child,rotation,bounded(tilt,-60,60,0));
    const pose = place(matrix,parent.depth+1,id);
    joint(a,pose.ports[local.indexOf(child)],angle,axis);
  }

  let nextHingeId = 1, warnedMismatch = false;
  function dockTwoPoint(parent: Pose, a1: Anchor, a2: Anchor, b1: Anchor, b2: Anchor,
    id: string, hingeDeg: number, flip = false) {
    // place() preserves local port order in every pose.
    const result = computeTwoPointDockingMatrix(parent,a1,a2,local[parent.ports.indexOf(a1)],
      local[parent.ports.indexOf(a2)],b1,b2,vec(base.part.centroid),hingeDeg,flip);
    if (!result) return false;
    const {matrix,axis,matchedB1,matchedB2,spanDiffMm} = result;
    const pose = place(matrix,parent.depth+1,id), group = 'H'+nextHingeId++;
    joint(a1,pose.ports[local.indexOf(matchedB1)],hingeDeg,axis,false,group);
    joint(a2,pose.ports[local.indexOf(matchedB2)],hingeDeg,axis,false,group);
    if (spanDiffMm > .5 && !warnedMismatch) {
      warnings.push('部分双点间距不一致（差 '+spanDiffMm.toFixed(1)+' mm），已沿铰轴居中对齐。');
      warnedMismatch = true;
    }
    return true;
  }

  const count = integer(cfg.chainCount,layout === 'ring' ? 3 : 2,12);
  if (mode === 'single' || local.length < (layout === 'snap' && mode === 'connect' ? 1 : 2)) {
    place(new Matrix4());
    if (mode !== 'single') warnings.push('可用连接位置不足，请在单元表面补充连接位置。');
  } else if (mode === 'surface') {
    const surface = evaluator ?? createSurfaceEvaluator(state.surface);
    const frame = surfaceFrame(local,base.size);
    let cols = integer(cfg.surfaceCols,3,12), rows = integer(cfg.surfaceRows,2,8);
    const budget = Math.max(6,Math.floor(800000/base.mesh.triangleCount));
    if (cols*rows > budget) {
      while (cols*rows > budget) {
        if (cols > 3 && (rows === 2 || cols/rows > 1.5)) cols--;
        else rows--;
      }
      warnings.push('模型面数较多，曲面阵列已限制为 '+cols+' × '+rows+' 件。');
    }
    // The frame spans already include target size. Fit at the default 90 mm so
    // the size control still changes the tile footprint at a fixed surface pitch.
    const factor = bounded(cfg.surfaceUnitScale,.65,1.35,1) * target/90;
    for (let j=0;j<rows;j++) for (let i=0;i<cols;i++) {
      const u = (i+.5)/cols, v = (j+.5)/rows;
      const sample = surface.samplePoint(u,v);
      const pitchU = sample.pos.distanceTo(surface.pointAt(u+(i+1<cols ? 1 : -1)/cols,v));
      const pitchV = sample.pos.distanceTo(surface.pointAt(u,v+(j+1<rows ? 1 : -1)/rows));
      const scale = Math.max(.001,Math.min(pitchU/frame.spanU,pitchV/frame.spanV)*factor);
      const matrix = portBasis(sample.normal,sample.du).multiply(frame.inverse).scale(new Vector3(scale,scale,scale));
      matrix.setPosition(sample.pos.clone().sub(frame.center.clone().applyMatrix4(matrix)));
      place(matrix,j,undefined,scale);
    }
    const linked = new Set<number>();
    surfaceNeighbors(state,cols,rows,(i,j) => {
      const key = Math.min(i,j)*poses.length+Math.max(i,j);
      if (linked.has(key)) return;
      linked.add(key);
      let best = Infinity, a = poses[i].ports[0], b = poses[j].ports[0];
      for (const p of poses[i].ports) for (const q of poses[j].ports) {
        const distance = vec(p.position).distanceToSquared(vec(q.position));
        if (distance < best) { a = p; b = q; best = distance; }
      }
      joint(a,b,0,vec(a.normal));
    });
  } else if (layout === 'staggeredGrid' && local.length >= 4) {
    const rows = integer(cfg.gridRows,2,4), cols = integer(cfg.gridCols,2,4);
    const pts = local.map(p => vec(p.position));
    const order = [0,1,2,3].sort((i,j) => pts[i].z-pts[j].z || pts[i].x-pts[j].x);
    const byX = (i: number,j: number) => pts[i].x-pts[j].x;
    const corners = [...order.slice(0,2).sort(byX),...order.slice(2).sort(byX)];
    const [bl,br,tl,tr] = corners.map(k => pts[k]);
    const w = (br.x-bl.x+tr.x-tl.x)/2, d = (tl.z-bl.z+tr.z-br.z)/2;
    const ratio = Math.max(w,d)/Math.max(.001,Math.min(w,d));
    const limit = Math.atan(ratio)-Math.acos(.25/Math.hypot(1,ratio));
    const angle = Math.max(limit,motion*rad);
    if (angle > motion*rad+1e-8) warnings.push('为防止网格翻转，实际转角限制为 '+(angle/rad).toFixed(1)+'°。');
    // Half-turn every other row for asymmetric quads. Opposite edge vectors
    // then cancel around every four-link loop, including non-rectangular feet.
    const stagger = bl.clone().add(tr).sub(br).sub(tl).setY(0).length() > 1e-7;
    const corner = (r: number,k: number) => corners[stagger && r%2 ? 3-k : k];
    for (let r=0;r<rows;r++) for (let c=0;c<cols;c++) {
      const sign = (r+c)%2 ? -1 : 1;
      const q = yaw(sign*angle+(stagger && r%2 ? Math.PI : 0));
      const left = c ? poses[poses.length-1] : undefined, below = r ? poses[poses.length-cols] : undefined;
      const li = corner(r,sign<0 ? 1 : 3), lj = corner(r,sign<0 ? 0 : 2);
      const bi = corner(r-1,sign<0 ? 3 : 2), bj = corner(r,sign<0 ? 1 : 0);
      const prev = left ?? below;
      const offset = prev ? vec(prev.ports[left ? li : bi].position).sub(pts[left ? lj : bj].clone().applyQuaternion(q)) : new Vector3();
      const pose = place(new Matrix4().makeRotationFromQuaternion(q).setPosition(offset));
      if (left) joint(left.ports[li],pose.ports[lj],2*angle/rad,up,true);
      if (below) joint(below.ports[bi],pose.ports[bj],2*angle/rad,up,true);
    }
  } else if (layout === 'ring') {
    // Each parity of an even ring sums to zero independently. Odd rings retain
    // regular headings and roll the body about its own chord.
    const start = vec(local[0].position), chord = vec(local[1].position).sub(start);
    const level = new Quaternion().setFromUnitVectors(chord.clone().normalize(),right);
    const cursor = new Vector3(), headings: number[] = [];
    for (let i=0;i<count;i++) {
      const heading = i*2*Math.PI/count + (count%2 ? 0 : (i%2 ? -1 : 1)*motion*rad/2);
      headings.push(heading);
      const q = yaw(heading);
      if (count%2) q.multiply(new Quaternion().setFromAxisAngle(right,motion*rad));
      q.multiply(level);
      place(new Matrix4().makeRotationFromQuaternion(q).setPosition(cursor.clone().sub(start.clone().applyQuaternion(q))));
      cursor.add(chord.clone().applyQuaternion(q));
    }
    poses.forEach((pose,i) => {
      const j = (i+1)%count;
      joint(pose.ports[1],poses[j].ports[0],(headings[j]-headings[i]+(j ? 0 : Math.PI*2))/rad);
    });
  } else {
    place(new Matrix4());
    if (strip) {
      const pair = pairs[activeIdx];
      if (!pair) warnings.push('双点间距过小，请重新选择连接点。');
      else {
        if (pair.sameEdge && count > 2) warnings.push('当前连接点不足 4 个，已按 2 件双点对折预览；增设至 4 个连接点可连续延伸。');
        const effectiveCount = pair.sameEdge ? 2 : count;
        for (let i=1;i<effectiveCount;i++) {
          const prev = poses[i-1], angle = cfg.hingeMode === 'zigzag' && i%2 === 0 ? -motion : motion;
          if (!dockTwoPoint(prev,prev.ports[pair.a1],prev.ports[pair.a2],local[pair.b1],local[pair.b2],
            'M'+(i+1),angle)) break;
        }
      }
    } else if (layout === 'snap') {
      for (const u of cfg.snappedUnits ?? []) {
        if (poses.length === 24) break;
        const parent = poses.find(p => p.id === u.parentId);
        const a = parent?.ports.find(p => p.portId === u.parentPortId && !p.occupied);
        const b = local.find(p => p.portId === u.childPortId);
        if (!parent || !a || !b || !/^M[1-9]\d*$/.test(u.id) || poses.some(p => p.id === u.id)) continue;
        if (u.parentPortId2 !== undefined || u.childPortId2 !== undefined) {
          const a2 = parent.ports.find(p => p.portId === u.parentPortId2 && !p.occupied);
          const b2 = local.find(p => p.portId === u.childPortId2);
          if (!a2 || !b2 || a === a2 || b === b2) continue;
          const angle = bounded(u.rollDeg,-180,180,0)+(parent.depth%2 ? -motion : motion);
          dockTwoPoint(parent,a,a2,b,b2,u.id,angle,!!u.flip);
        } else dock(parent,a,b,u.id,u.rollDeg,u.tiltDeg,u.flip);
      }
      if (poses.length-1 < cfg.snappedUnits.length) warnings.push('已跳过失效、重复占用或超过 24 件的搭接。');
    } else {
      if (layout !== 'chain') warnings.push('四角端口不足，暂按折链预览。');
      for (let i=1;i<count;i++) dock(poses[i-1],poses[i-1].ports[1],local[0],'M'+(i+1));
    }
  }

  const parts3D: Part3DMeshData[] = [], parts2D: LaserPart2D[] = [];
  const candidates: Anchor[] = [], ports: Anchor[] = [];
  const center = new Vector3();
  if (mode === 'connect') {
    for (const p of poses) center.add(vec(base.part.centroid).applyMatrix4(p.matrix));
    center.divideScalar(poses.length).setY(0);
  }
  const shift = (p: XYZ): XYZ => [p[0]-center.x,p[1],p[2]-center.z];
  for (const {id,matrix,scale,depth,ports:anchors} of poses) {
    const stepIndex = mode === 'surface' ? depth+1 : parts3D.length+1;
    matrix.elements[12] -= center.x;
    matrix.elements[14] -= center.z;
    const centroid = vec(base.part.centroid).applyMatrix4(matrix);
    parts3D.push({...base.part,id,label:id,stepIndex,geometry:base.part.geometry.clone().applyMatrix4(matrix),
      centroid:centroid.toArray(),explodeDir:centroid.setY(Math.max(10,centroid.y*.3)).normalize().toArray()});
    parts2D.push(footprint(id,stepIndex,scale,base));
    for (const p of anchors) {
      p.position = shift(p.position);
      if (p.faceOutline) p.faceOutline = p.faceOutline.map(shift);
      ports.push(p);
    }
    if (mode === 'single' && id === 'M1') for (const p of base.candidates) {
      const candidate = transformAnchor(p,matrix,id);
      const port = anchors.find(q => q.kind === p.kind && q.targetIndex === p.targetIndex);
      candidate.selected = !!port;
      candidate.occupied = !!port?.occupied;
      candidates.push(candidate);
    }
  }
  for (const j of joints) { j.from = shift(j.from); j.to = shift(j.to); }
  if (mode === 'connect' && cfg.showPins !== false && joints.length) {
    const diameter = bounded(target*.04,2.5,6,3.6);
    const pins = joints.map(j => ({...j,pointA:j.portA,pointB:j.portB,position:vec(j.from).lerp(vec(j.to),.5).toArray()}));
    const lengths = joints.map(j => vec(j.from).distanceTo(vec(j.to))+diameter*1.6);
    parts3D.push({...pivotHardware(pins,lengths,diameter,poses.length),id:'M-PINS',label:'M-PINS'});
  }
  const unitModelAssembly: UnitModelAssemblyInfo = {
    mode,connectLayout:layout,connectorKind:cfg.connectorKind,unitCount:poses.length,jointCount:joints.length,
    pivotMotionDeg:motion,candidates,ports,joints,maxGapMm:Math.max(0,...joints.map(j => j.gapMm)),
    unitSizeMm:[...base.size],triangleCount:base.mesh.triangleCount,sourceLabel:base.mesh.name,
    ...(strip && {hingePairLabels:pairs.map(p => p.label),activeHingePairIndex:activeIdx}),
    ...(warnings.length && {warning:warnings.join(' ')}),
  };
  return {parts2D,parts3D,unitModelAssembly};
}
