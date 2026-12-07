import { Box3, ShapeUtils, Vector2, Vector3 } from 'three';
import { ORIGAMI_PATTERN_PRESETS } from '../data/presets';
import { resolveOrigamiHingeMode, type DesignState, type LaserPart2D, type OrigamiCrease3D, type Part3DMeshData } from '../types/design';
import { meshPart, newLaserPart, normalizePart, thickenSheet } from './geometry';
import { buildOrigamiFold, creaseEdges, type FoldMesh, type FoldEdge } from './origamiKinematics';

function inCircle(loop: Vector2[]) {
  // The largest disk in a convex polygon touches at least three supporting
  // lines (including the end of a possible interval of equally good centres).
  const sides=loop.map((a,i)=>{
    const e=loop[(i+1)%loop.length].clone().sub(a).normalize(), n=new Vector2(-e.y,e.x);
    return {n,k:n.dot(a)};
  });
  let center=new Vector2(), radius=0;
  for(let i=0;i<sides.length;i++) for(let j=i+1;j<sides.length;j++) for(let k=j+1;k<sides.length;k++) {
    const a=sides[i], b=sides[j], c=sides[k];
    const u=a.n.clone().sub(b.n), v=a.n.clone().sub(c.n), det=u.cross(v);
    if(Math.abs(det)<1e-12) continue;
    const d=a.k-b.k, e=a.k-c.k, p=new Vector2((d*v.y-u.y*e)/det,(u.x*e-d*v.x)/det);
    const r=Math.min(...sides.map(s=>s.n.dot(p)-s.k));
    if(r>radius) { center=p; radius=r; }
  }
  return {center,radius};
}

function frame(mesh: FoldMesh, face: number[]) {
  const [a,b,c]=face, origin=mesh.folded[a], u=mesh.folded[b].clone().sub(origin).normalize();
  const normal=u.clone().cross(mesh.folded[c].clone().sub(origin)).normalize(), v=normal.clone().cross(u);
  const start=mesh.flat[a], axis=mesh.flat[b].clone().sub(start).normalize();
  return { normal, map(p:Vector2) {
    const d=p.clone().sub(start);
    return origin.clone().addScaledVector(u,axis.dot(d)).addScaledVector(v,axis.cross(d));
  }};
}

function panels(mesh: FoldMesh, edges: FoldEdge[], state: DesignState) {
  const {thickness}=state.material, cfg=state.origami;
  const kerf=Math.max(-.2,Math.min(.5,cfg.kerfTolerance));
  const circles=mesh.facets.map(f=>inCircle(f.map(i=>mesh.flat[i])));
  const frames=mesh.facets.map(f=>frame(mesh,f));
  const profiles=mesh.facets.map(()=>new Map<number,Vector2[]>());
  const angles=mesh.facets.map(()=>[] as number[]);
  for(const {a,b,left,right} of edges) {
    const start=mesh.flat[a], dir=mesh.flat[b].clone().sub(start), L=dir.length();
    dir.divideScalar(L);
    const outward=new Vector2(dir.y,-dir.x);
    const dihedral=frames[left].normal.angleTo(frames[right].normal);
    const margin=Math.min(.28*L,Math.max(thickness*1.35,L*.14)), usable=L-2*margin;
    const inward=.35*Math.min(circles[left].radius,circles[right].radius);
    angles[left].push(dihedral); angles[right].push(dihedral);
    if(usable<2.4*thickness || inward<thickness*.35 || usable<.6) continue;
    let count=Math.min(7,Math.max(1,cfg.fingerTeeth|1),2*Math.floor(usable/(4*thickness))+1);
    while(count>1 && usable/count<.6) count-=2;
    const width=usable/count, fit=Math.max(-width+.6,Math.min(width-.6,kerf/2));
    // Bound the shared tooth depth by both edge fans, including at acute corners.
    const depth = Math.min(.95 * thickness, inward, ...[left, right].map(panel => {
      const delta = circles[panel].center.clone().sub(start);
      const cx = delta.dot(dir);
      return .98 * Math.abs(delta.dot(outward)) * (margin - Math.abs(fit)) / Math.max(cx, L - cx);
    }));
    for(const panel of [left,right]) {
      const side=panel===left ? 1 : -1;
      const point=(t:number,d:number)=>start.clone().addScaledVector(dir,t).addScaledVector(outward,side*d);
      const path:Vector2[]=[];
      let t=margin-side*fit/2;
      path.push(point(t,0));
      for(let k=0;k<count;k++) {
        const protrudes=(k%2===0)===(panel===left), d=protrudes?depth:-depth;
        path.push(point(t,d));
        t=margin+(k+1)*width+(protrudes?1:-1)*fit/2;
        path.push(point(t,d));
      }
      path.push(point(t,0));
      profiles[panel].set(panel===left?a:b,panel===left?path:path.reverse());
    }
  }
  const parts2D:LaserPart2D[]=[], parts3D:Part3DMeshData[]=[];
  mesh.facets.forEach((face,i)=>{
    const contour=face.flatMap(a=>[mesh.flat[a],...(profiles[i].get(a)??[])]);
    const triangles=ShapeUtils.triangulateShape(contour,[]).flat();
    const id='F'+String(i+1).padStart(2,'0'), step=1+Math.floor(i*4/mesh.facets.length);
    const part=newLaserPart(id,'PANEL',step), {center,radius}=circles[i];
    const size=Math.min(3,radius/(id.length*.55+1));
    part.cutPolygons=[contour];
    part.engraveTexts=[{text:id,x:center.x-size*.3*id.length,y:center.y-size*.35,size}];
    part.foldAngleSummary=angles[i].map(a=>Math.round(a*180/Math.PI)+'°').join(' / ');
    parts2D.push(normalizePart(part));
    parts3D.push(meshPart(id,'PANEL',step,thickenSheet(contour.map(frames[i].map),triangles,thickness,true)));
  });
  return {parts2D,parts3D};
}

export function generateOrigami(state: DesignState) {
  const cfg=state.origami, thickness=state.material.thickness, mesh=buildOrigamiFold(cfg);
  const edges=creaseEdges(mesh,cfg);
  const patternEdges=edges.filter(e=>!e.auxiliary);
  const skinOffsets: Vector3[] = [];
  let parts2D:LaserPart2D[], parts3D:Part3DMeshData[];
  if(resolveOrigamiHingeMode(cfg.hingeMode,thickness)==='fingerJoint') {
    ({parts2D,parts3D}=panels(mesh,edges,state));
  } else {
    const W=cfg.sheetWidth,H=cfg.sheetHeight,part=newLaserPart('O-SHEET','PANEL',1);
    part.cutPolygons=[[{x:0,y:0},{x:W,y:0},{x:W,y:H},{x:0,y:H}]];
    part.scoreLines=patternEdges.map(({a,b})=>({x1:mesh.flat[a].x,y1:mesh.flat[a].y,x2:mesh.flat[b].x,y2:mesh.flat[b].y}));
    const code=ORIGAMI_PATTERN_PRESETS.find(p=>p.id===cfg.pattern)!.code;
    const label='ORIGAMI '+code+' - '+W+'x'+H+'mm - SCORE';
    const size=Math.min(3,H/12,W/(label.length*.8+4));
    part.engraveTexts=[{text:label,x:size,y:size,size}];
    const tris=mesh.facets.flatMap(([a,b,c,d])=>d===undefined?[a,b,c]:[a,b,c,a,c,d]);
    parts2D=[normalizePart(part)];
    parts3D=[meshPart(part.id,'PANEL',1,thickenSheet(mesh.folded,
      mesh.closedSeam ? tris.map(i=>mesh.closedSeam!.get(i) ?? i) : tris,thickness,true,skinOffsets))];
    mesh.closedSeam?.forEach((first,last)=>{skinOffsets[last]=skinOffsets[first];});
  }
  const bounds=new Box3();
  for(const p of parts3D) bounds.union(p.geometry.boundingBox!);
  const shift=bounds.getCenter(new Vector3()).negate(); shift.y=-bounds.min.y;
  for(const p of parts3D) {
    p.geometry.translate(shift.x,shift.y,shift.z);
    const center=new Vector3(...p.centroid).add(shift);
    p.centroid=center.toArray();
    p.explodeDir=center.setY(Math.max(10,center.y*.3)).normalize().toArray();
  }
  const origamiCreases3D:OrigamiCrease3D[]=(skinOffsets.length ? patternEdges : edges).map(({a,b,kind}): OrigamiCrease3D => ({
    ...(skinOffsets.length && { offsets: [skinOffsets[a].toArray(), skinOffsets[b].toArray()] }),
    p1:mesh.folded[a].clone().add(shift).toArray(), p2:mesh.folded[b].clone().add(shift).toArray(), kind,
  }));
  return {parts2D,parts3D,origamiCreases3D};
}
