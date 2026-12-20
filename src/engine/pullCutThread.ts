import { BufferAttribute, BufferGeometry, Quaternion, Vector3 } from 'three';
import type { Point2D } from '../types/design';
import type { RimStitchLeg } from './pullCutLace';

const flat=({x,y}:Point2D)=>new Vector3(x,0,-y);
const direction=(a:Vector3,b:Vector3)=>b.clone().sub(a).normalize();
const up=new Vector3(0,1,0);
const eps=1e-7;
type Ring={p:Vector3; tangent:Vector3};

// Each pass descends through a hole, then rises outside the boundary. Keep
// the diagonal runs short across skipped sites and preserve intervening turns.
function stitch(legs:RimStitchLeg[],i:number,bend:number) {
  const leg=legs[i], next=legs[(i+1)%legs.length];
  const from=flat(leg.center), to=flat(next.center);
  const edge=leg.edge.map(flat);
  const s=[0];
  for (let i=1;i<edge.length;i++) s.push(s[i-1]+edge[i].distanceTo(edge[i-1]));
  const length=s[s.length-1];
  const at=(d:number)=>{
    let k=1;
    while (k<s.length-1 && s[k]<d) k++;
    return edge[k-1].clone().lerp(edge[k],(d-s[k-1])/(s[k]-s[k-1] || 1));
  };
  // At a notch several holes can share one boundary foot. Offset the
  // return from BOTH sides, then spread consecutive turns along the arms.
  if (length<eps) {
    let back=1, ahead=1;
    const before=()=>legs[(i+legs.length-back)%legs.length].edge;
    const after=()=>legs[(i+ahead)%legs.length].edge;
    while (back<legs.length && before().length<2) back++;
    while (ahead<legs.length && after().length<2) ahead++;
    const left=before(), right=after();
    const a=direction(flat(left[left.length-2]??leg.center),edge[0]);
    const b=direction(edge[0],flat(right[1]??next.center));
    const bisector=a.clone().add(b).normalize();
    const scale=1/Math.max(.1,a.dot(bisector));
    const wrap=edge[0].clone().addScaledVector(bisector.cross(up),bend*scale);
    const slot=back-ahead;
    if (slot) wrap.addScaledVector(slot<0?a:b,
      Math.sign(slot)*bend*(Math.abs(slot)+(Math.abs(slot)%2)*(scale-1)));
    return {under:[from,wrap],over:[wrap,to]};
  }
  // Pick a return near the middle of the stitch, preferring a straight
  // section to the bottom of a concave notch.
  let mid=length*.5, score=-Infinity;
  const probe=Math.min(bend*1.5,length*.18);
  for (const f of [.5,.4,.6,.3,.7,.2,.8]) {
    const d=f*length;
    const straight=at(d-probe).distanceTo(at(d+probe))/(2*probe)-.12*Math.abs(f-.5);
    if (straight>score) { mid=d; score=straight; }
    if (score>.99999) break;
  }
  const out=direction(at(mid-probe),at(mid+probe)).cross(up);
  const wrap=at(mid).addScaledVector(out,bend);
  function run(hole:Vector3,reverse:boolean) {
    const path=[hole];
    const span=reverse?length-mid:mid;
    const inset=hole.distanceTo(reverse?edge[edge.length-1]:edge[0]);
    const reach=Math.max(3*bend,Math.min(12,(leg.skipped?1.4:3)*inset));
    // Preserve the outline between the two short diagonals. Decimate
    // tiny samples to leave room for the rounded surface corners.
    function append(p:Vector3) {
      if (p.distanceTo(path[path.length-1])>2.2*bend && p.distanceTo(wrap)>2.2*bend) path.push(p);
    }
    const sample=(d:number)=>at(reverse?length-d:d);
    const limit=span>reach+2.2*bend ? reach : span;
    const stops=[limit];
    if (span>2*reach+2.2*bend) stops.push(span-reach);
    let stop=0;
    for (let j=1;j<edge.length-1;j++) {
      const k=reverse?edge.length-1-j:j;
      const d=reverse?length-s[k]:s[k];
      if (d>=span) break;
      while (stop<stops.length && stops[stop]<d) append(sample(stops[stop++]));
      const turn=direction(edge[k-1],edge[k]).dot(direction(edge[k],edge[k+1]));
      if (turn<.965 || d>limit) append(edge[k]);
    }
    while (stop<stops.length && stops[stop]<span) append(sample(stops[stop++]));
    path.push(wrap);
    // A hole beside a convex corner can create a hairpin. Slide that
    // waypoint along the longer side until the bend fits the thread gauge.
    for (let i=1;i<path.length-1;i++) {
      const a=path[i-1], p=path[i].clone(), b=path[i+1];
      const room=()=>.48*Math.min(a.distanceTo(p),p.distanceTo(b));
      const needed=()=>bend*Math.max(1,Math.tan(direction(a,p).angleTo(direction(p,b))/2));
      const far=p.distanceTo(a)>p.distanceTo(b)?a:b;
      for (let step=0;step<8 && needed()>room() && p.distanceTo(far)>2.6*bend;step++) {
        p.addScaledVector(direction(p,far),.5*bend);
      }
      if (needed()>room()) { path.splice(i,1); i=Math.max(0,i-2); }
      else path[i]=p;
    }
    return reverse?path.reverse():path;
  }
  return {under:run(from,false),over:run(to,true)};
}

// Circular fillets give exact tangents at the hole and outside return.
// Three axial stations at -thickness, 0, +thickness allow the two sheets
// to separate in the exploded view without moving the surface stitches.
function surface(rings:Ring[],path:Vector3[],sign:number,thickness:number,bend:number) {
  const vertical=up.clone().multiplyScalar(sign);
  const height=thickness+bend;
  rings.push({p:path[0],tangent:vertical});
  for (let i=0;i<path.length;i++) {
    const p=path[i], prev=path[i-1], next=path[i+1];
    const a=prev?direction(prev,p):vertical;
    const b=next?direction(p,next):vertical.clone().negate();
    const angle=a.angleTo(b);
    if (angle<.002) continue;
    const half=Math.tan(angle/2);
    const radius=prev && next ? Math.min(2*bend,.48*Math.min(p.distanceTo(prev),p.distanceTo(next))/half) : bend;
    const normal=b.clone().addScaledVector(a,-a.dot(b)).normalize();
    const start=p.clone().addScaledVector(vertical,height).addScaledVector(a,-radius*half);
    const steps=Math.ceil(angle/(Math.PI/10));
    for (let k=0;k<=steps;k++) {
      const t=k*angle/steps, c=Math.cos(t), s=Math.sin(t);
      const point=start.clone().addScaledVector(a,radius*s).addScaledVector(normal,radius*(1-c));
      const tangent=a.clone().multiplyScalar(c).addScaledVector(normal,s);
      if (point.distanceToSquared(rings[rings.length-1].p)>eps*eps) rings.push({p:point,tangent});
    }
  }
}

// Parallel-transport a circular cross-section. Spreading the residual roll
// over the closed loop makes the first and last ring share actual indices.
export function buildRimThread(legs:RimStitchLeg[],thickness:number,diameter:number):BufferGeometry {
  const geometry=new BufferGeometry(), rings:Ring[]=[];
  const radius=diameter/2, bend=radius*1.1+.01;
  if (!(radius>0 && thickness>0) || !legs.length) return geometry;
  legs.forEach((_,i)=>{
    const {under,over}=stitch(legs,i,bend);
    surface(rings,under,-1,thickness,bend);
    surface(rings,over,1,thickness,bend);
  });
  const sides=legs.length>240 ? 8 : 12, n=rings.length, count=n*sides;
  const position=new Float32Array(count*3), normal=new Float32Array(count*3);
  const index=count>65535 ? new Uint32Array(count*6) : new Uint16Array(count*6);
  const axis=new Vector3(1,0,0), rotation=new Quaternion();
  const frames=rings.map(({tangent},i)=>{
    const v=axis.clone();
    axis.applyQuaternion(rotation.setFromUnitVectors(tangent,rings[(i+1)%n].tangent));
    return v;
  });
  const cross=new Vector3().crossVectors(axis,frames[0]);
  const roll=Math.atan2(cross.dot(rings[0].tangent),axis.dot(frames[0]));
  const radial=new Vector3();
  for (let i=0;i<n;i++) {
    const {p,tangent}=rings[i], u=frames[i], v=cross.crossVectors(tangent,u);
    for (let j=0;j<sides;j++) {
      const theta=2*Math.PI*j/sides+roll*i/n;
      radial.copy(u).multiplyScalar(Math.cos(theta)).addScaledVector(v,Math.sin(theta));
      const a=i*sides+j, b=i*sides+(j+1)%sides;
      const c=(a+sides)%count, d=(b+sides)%count;
      radial.toArray(normal,3*a);
      radial.multiplyScalar(radius).add(p).toArray(position,3*a);
      index[6*a]=a; index[6*a+1]=b; index[6*a+2]=c;
      index[6*a+3]=b; index[6*a+4]=d; index[6*a+5]=c;
    }
  }
  geometry.setAttribute('position',new BufferAttribute(position,3));
  geometry.setAttribute('normal',new BufferAttribute(normal,3));
  geometry.setIndex(new BufferAttribute(index,1));
  geometry.computeBoundingBox();
  return geometry;
}
