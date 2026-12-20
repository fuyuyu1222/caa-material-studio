import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import type { DesignState, ImportedPullCut2D, Point2D as P, PullCutConfig as Config } from '../types/design';
import { pullCutName } from '../data/presets';
import { assembleUnits } from './unitModel';
import { pullCutPorts, sheetFaceAtHit, sheetPointAtHit, type SheetHit } from './pullCutPorts';
import { samplePullCutOffset, sculptPullCut } from './pullCutSculpt';
import { assemblePullCutRim } from './pullCutRim';
import { planRimHoles } from './pullCutLace';
import { punchRimHoles } from './pullCutPunch';
import { buildRimThread } from './pullCutThread';
import { meshPart, newLaserPart, normalizePart, signedArea } from './geometry';
import { harmonic, triangulateDrawing, type Drawing, type SheetMesh } from './pullCutMesh';

const tau = 2*Math.PI;
const clamp = (v:number) => Math.max(0,Math.min(1,v));
const polar = (r:number,t:number) => ({x:r*Math.cos(t*tau),y:r*Math.sin(t*tau)});
function profile(t:number, shape:Config['profileShape']) {
  switch (shape) {
    case 'dome': return Math.sin(t*Math.PI/2)**.85;
    case 'lantern': return .5-.5*Math.cos(t*Math.PI);
    case 'funnel': return t**1.8;
    case 'wave': return t+.14*Math.sin(t*3*Math.PI);
    case 'cone': return t;
  }
}

function ribbons(c:Config) {
  const grid = c.pattern==='linearGrid', m=c.bridgesPerRing, n=c.ringCount+(grid?1:0);
  const r=c.sheetDiameter/2, hole=!grid && c.innerHoleRatio>=.03 ? c.innerHoleRatio : 0;
  const period = 1/(grid ? m+.5 : m), gap = c.bridgeRatio/2;
  const samples = new Set<number>();
  const steps = Math.max(144,m*24);
  for (let i=0;i<=steps;i++) samples.add(i/steps);
  if (c.pattern==='polygonRing') for (let i=0;i<c.polygonSides;i++) samples.add(i/c.polygonSides);
  const phase = (k:number) => (k%2)*.5;
  for (let j=0;j<=2*m+1;j++) for (const sign of [-1,1]) {
    const t = (j*.5+sign*gap)*period;
    samples.add(grid ? clamp(t) : t-Math.floor(t));
  }
  const ts = [...samples].sort((a,b) => a-b).filter((v,i,a) => (!i || v-a[i-1]>1e-8) && (grid || v<1-1e-8));
  function point(k:number,t:number) {
    if (grid) return {x:r*(2*t-1), y:.72*r*(2*k/n-1)};
    let radius = r*(hole+(1-hole)*k/n);
    if (c.pattern==='polygonRing') {
      const a=t*c.polygonSides;
      radius*=Math.cos(Math.PI/c.polygonSides)/Math.cos((a-Math.floor(a)-.5)*tau/c.polygonSides);
    } else if (c.pattern==='petalWave') radius*=.91+.09*Math.cos(tau*m*t);
    return polar(radius,t);
  }
  const ring = (k:number) => ts.map(t => point(k,t));
  const outer = grid ? [point(0,0),point(0,1),point(n,1),point(n,0)] : ring(n);
  const drawing: Drawing = {outer,holes:hole?[ring(0)]:[],slits:[]};
  const cuts: boolean[][] = [];
  for (let k=0;k<=n;k++) {
    cuts.push(ts.map(() => false));
    if (k===0 || k===n) continue;
    for (let j=0;j<m;j++) {
      const start=(j+phase(k)+gap)*period, end=start+period*(1-2*gap);
      const path: P[] = [];
      for (let pass=0;pass<=(end>1?1:0);pass++) ts.forEach((t,i) => {
        const a=t+pass;
        if (a>=start-1e-8 && a<=end+1e-8) path.push(point(k,t));
        if (a>start+1e-8 && a<end-1e-8) cuts[k][i]=true;
      });
      drawing.slits.push(path);
    }
  }
  const points:P[] = [], faces:number[] = [], values:number[] = [], rim:number[] = [];
  // The exact two ends of each bridge are shared. The two radial strips
  // meeting there supply the connector quads without coincident inner walls.
  const pin = (k:number) => grid ? Math.min(k,n-k)/Math.floor(n/2) : clamp((n-1-k)/(n-2));
  const add = (p:P,u:number) => { values.push(clamp(u)); return points.push(p)-1; };
  const hub = !grid && !hole ? add({x:0,y:0},1) : -1;
  let previous:number[] = [];
  for (let k=0;k<n;k++) {
    const row=ts.map((t,i) => {
      const d = t/period-phase(k);
      const f = clamp((Math.abs(d-Math.round(d))-gap)/(.5-2*gap));
      const blend = f*f*(3-2*f);
      const a=pin(k), b=pin(k+1);
      const mid = a+(b-a)*blend;
      const sharedIn = !cuts[k][i], sharedOut = !cuts[k+1][i];
      const inner = sharedIn ? a : mid, outer = sharedOut ? b : mid;
      return [
        k && sharedIn ? previous[i] : !k && hub>=0 ? hub : add(point(k,t),inner),
        add(point(k+.5,t),.25*(inner+outer)+.5*mid),
        add(point(k+1,t),outer),
      ];
    });
    previous=row.map(ids => ids[2]);
    if (k === n-1) rim.push(...previous);
    if (grid) {
      if (!k) rim.push(...row.map(ids => ids[0]));
      rim.push(...row[0], ...row[row.length-1]);
    }
    for (let i=0;i<row.length-(grid?1:0);i++) for (let s=0;s<2;s++) {
      const a=row[i], b=row[(i+1)%row.length];
      if (grid) faces.push(a[s],b[s],b[s+1],a[s],b[s+1],a[s+1]);
      else {
        faces.push(a[s],a[s+1],b[s+1]);
        if (a[s]!==b[s]) faces.push(a[s],b[s+1],b[s]);
      }
    }
  }
  return {drawing,points,faces,rim,u:Float64Array.from(values)};
}

// One continuous strip between consecutive turns. At the angular seam the
// outgoing cross-section is the next turn's incoming cross-section.
function spiral(c:Config) {
  const n=c.ringCount, steps=160, radius=c.sheetDiameter/2, pitch=radius/(n+2);
  const slit=Array.from({length:n*steps+1},(_,j) => polar((1+j/steps)*pitch,j/steps));
  const outer=Array.from({length:steps},(_,j) => polar(radius,j/steps));
  const points:P[]=[], faces:number[]=[], values:number[]=[];
  const add=(p:P,u:number) => { values.push(u); return points.push(p)-1; };
  const center=add({x:0,y:0},1);
  const start=add(slit[0],1), finish=add(slit[n*steps],0);
  const rim=outer.map(p => add(p,0));
  const inner:number[] = [], edge:number[] = [];
  for (let i=0;i<=(n-1)*steps;i++) {
    const u=1-i/((n-1)*steps);
    inner.push(i===0 ? start : add(slit[i],u));
    edge.push(i===(n-1)*steps ? finish : add(slit[i+steps],u));
    if (i) faces.push(inner[i-1],edge[i-1],edge[i],inner[i-1],edge[i],inner[i]);
  }
  // The hub and outer annulus each meet a full strip width at one tip.
  let a=start, b=inner[inner.length-1];
  for (let j=1;j<=steps;j++) {
    const x=j===steps ? edge[0] : add(slit[j],1);
    const y=j===steps ? finish : add(slit[(n-1)*steps+j],0);
    if (j===steps) faces.push(center,a,start,start,a,x);
    else faces.push(center,a,x);
    const l=rim[j-1], h=rim[j%steps];
    if (j===1) faces.push(b,finish,y,finish,l,y,l,h,y);
    else faces.push(b,l,h,b,h,y);
    a=x; b=y;
  }
  return {drawing:{outer,holes:[],slits:[slit]},points,faces,rim,u:Float64Array.from(values)};
}

// The shortest distance between tips of distinct cuts estimates the narrowest bridge.
function tipSpacing(lines:P[][]) {
  const tips=lines.flatMap((path,i) => [path[0],path[path.length-1]].map(p => ({...p,i}))).sort((a,b) => a.x-b.x);
  let best=Infinity;
  for (let i=0;i<tips.length;i++) {
    const a=tips[i];
    for (let j=i+1;j<tips.length && tips[j].x-a.x<best;j++) {
      const b=tips[j];
      if (a.i!==b.i) best=Math.min(best,Math.hypot(a.x-b.x,a.y-b.y));
    }
  }
  return Number.isFinite(best) ? best : undefined;
}

// Pair the holes in material space before either panel is pulled, mirrored or nested.
// Only the flat pattern and lacing settings affect this mesh, never the current pose.
function laceKey(c:Config) {
  return c.assemblyMode==='connect' && c.connectLayout==='rimPair' && c.rimLacing
    ? [c.rimHoleMm,c.rimPitchMm,c.rimInsetMm].join('/') : '';
}

function prepare(drawing: Drawing, source: SheetMesh & {rim:number[]}, c:Config) {
  let mesh=source, fixedRim=source.rim;
  let lace:ReturnType<typeof planRimHoles> | undefined;
  if (laceKey(c)) {
    lace=planRimHoles(drawing,c.rimHoleMm,c.rimPitchMm,c.rimInsetMm);
    if (lace.circles.length) {
      try {
        const punched=punchRimHoles(source,lace.circles);
        mesh=punched;
        fixedRim=[...punched.rim,...punched.holeRim];
      } catch {
        // Never issue a cut pattern that disagrees with the visible joint.
        lace={...lace,circles:[],legs:[],skipped:lace.skipped+lace.circles.length,
          warning:'外圈孔位无法完整成形，预览和图纸均未开孔。请调整孔心边距或孔径。'};
      }
    }
  }
  const {points,faces} = mesh, n=points.length;
  const edges=new Map<number,[number,number]>();
  const indices=faces.slice();
  for (let i=0;i<faces.length;i+=3) {
    indices.push(faces[i]+n,faces[i+2]+n,faces[i+1]+n);
    for (let k=0;k<3;k++) {
      const a=faces[i+k],b=faces[i+(k+1)%3],id=Math.min(a,b)*n+Math.max(a,b);
      if (!edges.delete(id)) edges.set(id,[a,b]);
    }
  }
  // Separate wall normals give the laser-cut lips a sharp edge.
  const walls:number[]=[];
  for (const [a,b] of edges.values()) {
    const i=2*n+walls.length;
    walls.push(a,a+n,b+n,b);
    indices.push(i,i+1,i+2,i,i+2,i+3);
  }
  const part = newLaserPart('PC1','PANEL',1);
  part.cutPolygons=[drawing.outer]; part.cutHoles=drawing.holes; part.cutPaths=drawing.slits;
  part.cutCircles=lace?.circles ?? [];
  const flatArea=Math.abs(signedArea(drawing.outer))-drawing.holes.reduce((area,h) => area+Math.abs(signedArea(h)),0)
    -part.cutCircles.reduce((area,h) => area+Math.PI*h.r*h.r,0);
  return { ...mesh, fixedRim, lace, part:normalizePart(part), walls, flatArea, bridge:tipSpacing(drawing.slits),
    index:2*n+walls.length>65535 ? Uint32Array.from(indices) : Uint16Array.from(indices) };
}

type Prepared = ReturnType<typeof prepare>;
// The locked rim doesn't move while pulling or sculpting. Cache the ungrounded
// stitch, then give each scene its own geometry and centroid for grounding.
type LacePlan = NonNullable<Prepared['lace']>;
const threads = new WeakMap<LacePlan,{thickness:number; diameter:number; part:ReturnType<typeof meshPart>}>();
function threadPart(lace:LacePlan, thickness:number, {rimThreadMm:diameter,rimThreadColor}:Config) {
  let cached=threads.get(lace);
  if (!cached || cached.thickness!==thickness || cached.diameter!==diameter) {
    const part=meshPart('PC-THREAD','RIVET',2,buildRimThread(lace.legs,thickness,diameter));
    part.label='外圈穿线 · Ø'+diameter+' mm';
    part.hardwareKind='cord';
    part.explodeDir=[0,0,0];
    cached={thickness,diameter,part};
    threads.set(lace,cached);
  }
  const {part}=cached;
  return {...part,geometry:part.geometry.clone(),centroid:[...part.centroid] as typeof part.centroid,accentTint:rimThreadColor};
}

let presetCache: {key:string; sheet:Prepared} | undefined;
const imports = new WeakMap<ImportedPullCut2D,{
  diameter:number; drawing:Drawing; mesh:ReturnType<typeof triangulateDrawing>; anchor?:string; sheet?:Prepared;
}>();

function sheetFor(c:Config) {
  const {customPattern:source,sheetDiameter:d}=c;
  if (c.sourceMode==='custom' && source) {
    // Identity also distinguishes two revisions with the same filename and counts.
    let hit=imports.get(source);
    if (!hit || hit.diameter!==d) {
      const scale=d/Math.max(source.origWidth,source.origHeight);
      const path=(line:P[]) => line.map(p => ({x:(p.x-source.origWidth/2)*scale,y:(p.y-source.origHeight/2)*scale}));
      const drawing={outer:path(source.outerLoop),holes:source.holes.map(path),slits:source.slits.map(path)};
      hit={diameter:d,drawing,mesh:triangulateDrawing(drawing,d)};
      imports.set(source,hit);
    }
    const anchor=[source.name,source.slitCount,c.pullOffsetX,c.pullOffsetY,laceKey(c)].join(':');
    if (!hit.sheet || hit.anchor!==anchor) {
      const u=harmonic(hit.mesh,hit.drawing,{x:c.pullOffsetX*d/2,y:c.pullOffsetY*d/2},d);
      const rim = hit.mesh.boundary.flatMap((loop,i) => loop === 0 ? [i] : []);
      hit.sheet=prepare(hit.drawing,{...hit.mesh,u,rim},c); hit.anchor=anchor;
    }
    return hit.sheet;
  }
  const key=[d,c.pattern,c.polygonSides,c.ringCount,c.bridgesPerRing,c.bridgeRatio,c.innerHoleRatio,laceKey(c)].join(':');
  if (presetCache?.key===key) return presetCache.sheet;
  const mesh=c.pattern==='spiralCut' ? spiral(c) : ribbons(c);
  presetCache={key,sheet:prepare(mesh.drawing,mesh,c)};
  return presetCache.sheet;
}

export function preparePullCutImport(c:Config) { sheetFor(c); }

// Reflect the lower panel about the joint plane. Preserve vertex IDs for picking
// on both skins and the cut walls, but reverse every triangle's winding.
const reversed = new WeakMap<Prepared,Prepared['index']>();
function lowerIndex(sheet:Prepared) {
  let index=reversed.get(sheet);
  if (!index) {
    index=sheet.index.slice();
    for (let i=0;i<index.length;i+=3) {
      index[i+1]=sheet.index[i+2];
      index[i+2]=sheet.index[i+1];
    }
    reversed.set(sheet,index);
  }
  return index;
}

function deform(sheet:Prepared,c:Config,material:DesignState['material'],side:0|1|-1=0) {
  const {thickness}=material;
  const {points,u,faces,index,walls}=sheet, n=points.length;
  const positions=new Float32Array((2*n+walls.length)*3), normals=new Float32Array(positions.length);
  const H=c.pullHeight*c.pullProgress, R=c.sheetDiameter/2;
  const cx=c.pullOffsetX*R, cy=c.pullOffsetY*R;
  const custom=c.sourceMode==='custom' && c.customPattern;
  const coil=!custom && c.pattern==='spiralCut';
  const closedGrid=!!side && !custom && c.pattern==='linearGrid';
  const angle=c.twistDeg*tau/360*c.pullProgress;
  const double=!side && c.pullMode==='doublePull';
  for (let i=0;i<n;i++) {
    const p=points[i];
    // The grid normally rises across the entire middle row. Ease its lift
    // down near the short ends as well to keep all four edges in the seam.
    const end=closedGrid ? clamp((1-Math.abs(p.x/R))*2) : 1;
    const t=u[i]*end*end*(3-2*end), f=profile(t,c.profileShape);
    const x=p.x-(custom?cx:0), y=p.y-(custom?cy:0);
    const rot=angle*(double?t-.5:t), cs=Math.cos(rot), sn=Math.sin(rot);
    const slope=H/(R*(coil?2.2:1));
    const contraction=.32*(1-1/Math.sqrt(1+slope*slope))*t;
    const scale=1-contraction+(c.profileShape==='lantern'?.17*Math.sin(Math.PI*t)*c.pullProgress:0);
    const shift=custom ? 1 : t*c.pullProgress;
    positions[3*i]=(x*cs-y*sn)*scale+cx*shift;
    positions[3*i+1]=side ? side*(H*f+thickness/2) : H*(double?f-.5:f);
    positions[3*i+2]=-((x*sn+y*cs)*scale+cy*shift);
  }
  const controls=c.controlPoints?.filter(p=>p.unitId===(side===-1?'PC2':'PC1'));
  const {handles,warnings}=controls?.length
    ? sculptPullCut(sheet,c.sheetDiameter,positions,controls,!!side)
    : {handles:[],warnings:[]};
  // Area-weighted smooth neutral normals. Index order is CCW in the X,-Z plane.
  function normal(a:number,b:number,d:number,wall=false) {
    if (side===-1) [b,d]=[d,b];
    const x=positions[b]-positions[a],y=positions[b+1]-positions[a+1],z=positions[b+2]-positions[a+2];
    const X=positions[d]-positions[a],Y=positions[d+1]-positions[a+1],Z=positions[d+2]-positions[a+2];
    const nx=y*Z-z*Y,ny=z*X-x*Z,nz=x*Y-y*X;
    if (wall) {
      const len=Math.sqrt(nx*nx+ny*ny+nz*nz)||1;
      for (let k=a;k<a+12;k+=3) { normals[k]=nx/len; normals[k+1]=ny/len; normals[k+2]=nz/len; }
    } else {
      normals[a]+=nx; normals[a+1]+=ny; normals[a+2]+=nz;
      normals[b]+=nx; normals[b+1]+=ny; normals[b+2]+=nz;
      normals[d]+=nx; normals[d+1]+=ny; normals[d+2]+=nz;
    }
  }
  for (let i=0;i<faces.length;i+=3) normal(3*faces[i],3*faces[i+1],3*faces[i+2]);
  // At the bonded edge the two inside skins meet at y=0 even when a nearby
  // strip is lifted asymmetrically or the imported sheet slopes up immediately.
  if (side) for (const i of sheet.fixedRim) {
    normals[3*i]=normals[3*i+2]=0;
    normals[3*i+1]=side;
  }
  for (let i=0;i<3*n;i+=3) {
    const len=Math.sqrt(normals[i]**2+normals[i+1]**2+normals[i+2]**2)||1;
    for (let j=i;j<i+3;j++) {
      const v=normals[j]/=len;
      normals[j+3*n]=-v;
      positions[j+3*n]=positions[j]-v*thickness/2;
      positions[j]+=v*thickness/2;
    }
  }
  for (let i=0;i<walls.length;i++) {
    const src=walls[i]*3, dest=6*n+i*3;
    for (let k=0;k<3;k++) positions[dest+k]=positions[src+k];
    if (i%4===3) normal(dest-9,dest-6,dest-3,true);
  }
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new BufferAttribute(positions,3));
  geometry.setAttribute('normal',new BufferAttribute(normals,3));
  if (material.id==='cardboard') {
    // The two skins and cut walls have disjoint vertices. Darken the inside
    // and laser edges so overlapping narrow strips remain legible.
    const colors=new Uint8Array(positions.length);
    colors.fill(215,0,3*n).fill(side ? 90 : 160,3*n,6*n).fill(35,6*n);
    geometry.setAttribute('color',new BufferAttribute(colors,3,true));
  }
  geometry.setIndex(new BufferAttribute(side===-1 ? lowerIndex(sheet) : index,1));
  geometry.userData.flatAreaMm2=sheet.flatArea;
  geometry.userData.bridgeMm=sheet.bridge;
  geometry.userData.sheetTopology={skinVertices:n,faceIndices:faces.length};
  geometry.computeBoundingBox();
  return {geometry,handles,warnings};
}

export function pickPullCutPoint(c:Config, hit:SheetHit) {
  return sheetPointAtHit(sheetFor(c),c.sheetDiameter,hit);
}

export function pickPullCutFace(c:Config, hit:SheetHit) {
  return sheetFaceAtHit(sheetFor(c),hit);
}

export function pickPullCutOffset(c:Config, hit:SheetHit, unitId:'PC1'|'PC2') {
  const controls=c.controlPoints?.filter(p=>p.unitId===unitId) ?? [];
  return samplePullCutOffset(sheetFor(c),c.sheetDiameter,controls,
    c.assemblyMode==='connect' && c.connectLayout==='rimPair',hit);
}

export function isPullCutRimHit(c:Config, hit:SheetHit) {
  const sheet=sheetFor(c);
  return sheetFaceAtHit(sheet,hit).every((i,k)=>hit.weights[k]<1e-6 || sheet.fixedRim.includes(i));
}

export function generatePullCut(state:DesignState) {
  const c=state.pullCut, sheet=sheetFor(c);
  if (c.assemblyMode==='connect' && c.connectLayout==='rimPair') {
    const top=deform(sheet,c,state.material,1), bottom=deform(sheet,c,state.material,-1);
    const {assembly,...parts}=assemblePullCutRim(state,sheet,top.geometry,bottom.geometry);
    const {lace}=sheet;
    if (lace) {
      const frontHole=lace.legs.reduce<P|undefined>((best,{center:p})=>
        !best || p.y<best.y || (p.y===best.y && Math.abs(p.x)<Math.abs(best.x)) ? p : best,undefined);
      assembly.rimLace={count:lace.circles.length,pitchMm:lace.pitchMm,skipped:lace.skipped,warning:lace.warning,frontHole};
    }
    if (c.showRimThread && lace?.legs.length) {
      parts.parts3D.push(threadPart(lace,state.material.thickness,c));
    }
    const warnings=[lace?.warning,assembly.warning,...top.warnings,...bottom.warnings].filter(Boolean);
    if (warnings.length) assembly.warning=warnings.join(' ');
    return {...parts,pullCutAssembly:assembly,controlHandles:[...top.handles,...bottom.handles]};
  }
  const {geometry,handles,warnings}=deform(sheet,c,state.material);
  const part=meshPart(sheet.part.id,'PANEL',1,geometry);
  const {assembly,...parts}=assembleUnits(state,c,{
    part, target:c.sheetDiameter, size:geometry.boundingBox!.getSize(new Vector3()).toArray(),
    triangleCount:sheet.index.length/3, sourceLabel:pullCutName(c),
    ...pullCutPorts(sheet,geometry,c),
    laserPart:(id,stepIndex) => ({...sheet.part,id,label:id,stepIndex}),
  });
  geometry.dispose();
  if (warnings.length) assembly.warning=[assembly.warning,...warnings].filter(Boolean).join(' ');
  return {...parts,pullCutAssembly:assembly,controlHandles:c.assemblyMode==='single'?handles:[]};
}
