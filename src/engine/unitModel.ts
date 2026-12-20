import { BufferGeometry, Euler, Float32BufferAttribute, Matrix4, Quaternion, Vector3 } from 'three';
import type { DesignState, ImportedUnitMesh3D, LaserPart2D, Part3DMeshData, PullCutConfig, UnitModelAssemblyInfo,
  UnitModelConfig, UnitModelConnectLayout, UnitModelJoint3D, UnitModelPortAnchor3D as Anchor, UnitModelPortDef, UnitModelSnappedUnit } from '../types/design';
import { bounded, meshPart, newLaserPart } from './geometry';
import { pivotHardware } from './joinHardware';
import { computeDockingMatrix, portBasis, surfaceNeighbors, transformAnchor } from './origamiModular';
import { createSurfaceEvaluator, type SurfaceEvaluator } from './surfaces';
import { buildPresetUnitMesh, extractUnitModelCandidates, suggestDefaultUnitPorts } from './unitModelImport';
import { portTangent } from './unitModelPorts';
import { suggestPullCutPorts } from './pullCutPorts';

type XYZ = Anchor['position'];
const vec = (p: XYZ) => new Vector3(...p);
const up = new Vector3(0,1,0), right = new Vector3(1,0,0);
const rad = Math.PI / 180;
const integer = (n: number,min: number,max: number) => Math.round(bounded(n,min,max,min));
const yaw = (radians: number) => new Quaternion().setFromAxisAngle(up,-radians);
const validXYZ = (p: unknown): p is XYZ => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
export const SNAP_UNIT_LIMIT = 48;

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
  geometry.computeBoundingBox();
  const size = geometry.boundingBox!.getSize(new Vector3()).toArray();
  const candidates = extractUnitModelCandidates(geometry,mesh.brepFaces);
  if (!candidates.length && custom) {
    geometry.dispose();
    return prepareBase({...cfg,sourceMode:'preset'},target);
  }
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

interface UnitRotation {
  unitTransform: Matrix4;
  originalCandidates: Anchor[];
}
type Base = ReturnType<typeof prepareBase> & { rotation?: UnitRotation };
let cached: { key: string; ref?: ImportedUnitMesh3D; base: Base;
  rotated?: { rx: number; ry: number; rz: number; unit: Base } } | undefined;

// Keep one rotated copy. Only changing the source, orientation or size re-extracts ports.
function baseUnit(cfg: UnitModelConfig, target: number) {
  const key = [cfg.sourceMode,cfg.preset,target,cfg.orientation].join('/');
  if (cached?.key !== key || cached.ref !== cfg.customMesh) {
    cached?.rotated?.unit.part.geometry.dispose();
    cached?.base.part.geometry.dispose();
    cached = {key,ref:cfg.customMesh,base:prepareBase(cfg,target)};
  }
  const {base,rotated} = cached;
  const rx = bounded(cfg.unitRotateX ?? 0,-180,180,0);
  const ry = bounded(cfg.unitRotateY ?? 0,-180,180,0);
  const rz = bounded(cfg.unitRotateZ ?? 0,-180,180,0);
  if (!rx && !ry && !rz) return base;
  if (rotated && rotated.rx === rx && rotated.ry === ry && rotated.rz === rz) return rotated.unit;
  rotated?.unit.part.geometry.dispose();

  // Y is the outer rotation, so it always spins about the surface normal.
  const unitTransform = new Matrix4().makeRotationFromEuler(new Euler(rx*rad,ry*rad,rz*rad,'YXZ'))
    .multiply(new Matrix4().makeTranslation(0,-base.size[1]/2,0));
  const geometry = base.part.geometry.clone().applyMatrix4(unitTransform);
  const box = geometry.boundingBox!, center = box.getCenter(new Vector3());
  const shift = new Matrix4().makeTranslation(-center.x,-box.min.y,-center.z);
  geometry.applyMatrix4(shift);
  unitTransform.premultiply(shift);
  const part = {...base.part,geometry,centroid:vec(base.part.centroid).applyMatrix4(unitTransform).toArray()};
  const unit = {...base,part,size:box.getSize(new Vector3()).toArray(),
    candidates:base.candidates.map(p => transformAnchor(p,unitTransform,'M1')),
    rotation:{unitTransform,originalCandidates:base.candidates}};
  cached.rotated = {rx,ry,rz,unit};
  return unit;
}

export function unrotateUnitPort(cfg: UnitModelConfig, position: XYZ, normal: XYZ) {
  const target = bounded(cfg.targetSizeMm,25,220,90);
  const {rotation} = baseUnit(cfg,target);
  const p = vec(position), n = vec(normal).normalize(), tangent = portTangent(n);
  if (rotation) {
    const inverse = rotation.unitTransform.clone().invert();
    p.applyMatrix4(inverse);
    n.transformDirection(inverse);
    tangent.transformDirection(inverse);
  }
  return {customPosition:p.divideScalar(target).toArray(),customNormal:n.toArray(),customTangent:tangent.toArray()};
}

export function suggestHingePorts(cfg: UnitModelConfig) {
  const base = baseUnit(cfg,bounded(cfg.targetSizeMm,25,220,90));
  return suggestDefaultUnitPorts(base.rotation?.originalCandidates ?? base.candidates,cfg.connectorKind,'hingeStrip');
}

type PickedPort = (def: UnitModelPortDef) => Anchor | undefined;

export function requiredPortCount(layout: UnitModelConnectLayout | 'single' | 'surface') {
  return layout === 'single' || layout === 'rimPair' ? 0 : layout === 'snap' ? 1 : 2;
}

export function selectedUnitPorts(cfg: UnitModelConfig | PullCutConfig) {
  const selected = (cfg.connectionPorts ?? []).filter(p => p.kind === cfg.connectorKind);
  // Show the implied snap ports when editing a connected sheet. An extra
  // port must not remove a branch that still uses these original positions.
  if ('sheetDiameter' in cfg && cfg.assemblyMode === 'single' && !selected.length && cfg.snappedUnits?.length)
    return suggestPullCutPorts(cfg,'snap');
  return selected;
}

export function resolveUnitModelPorts(cfg: UnitModelConfig | PullCutConfig, candidates: Anchor[],
  pickedPort?: PickedPort, rotation?: UnitRotation): Anchor[] {
  const kind = cfg.connectorKind;
  const layout = cfg.assemblyMode === 'connect' ? cfg.connectLayout : cfg.assemblyMode;
  function resolve(defs: UnitModelPortDef[], keepCoincident = false) {
    const ports: Anchor[] = [];
    for (const def of defs) {
      if (!def || def.kind !== kind || !def.id || ports.some(p => p.portId === def.id)) continue;
      let anchor = candidates.find(p => p.kind === kind && p.targetIndex === def.targetIndex);
      if (def.targetIndex === -1 && pickedPort) anchor = pickedPort(def);
      else if (def.targetIndex === -1 && 'targetSizeMm' in cfg && validXYZ(def.customPosition)) {
        const target = bounded(cfg.targetSizeMm,25,220,90);
        const n = validXYZ(def.customNormal) ? vec(def.customNormal).normalize() : up.clone();
        if (!n.lengthSq()) n.copy(up);
        anchor = {kind, targetIndex:-1, unitId:'M1', portId:def.id, label:def.label ?? def.id, isCustom:true,
          position:vec(def.customPosition).multiplyScalar(target).toArray(),normal:n.toArray(),
          tangent:portTangent(n,validXYZ(def.customTangent) ? vec(def.customTangent) : up).toArray()};
        if (rotation) anchor = transformAnchor(anchor,rotation.unitTransform,'M1');
      }
      if (!anchor || (!keepCoincident && ports.some(p => vec(p.position).distanceToSquared(vec(anchor!.position)) < 1e-12))) continue;
      ports.push({...anchor,portId:def.id,label:def.label ?? anchor.label,selected:true});
    }
    return ports;
  }
  const selected = selectedUnitPorts(cfg);
  // Let the layout report an explicit zero-length chord instead of replacing it with defaults.
  const ports = resolve(selected,selected.length === 2 && (layout === 'staggeredGrid' || layout === 'hingeStrip'));
  if (ports.length >= requiredPortCount(layout)) return ports;
  return resolve('sheetDiameter' in cfg ? suggestPullCutPorts(cfg,cfg.connectLayout)
    : suggestDefaultUnitPorts(rotation?.originalCandidates ?? candidates,kind,layout));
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

interface Pose {
  id: string;
  matrix: Matrix4;
  ports: Anchor[];
  depth: number;
  scale: number;
}

// With three corners of a rectangle the longest span crosses the unit.
// A half-turn about its midpoint would place the copy on top of its parent.
function isCornerDiagonal(ports: Anchor[], i: number, j: number, mid: Vector3, length: number) {
  return ports.length === 3 && mid.distanceToSquared(vec(ports[3-i-j].position)) <= length**2/4 + 1e-8;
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
      (sameEdge ? ' 沿边延伸' : ' · '+ports[b1].portId+'·'+ports[b2].portId);
    return {a1,a2,b1,b2,label,sameEdge};
  }
  // A generated frame always starts with the chosen edge and its parallel
  // companion. A third pick can coincide with a corner or sit off the frame.
  if (ports[2]?.isDerived && ports[3]?.isDerived) return [pair(0,1,2,3),pair(0,2,1,3)];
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
  function diagonal(edge: typeof edges[number]) {
    return Number(isCornerDiagonal(ports,edge.i,edge.j,edge.mid,edge.length));
  }
  edges.sort((a,b) => diagonal(a)-diagonal(b) || b.length-a.length);
  return edges.filter((edge,i) => i === 0 || (ports.length === 3 && edges.some(other =>
    other !== edge && Math.abs(edge.length-other.length) <= Math.max(.5,.03*Math.max(edge.length,other.length)))))
    .map(({i,j}) => pair(i,j,i,j,true));
}

function portCenter(ports: Anchor[]) {
  return ports.reduce((sum,p) => sum.add(vec(p.position)),new Vector3()).divideScalar(ports.length);
}

export function hingeEdgeKey(unitId: string, portA: string, portB: string) {
  return unitId+':'+(portA < portB ? portA+'|'+portB : portB+'|'+portA);
}

export function getOccupiedHingeEdges(joints: UnitModelJoint3D[]) {
  const edges = new Set<string>(), firstPins = new Map<string,UnitModelJoint3D>();
  for (const j of joints) {
    if (!j.hingeGroupId) continue;
    const first = firstPins.get(j.hingeGroupId);
    if (!first) firstPins.set(j.hingeGroupId,j);
    else {
      edges.add(hingeEdgeKey(j.unitA,first.portA,j.portA));
      edges.add(hingeEdgeKey(j.unitB,first.portB,j.portB));
    }
  }
  return edges;
}

// A single-point joint also blocks every incident edge. Keep those exclusions
// separate from the actual hinges so shared corner pins remain selectable.
export function snapEdgeAvailability(assembly: UnitModelAssemblyInfo) {
  const portsByUnit = new Map<string,Anchor[]>();
  for (const p of assembly.ports) {
    if (!portsByUnit.has(p.unitId)) portsByUnit.set(p.unitId,[]);
    portsByUnit.get(p.unitId)!.push(p);
  }
  const blockedEdges = getOccupiedHingeEdges(assembly.joints);
  function blockPin(id: string, port: string) {
    for (const p of portsByUnit.get(id) ?? []) blockedEdges.add(hingeEdgeKey(id,port,p.portId));
  }
  for (const j of assembly.joints) if (!j.hingeGroupId) {
    blockPin(j.unitA,j.portA);
    blockPin(j.unitB,j.portB);
  }
  return {portsByUnit,blockedEdges};
}

type HingeEdge = [Anchor,Anchor];

export function findSameSideEdge(unitPorts: Anchor[], occupiedEdges: Set<string>, colDir: Vector3,
  targetSide: Vector3): HingeEdge | null {
  if (unitPorts.length < 2) return null;
  const center = portCenter(unitPorts);
  let best: HingeEdge | null = null, bestScore = -Infinity;
  for (let i=0; i<unitPorts.length; i++) for (let j=i+1; j<unitPorts.length; j++) {
    const p = unitPorts[i], q = unitPorts[j];
    if (occupiedEdges.has(hingeEdgeKey(p.unitId,p.portId,q.portId))) continue;
    const span = vec(q.position).sub(vec(p.position)), len = span.length();
    if (len <= 1e-3) continue;
    const axis = span.normalize(), mid = vec(p.position).lerp(vec(q.position),.5);
    if (isCornerDiagonal(unitPorts,i,j,mid,len)) continue;
    const out = mid.clone().sub(center), outDir = out.clone().projectOnPlane(axis);
    if (outDir.lengthSq() < 1e-6) continue;
    outDir.normalize();
    const sideAlign = outDir.dot(targetSide), reach = out.dot(targetSide);
    if (sideAlign <= .35 || reach <= 1e-3) continue;
    // A boundary edge supports the other ports on its inside, within tolerance.
    if (unitPorts.some(r => r !== p && r !== q && vec(r.position).sub(mid).dot(outDir) > .12*len)) continue;
    const along = axis.dot(colDir);
    const score = 2*sideAlign + Math.abs(along) + .1*reach/(reach+len);
    if (score > bestScore) {
      bestScore = score;
      best = along >= 0 ? [p,q] : [q,p];
    }
  }
  return best;
}

// Always derive the side from the base strip, even when the latest copy has
// turned through 180 degrees or the user has switched sides.
function columnFrame(root: Anchor[], last: Anchor[], side: 1 | -1) {
  const colDir = portCenter(last).sub(portCenter(root));
  if (colDir.lengthSq() < 1e-10) {
    const pair = findHingePairs(root)[0];
    if (pair) colDir.subVectors(vec(root[pair.a2].position),vec(root[pair.a1].position));
    else colDir.set(0,0,1);
  }
  colDir.normalize();
  const upRef = Math.abs(colDir.y) < .85 ? up : right;
  const targetSide = new Vector3().crossVectors(upRef,colDir).normalize().multiplyScalar(side);
  return {colDir,targetSide};
}

export function planUnitColumnCopy(assembly: UnitModelAssemblyInfo, snappedUnits: UnitModelSnappedUnit[],
  options: { side: 1 | -1; rollDeg: number; flip: boolean; maxUnits?: number }) {
  const {portsByUnit,blockedEdges} = snapEdgeAvailability(assembly);
  const {rootId} = assembly, prefix = rootId.slice(0,-1);
  const root = portsByUnit.get(rootId);
  if (!root?.length) return null;
  const base = [rootId], groups = new Map<string,string[]>();
  const usedIds = new Set([rootId]);
  let nextCol = 2;
  for (const {id,colGroup} of snappedUnits) {
    usedIds.add(id);
    if (!colGroup) base.push(id);
    else {
      if (!groups.has(colGroup)) groups.set(colGroup,[]);
      groups.get(colGroup)!.push(id);
      const n = Number(colGroup.slice(1));
      if (Number.isSafeInteger(n)) nextCol = Math.max(nextCol,n+1);
    }
  }
  const {colDir,targetSide} = columnFrame(root,portsByUnit.get(base[base.length-1]) ?? root,options.side);
  if (root.some(p => p.isDerived)) {
    // The first hinge is the lateral axis, even if the frame is vertical and
    // a world-up cross product would point outside the plane of the ports.
    const pins = assembly.joints.filter(j => j.unitA === rootId && j.unitB === base[1] && j.hingeGroupId);
    const a = pins[0]?.from ?? root[0].position, b = pins[1]?.from ?? root[1].position;
    const forward = vec(a).lerp(vec(b),.5).sub(portCenter(root));
    if (forward.lengthSq() > 1e-10) {
      colDir.copy(forward).normalize();
      targetSide.subVectors(vec(a),vec(b)).normalize().multiplyScalar(options.side);
    }
  }
  let matched: HingeEdge[] = [];
  for (const ids of [...groups.values()].reverse().concat([base])) {
    const edges: HingeEdge[] = [];
    for (const id of ids) {
      const edge = findSameSideEdge(portsByUnit.get(id) ?? [],blockedEdges,colDir,targetSide);
      if (edge) edges.push(edge);
    }
    if (edges.length === ids.length) { matched = edges; break; }
    if (edges.length > matched.length) matched = edges;
  }
  if (!matched.length || assembly.unitCount+matched.length > (options.maxUnits ?? SNAP_UNIT_LIMIT)) return null;
  const colGroup = 'C'+nextCol;
  let nextId = 2;
  const units: UnitModelSnappedUnit[] = matched.map(([p,q]) => {
    while (usedIds.has(prefix+nextId)) nextId++;
    return {id:prefix+nextId++,parentId:p.unitId,parentPortId:p.portId,parentPortId2:q.portId,
      childPortId:q.portId,childPortId2:p.portId,rollDeg:options.rollDeg,tiltDeg:0,flip:options.flip,colGroup};
  });
  return {units,colGroup,sourceIds:units.map(u => u.parentId)};
}

function hingeOutward(a: Anchor, b: Anchor, axis: Vector3, mid: Vector3, centroid: Vector3) {
  const delta = mid.clone().sub(centroid), out = new Vector3();
  if (Math.abs(axis.y) < .7) out.set(delta.x,0,delta.z).projectOnPlane(axis);
  if (out.lengthSq() < 1e-6) out.copy(delta).projectOnPlane(axis);
  if (out.lengthSq() < 1e-6) out.addVectors(vec(a.normal),vec(b.normal)).projectOnPlane(axis);
  return out.lengthSq() < 1e-6 ? portTangent(axis) : out.normalize();
}

export function oppositeHingeIds(existingIds: string[]) {
  const ids: string[] = [];
  for (let i=9;ids.length<2;i++) if (!existingIds.includes('P'+i)) ids.push('P'+i);
  return ids;
}

function deriveOppositeHingePorts(base: AssemblySource, ports: Anchor[], a: Anchor, b: Anchor, strip: boolean) {
  const axis = vec(b.position).sub(vec(a.position)).normalize();
  const mid = vec(a.position).lerp(vec(b.position),.5);
  let out = hingeOutward(a,b,axis,mid,vec(base.part.centroid));
  const positions = base.part.geometry.getAttribute('position'), vertex = new Vector3();
  function extent() {
    let min = Infinity, max = -Infinity;
    for (let i=0;i<positions.count;i++) {
      const d = vertex.fromBufferAttribute(positions,i).dot(out);
      min = Math.min(min,d);
      max = Math.max(max,d);
    }
    return {span:max-min,far:mid.dot(out)-min,near:max-mid.dot(out)};
  }
  let bounds = extent();
  // A planar mesh can have zero thickness along the normal of a central chord.
  if (bounds.span < 1e-3) {
    out = new Vector3().crossVectors(axis,out).normalize();
    bounds = extent();
  }
  const {span,far,near} = bounds;
  const boundary = near <= .25*span && far > 1e-3;
  const ids = ports.map(p => p.portId);
  function shifted(distance: number, label: string) {
    const next = oppositeHingeIds(ids);
    ids.push(...next);
    return [a,b].map((p,i): Anchor => ({
      unitId:p.unitId,portId:next[i],kind:p.kind,targetIndex:-1,isDerived:true,label:label+p.portId,
      position:vec(p.position).addScaledVector(out,distance).toArray(),normal:p.normal,tangent:p.tangent,
    }));
  }
  // Snap must keep both clicked positions. A strip cutting through the body
  // needs two outside seams, with the original picks retained for editing.
  const back = shifted(boundary || strip ? -far : -Math.max(far,span*.5),'对边 ');
  const front = strip && !boundary ? shifted(near,'外缘 ') : [a,b];
  return [...front,...back,...ports.filter(p => !front.includes(p))];
}

function computeTwoPointDockingMatrix(parentPose: Pose, a1: Anchor, a2: Anchor, a1Local: Anchor, a2Local: Anchor,
  b1Local: Anchor, b2Local: Anchor, allLocalPorts: Anchor[], baseCentroid: Vector3, hingeDeg: number, flip: boolean) {
  const matchedB1 = flip ? b2Local : b1Local, matchedB2 = flip ? b1Local : b2Local;
  const spanA = vec(a2.position).sub(vec(a1.position));
  const spanB = vec(matchedB2.position).sub(vec(matchedB1.position));
  if (spanA.lengthSq() < 1e-10 || spanB.lengthSq() < 1e-10) return null;
  const spanDiffMm = Math.abs(spanA.length()-spanB.length());
  const eA = spanA.normalize(), eB = spanB.normalize();
  const midA = vec(a1.position).lerp(vec(a2.position),.5);
  const midB = vec(matchedB1.position).lerp(vec(matchedB2.position),.5);
  const localAxis = vec(a2Local.position).sub(vec(a1Local.position)).normalize();
  const sameEdge = (a1Local === b1Local && a2Local === b2Local) || (a1Local === b2Local && a2Local === b1Local);
  const midLocal = vec(a1Local.position).lerp(vec(a2Local.position),.5);
  const deltaMid = midLocal.clone().sub(midB).projectOnPlane(localAxis);
  let xA: Vector3, xB: Vector3;
  if (sameEdge) {
    // The mesh centroid can be above the port plane (e.g. an arch). Orient in
    // that plane so reversing the two endpoints preserves the upright normal.
    const others = allLocalPorts.filter(p => p !== a1Local && p !== a2Local);
    let outLocal = new Vector3();
    if (others.length) outLocal.subVectors(midLocal,portCenter(others)).projectOnPlane(localAxis);
    if (outLocal.lengthSq() < 1e-6) outLocal = hingeOutward(a1Local,a2Local,localAxis,midLocal,baseCentroid);
    outLocal.normalize();
    xA = outLocal.clone().transformDirection(parentPose.matrix).projectOnPlane(eA).normalize();
    xB = outLocal.clone().negate().projectOnPlane(eB).normalize();
  } else if (Math.abs(localAxis.dot(eB)) > .95 && deltaMid.lengthSq() > 1e-6) {
    // Use the same local reference on opposite edges, even on a curved shell.
    const outward = deltaMid.normalize();
    xA = outward.clone().transformDirection(parentPose.matrix).projectOnPlane(eA).normalize();
    xB = outward.projectOnPlane(eB).normalize();
  } else {
    // Legacy nonparallel port pairs use each unit's own centroid.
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
  const cfg = state.unitModel;
  const target = bounded(cfg.targetSizeMm,25,220,90), base = baseUnit(cfg,target);
  const warnings: string[] = [];
  if (cfg.sourceMode === 'custom' && !base.custom) warnings.push('尚无有效导入模型，暂用预设单元。');
  if (base.mesh.triangleCount > 30000) warnings.push('单元超过 3 万个三角面，建议在 CAD 中简化后再联动。');
  const {assembly, ...parts} = assembleUnits(state,cfg,{
    ...base, target, sourceLabel:base.mesh.name, triangleCount:base.mesh.triangleCount, warnings,
    laserPart:(id,step,scale) => footprint(id,step,scale,base),
  },evaluator);
  return {...parts,unitModelAssembly:assembly};
}

interface AssemblySource {
  part: Part3DMeshData;
  candidates: Anchor[];
  rotation?: UnitRotation;
  size: XYZ;
  target: number;
  sourceLabel: string;
  triangleCount: number;
  warnings?: string[];
  pickedPort?: PickedPort;
  laserPart: (id: string, step: number, scale: number) => LaserPart2D;
}

/** Pose rigid copies of the current unit. Fabrication geometry stays in its native flat frame. */
export function assembleUnits(state: DesignState, cfg: UnitModelConfig | PullCutConfig,
  base: AssemblySource, evaluator?: SurfaceEvaluator) {
  const mode = cfg.assemblyMode, layout = cfg.connectLayout;
  const {target,triangleCount,sourceLabel,warnings = []} = base;
  const rootId = base.part.id, prefix = rootId.slice(0,-1);
  let local = resolveUnitModelPorts(cfg,base.candidates,base.pickedPort,base.rotation);
  const strip = mode === 'connect' && layout === 'hingeStrip';
  const motion = strip ? bounded(cfg.pivotMotionDeg,-120,120,0) : bounded(cfg.pivotMotionDeg,-65,65,0);
  let pairs = strip ? findHingePairs(local) : [];
  let activeIdx = integer(cfg.hingePairIndex ?? 0,0,Math.max(0,pairs.length-1));
  let pair = pairs[activeIdx];
  const derivedStrip = strip && pair?.sameEdge;
  if (derivedStrip) {
    local = deriveOppositeHingePorts(base,local,local[pair.a1],local[pair.a2],true);
    const framePairs = findHingePairs(local);
    // Keep the user's choice among multiple three-point edges stable.
    if (pairs.length === 1) {
      pairs = framePairs;
      activeIdx = integer(cfg.hingePairIndex ?? 0,0,pairs.length-1);
      pair = pairs[activeIdx];
    } else pair = framePairs[0];
  } else if (mode === 'connect' && layout === 'snap' && local.length === 2 &&
      vec(local[0].position).distanceTo(vec(local[1].position)) >= 1e-3) {
    local = deriveOppositeHingePorts(base,local,local[0],local[1],false);
  }
  const dockingPorts = derivedStrip ? local.slice(0,4) : local;
  const poses: Pose[] = [], joints: UnitModelJoint3D[] = [];
  function place(matrix: Matrix4, depth = 0, id = prefix+(poses.length+1), scale = 1) {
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

  const occupiedEdges = new Set<string>();
  let nextHingeId = 1, warnedMismatch = false;
  function dockTwoPoint(parent: Pose, a1: Anchor, a2: Anchor, b1: Anchor, b2: Anchor,
    id: string, hingeDeg: number, flip = false) {
    // place() preserves local port order in every pose.
    const result = computeTwoPointDockingMatrix(parent,a1,a2,local[parent.ports.indexOf(a1)],
      local[parent.ports.indexOf(a2)],b1,b2,dockingPorts,vec(base.part.centroid),hingeDeg,flip);
    if (!result) return null;
    const {matrix,axis,matchedB1,matchedB2,spanDiffMm} = result;
    const pose = place(matrix,parent.depth+1,id), group = 'H'+nextHingeId++;
    joint(a1,pose.ports[local.indexOf(matchedB1)],hingeDeg,axis,false,group);
    joint(a2,pose.ports[local.indexOf(matchedB2)],hingeDeg,axis,false,group);
    occupiedEdges.add(hingeEdgeKey(parent.id,a1.portId,a2.portId));
    occupiedEdges.add(hingeEdgeKey(pose.id,matchedB1.portId,matchedB2.portId));
    if (spanDiffMm > .5 && !warnedMismatch) {
      warnings.push('部分双点间距不一致（差 '+spanDiffMm.toFixed(1)+' mm），已沿铰轴居中对齐。');
      warnedMismatch = true;
    }
    return pose;
  }
  function extend(parent: Pose, p: Anchor, q: Anchor, angle: number) {
    return dockTwoPoint(parent,p,q,local[parent.ports.indexOf(q)],local[parent.ports.indexOf(p)],
      prefix+(poses.length+1),angle);
  }

  const count = integer(cfg.chainCount,layout === 'ring' ? 3 : 2,12);
  if (mode === 'single' || (mode === 'connect' && local.length < (layout === 'snap' ? 1 : 2))) {
    place(new Matrix4());
    if (mode !== 'single') warnings.push('可用连接位置不足，请在单元表面补充连接位置。');
  } else if (mode === 'surface') {
    const surface = evaluator ?? createSurfaceEvaluator(state.surface);
    // Use the single-unit axes for placement. Ports only determine neighbor links.
    const center = new Vector3(0,base.size[1]/2,0);
    const inverse = portBasis(up,right).transpose();
    const spanU = Math.max(.01,base.size[0]), spanV = Math.max(.01,base.size[2]);
    let cols = integer(cfg.surfaceCols,3,12), rows = integer(cfg.surfaceRows,2,8);
    const budget = Math.max(6,Math.floor(800000/triangleCount));
    if (cols*rows > budget) {
      while (cols*rows > budget) {
        if (cols > 3 && (rows === 2 || cols/rows > 1.5)) cols--;
        else rows--;
      }
      warnings.push('模型面数较多，曲面阵列已限制为 '+cols+' × '+rows+' 件。');
    }
    // The frame spans already include target size. Fit at the default 90 mm so
    // the size control still changes the tile footprint at a fixed surface pitch.
    const factor = bounded(cfg.surfaceUnitScale,.5,1.8,1) * target/90;
    for (let j=0;j<rows;j++) for (let i=0;i<cols;i++) {
      const u = (i+.5)/cols, v = (j+.5)/rows;
      const sample = surface.samplePoint(u,v);
      const pitchU = sample.pos.distanceTo(surface.pointAt(u+(i+1<cols ? 1 : -1)/cols,v));
      const pitchV = sample.pos.distanceTo(surface.pointAt(u,v+(j+1<rows ? 1 : -1)/rows));
      const scale = Math.max(.001,Math.min(pitchU/spanU,pitchV/spanV)*factor);
      const normal = state.surface.type === 'saddle' ? sample.normal.clone().negate() : sample.normal;
      const matrix = portBasis(normal,sample.du).multiply(inverse).scale(new Vector3(scale,scale,scale));
      matrix.setPosition(sample.pos.clone().sub(center.clone().applyMatrix4(matrix)));
      place(matrix,j,undefined,scale);
    }
    const linked = new Set<number>();
    surfaceNeighbors(state,cols,rows,(i,j) => {
      const key = Math.min(i,j)*poses.length+Math.max(i,j);
      if (linked.has(key) || !poses[i].ports.length || !poses[j].ports.length) return;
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
  } else if (layout === 'staggeredGrid' && local.length >= 2) {
    const primary = local.length === 3 ? findHingePairs(local)[0] : undefined;
    const idx0 = primary?.a1 ?? 0, idx1 = primary?.a2 ?? 1;
    const start = vec(local[idx0].position), chord = vec(local[idx1].position).sub(start);
    const length = chord.length();
    if (length < 1e-3) {
      place(new Matrix4());
      warnings.push('连接点间距过小，请重新选择连接点。');
    } else {
      // yaw() increases the XZ heading, so undo it before alternating the
      // scissor angle. This also keeps an antiparallel horizontal chord upright.
      const horizontal = Math.abs(chord.y) < 1e-4;
      const level = horizontal ? yaw(-Math.atan2(chord.z,chord.x))
        : new Quaternion().setFromUnitVectors(chord.clone().normalize(),right);
      const angle = Math.max(15*rad,motion*rad);
      if (angle > motion*rad+1e-8) warnings.push('为防止网格翻转，实际转角限制为 '+(angle/rad).toFixed(1)+'°。');
      const rows = integer(cfg.gridRows,2,4), cols = integer(cfg.gridCols,2,4);
      // Preserve any sub-tolerance height difference when using pure yaw.
      const span = horizontal ? Math.hypot(chord.x,chord.z) : length;
      const dx = span*Math.cos(angle), dy = horizontal ? chord.y : 0, dz = span*Math.sin(angle);
      for (let r=0;r<rows;r++) for (let c=0;c<cols;c++) {
        const sign = (r+c)%2 ? -1 : 1;
        const q = yaw(sign*angle).multiply(level);
        const origin = new Vector3(c*dx,c*dy,(r+(sign < 0 ? 1 : 0))*dz);
        const offset = origin.sub(start.clone().applyQuaternion(q));
        const i = poses.length;
        const pose = place(new Matrix4().makeRotationFromQuaternion(q).setPosition(offset));
        if (c) joint(poses[i-1].ports[idx1],pose.ports[idx0],2*angle/rad,up,true);
        if (r) {
          const meeting = sign < 0 ? idx1 : idx0;
          joint(poses[i-cols].ports[meeting],pose.ports[meeting],2*angle/rad,up,true);
        }
      }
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
      if (!pair) warnings.push('双点间距过小，请重新选择连接点。');
      else {
        for (let i=1;i<count;i++) {
          const prev = poses[i-1], angle = cfg.hingeMode === 'zigzag' && i%2 === 0 ? -motion : motion;
          // Each new unit turns half a turn. Reverse the opposite edge on
          // even steps to keep the hinge axis pointing in the same direction.
          const [p,q] = i%2 ? [pair.a1,pair.a2] : [pair.b2,pair.b1];
          if (!extend(prev,prev.ports[p],prev.ports[q],angle)) break;
        }
        const hingeCols = integer(cfg.hingeCols ?? 1,1,6);
        const colAngle = bounded(cfg.hingeColAngleDeg ?? 0,-120,120,0);
        const maxUnits = Math.max(count,Math.floor(800000/triangleCount));
        if (hingeCols > 1) {
          let prevCol = poses.slice();
          const side = cfg.hingeColSide === -1 ? -1 : 1;
          const {colDir,targetSide} = columnFrame(prevCol[0].ports,prevCol[prevCol.length-1].ports,side);
          for (let c=1;c<hingeCols;c++) {
            if (poses.length+prevCol.length > maxUnits) {
              warnings.push('模型面数较多，双点铰接延伸已限制为 '+c+' 列。');
              break;
            }
            // Check the whole column before placing any of its units.
            const edges = prevCol.map((prev,i): HingeEdge | null => {
              if (!derivedStrip) return findSameSideEdge(prev.ports,occupiedEdges,colDir,targetSide);
              // A half-turn exchanges the two sides on every row and column.
              // Follow the frame even when a fold turns back past 90 degrees.
              const reversed = (i+c-1)%2 === 1;
              const [a,b] = reversed === (side === 1) ? [pair.a2,pair.b2] : [pair.a1,pair.b1];
              return reversed ? [prev.ports[a],prev.ports[b]] : [prev.ports[b],prev.ports[a]];
            });
            if (edges.some(edge => !edge)) {
              warnings.push('当前连接点不足以向该侧整列复制，请在单元两侧补充连接点。');
              break;
            }
            prevCol = prevCol.map((prev,i) => extend(prev,...edges[i]!,colAngle)!);
          }
        }
      }
    } else if (layout === 'snap') {
      const occupiedSinglePorts = new Set<string>();
      for (const u of cfg.snappedUnits ?? []) {
        if (poses.length === SNAP_UNIT_LIMIT) break;
        const parent = poses.find(p => p.id === u.parentId);
        const a = parent?.ports.find(p => p.portId === u.parentPortId);
        const b = local.find(p => p.portId === u.childPortId);
        if (!parent || !a || !b || !u.id.startsWith(prefix) || !/^[1-9]\d*$/.test(u.id.slice(prefix.length)) ||
            poses.some(p => p.id === u.id)) continue;
        if (u.parentPortId2 !== undefined || u.childPortId2 !== undefined) {
          const a2 = parent.ports.find(p => p.portId === u.parentPortId2);
          const b2 = local.find(p => p.portId === u.childPortId2);
          if (!a2 || !b2 || a === a2 || b === b2 || occupiedEdges.has(hingeEdgeKey(parent.id,a.portId,a2.portId)) ||
              occupiedSinglePorts.has(parent.id+':'+a.portId) || occupiedSinglePorts.has(parent.id+':'+a2.portId)) continue;
          const angle = bounded(u.rollDeg,-180,180,0)+(u.colGroup ? 0 : parent.depth%2 ? -motion : motion);
          dockTwoPoint(parent,a,a2,b,b2,u.id,angle,!!u.flip);
        } else if (!a.occupied && !a.isDerived && !b.isDerived) {
          dock(parent,a,b,u.id,u.rollDeg,u.tiltDeg,u.flip);
          occupiedSinglePorts.add(parent.id+':'+a.portId);
          occupiedSinglePorts.add(u.id+':'+b.portId);
        }
      }
      if (poses.length-1 < cfg.snappedUnits.length) warnings.push('已跳过失效、重复占用或超过 '+SNAP_UNIT_LIMIT+' 件的搭接。');
    } else {
      if (layout !== 'chain') warnings.push('四角端口不足，暂按折链预览。');
      for (let i=1;i<count;i++) dock(poses[i-1],poses[i-1].ports[1],local[0],prefix+(i+1));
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
    parts2D.push(base.laserPart(id,stepIndex,scale));
    for (const p of anchors) {
      p.position = shift(p.position);
      if (p.faceOutline) p.faceOutline = p.faceOutline.map(shift);
      ports.push(p);
    }
    if (mode === 'single' && id === rootId) for (const p of base.candidates) {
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
    parts3D.push({...pivotHardware(pins,lengths,diameter,poses.length),id:prefix+'-PINS',label:prefix+'-PINS'});
  }
  const unitModelAssembly: UnitModelAssemblyInfo = {
    rootId,mode,connectLayout:layout,connectorKind:cfg.connectorKind,unitCount:poses.length,jointCount:joints.length,
    pivotMotionDeg:motion,candidates,ports,joints,maxGapMm:Math.max(0,...joints.map(j => j.gapMm)),
    unitSizeMm:[...base.size],triangleCount,sourceLabel,
    ...(strip && {hingePairLabels:pairs.map(p => p.label),activeHingePairIndex:activeIdx}),
    ...(warnings.length && {warning:warnings.join(' ')}),
  };
  return {parts2D,parts3D,assembly:unitModelAssembly};
}
