import type { ControlHandle3D, PullCutControlPoint as Pin } from '../types/design';
import type { SheetMesh } from './pullCutMesh';
import { locateSheetPoint, sheetFaceAtHit, type SheetHit } from './pullCutPorts';

type Sheet = SheetMesh & {rim: number[]; fixedRim?: number[]; walls: number[]};
type XYZ = Pin['offset'];
type Graph = {to: number; length: number}[][];
type Field = {
  pin: number;
  hit: SheetHit;
  vertices: number[];
  weights: number[];
  atPins: number[];
};
type Plan = {key: string; fields: Field[]; warnings: string[]};

// Cache one placement per side. Dragging, twisting and changing the global
// pull only change the right-hand side, never the flat material distances.
const cache = new WeakMap<Sheet, {graph: Graph; PC1?: Plan; PC2?: Plan}>();

function graphFor({points,faces}: Sheet): Graph {
  // Vertex identities, not coordinates. Opposite slit lips are connected
  // only by walking around a cut tip or across a real bridge.
  const neighbors=points.map(() => new Set<number>());
  faces.forEach((a,k) => {
    const b=faces[k%3===2 ? k-2 : k+1];
    neighbors[a].add(b);
    neighbors[b].add(a);
  });
  return neighbors.map((row,i) => Array.from(row,to => ({
    to, length:Math.hypot(points[i].x-points[to].x,points[i].y-points[to].y),
  })));
}

// Queue-based shortest paths on the sheet, truncated at the brush radius.
// Start inside the picked triangle rather than snapping to its nearest corner.
function distances(graph: Graph, seeds: number[], initial: (i:number)=>number, radius: number) {
  const d=new Float64Array(graph.length).fill(radius);
  const pending=new Uint8Array(graph.length), queue:number[]=[];
  function relax(i:number, value:number) {
    if (!(value<d[i])) return;
    d[i]=value;
    if (!pending[i]) { queue.push(i); pending[i]=1; }
  }
  for (const i of seeds) relax(i,initial(i));
  for (let j=0;j<queue.length;j++) {
    const i=queue[j];
    pending[i]=0;
    for (const {to,length} of graph[i]) relax(to,d[i]+length);
  }
  return d;
}

function sample(hit: SheetHit, value: (i:number)=>number) {
  return hit.vertices.reduce((sum,i,k) => sum+value(i)*hit.weights[k],0);
}

function prepare(sheet: Sheet, diameter: number, pins: Pin[], lockRim: boolean) {
  const side=pins[0].unitId;
  const valid=pins.map(p=>p.radius>0 && Number.isFinite(p.radius) &&
    p.sheetPoint.every(Number.isFinite) && p.offset.every(Number.isFinite));
  const key=JSON.stringify([diameter,lockRim,...pins.map((p,i) => [p.id,p.sheetPoint,p.faceHint,p.radius,valid[i]])]);
  let entry=cache.get(sheet);
  if (!entry) {
    entry={graph:graphFor(sheet)};
    cache.set(sheet,entry);
  }
  const previous=entry[side];
  if (previous?.key===key) return previous;
  const {graph}=entry, {points}=sheet;
  const warnings:string[]=[], fields:Field[]=[];
  const width=.02*diameter;
  const rim=lockRim ? distances(graph,sheet.fixedRim ?? sheet.rim,()=>0,width) : undefined;
  const total=new Float64Array(points.length).fill(1);
  const profiles:Float64Array[]=[];
  pins.forEach(({id,sheetPoint,faceHint,radius},pin) => {
    if (!valid[pin]) {
      warnings.push(id+' 的拉点参数无效，请重新选取。');
      return;
    }
    const hit=locateSheetPoint(sheet,diameter,sheetPoint,faceHint);
    if (!hit) {
      warnings.push(id+' 已落在片材之外，请重新选取拉点。');
      return;
    }
    if (rim && sample(hit,i=>rim[i])<1e-6) {
      warnings.push(id+' 位于固定外缘，请在纸带内侧选取拉点。');
      return;
    }
    const x=sheetPoint[0]*diameter, y=sheetPoint[1]*diameter;
    const range=radius*diameter;
    const smooth=(t:number) => t*t*(3-2*t);
    // A coarse triangle can span the smallest brush. Give the actual grip
    // a small flat contact patch rather than pulling a single corner into
    // a spike. A corner fades out as the grip approaches its opposite edge.
    const start=(i:number) => {
      const r=Math.hypot(points[i].x-x,points[i].y-y);
      const w=hit.weights[hit.vertices.indexOf(i)];
      return r-Math.max(0,r-.1*range)*smooth(Math.min(1,Math.max(0,w)/.15));
    };
    const d=distances(graph,hit.vertices,start,range);
    const kernel=d.map(v=>smooth(1-v/range));
    const profile=new Float64Array(points.length);
    const vertices:number[]=[];
    for (let i=0;i<d.length;i++) if (d[i]<range && rim?.[i]!==0) {
      // Smooth the graph metric's angular ridges without diffusing across
      // the support boundary. Weight short edges more on irregular imports.
      let sum=0, norm=0;
      for (const {to,length} of graph[i]) {
        const w=1/Math.max(length,1e-6);
        sum+=kernel[to]*w;
        norm+=w;
      }
      const t=kernel[i], w=t+.35*4*t*(1-t)*(sum/norm-t);
      // Shepard blending with a stationary background of weight one.
      // For a single pin this reduces to the original compact kernel.
      profile[i]=w/Math.max(1e-6,1-w);
      total[i]+=profile[i];
      vertices.push(i);
    }
    profiles.push(profile);
    fields.push({pin,hit,vertices,weights:[],atPins:[]});
  });
  fields.forEach(({vertices,weights,atPins},j) => {
    const weight=(i:number) => profiles[j][i]/total[i]*(rim ? rim[i]/width : 1);
    for (const i of vertices) weights.push(weight(i));
    for (const {hit} of fields) atPins.push(sample(hit,weight));
  });
  return entry[side]={key,fields,warnings};
}

// Correct interpolation error at the actual barycentric picks. Bound each
// iteration so close or coincident, contradictory pins blend instead of
// producing arbitrarily large cancelling displacements on the paper.
function coefficients(fields: Field[], pins: Pin[], axis: number) {
  const target=fields.map(({pin})=>pins[pin].offset[axis]);
  const limit=1.15*Math.max(...target.map(Math.abs));
  let values=target;
  for (let pass=0;pass<5;pass++) {
    values=target.map((v,i)=>{
      const actual=fields.reduce((sum,f,j)=>sum+f.atPins[i]*values[j],0);
      return Math.max(-limit,Math.min(limit,values[i]+v-actual));
    });
  }
  return values;
}

// A new pin on an already lifted strip should start at the current height.
// Sample the same neutral displacement on either skin, including wall hits.
export function samplePullCutOffset(sheet: Sheet, diameter: number, points: Pin[], lockRim: boolean, hit: SheetHit): XYZ {
  const offset:XYZ=[0,0,0];
  if (!points.length) return offset;
  const {fields}=prepare(sheet,diameter,points,lockRim);
  if (!fields.length) return offset;
  const neutral={vertices:sheetFaceAtHit(sheet,hit),weights:hit.weights};
  const influence=fields.map(({vertices,weights})=>sample(neutral,i=>weights[vertices.indexOf(i)] ?? 0));
  for (let axis=0;axis<3;axis++) {
    const values=coefficients(fields,points,axis);
    offset[axis]=values.reduce((sum,v,j)=>sum+v*influence[j],0);
  }
  return offset;
}

export function sculptPullCut(sheet: Sheet, diameter: number, positions: Float32Array, points: Pin[], lockRim: boolean):
    {handles: ControlHandle3D[]; warnings: string[]} {
  if (!points.length) return {handles:[],warnings:[]};
  const {fields,warnings}=prepare(sheet,diameter,points,lockRim);
  const position=(hit: SheetHit):XYZ => [
    sample(hit,i=>positions[3*i]),sample(hit,i=>positions[3*i+1]),sample(hit,i=>positions[3*i+2]),
  ];
  const handles=fields.map(({pin,hit}) => {
    const {id,offset}=points[pin], basePosition=position(hit);
    return {id,label:'拉点 '+(pin+1),offset,basePosition,position:basePosition};
  });
  for (let axis=0;axis<3;axis++) {
    if (!handles.some(h=>h.offset[axis]!==0)) continue;
    const values=coefficients(fields,points,axis);
    fields.forEach(({vertices,weights},j)=>{
      const delta=diameter*values[j];
      for (let k=0;k<vertices.length;k++) positions[3*vertices[k]+axis]+=weights[k]*delta;
    });
  }
  fields.forEach(({hit},j)=>handles[j].position=position(hit));
  return {handles,warnings:[...warnings]};
}
