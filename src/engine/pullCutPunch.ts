import { ShapeUtils, Vector2 } from 'three';
import type { Circle2D, Point2D as P } from '../types/design';
import type { SheetMesh } from './pullCutMesh';

type Sheet = SheetMesh & {rim:number[]};
type Punch = Circle2D & {
  crossings: Map<number,number[]>;
  loop: Map<number,number>;
  swept: number;
};
const tau=2*Math.PI, segments=32;
const cross=(a:P,b:P,c:P)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
function fail():never { throw new Error('穿线孔未形成完整的孔壁，请调整孔径或孔距。'); }

/** Subtract disks in the original material coordinates before either skin is lifted. */
export function punchRimHoles(mesh:Sheet, circles:Circle2D[]):Sheet & {holeRim:number[]} {
  const points=mesh.points.slice(), faces:number[]=[], values=Array.from(mesh.u);
  const holes:Punch[]=circles.map(c=>{
    if (!(c.r>0) || ![c.cx,c.cy,c.r].every(Number.isFinite)) fail();
    return {...c,crossings:new Map(),loop:new Map(),swept:0};
  }).sort((a,b)=>a.cx-b.cx);
  const maxR=holes.reduce((m,h)=>Math.max(m,h.r),0);
  function add(p:P) {
    values.push(0);
    return points.push(p)-1;
  }

  // Cache by an undirected pair of material IDs. Two lips of the same slit
  // can occupy identical coordinates but must never share these intersections.
  function outside(a:number,b:number,h:Punch):number[] {
    if (a>b) return outside(b,a,h).slice().reverse();
    const key=a*0x1000000+b, cached=h.crossings.get(key);
    if (cached) return cached;
    const p=points[a], q=points[b], dx=q.x-p.x, dy=q.y-p.y;
    const x=h.cx-p.x, y=h.cy-p.y, len2=dx*dx+dy*dy;
    const t=(dx*x+dy*y)/len2, d=dx*y-dy*x;
    const half2=(h.r*h.r-d*d/len2)/len2;
    // A tangent leaves the entire edge intact.
    if (half2*len2<=1e-12) return [a,b];
    const half=Math.sqrt(half2), start=t-half, end=t+half;
    if (start>=1-1e-10 || end<=1e-10) return [a,b];
    const at=(v:number)=>add({x:p.x+v*dx,y:p.y+v*dy});
    const ids:number[]=[];
    if (start>1e-10) ids.push(a,at(start));
    if (end<1-1e-10) ids.push(at(end),b);
    h.crossings.set(key,ids);
    return ids;
  }

  function triangulate(ids:number[], result:number[], inner=0) {
    const v=ids.map(i=>new Vector2(points[i].x,points[i].y));
    const tris=inner ? ShapeUtils.triangulateShape(v.slice(0,inner),[v.slice(inner)])
      : ShapeUtils.triangulateShape(v,[]);
    if (tris.length!==ids.length+(inner?0:-2)) fail();
    for (const [i,j,k] of tris) {
      const a=ids[i], b=ids[j], c=ids[k];
      if (!(cross(points[a],points[b],points[c])>0)) fail();
      result.push(a,b,c);
    }
  }

  // The retained portions of a triangle's CCW perimeter form disjoint
  // chains. Each closes with the clockwise arc from its last to first point.
  function clip(a:number,b:number,c:number,h:Punch,result:number[]) {
    const edges=[...outside(a,b,h),...outside(b,c,h),...outside(c,a,h)];
    if (!edges.length) return;
    const {cx,cy,r}=h;
    // Keep a tangent point off the original edge. Its opposite face has no
    // cut there, so inserting that exact sample would leave a T-junction.
    const sample=(t:number,step:number)=>{
      const at=(v:number)=>({x:cx+r*Math.cos(v),y:cy+r*Math.sin(v)});
      const p=at(t);
      const clearance=Math.min(cross(points[a],points[b],p),cross(points[b],points[c],p),
        cross(points[c],points[a],p));
      return add(clearance<1e-10 ? at(t+.1*step) : p);
    };
    if (edges.length===6 && edges[0]===a && edges[1]===b && edges[2]===b &&
        edges[3]===c && edges[4]===c && edges[5]===a) {
      const p={x:cx,y:cy};
      if (cross(points[a],points[b],p)<=0 || cross(points[b],points[c],p)<=0 ||
          cross(points[c],points[a],p)<=0) {
        result.push(a,b,c);
        return;
      }
      // Hole wholly within a single face. Offset angular samples so a
      // tangent along a horizontal or vertical edge does not split that edge.
      const ring=Array.from({length:segments},(_,i)=>sample(-(i+.37)*tau/segments,tau/segments));
      ring.forEach((id,i)=>h.loop.set(id,ring[(i+1)%segments]));
      h.swept+=tau;
      triangulate([a,b,c,...ring],result,3);
      return;
    }
    const next=new Map<number,number>(), incoming=new Set<number>();
    for (let i=0;i<edges.length;i+=2) {
      next.set(edges[i],edges[i+1]);
      incoming.add(edges[i+1]);
    }
    const angle=(i:number)=>Math.atan2(points[i].y-cy,points[i].x-cx);
    for (const start of next.keys()) {
      if (incoming.has(start)) continue;
      const chain=[start];
      let end=start;
      while (next.has(end)) {
        end=next.get(end)!;
        chain.push(end);
      }
      const t=angle(end), sweep=(t-angle(start)+tau)%tau;
      const count=Math.max(2,Math.ceil(segments*sweep/tau));
      h.swept+=sweep;
      let prev=end;
      for (let k=1;k<count;k++) {
        const i=sample(t-sweep*k/count,sweep/count);
        h.loop.set(prev,i);
        chain.push(i);
        prev=i;
      }
      h.loop.set(prev,start);
      triangulate(chain,result);
    }
  }

  // Narrow the candidates by X before clipping. Successive holes in a
  // single coarse triangle operate only on that triangle's current fragments.
  const src=mesh.faces;
  for (let i=0;i<src.length;i+=3) {
    const a=src[i], b=src[i+1], c=src[i+2];
    const p=points[a], q=points[b], s=points[c];
    const left=Math.min(p.x,q.x,s.x)-maxR, right=Math.max(p.x,q.x,s.x)+maxR;
    let lo=0, hi=holes.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (holes[mid].cx<left) lo=mid+1;
      else hi=mid;
    }
    let local:number[]|undefined;
    for (let j=lo;j<holes.length && holes[j].cx<=right;j++) {
      const h=holes[j];
      if (h.cy+h.r<Math.min(p.y,q.y,s.y) || h.cy-h.r>Math.max(p.y,q.y,s.y)) continue;
      const out:number[]=[];
      if (!local) clip(a,b,c,h,out);
      else for (let k=0;k<local.length;k+=3) clip(local[k],local[k+1],local[k+2],h,out);
      local=out;
    }
    if (local) for (const id of local) faces.push(id);
    else faces.push(a,b,c);
  }

  const holeRim:number[]=[];
  for (const h of holes) {
    if (Math.abs(h.swept-tau)>1e-7 || h.loop.size<segments) fail();
    const first=h.loop.keys().next().value!;
    let id=first;
    do {
      holeRim.push(id);
      values[id]=0;
      const next=h.loop.get(id);
      if (next===undefined) fail();
      h.loop.delete(id);
      id=next;
    } while (id!==first);
    if (h.loop.size) fail();
  }
  // Reuse only slots vacated by a punch. Surviving original vertex IDs
  // (including face hints on coincident cut lips) remain stable.
  const used=new Uint8Array(points.length);
  for (const i of faces) used[i]=1;
  const moved=new Map<number,number>();
  for (let i=0;i<mesh.points.length && points.length>mesh.points.length;i++) {
    if (used[i]) continue;
    moved.set(points.length-1,i);
    points[i]=points.pop()!;
    values[i]=values.pop()!;
  }
  if (moved.size) {
    for (let i=0;i<faces.length;i++) faces[i]=moved.get(faces[i])??faces[i];
    for (let i=0;i<holeRim.length;i++) holeRim[i]=moved.get(holeRim[i])??holeRim[i];
  }
  return {points,faces,u:Float64Array.from(values),rim:mesh.rim.slice(),holeRim};
}
