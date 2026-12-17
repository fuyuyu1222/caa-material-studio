import { Box3, ShapeUtils, Vector2, Vector3 } from 'three';
import { ORIGAMI_PATTERN_PRESETS } from '../data/presets';
import { resolveOrigamiHingeMode, type DesignState, type LaserPart2D, type OrigamiCrease3D, type Part3DMeshData } from '../types/design';
import { meshPart, newLaserPart, normalizePart, thickenSheet } from './geometry';
import { buildSnappedOrigami, buildSurfaceOrigami, extractOrigamiPortCandidates, resolveOrigamiPorts, surfaceGrid } from './origamiModular';
import type { SurfaceEvaluator } from './surfaces';
import type { OrigamiAssemblyInfo } from '../types/design';
import { buildCustomOrigamiFold } from './customOrigamiSolver';
import { lacePanels } from './origamiLacing';
import { perforateCreases } from './origamiPerforation';
import { netCutArea } from './nesting';
import { buildOrigamiFold, creaseEdges, type FoldMesh, type FoldEdge } from './origamiKinematics';

function inCircle(loop: Vector2[]) {
  // The largest disk in a convex polygon touches at least three supporting
  // lines (including the end of a possible interval of equally good centres).
  const sides=loop.map((a,i)=>{
    const e=loop[(i+1)%loop.length].clone().sub(a).normalize(), n=new Vector2(-e.y,e.x);
    return {n,k:n.dot(a)};
  });
  // Imported curves can have hundreds of sides. A concentric inscribed disk
  // is sufficient to bound teeth and place labels on these convex plates.
  if (loop.length > 8) {
    const center = loop.reduce((p,v) => p.add(v),new Vector2()).divideScalar(loop.length);
    return { center, radius:sides.reduce((r,s) => Math.min(r,s.n.dot(center)-s.k),Infinity) };
  }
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

function frame(mesh: FoldMesh, face: number[], imported: boolean) {
  const [a,b]=face, c=imported ? face.find(i => Math.abs(mesh.flat[b].clone().sub(mesh.flat[a]).cross(mesh.flat[i].clone().sub(mesh.flat[a]))) > 1e-9) ?? face[2] : face[2];
  const origin=mesh.folded[a], u=mesh.folded[b].clone().sub(origin).normalize();
  const normal=u.clone().cross(mesh.folded[c].clone().sub(origin)).normalize(), v=normal.clone().cross(u);
  const start=mesh.flat[a], axis=mesh.flat[b].clone().sub(start).normalize();
  return { normal, map(p:Vector2) {
    const d=p.clone().sub(start);
    return origin.clone().addScaledVector(u,axis.dot(d)).addScaledVector(v,axis.cross(d));
  }};
}

type PanelMark = Pick<FoldEdge, 'a' | 'b' | 'kind'> & { face: number; score?: boolean };

function panels(mesh: FoldMesh, edges: FoldEdge[], state: DesignState, marks: PanelMark[] = []) {
  const {thickness}=state.material, cfg=state.origami;
  const kerf=Math.max(-.2,Math.min(.5,cfg.kerfTolerance));
  const circles=mesh.facets.map(f=>inCircle(f.map(i=>mesh.flat[i])));
  const frames=mesh.facets.map(f=>frame(mesh,f,state.origami.sourceMode === 'custom' && !!cfg.customPattern));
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
  const creaseLines: OrigamiCrease3D[] = [];
  mesh.facets.forEach((face,i)=>{
    const contour=face.flatMap(a=>[mesh.flat[a],...(profiles[i].get(a)??[])]);
    const triangles=ShapeUtils.triangulateShape(contour,[]).flat();
    const id='F'+String(i+1).padStart(2,'0'), step=1+Math.floor(i*4/mesh.facets.length);
    const part=newLaserPart(id,'PANEL',step), {center,radius}=circles[i];
    const size=Math.min(3,radius/(id.length*.55+1));
    part.cutPolygons=[contour];
    part.engraveTexts=[{text:id,x:center.x-size*.3*id.length,y:center.y-size*.35,size}];
    part.foldAngleSummary=angles[i].map(a=>Math.round(a*180/Math.PI)+'°').join(' / ');
    for (const mark of marks.filter(m => m.face === i)) {
      const a = mesh.flat[mark.a], b = mesh.flat[mark.b], offset = frames[i].normal.clone().multiplyScalar(thickness/2);
      if (mark.score) part.scoreLines.push({ x1:a.x, y1:a.y, x2:b.x, y2:b.y });
      creaseLines.push({ partId:id, kind:mark.kind, p1:frames[i].map(a).toArray(), p2:frames[i].map(b).toArray(),
        offsets:[offset.toArray(),offset.toArray()] });
    }
    parts2D.push(normalizePart(part));
    parts3D.push(meshPart(id,'PANEL',step,thickenSheet(contour.map(frames[i].map),triangles,thickness,true)));
  });
  return {parts2D,parts3D,creaseLines};
}

export function buildOrigamiAssembly(state: DesignState, evaluator?: SurfaceEvaluator): {
  parts2D: LaserPart2D[]; parts3D: Part3DMeshData[]; origamiCreases3D: OrigamiCrease3D[];
  origamiAssembly: OrigamiAssemblyInfo; origamiSheetWidth?: number;
} {
  const cfg = state.origami, thickness = state.material.thickness;
  const pattern = cfg.sourceMode === 'custom' ? cfg.customPattern : undefined;
  const hinge = resolveOrigamiHingeMode(cfg.hingeMode,thickness);
  const finger = hinge === 'fingerJoint', lace = hinge === 'edgeLace', metal = hinge === 'metalFold';
  const { bedWidth, bedHeight } = state.material;
  // A single scored or perforated sheet must fit in one of the bed's two orientations.
  const aspect = pattern ? pattern.origHeight/pattern.origWidth : 1;
  const fitWidth = Math.max(Math.min(bedWidth,bedHeight/aspect), Math.min(bedHeight,bedWidth/aspect));
  const width = pattern && !finger && !lace && cfg.sheetWidth > fitWidth ? fitWidth*(1-1e-12) : cfg.sheetWidth;
  if (!pattern && !finger && !lace && cfg.assemblyMode === 'snap') {
    const ratio = Math.max(Math.min(bedWidth/cfg.sheetWidth,bedHeight/cfg.sheetHeight),
      Math.min(bedHeight/cfg.sheetWidth,bedWidth/cfg.sheetHeight));
    if (ratio < 1) {
      const fitted = ratio*(1-1e-12);
      return buildOrigamiAssembly({...state,origami:{...cfg,sheetWidth:cfg.sheetWidth*fitted,sheetHeight:cfg.sheetHeight*fitted}},evaluator);
    }
  }
  const custom = pattern ? buildCustomOrigamiFold({ ...cfg, sheetWidth:width }) : undefined;
  const mesh = custom?.mesh ?? buildOrigamiFold(cfg);
  if (finger && cfg.assemblyMode === 'surface' && evaluator) {
    const {cols,rows} = surfaceGrid(cfg);
    if ((custom?.plates ?? mesh.facets).length*cols*rows > 240)
      return buildOrigamiAssembly({...state,origami:{...cfg,hingeMode:'scoreCrease'}},evaluator);
  }
  const edges = custom?.edges ?? creaseEdges(mesh,cfg);
  const patternEdges = [...edges.filter(e => !e.auxiliary), ...(custom?.scoreOnly ?? [])];
  const skinOffsets: Vector3[] = [];
  let fabricationWarning: string | undefined;
  let perforations: ReturnType<typeof perforateCreases>['patterns'] | undefined;
  let panelLines: OrigamiCrease3D[] | undefined;
  let parts2D:LaserPart2D[], parts3D:Part3DMeshData[];
  if (lace) {
    ({parts2D,parts3D,creaseLines:panelLines,warning:fabricationWarning} = lacePanels(mesh,edges,custom?.scoreOnly ?? [],state));
  } else if (finger && custom) {
    // The solver's triangles wind clockwise. Fabrication plates wind counterclockwise.
    const joints = custom.edges.map(e => ({ ...e, a:e.b, b:e.a,
      left:custom.plateOfTriangle[e.left], right:custom.plateOfTriangle[e.right] })).filter(e => e.left !== e.right);
    const marks = [
      ...joints.filter(e => !e.auxiliary).map(e => ({ ...e, face:e.left })),
      ...custom.scoreOnly.map(e => ({ ...e, face:custom.plateOfTriangle[e.face], score:true })),
    ];
    ({ parts2D,parts3D,creaseLines:panelLines } = panels({ ...mesh,facets:custom.plates },joints,state,marks));
    if (parts2D.some(p => !(p.width <= bedWidth && p.height <= bedHeight || p.width <= bedHeight && p.height <= bedWidth))) {
      // Leave room for teeth on both sides, preserving material thickness and kerf.
      const w = bedWidth-2*thickness, h = bedHeight-2*thickness;
      const fitted = Math.max(Math.min(w,h/aspect),Math.min(h,w/aspect));
      if (fitted > 0 && fitted < width) {
        parts3D.forEach(p => p.geometry.dispose());
        return buildOrigamiAssembly({ ...state, origami:{ ...cfg, sheetWidth:fitted } },evaluator);
      }
    }
  } else if (finger) {
    ({parts2D,parts3D}=panels(mesh,edges,state));
  } else {
    const W=width,H=custom ? width*aspect : cfg.sheetHeight,part=newLaserPart('O-SHEET','PANEL',1);
    part.cutPolygons=[custom?.outerLoop ?? [{x:0,y:0},{x:W,y:0},{x:W,y:H},{x:0,y:H}]];
    if (metal) {
      ({ patterns:perforations, warning:fabricationWarning } = perforateCreases(part,patternEdges,mesh.flat,cfg));
    } else {
      part.scoreLines=patternEdges.map(({a,b})=>({x1:mesh.flat[a].x,y1:mesh.flat[a].y,x2:mesh.flat[b].x,y2:mesh.flat[b].y}));
    }
    if (metal || (custom && pattern)) {
      const label = pattern?.name ?? 'FOLD '+ORIGAMI_PATTERN_PRESETS.find(p=>p.id===cfg.pattern)!.code;
      const disk = mesh.facets.map(f => inCircle((custom ? [...f].reverse() : f).map(i => mesh.flat[i]))).reduce((a,b) => a.radius>b.radius?a:b);
      const size = Math.min(3,disk.radius/(label.length+1));
      part.label = label;
      part.engraveTexts = [{text:label,x:disk.center.x-size*label.length/2,y:disk.center.y,size}];
    } else {
      const code=ORIGAMI_PATTERN_PRESETS.find(p=>p.id===cfg.pattern)!.code;
      const label='ORIGAMI '+code+' - '+W+'x'+H+'mm - SCORE';
      const size=Math.min(3,H/12,W/(label.length*.8+4));
      part.engraveTexts=[{text:label,x:size,y:size,size}];
    }
    const tris=mesh.facets.flatMap(([a,b,c,d])=>d===undefined?[a,b,c]:[a,b,c,a,c,d]);
    parts2D=[normalizePart(part)];
    parts3D=[meshPart(part.id,'PANEL',1,thickenSheet(mesh.folded,
      mesh.closedSeam ? tris.map(i=>mesh.closedSeam!.get(i) ?? i) : tris,thickness,true,skinOffsets))];
    custom?.placeScoreVertices(skinOffsets);
    mesh.closedSeam?.forEach((first,last)=>{skinOffsets[last]=skinOffsets[first];});
  }
  if ((finger && cfg.assemblyMode === 'snap') || (lace && (custom || cfg.assemblyMode === 'snap'))) {
    const ratio = parts2D.reduce((scale,p) => Math.min(scale,Math.max(
      Math.min(bedWidth/p.width,bedHeight/p.height), Math.min(bedHeight/p.width,bedWidth/p.height))),1);
    if (ratio < 1) {
      parts3D.forEach(p => p.geometry.dispose());
      const fitted = ratio*.98;
      return buildOrigamiAssembly({...state,origami:{...cfg,sheetWidth:width*fitted,sheetHeight:cfg.sheetHeight*fitted}},evaluator);
    }
  }
  const bounds=new Box3();
  if (lace || metal) {
    // The drawing has exact circles even when the preview uses tessellated rims or point markers.
    parts2D.forEach((p,i) => { parts3D[i].geometry.userData.flatAreaMm2 = netCutArea(p); });
  }
  for(const p of parts3D) bounds.union(p.geometry.boundingBox!);
  const shift=bounds.getCenter(new Vector3()).negate(); shift.y=-bounds.min.y;
  for(const p of parts3D) {
    p.geometry.translate(shift.x,shift.y,shift.z);
    const center=new Vector3(...p.centroid).add(shift);
    p.centroid=center.toArray();
    p.explodeDir=center.setY(Math.max(10,center.y*.3)).normalize().toArray();
  }
  const origamiCreases3D:OrigamiCrease3D[]=panelLines?.map(line => ({ ...line,
    p1:new Vector3(...line.p1).add(shift).toArray(), p2:new Vector3(...line.p2).add(shift).toArray() })) ?? (skinOffsets.length ? patternEdges : edges).map((edge,i): OrigamiCrease3D => {
    const {a,b,kind} = edge;
    return {
      ...(finger && cfg.assemblyMode && cfg.assemblyMode !== 'single' && 'left' in edge && {partId:parts3D[edge.left].id}),
      ...(perforations && {perforation:perforations[i]}),
      ...(skinOffsets.length && { offsets: [skinOffsets[a].toArray(), skinOffsets[b].toArray()] }),
      p1:mesh.folded[a].clone().add(shift).toArray(), p2:mesh.folded[b].clone().add(shift).toArray(), kind,
    };
  });
  const candidates = extractOrigamiPortCandidates(mesh,custom?.plates,shift);
  const ports = resolveOrigamiPorts(cfg,candidates);
  const selected = new Map(ports.map(p => [p.kind+'-'+p.targetIndex,p]));
  for (const candidate of candidates) {
    const port = selected.get(candidate.portId);
    candidate.selected = !!port;
    if (port) { candidate.portId = port.portId; candidate.label = port.label; }
  }
  const origamiAssembly: OrigamiAssemblyInfo = {mode:'single',connectorKind:cfg.connectorKind ?? 'face',
    unitCount:1,candidates,ports,joints:[],meanGapMm:0,fabricationWarning};
  const unit = {parts2D,parts3D,origamiCreases3D,origamiAssembly,...(custom && {origamiSheetWidth:width})};
  if (cfg.assemblyMode === 'snap') return buildSnappedOrigami(state,unit);
  if (cfg.assemblyMode === 'surface' && evaluator) return buildSurfaceOrigami(state,evaluator,unit);
  return unit;
}

export { buildOrigamiAssembly as generateOrigami };
