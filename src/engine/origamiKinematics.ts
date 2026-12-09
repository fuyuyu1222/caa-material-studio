import { Box3, Quaternion, Vector2, Vector3 } from 'three';
import { ConvexHull } from 'three/examples/jsm/math/ConvexHull.js';
import type { OrigamiConfig } from '../types/design';

const rad = Math.PI / 180;
const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));
type Kind = 'M' | 'V';
export interface FoldMesh {
  diagonals?: Set<number>;
  closedSeam?: Map<number,number>;
  flat: Vector2[];
  folded: Vector3[];
  facets: number[][];
}
export interface FoldEdge { a: number; b: number; left: number; right: number; kind: Kind; auxiliary?: boolean }

function sheet(): FoldMesh { return { flat: [], folded: [], facets: [] }; }
function vertex(m: FoldMesh, x: number, y: number, world: Vector3) {
  m.flat.push(new Vector2(x, y));
  return m.folded.push(world) - 1;
}

function grid(m: FoldMesh, cols: number, rows: number, point: (i: number, j: number) => void) {
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) point(i, j);
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const a = j * (cols + 1) + i;
    m.facets.push([a, a + 1, a + cols + 2, a + cols + 1]);
  }
}

// Piecewise orthonormal frames. At a zigzag, the two maps agree on the
// entire hinge when tan(turn/2) = sin(beta) / (dy/dx).
function vBands(c: OrigamiConfig, glide: boolean) {
  const m = sheet(), W = glide ? c.sheetHeight : c.sheetWidth, H = glide ? c.sheetWidth : c.sheetHeight;
  const cols = glide ? c.rows : c.cols, bends = glide ? c.cols - 1 : clamp(c.rows, 1, 3);
  const w = W / cols, h = H / (bends + 1);
  const slope = Math.min(Math.tan(clamp(c.pleatAngle, glide ? 45 : 55, glide ? 80 : 120) * rad / 2), .94 * h / w);
  const beta = (glide ? 42 + 20 * c.curvature : 62) * rad * c.foldProgress;
  const delta = 2 * Math.atan(Math.sin(beta) / slope);
  const dir = (t: number) => new Vector3(0, Math.cos(t), Math.sin(t));
  const ys = (i: number, j: number) => {
    if (j === 0 || j === bends + 1) return j * h;
    // For the glide repeat, translating the motif and flipping its face
    // reverses the turn, keeping successive zigzags in phase.
    return j * h + (i % 2 - .5) * (glide || j % 2 ? 1 : -1) * w * slope;
  };
  let turn = glide ? -delta / 2 : -bends * delta / 2;
  let origin = new Vector3();
  const rows: Vector3[][] = [];
  for (let j = 0; j <= bends; j++) {
    const along = dir(turn), normal = dir(turn + Math.PI / 2);
    const across = new Vector3(w * Math.cos(beta), 0, 0);
    const corrugation = normal.multiplyScalar(w * Math.sin(beta) * (j % 2 ? -1 : 1));
    const map = (i: number, y: number) => origin.clone().addScaledVector(across, i)
      .addScaledVector(corrugation, i % 2).addScaledVector(along, y);
    if (!j) rows.push(Array.from({ length: cols + 1 }, (_, i) => map(i, 0)));
    const line = Array.from({ length: cols + 1 }, (_, i) => map(i, ys(i, j + 1)));
    rows.push(line);
    turn += glide && j % 2 ? -delta : delta;
    origin = line[0].clone().addScaledVector(dir(turn), -ys(0, j + 1));
  }
  grid(m, cols, bends + 1, (i,j) => {
    const p = rows[j][i];
    if (glide) vertex(m, ys(i,j), W-i*w, new Vector3(p.y, p.z, -p.x));
    else vertex(m, i*w, ys(i,j), new Vector3(p.x, -p.z, p.y));
  });
  return m;
}

// Consecutive triangular faces form an open dual chain. Compose local
// hinge rotations on a unit quaternion, transporting the common edge exactly.
function spiral(c: OrigamiConfig) {
  const m = sheet(), w = c.sheetWidth / c.cols, h = c.sheetHeight;
  let q = new Quaternion(), start = new Vector3(), end = new Vector3(0, 0, h);
  const axis = new Vector3(0, 0, 1), diagonal = new Vector3(-w, 0, h).normalize();
  const valley = (82 + .5*c.pleatAngle) * rad * c.foldProgress;
  const mountain = valley * (.72 + .36*c.curvature);
  vertex(m, 0, 0, start); vertex(m, 0, h, end);
  for (let i = 0; i < c.cols; i++) {
    const a = 2*i;
    if (i) q.multiply(new Quaternion().setFromAxisAngle(axis, mountain)).normalize();
    start = start.clone().add(new Vector3(w, 0, 0).applyQuaternion(q));
    vertex(m, (i+1)*w, 0, start);
    q.multiply(new Quaternion().setFromAxisAngle(diagonal, -valley)).normalize();
    end = start.clone().add(new Vector3(0,0,h).applyQuaternion(q));
    vertex(m, (i+1)*w, h, end);
    m.facets.push([a,a+2,a+1], [a+2,a+3,a+1]);
  }
  const along = start.clone().add(end).sub(m.folded[0]).sub(m.folded[1]).normalize();
  const level = new Quaternion().setFromUnitVectors(along, new Vector3(1, 0, 0));
  m.folded.forEach(p => p.applyQuaternion(level));
  return m;
}

// Staggered polygonal rings. An angular half-step has a longer chord
// than half the full chord. Pythagoras gives the corresponding axial pitch.
function diamonds(c: OrigamiConfig) {
  const m = sheet(), W = c.sheetWidth, H = c.sheetHeight, h = H/c.rows, w = W/c.cols;
  const angle = clamp(c.pleatAngle,55,135);
  const sweep = (1.95 - 1.25*(angle-55)/80)*Math.PI*c.foldProgress;
  const step = Math.min(sweep/c.rows, 3.8*Math.atan(2*w/h));
  const halfChord = h/(2*Math.cos(step/4));
  const pitch = Math.sqrt(Math.max(0,w*w - (halfChord-h/2)*(halfChord+h/2)));
  const ids = new Map<string,number>();
  function corner(i: number, j: number) {
    const key = i+','+j;
    const known = ids.get(key);
    if (known !== undefined) return known;
    const t = (j/c.rows-.5)*step*c.rows;
    const sinc = (v: number) => v === 0 ? 1 : Math.sin(v)/v;
    const distance = (j-c.rows/2)*h/sinc(step/2);
    const id = vertex(m, i*w, j*h, new Vector3(pitch*i,
      -distance*Math.sin(t/2)*sinc(t/2), distance*sinc(t)));
    ids.set(key,id); return id;
  }
  // Clip the half-diamonds at both straight edges by interpolating on
  // the chord, rather than projecting a new corner onto the cylinder.
  function boundary(i: number, j: number) {
    if (!(i%2) || (j !== 0 && j !== c.rows)) return corner(i,j);
    const key = i+'b'+j, known = ids.get(key);
    if (known !== undefined) return known;
    const core = (k: number) => {
      const t=(k-c.rows/2)*step;
      if (!step) return new Vector3(i*pitch,0,(k-c.rows/2)*h);
      const r=h/(2*Math.sin(step/2));
      return new Vector3(i*pitch,-2*r*Math.sin(t/2)**2,r*Math.sin(t));
    };
    const id=vertex(m,i*w,j*h,core(j-.5).lerp(core(j+.5),.5));
    ids.set(key,id); return id;
  }
  for (let i=0;i<c.cols;i++) {
    const left = Array.from({length:c.rows+(i%2)},(_,j)=>i%2 ? j+.5 : j).filter(j=>j<c.rows);
    const right = Array.from({length:c.rows+((i+1)%2)},(_,j)=>i%2 ? j : j+.5).filter(j=>j<c.rows);
    if(i%2) left.unshift(0); else right.unshift(0);
    left.push(c.rows); right.push(c.rows);
    let a=0,b=0;
    while(a+1<left.length || b+1<right.length) {
      const l=boundary(i,left[a]), r=boundary(i+1,right[b]);
      if ((left[a+1] ?? Infinity) < (right[b+1] ?? Infinity) ||
        (left[a+1] === right[b+1] && left[a] < right[b])) {
        m.facets.push([l,r,boundary(i,left[++a])]);
      } else m.facets.push([l,r,boundary(i+1,right[++b])]);
    }
  }
  return m;
}

// Split the computational faces while retaining the untriangulated score pattern.
function triangulate(m: FoldMesh, mainDiagonal: (cell: number) => boolean) {
  const quads = m.facets;
  m.facets = [];
  m.diagonals = new Set();
  quads.forEach(([a,b,c,d], cell) => {
    if (mainDiagonal(cell)) {
      m.facets.push([a,b,c], [a,c,d]);
      m.diagonals!.add(a*m.flat.length+c);
    } else {
      m.facets.push([a,b,d], [b,c,d]);
      m.diagonals!.add(b*m.flat.length+d);
    }
  });
}

function radialPleats(c: OrigamiConfig, pod: boolean) {
  const cols = 2*Math.round(clamp(c.cols,pod?4:12,pod?48:36)/2);
  const tiers = pod ? 4 : clamp(c.rows,2,3)+1;
  const w=c.sheetWidth/cols, h=c.sheetHeight/tiers, f=c.foldProgress;
  const opening=Math.min(1,f/.8);
  const step=(pod ? 1.4*Math.PI*Math.min(1,f/.85) : 2*Math.PI*opening)/cols;
  const zig=Math.min(.72*h,w/Math.tan(c.pleatAngle*rad/2));
  const y=(i:number,j:number)=> j*h + (pod || !j || j===tiers ? 0 : (i%2-.5)*(j%2?1:-1)*zig);
  // Solve one sector in its two meridian planes. Reflection then preserves
  // all bar lengths and makes the two cut edges coincide at a full turn.
  const sector=sheet(), half=step/2;
  const ease=opening*opening*(3-2*opening);
  const strength=ease*(pod ? Math.min(1,c.curvature/.85) : .6+.4*c.curvature);
  const center=step ? w/(2*Math.sin(half)) : 0;
  grid(sector,1,tiers,(i,j)=>{
    const profile=pod ? (j===0 || j===tiers ? .04 : j%2 ? .97 : 1)
      : j%2 ? (j===tiers?.495:.52) : (j===0?1:.94);
    const chord=w*Math.cos(half)*(1-strength*(1-.92*profile));
    const diff=Math.sqrt(Math.max(0,(w-chord)*(w+chord)))/Math.cos(half);
    const offset=center*(chord/w-1)+(i-.5)*diff*(pod || j%2 ? 1 : -1);
    const r=center+offset, t=i*step;
    vertex(sector,i*w,y(i,j),step ? new Vector3(r*Math.sin(t),
      y(i,j)*Math.cos((pod?.8:1.15)*strength),offset-2*r*Math.sin(t/2)**2)
      : new Vector3(i*w,y(i,j),0));
  });
  const diagonal=(j:number)=>pod ? j>=tiers/2 : j%3!==0;
  triangulate(sector,diagonal);
  if(step) projectBars(sector,sector.flat.map((_,i)=>new Vector3(Math.cos(i%2*step),0,-Math.sin(i%2*step))));
  const m=sheet();
  grid(m,cols,tiers,(i,j)=>{
    const p=sector.folded[2*j+i%2], local=(i%2)*step, t=(i-cols/2)*step;
    const offset=p.z*Math.cos(local)+p.x*Math.sin(local)-2*center*Math.sin(local/2)**2;
    const r=center+offset;
    const x=step ? r*Math.sin(t) : (i-cols/2)*w;
    const depth=step ? offset-2*r*Math.sin(t/2)**2 : 0;
    vertex(m,i*w,y(i,j),pod ? new Vector3(p.y,-depth,-x) : new Vector3(x,p.y,depth));
  });
  if(!pod && opening===1) {
    m.closedSeam=new Map();
    for(let j=0;j<=tiers;j++) m.closedSeam.set(j*(cols+1)+cols,j*(cols+1));
  }
  triangulate(m,k=>diagonal(Math.floor(k/cols)) !== Boolean(k%2));
  if(pod && step) projectBars(m);
  return m;
}

// Project a driven triangulation onto its bar lengths. Solve the damped
// normal equations in edge space with matrix-free conjugate gradients.
export function projectBars(m: FoldMesh, planeNormals?: Vector3[], tolerance?: number) {
  const bars: {a:number;b:number;l:number}[]=[];
  const keys=new Set<number>();
  for(const face of m.facets) for(let k=0;k<face.length;k++) {
    const a=face[k], b=face[(k+1)%face.length], key=Math.min(a,b)*m.flat.length+Math.max(a,b);
    if(!keys.has(key)) bars.push({a,b,l:m.flat[a].distanceTo(m.flat[b])});
    keys.add(key);
  }
  const n=bars.length, dirs=bars.map(()=>new Vector3()), move=m.flat.map(()=>new Vector3());
  const error=new Float64Array(n), residual=new Float64Array(n), direction=new Float64Array(n);
  const lambda=new Float64Array(n), product=new Float64Array(n);
  function transpose(v: Float64Array) {
    move.forEach(p=>p.set(0,0,0));
    bars.forEach(({a,b},i)=>{
      move[a].addScaledVector(dirs[i],v[i]); move[b].addScaledVector(dirs[i],-v[i]);
    });
    planeNormals?.forEach((n,i)=>move[i].addScaledVector(n,-move[i].dot(n)));
  }
  const dot=(a:Float64Array,b:Float64Array)=>a.reduce((s,x,i)=>s+x*b[i],0);
  for(let iteration=0;iteration<(planeNormals ? 160 : 80);iteration++) {
    let max=0;
    bars.forEach(({a,b,l},i)=>{
      const d=dirs[i].subVectors(m.folded[a],m.folded[b]), len=d.length();
      error[i]=l-len; max=Math.max(max,Math.abs(error[i])/l); d.divideScalar(len);
    });
    if(max<(tolerance ?? (m.diagonals ? 1e-13 : 2e-11))) return;
    const damping=Math.max(planeNormals ? 1e-15 : 1e-10,Math.min(.015,max*.015));
    residual.set(error); direction.set(error); lambda.fill(0);
    let rr=dot(residual,residual);
    const residualTolerance=rr*1e-14;
    for(let k=0;k<Math.min(2*n,600) && rr>residualTolerance;k++) {
      transpose(direction);
      bars.forEach(({a,b},i)=>{ product[i]=dirs[i].dot(move[a])-dirs[i].dot(move[b])+damping*direction[i]; });
      const alpha=rr/dot(direction,product);
      for(let i=0;i<n;i++) { lambda[i]+=alpha*direction[i]; residual[i]-=alpha*product[i]; }
      const next=dot(residual,residual);
      for(let i=0;i<n;i++) direction[i]=residual[i]+next/rr*direction[i];
      rr=next;
    }
    transpose(lambda);
    // Backtrack for near-singular crease configurations.
    let scale=1;
    const old=dot(error,error);
    for(let k=0;k<12;k++) {
      let total=0;
      bars.forEach(({a,b,l},i)=>{
        const dx=m.folded[a].x-m.folded[b].x+scale*(move[a].x-move[b].x);
        const dy=m.folded[a].y-m.folded[b].y+scale*(move[a].y-move[b].y);
        const dz=m.folded[a].z-m.folded[b].z+scale*(move[a].z-move[b].z);
        total+=(Math.hypot(dx,dy,dz)-l)**2;
      });
      if(total<old) break;
      scale*=.5;
    }
    m.folded.forEach((p,i)=>p.addScaledVector(move[i],scale));
  }
}

// Find a supporting plane under the sheet's area centroid. Prefer the
// smallest roll from the designed pose, preserving the gather direction in X.
function restOnTable(m: FoldMesh, spine: Vector3, ribbon: boolean) {
  const centroid=new Vector3();
  let area=0;
  for(const [a,b,c] of m.facets) {
    const weight=Math.abs(m.flat[b].clone().sub(m.flat[a]).cross(m.flat[c].clone().sub(m.flat[a])));
    for(const i of [a,b,c]) centroid.addScaledVector(m.folded[i],weight/3);
    area+=weight;
  }
  centroid.divideScalar(area);
  let best=Infinity, rotation=new Quaternion();
  const up=new Vector3(0,1,0);
  for(const face of new ConvexHull().setFromPoints(m.folded).faces) {
    const n=face.normal;
    if(n.y>=0) continue;
    let edge=face.edge;
    let margin=Infinity;
    do {
      const a=edge.tail()!.point,b=edge.head().point;
      const side=b.clone().sub(a).normalize();
      margin=Math.min(margin,side.cross(centroid.clone().sub(a)).dot(n));
      edge=edge.next;
    } while(edge!==face.edge);
    if(margin < -1e-8) continue;
    const level=new Quaternion().setFromUnitVectors(n.clone().negate(),up);
    const axis=spine.clone().applyQuaternion(level);
    level.premultiply(new Quaternion().setFromAxisAngle(up,Math.atan2(axis.z,axis.x)));
    let cost=1+n.y+Math.max(0,8-margin)/8;
    if(ribbon) {
      const size=new Box3().setFromPoints(m.folded.map(p=>p.clone().applyQuaternion(level))).getSize(new Vector3());
      cost+=(Math.max(0,size.z-size.x)+Math.max(0,size.y-size.z))/size.x*5;
    }
    if(cost<best) {best=cost;rotation=level;}
  }
  m.folded.forEach(p=>p.applyQuaternion(rotation));
}

function knife(c: OrigamiConfig) {
  const m=sheet(), cols=2*Math.round(c.cols/2), w=c.sheetWidth, h=c.sheetHeight;
  const bow=c.knifeVariant==='bowtie', wave=c.knifeVariant==='edgeWave', helix=c.knifeVariant==='edgeSpiral';
  const xs=[0], weights=Array.from({length:cols},(_,i)=>{
    const k=(bow || wave) && i>=cols/2 ? cols-1-i : i;
    const fromCenter=cols/2-1-k;
    return ((bow || wave ? fromCenter : k)%2) ? .40 : 1;
  });
  const total=weights.reduce((a,b)=>a+b,0);
  weights.forEach(v=>xs.push(xs[xs.length-1]+v*w/total));
  const f=c.foldProgress, spine=h*(helix?.14:wave?.86:.5);
  const strength=(.55+.45*c.curvature)*f;
  const rows=[0,spine,h];
  const angles={
    centerFan: {forward:10,back:-145,opening:.40},
    edgeSpiral: {forward:-20,back:-115,opening:.40},
    bowtie: {forward:50,back:145,opening:.30},
    edgeWave: {forward:40,back:145,opening:.30},
  };
  const {forward,back,opening}=angles[c.knifeVariant] ?? angles.centerFan;
  const stations=rows.map((y,j)=>{
    const path=[new Vector3()];
    for(let i=0;i<cols;i++) {
      const u=(xs[i]+xs[i+1])/(2*w);
      const mirror=(bow || wave) && i>=cols/2;
      const returning=weights[i]<1;
      const spread=bow || wave ? 2*Math.abs(u-.5) : u;
      const angle=(returning ? back+.2*(c.pleatAngle-75) : forward)*rad*f
        * (j===1 ? 1 : 1-opening*spread);
      const width=xs[i+1]-xs[i];
      path.push(path[i].clone().add(new Vector3(width*Math.cos(angle),
        width*Math.sin(angle)*(mirror?-1:1),0)));
    }
    const mid=path[0].clone().lerp(path[cols],.5);
    return path.map((p,i)=>{
      const u=xs[i]/w, v=y-spine, end=Math.abs(2*u-1);
      p.sub(mid);
      if(helix) {
        const twist=(90+170*(u-.5))*rad*f;
        p.y+=v*Math.sin(twist);
        p.z+=v*Math.cos(twist);
      } else {
        const tilt=bow ? 77-59*end : wave ? 45-32*end : 73-38*u;
        const angle=tilt*rad*strength;
        p.y+=Math.abs(v)*Math.sin(angle);
        p.z+=v*Math.cos(angle);
        if(bow || wave) p.y+=h*(wave?.50:.25)*strength*(1-end*end);
      }
      return p;
    });
  });
  grid(m,cols,2,(i,j)=>{vertex(m,xs[i],rows[j],stations[j][i]);});
  triangulate(m,k=>{
    const even=(k%cols)%2===0;
    if(helix) return even;
    return wave ? even === (k<cols) : even !== (k<cols);
  });
  if(f) {
    projectBars(m);
    const along=m.folded[2*cols+1].clone().sub(m.folded[cols+1]);
    restOnTable(m,along,helix);
  }
  return m;
}

function waterbomb(c: OrigamiConfig) {
  const m=sheet(), cols=c.cols, bands=2*c.rows, w=c.sheetWidth/cols, h=c.sheetHeight/bands;
  const ids=new Map<number,number>(), f=c.foldProgress, bend=f*c.curvature;
  function tip(i:number,j:number) {
    const key=j*(2*cols+1)+i, known=ids.get(key);
    if(known!==undefined) return known;
    const x=i*w/2, y=j*h, u=x/c.sheetWidth-.5, v=y/c.sheetHeight-.5;
    const t=u*2.8*bend, radius=c.sheetWidth/(2.8*(bend||1));
    const ax=bend ? radius*Math.sin(t) : x-c.sheetWidth/2;
    const crown=bend ? -2*radius*Math.sin(t/2)**2 : 0;
    const peak=i%2 ? -.48 : (Math.floor(i/2)+j)%2 ? .32 : .05;
    const height=crown-bend*c.sheetHeight*.85*v*v+f*Math.min(w,2*h)*peak;
    const id=vertex(m,x,y,new Vector3(ax*(1-.24*f),height,(y-c.sheetHeight/2)*(1-.22*f)));
    ids.set(key,id); return id;
  }
  for(let j=0;j<bands;j++) for(let i=0;i<cols;i++) {
    const a=tip(2*i,j), b=tip(2*i+2,j), d=tip(2*i+2,j+1), e=tip(2*i,j+1);
    if((i+j)%2) {
      const s=tip(2*i+1,j);
      m.facets.push([a,s,e],[s,d,e],[s,b,d]);
    } else {
      const s=tip(2*i+1,j+1);
      m.facets.push([a,b,s],[b,d,s],[a,s,e]);
    }
  }
  if(f) projectBars(m);
  return m;
}

export function buildOrigamiFold(cfg: OrigamiConfig): FoldMesh {
  const c={...cfg, cols:Math.round(clamp(cfg.cols,2,48)), rows:Math.round(clamp(cfg.rows,1,24)),
    curvature:clamp(cfg.curvature,0,1),foldProgress:clamp(cfg.foldProgress,0,1)};
  switch(c.pattern) {
    case 'vFoldSpan': return vBands(c,false);
    case 'xFormSpan': return diamonds(c);
    case 'cylindricalV': return radialPleats(c,false);
    case 'knifePleat': return knife(c);
    case 'gatheredAccordion': return radialPleats(c,true);
    case 'spiralPleat': return spiral(c);
    case 'glideChevron': return vBands(c,true);
    case 'waterbomb': return waterbomb(c);
  }
}

export function creaseEdges(mesh: FoldMesh, cfg: OrigamiConfig): FoldEdge[] {
  const open=new Map<number,{a:number;b:number;left:number}>(), result:FoldEdge[]=[];
  // Resolve the branch at a small positive fold even when exporting the flat pattern.
  const pose=cfg.foldProgress===0 ? buildOrigamiFold({...cfg,foldProgress:.5}).folded : mesh.folded;
  const normals=mesh.facets.map(([a,b,c])=>pose[b].clone().sub(pose[a]).cross(pose[c].clone().sub(pose[a])).normalize());
  mesh.facets.forEach((face,right)=>face.forEach((v,i)=>{
    const u=face[(i+1)%face.length], key=Math.min(u,v)*mesh.flat.length+Math.max(u,v);
    const edge=open.get(key);
    if(!edge) { open.set(key,{a:v,b:u,left:right}); return; }
    open.delete(key);
    const {a,b,left}=edge, axis=pose[b].clone().sub(pose[a]);
    const bend=normals[left].clone().cross(normals[right]).dot(axis);
    let kind:Kind=bend>0?'M':'V';
    const dx=Math.abs(mesh.flat[a].x-mesh.flat[b].x), dy=Math.abs(mesh.flat[a].y-mesh.flat[b].y);
    if(cfg.pattern==='spiralPleat') kind=dx<1e-9?'M':'V';
    if(cfg.pattern==='waterbomb' && dx>1e-9) kind=dy<1e-9?'V':'M';
    if(cfg.pattern==='gatheredAccordion' && dy<1e-9) kind='M';
    result.push({...edge,right,kind,auxiliary:mesh.diagonals?.has(key)});
  }));
  return result;
}
