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

export function generateUnitModel(state: DesignState, evaluator?: SurfaceEvaluator) {
  const cfg = state.unitModel, mode = cfg.assemblyMode, layout = cfg.connectLayout;
  const target = bounded(cfg.targetSizeMm,25,220,90), base = baseUnit(cfg,target);
  const local = resolveUnitModelPorts(cfg,base.candidates);
  const motion = bounded(cfg.pivotMotionDeg,-65,65,0);
  const poses: Pose[] = [], joints: UnitModelJoint3D[] = [], warnings: string[] = [];
  if (cfg.sourceMode === 'custom' && !base.custom) warnings.push('尚无有效导入模型，暂用预设单元。');
  if (base.mesh.triangleCount > 30000) warnings.push('单元超过 3 万个三角面，建议在 CAD 中简化后再联动。');
  function place(matrix: Matrix4, depth = 0, id = 'M'+(poses.length+1), scale = 1) {
    const pose = {id,matrix,depth,scale,ports:local.map(p => transformAnchor(p,matrix,id))};
    poses.push(pose);
    return pose;
  }
  function joint(a: Anchor,b: Anchor,angleDeg: number,axis = up,grid = false) {
    const delta = vec(b.position).sub(vec(a.position));
    const gapMm = grid ? delta.projectOnPlane(up).length() : delta.length();
    a.occupied = b.occupied = true;
    joints.push({id:'J'+(joints.length+1),unitA:a.unitId,portA:a.portId,unitB:b.unitId,portB:b.portId,
      from:[...a.position],to:[...b.position],axis:axis.toArray(),angleDeg,gapMm,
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
    if (layout === 'snap') {
      for (const u of cfg.snappedUnits ?? []) {
        if (poses.length === 24) break;
        const parent = poses.find(p => p.id === u.parentId);
        const a = parent?.ports.find(p => p.portId === u.parentPortId && !p.occupied);
        const b = local.find(p => p.portId === u.childPortId);
        if (!parent || !a || !b || !/^M[1-9]\d*$/.test(u.id) || poses.some(p => p.id === u.id)) continue;
        dock(parent,a,b,u.id,u.rollDeg,u.tiltDeg,u.flip);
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
    ...(warnings.length && {warning:warnings.join(' ')}),
  };
  return {parts2D,parts3D,unitModelAssembly};
}
