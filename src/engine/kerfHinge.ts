import { Matrix4, Quaternion, Vector3 } from 'three';
import type {
  KerfBendConfig, KerfConnectionPoint, KerfCutSegment3D, KerfHingeAssemblyInfo, KerfHingedUnit,
  KerfPinAnchor3D, KerfPivotPin3D, LaserPart2D, Part3DMeshData, Point2D,
} from '../types/design';
import type { ResolvedKerfSheet } from './kerfBend';
import { bounded } from './geometry';
import { pointInPolygon } from './vectorImport';
import { pivotHardware } from './joinHardware';

type Preset = 'corners4' | 'ends2' | 'tri3';
const up = new Vector3(0, 1, 0);
const rad = Math.PI / 180;
const yaw = (angle: number) => new Quaternion().setFromAxisAngle(up, -angle);
export const holeDiameter = (cfg: KerfBendConfig) => bounded(cfg.rivetHoleMm ?? 3.2, 1.8, 6, 3.2);

export function pointToSegmentDist(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function pointInSheet(p: Point2D, outerLoop: Point2D[], holes: Point2D[][]): boolean {
  if (!pointInPolygon(p, outerLoop)) return false;
  for (const h of holes) {
    if (pointInPolygon(p, h)) return false;
  }
  return true;
}

export function distToLoops(p: Point2D, loops: Point2D[][]): number {
  let minD = Infinity;
  for (const loop of loops) {
    const n = loop.length;
    for (let i = 0; i < n; i++) {
      const d = pointToSegmentDist(p, loop[i], loop[(i + 1) % n]);
      if (d < minD) minD = d;
    }
  }
  return minD;
}

function clearance(sheet: ResolvedKerfSheet, edge: number, diameter: number) {
  const margin = Math.max(bounded(edge, 1.5, 12, 4) + 3, diameter + 2);
  const loops = [sheet.outerLoop, ...sheet.holes];
  return (p: Point2D) => pointInSheet(p, sheet.outerLoop, sheet.holes) && distToLoops(p, loops) >= margin - 1e-7;
}

function project(points: KerfConnectionPoint[], sheet: ResolvedKerfSheet, edge: number, diameter: number) {
  const { width, height } = sheet;
  const valid = clearance(sheet, edge, diameter);
  const result: KerfConnectionPoint[] = [];
  const fits = (p: Point2D) => result.every(q => Math.hypot(p.x-q.x,p.y-q.y) >= diameter+3) && valid(p);
  const clamp = (n: number, size: number) => bounded(n, size*.04, size*.96, size*.5);
  for (const point of points.slice(0, 8)) {
    if (result.some(q => q.id === point.id)) continue;
    const x = clamp(point.x*width, width), y = clamp(point.y*height, height);
    let candidate: Point2D | undefined = { x, y };
    if (!fits(candidate)) {
      // Search outwards even when starting in a void or outside a concave outline.
      candidate = undefined;
      const step = Math.max(0.5, Math.hypot(width,height)/240);
      for (let i = 1; !candidate && i <= 240; i++) {
        const samples = Math.min(128, i*6);
        for (let j = 0; j < samples; j++) {
          const a = j*2*Math.PI/samples;
          const p = { x:clamp(x+step*i*Math.cos(a),width), y:clamp(y+step*i*Math.sin(a),height) };
          if (fits(p)) { candidate = p; break; }
        }
      }
    }
    // Never cut a hole when the imported shape has no safe site.
    if (candidate) result.push({ ...point, ...candidate });
  }
  return result;
}

export function defaultKerfConnectionPoints(preset: Preset, sheet: ResolvedKerfSheet, edgeMarginMm: number, rivetHoleMm = 3.2) {
  const valid = clearance(sheet,edgeMarginMm,rivetHoleMm);
  const {width, height} = sheet;
  const targets = (inset: number) => {
    const pairs = preset === 'ends2' ? [[inset,.5],[1-inset,.5]]
      : [[inset,inset],[1-inset,inset],...(preset === 'tri3' ? [[.5,1-inset]] : [[1-inset,1-inset],[inset,1-inset]])];
    return pairs.map(([x,y],i) => ({id:'J'+(i+1),x,y}));
  };
  // Inset all corners together to preserve a rectangular pin footprint on arches.
  for (let i = 4; i <= 42; i++) {
    const pts = targets(i/100);
    if (pts.every(p => valid({x:p.x*width,y:p.y*height}))) return pts;
  }
  return project(targets(.04),sheet,edgeMarginMm,rivetHoleMm).map(p => ({...p,x:p.x/width,y:p.y/height}));
}

export function effectiveKerfPoints(cfg: KerfBendConfig, sheet: ResolvedKerfSheet) {
  const pts = cfg.connectionPoints ?? [];
  const layout = cfg.hingeLayout ?? 'staggeredGrid';
  if (cfg.assemblyMode !== 'hinge' || pts.length >= (layout === 'staggeredGrid' ? 4 : 2)) return pts;
  return defaultKerfConnectionPoints(layout === 'chain' || layout === 'ring' ? 'ends2' : 'corners4',
    sheet,cfg.edgeMarginMm,holeDiameter(cfg));
}

export function resolveKerfConnectionPoints2D(cfg: KerfBendConfig, sheet: ResolvedKerfSheet) {
  return project(effectiveKerfPoints(cfg,sheet),sheet,cfg.edgeMarginMm,holeDiameter(cfg));
}

/** Retain only a connected, parent-first tree. Both ends of a pin are exclusive. */
export function validKerfTree(units: KerfHingedUnit[], points: {id:string}[]) {
  const ids = new Set(['KB1']), used = new Set<string>(), holes = new Set(points.map(p=>p.id));
  return units.slice(0,15).filter(u => {
    const parent = u.parentId+'/'+u.parentPointId;
    if (!ids.has(u.parentId) || ids.has(u.id) || used.has(parent) ||
        !holes.has(u.parentPointId) || !holes.has(u.childPointId)) return false;
    ids.add(u.id);
    used.add(parent);
    used.add(u.id+'/'+u.childPointId);
    return true;
  });
}

interface Base {
  part: LaserPart2D;
  mesh: Part3DMeshData;
  cuts: KerfCutSegment3D[];
  sites: {id:string; label:string; pos:Vector3; normal:Vector3}[];
  thickness: number;
}
interface Pose {
  id: string;
  q: Quaternion;
  offset: Vector3;
  depth: number;
  anchors: KerfPinAnchor3D[];
}

function worldCuts(segments: KerfCutSegment3D[], matrix: Matrix4): KerfCutSegment3D[] {
  const v = new Vector3(), rotation = new Matrix4().extractRotation(matrix);
  const transform = (p: number[], m = matrix) => v.fromArray(p).applyMatrix4(m).toArray();
  return segments.map(s => ({
    p1:transform(s.p1), p2:transform(s.p2), offsets:[transform(s.offsets[0],rotation),transform(s.offsets[1],rotation)],
  }));
}

export function assembleKerf(cfg: KerfBendConfig, base: Base) {
  const {sites,thickness} = base;
  const mode = cfg.assemblyMode ?? 'single', layout = cfg.hingeLayout ?? 'staggeredGrid';
  const diameter = holeDiameter(cfg);
  const motion = bounded(cfg.pivotMotionDeg ?? 24,-65,65,24);
  const poses: Pose[] = [], pins: KerfPivotPin3D[] = [];
  const lap = thickness + .2;
  let warning = '';
  function place(q: Quaternion, offset: Vector3, depth = 0, id = 'KB'+(poses.length+1)) {
    const anchors = sites.map(s => ({
      unitId:id, pointId:s.id, label:s.label, occupied:false,
      position:s.pos.clone().applyQuaternion(q).add(offset).toArray(),
      normal:s.normal.clone().applyQuaternion(q).toArray(),
    }));
    const pose = {id,q,offset,depth,anchors};
    poses.push(pose);
    return pose;
  }
  const lengths: number[] = [];
  function joint(a: Pose, i: number, b: Pose, j: number, angleDeg: number, axis = up, expectedLap = lap) {
    const from = a.anchors[i], to = b.anchors[j];
    const p = new Vector3(...from.position), delta = new Vector3(...to.position).sub(p);
    const gapMm = delta.clone().projectOnPlane(axis).length();
    const axial = Math.abs(delta.dot(axis));
    if (gapMm > .05 || Math.abs(axial-expectedLap) > .05) {
      warning = '弯后孔位无法闭合，已保留对齐的铰点。请使用四角对称布孔和居中弯折。';
      return;
    }
    from.occupied = to.occupied = true;
    lengths.push(axial + thickness);
    pins.push({id:'P'+(pins.length+1),unitA:a.id,pointA:from.pointId,unitB:b.id,pointB:to.pointId,
      position:p.addScaledVector(delta,.5).toArray(),axis:axis.toArray(),angleDeg,gapMm,
      ...(layout === 'customSnap' && {childUnitId:b.id})});
  }
  function mate(parent: Pose, i: number, j: number, angle: number, id: string, flip = false) {
    const a = parent.anchors[i], axis = new Vector3(...a.normal);
    const q = new Quaternion().setFromUnitVectors(sites[j].normal,axis.clone().multiplyScalar(flip ? -1 : 1));
    q.premultiply(new Quaternion().setFromAxisAngle(axis,angle*rad));
    const target = new Vector3(...a.position).addScaledVector(axis,parent.depth%2 ? -lap : lap);
    const child = place(q,target.sub(sites[j].pos.clone().applyQuaternion(q)),parent.depth+1,id);
    joint(parent,i,child,j,angle,axis);
  }
  const count = Math.round(bounded(cfg.chainCount ?? 5,layout === 'ring' ? 3 : 2,10,5));
  if (sites.length < Math.max(cfg.connectionPoints?.length ?? 0,mode === 'hinge' ? (layout === 'staggeredGrid' ? 4 : 2) : 0)) warning = '板形或孔距不足，部分连接点无法安全开孔。';
  if (mode === 'single' || sites.length < (layout === 'staggeredGrid' ? 4 : 2)) {
    place(new Quaternion(),new Vector3());
  } else if (layout === 'staggeredGrid') {
    const rows = Math.round(bounded(cfg.gridRows ?? 2,2,4,2)), cols = Math.round(bounded(cfg.gridCols ?? 3,2,4,3));
    const order = [0,1,2,3].sort((i,j)=>sites[i].pos.z-sites[j].pos.z);
    const byX = (i:number,j:number) => sites[i].pos.x-sites[j].pos.x;
    const [bl,br] = order.slice(0,2).sort(byX), [tl,tr] = order.slice(2).sort(byX);
    const w = sites[br].pos.x-sites[bl].pos.x, d = sites[tl].pos.z-sites[bl].pos.z;
    // With positive XZ rotation the + cells join BR→BL and TR→BR.
    // For a rectangle both steps have a PLUS: W cos + D sin, D cos + W sin.
    // Solve cos(t) + ratio*sin(t) >= .25 for the negative travel limit.
    const ratio = Math.max(w,d)/Math.max(.001,Math.min(w,d));
    const minAngle = Math.atan(ratio)-Math.acos(.25/Math.hypot(1,ratio));
    const angle = Math.max(minAngle,Math.min(55*rad,motion*rad));
    if (Math.abs(angle/rad-motion) > .01) warning = '为防止网格翻转，单片实际转角限制为 '+(angle/rad).toFixed(1)+'°。';
    const position = (q:Quaternion,i:number) => sites[i].pos.clone().applyQuaternion(q);
    for (let r=0;r<rows;r++) for (let c=0;c<cols;c++) {
      const sign = (r+c)%2 ? -1 : 1, q = yaw(sign*angle);
      const left = c ? poses[poses.length-1] : undefined;
      const below = r ? poses[poses.length-cols] : undefined;
      const [li,lj] = sign < 0 ? [br,bl] : [tr,tl];
      const [bi,bj] = sign < 0 ? [tr,br] : [tl,bl];
      const prev = left ?? below;
      const offset = prev
        ? new Vector3(...prev.anchors[left ? li : bi].position).sub(position(q,left ? lj : bj)).addScaledVector(up,sign*lap)
        : new Vector3(0,lap/2,0);
      const unit = place(q,offset);
      if (left) joint(left,li,unit,lj,2*angle/rad);
      if (below) joint(below,bi,unit,bj,2*angle/rad);
    }
  } else if (layout === 'ring') {
    // Equal-length links. Each parity of an even polygon is a closed sum of
    // roots of unity, so alternating yaw changes its aperture without stretching.
    // Odd rings (including rigid triangles) open by rolling about each chord.
    const chord = sites[1].pos.clone().sub(sites[0].pos);
    const level = new Quaternion().setFromUnitVectors(chord.clone().normalize(),new Vector3(1,0,0));
    const cursor = new Vector3();
    const headings: number[] = [];
    for (let i=0;i<count;i++) {
      const angle = i*2*Math.PI/count + (count%2 ? 0 : (i%2 ? -1 : 1)*motion*rad*.5);
      headings.push(angle);
      const roll = new Quaternion().setFromAxisAngle(new Vector3(1,0,0),motion*rad*(count%2 ? 1 : .3));
      const q = yaw(angle).multiply(roll).multiply(level);
      const layer = count%2 && i===count-1 ? 2*lap : i%2 ? lap : 0;
      place(q,cursor.clone().addScaledVector(up,layer).sub(sites[0].pos.clone().applyQuaternion(q)));
      cursor.add(chord.clone().applyQuaternion(q));
    }
    for (let i=0;i<count;i++) {
      const j = (i+1)%count;
      joint(poses[i],1,poses[j],0,(headings[j]-headings[i]+(j ? 0 : 2*Math.PI))/rad,up,!j && count%2 ? 2*lap : lap);
    }
  } else {
    place(new Quaternion(),new Vector3());
    if (layout === 'chain') {
      for (let k=1;k<count;k++) mate(poses[k-1],1,0,k%2 ? -motion : motion,'KB'+(k+1));
    } else {
      for (const u of validKerfTree(cfg.hingedUnits ?? [],sites)) {
        const parent = poses.find(p=>p.id===u.parentId)!;
        const angle = bounded(u.pivotAngleDeg,-180,180,0)+(parent.depth%2 ? -motion : motion);
        mate(parent,sites.findIndex(s=>s.id===u.parentPointId),sites.findIndex(s=>s.id===u.childPointId),angle,u.id,u.flip);
      }
    }
  }

  const center = new Vector3();
  for (const pose of poses) center.add(pose.offset);
  center.multiplyScalar(1/poses.length);
  center.y = 0;
  for (const p of [...poses.flatMap(p=>p.anchors),...pins]) {
    p.position[0] -= center.x;
    p.position[2] -= center.z;
  }

  const parts3D: Part3DMeshData[] = [], parts2D: LaserPart2D[] = [];
  const kerfCuts3D: Record<string,KerfCutSegment3D[]> = {};
  for (const {id,q,offset} of poses) {
    const stepIndex = parts3D.length+1;
    const matrix = new Matrix4().makeRotationFromQuaternion(q).setPosition(offset.sub(center));
    const centroid = new Vector3(...base.mesh.centroid).applyMatrix4(matrix);
    const geometry = base.mesh.geometry.clone().applyMatrix4(matrix);
    parts3D.push({...base.mesh,id,label:id,stepIndex,geometry,centroid:centroid.toArray(),
      explodeDir:new Vector3(centroid.x,Math.max(10,centroid.y*.3),centroid.z).normalize().toArray(),
      kerfPose:{matrix,segments:base.cuts}});
    // The viewport uses the local lines under the rigid pose. Materialize world
    // segments only for consumers of the public cuts API, after grounding.
    let world: KerfCutSegment3D[] | undefined;
    Object.defineProperty(kerfCuts3D,id,{enumerable:true,get:()=>world ??= worldCuts(base.cuts,matrix)});
    parts2D.push({...base.part,id,label:id,stepIndex,cutCircles:base.part.cutCircles.map(c=>({...c})),
      engraveTexts:base.part.engraveTexts.map(t=>({...t,text:t.text.replace(/^KB1 /,id+' ')}))});
  }
  if (pins.length) parts3D.push(pivotHardware(pins,lengths,diameter,poses.length));
  const kerfAssembly: KerfHingeAssemblyInfo = {mode,layout,unitCount:poses.length,pinCount:pins.length,
    rivetHoleMm:diameter,pivotMotionDeg:motion,anchors:poses.flatMap(p=>p.anchors),pins,
    maxGapMm:Math.max(0,...pins.map(p=>p.gapMm)),warning};
  return {parts2D,parts3D,kerfCuts3D,kerfAssembly};
}
