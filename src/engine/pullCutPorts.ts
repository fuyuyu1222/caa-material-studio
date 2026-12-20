import { Vector3, type BufferGeometry } from 'three';
import type { PullCutConfig, UnitModelConnectLayout, UnitModelPortAnchor3D as Anchor, UnitModelPortDef } from '../types/design';
import { portTangent } from './unitModelPorts';
import type { SheetMesh } from './pullCutMesh';

type XYZ = Anchor['position'];
export interface SheetHit { vertices: XYZ; weights: XYZ }

// A wall triangle projects to an edge (one repeated vertex). Preserve both
// endpoints so a hit next to a shared bridge tip still identifies its lip.
export function sheetFaceAtHit(sheet: SheetMesh & {walls: number[]}, hit: SheetHit): XYZ {
  const n=sheet.points.length;
  return hit.vertices.map(index => (index<2*n ? index : sheet.walls[index-2*n]) % n) as XYZ;
}

// The two skins and wall quads refer back to the same flat sheet. Persist the
// material point, not the world-space hit (which includes pull and floor shift).
export function sheetPointAtHit(sheet: SheetMesh & {walls: number[]}, diameter: number, hit: SheetHit): XYZ {
  const result: XYZ = [0,0,0];
  sheetFaceAtHit(sheet,hit).forEach((i,k) => {
    const weight = hit.weights[k];
    result[0] += weight*sheet.points[i].x/diameter;
    result[1] += weight*sheet.points[i].y/diameter;
    result[2] += weight*sheet.u[i];
  });
  return result;
}

// Two cut lips can coincide even in lift. Trust a face hint only when the
// material point still lies on that face, falling back to lift after remeshing.
export function locateSheetPoint(sheet: SheetMesh, diameter: number, [x,y,lift]: XYZ, faceHint?: XYZ) {
  const {points,faces,u} = sheet;
  x *= diameter;
  y *= diameter;
  let best: SheetHit | undefined, error = Infinity;
  for (let k=0;k<faces.length;k+=3) {
    const i=faces[k], j=faces[k+1], h=faces[k+2];
    const a=points[i], b=points[j], c=points[h];
    const bx=b.x-a.x, by=b.y-a.y, cx=c.x-a.x, cy=c.y-a.y;
    const det=bx*cy-by*cx;
    if (Math.abs(det)<1e-12) continue;
    const v=((x-a.x)*cy-(y-a.y)*cx)/det, w=(bx*(y-a.y)-by*(x-a.x))/det;
    if (Math.min(1-v-w,v,w)<-1e-6) continue;
    if (faceHint?.every(t => t===i || t===j || t===h)) {
      return {vertices:[i,j,h],weights:[1-v-w,v,w]} as SheetHit;
    }
    const diff=Math.abs((1-v-w)*u[i]+v*u[j]+w*u[h]-lift);
    if (diff<error) {
      best={vertices:[i,j,h],weights:[1-v-w,v,w]};
      error=diff;
      if (!faceHint && diff<1e-8) break;
    }
  }
  return best;
}

const directions = [
  [-1,0,'左缘'], [1,0,'右缘'], [0,1,'上缘'], [0,-1,'下缘'],
  [-1,1,'左上缘'], [1,1,'右上缘'], [-1,-1,'左下缘'], [1,-1,'右下缘'],
] as const;
const ringLabels = ['环左接点','环右接点'];

export function suggestPullCutPorts(c: PullCutConfig, layout: UnitModelConnectLayout): UnitModelPortDef[] {
  // The short ends of a linear sheet stay level while its middle row rises.
  const edges = c.sourceMode==='preset' && c.pattern==='linearGrid' ? [2,3,0,1] : [0,1,2,3];
  const indices = layout==='staggeredGrid' || layout==='hingeStrip' ? [4,5,6,7]
    : layout==='snap' ? edges : layout==='ring' ? [8,9] : edges.slice(0,2);
  return indices.map((targetIndex,i) => ({id:'P'+(i+1),kind:c.connectorKind,targetIndex,
    label:directions[targetIndex]?.[2] ?? ringLabels[targetIndex-8]}));
}

export function pullCutPorts(sheet: SheetMesh & {rim: number[]; walls: number[]}, geometry: BufferGeometry, c: PullCutConfig) {
  const diameter=c.sheetDiameter;
  const positions=geometry.getAttribute('position'), normals=geometry.getAttribute('normal');
  const n=sheet.points.length;
  function anchor(hit: SheetHit, kind: Anchor['kind'], targetIndex: number, label: string): Anchor {
    const pos=new Vector3(), normal=new Vector3(), temp=new Vector3();
    hit.vertices.forEach((i,k) => {
      const w=hit.weights[k];
      temp.fromBufferAttribute(positions,i);
      if (kind==='point') temp.lerp(new Vector3().fromBufferAttribute(positions,i+n),.5);
      pos.addScaledVector(temp,w);
      normal.addScaledVector(temp.fromBufferAttribute(normals,i),w);
    });
    // Point joints dock edge-to-edge, with matching up directions. Face
    // joints instead oppose the local surface normals of the pulled skins.
    if (kind==='point' && Math.hypot(pos.x,pos.z)>1e-6) normal.set(pos.x,0,pos.z);
    if (normal.lengthSq()<1e-12) normal.set(0,1,0);
    normal.normalize();
    return {unitId:'PC1',portId:kind+'-'+targetIndex,kind,targetIndex,label,
      position:pos.toArray(),normal:normal.toArray(),tangent:portTangent(normal).toArray()};
  }

  // Resolve the eight compass handles on real outer-edge vertices. Keep their
  // indices stable while lifting, twisting or switching to a different profile.
  const candidates: Anchor[] = [];
  const used = new Set<number>();
  directions.forEach(([dx,dy,label],targetIndex) => {
    let best=-1, distance=Infinity;
    for (const i of sheet.rim) {
      if (used.has(i)) continue;
      const p=sheet.points[i];
      const d=(p.x-dx*diameter/2)**2+(p.y-dy*diameter/2)**2;
      if (d<distance) { best=i; distance=d; }
    }
    if (best<0) return;
    used.add(best);
    const hit: SheetHit={vertices:[best,best,best],weights:[1,0,0]};
    candidates.push(anchor(hit,'point',targetIndex,label),anchor(hit,'face',targetIndex,label));
  });
  // Adjacent circular sheets touch at the midpoints between their centres.
  // For an N-gon the two contacts span π−2π/N, not a diameter. Interpolate
  // on real boundary edges, including those of an imported contour.
  if ((c.assemblyMode==='connect' && c.connectLayout==='ring') || c.connectionPorts.some(p => p.targetIndex>=8)) {
    const rim=new Set(sheet.rim), angle=Math.PI/Math.max(3,c.chainCount);
    for (const sign of [-1,1]) {
      const x=sign*Math.cos(angle)*diameter/2, y=-Math.sin(angle)*diameter/2;
      let hit: SheetHit | undefined, best=Infinity;
      for (let k=0;k<sheet.walls.length;k+=4) {
        const i=sheet.walls[k], j=sheet.walls[k+3];
        if (!rim.has(i) || !rim.has(j)) continue;
        const a=sheet.points[i], b=sheet.points[j], dx=b.x-a.x, dy=b.y-a.y;
        const t=Math.min(1,Math.max(0,((x-a.x)*dx+(y-a.y)*dy)/(dx*dx+dy*dy)));
        const distance=(a.x+t*dx-x)**2+(a.y+t*dy-y)**2;
        if (distance<best) {
          best=distance;
          hit={vertices:[i,j,j],weights:[1-t,t,0]};
        }
      }
      const index=sign<0 ? 8 : 9;
      if (hit) for (const kind of ['point','face'] as const) candidates.push(anchor(hit,kind,index,ringLabels[index-8]));
    }
  }
  const warnings: string[] = [];
  function pickedPort(def: UnitModelPortDef) {
    const hit=def.sheetPoint && locateSheetPoint(sheet,diameter,def.sheetPoint);
    if (hit) return {...anchor(hit,def.kind,-1,def.label ?? def.id),isCustom:true};
    warnings.push(def.id+' 已落在片材之外，请重新选取连接位。');
  }
  return {candidates,pickedPort,warnings};
}
