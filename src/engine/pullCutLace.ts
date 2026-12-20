import type { Circle2D, Point2D as P } from '../types/design';
import { signedArea } from './planarGraph';
import type { Drawing } from './pullCutMesh';
import { pointInPolygon } from './vectorImport';

const eps = 1e-7, web = .5, phases = 32;
/** Follow edge CCW to the next actual hole. skipped counts omitted sites along this leg. */
export interface RimStitchLeg { center: P; edge: P[]; skipped?: number }
type RimPlan = { circles: Circle2D[]; legs: RimStitchLeg[]; pitchMm: number; skipped: number; warning?: string };
type RimHit = { center:P; foot:P; side:number };
type HoleSite = RimHit & { slot:number };

// Parameterize the inward offset by arc length. Merge collinear samples first:
// a polygon side may have a sample closer to its corner than the miter trim.
function insetPath(outer: P[], inset: number) {
  const points = outer.filter((p,i) => {
    const q = outer[(i+1)%outer.length];
    return Math.hypot(p.x-q.x,p.y-q.y)>eps;
  });
  if (signedArea(points)<0) points.reverse();
  const edge = (p:P, q:P) => {
    const len = Math.hypot(q.x-p.x,q.y-p.y);
    return {p,len,dx:(q.x-p.x)/len,dy:(q.y-p.y)/len};
  };
  const turn = (a:ReturnType<typeof edge>, b:ReturnType<typeof edge>) =>
    Math.atan2(a.dx*b.dy-a.dy*b.dx, a.dx*b.dx+a.dy*b.dy);
  const sides = (loop:P[]) => loop.map((p,i) => edge(p,loop[(i+1)%loop.length]));
  const raw = sides(points);
  const edges = sides(points.filter((_,i) => Math.abs(turn(raw[(i+raw.length-1)%raw.length],raw[i]))>1e-10));
  const angles = edges.map((e,i) => turn(edges[(i+edges.length-1)%edges.length],e));
  const trim = angles.map(a => a>0 ? inset*Math.tan(a/2) : 0);
  const spans: { start:number; at:(s:number)=>RimHit }[] = [];
  let length = 0;
  edges.forEach(({p,len,dx,dy},i) => {
    // At a re-entrant corner the closest point is the vertex itself.
    if (angles[i]<0) {
      const angle = Math.atan2(dx,-dy)-angles[i];
      spans.push({start:length, at:s => ({
        side:i, foot:p, center:{x:p.x+inset*Math.cos(angle-s/inset), y:p.y+inset*Math.sin(angle-s/inset)},
      })});
      length -= inset*angles[i];
    }
    const run = len-trim[i]-trim[(i+1)%edges.length];
    if (run<=eps) return;
    spans.push({start:length, at:s => {
      const foot={x:p.x+dx*(trim[i]+s), y:p.y+dy*(trim[i]+s)};
      return {side:i,foot,center:{x:foot.x-dy*inset, y:foot.y+dx*inset}};
    }});
    length += run;
  });
  return {length,spans,edges};
}

// Preserve every original corner across skipped runs to avoid cutting across notches.
// The last leg completes the circuit, even when only one hole survived.
function stitchLegs(hits:HoleSite[], edges:{p:P}[], count:number): RimStitchLeg[] {
  return hits.map(({center,foot,side,slot},i) => {
    const next=hits[(i+1)%hits.length];
    const wrap=i===hits.length-1;
    const stop=next.side+(wrap ? edges.length : 0);
    const edge=[foot];
    for (let j=side+1;j<=stop;j++) {
      const {p}=edges[j%edges.length];
      if (Math.hypot(p.x-foot.x,p.y-foot.y)>eps &&
          Math.hypot(p.x-next.foot.x,p.y-next.foot.y)>eps) edge.push(p);
    }
    // Consecutive holes on a concave arc can share one corner as their foot.
    if (edge.length>1 || foot.x!==next.foot.x || foot.y!==next.foot.y) edge.push(next.foot);
    const skipped=next.slot+(wrap ? count : 0)-slot-1;
    return {center,edge,skipped};
  });
}

const cross=(a:P,b:P,c:P) => (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);

function distanceSq(p:P, a:P, b:P) {
  const x=p.x-a.x, y=p.y-a.y, dx=b.x-a.x, dy=b.y-a.y;
  const t=Math.max(0,Math.min(1,(x*dx+y*dy)/(dx*dx+dy*dy || 1)));
  return (x-t*dx)**2+(y-t*dy)**2;
}

// Index horizontal bands once for all phases. Test the entire channel from
// hole to edge, so a large inset cannot jump a slit onto a moving strip.
function indexCuts({outer,holes,slits}:Drawing, inset:number, clearance:number) {
  const bands=new Map<number,{a:P; b:P; left:number; right:number; rim:boolean}[]>();
  const size=inset+clearance, band=(y:number) => Math.floor(y/size);
  function add(path:P[],closed:boolean,rim=false) {
    const d=rim ? inset : size;
    for (let i=closed?0:1, j=closed?path.length-1:0; i<path.length; j=i++) {
      const a=path[j], b=path[i];
      const cut={a,b,left:Math.min(a.x,b.x)-d,right:Math.max(a.x,b.x)+d,rim};
      const last=band(Math.max(a.y,b.y)+d);
      for (let k=band(Math.min(a.y,b.y)-d); k<=last; k++) {
        if (!bands.has(k)) bands.set(k,[]);
        bands.get(k)!.push(cut);
      }
    }
  }
  add(outer,true,true);
  holes.forEach(h=>add(h,true));
  slits.forEach(l=>add(l,false));
  const insetSq=(inset-eps)**2, gapSq=(clearance-eps)**2;
  return (p:P,foot:P) => {
    for (const {a,b,left,right,rim} of bands.get(band(p.y)) ?? []) {
      if (p.x<left || p.x>right) continue;
      if (rim) {
        // Another branch of a narrow outline may overlap the offset.
        if (distanceSq(p,a,b)<insetSq) return true;
      } else if ((cross(a,b,p)*cross(a,b,foot)<0 && cross(p,foot,a)*cross(p,foot,b)<0) ||
          distanceSq(p,a,b)<gapSq || distanceSq(foot,a,b)<gapSq ||
          distanceSq(a,p,foot)<gapSq || distanceSq(b,p,foot)<gapSq) return true;
    }
    return false;
  };
}

export function planRimHoles({outer,holes,slits}:Drawing, diameter:number, pitch:number, inset:number): RimPlan {
  const empty = (warning:string): RimPlan => ({circles:[],legs:[],pitchMm:0,skipped:0,warning});
  const r=diameter/2, clearance=r+web;
  if (![diameter,pitch,inset].every(v => Number.isFinite(v) && v>0))
    return empty('未生成穿线孔，请将孔径、孔距和孔心边距设为正数。');
  if (pitch<web) return empty('孔距过小，未生成穿线孔。请增大孔距。');
  if (inset<clearance-eps)
    return empty('未生成穿线孔，请将孔心边距调至孔半径加 0.5 mm 以上。');

  const {length,spans,edges}=insetPath(outer,inset);
  if (!(length>eps) || !Number.isFinite(length))
    return empty('未生成穿线孔，请减小孔心边距或检查外轮廓。');
  const low=Math.max(1,Math.floor(length/pitch));
  const count=length/low-pitch > pitch-length/(low+1) ? low+1 : low;
  const pitchMm=length/count;
  const blocked=indexCuts({outer,holes,slits},inset,clearance);
  let hits:HoleSite[]=[];
  // Shift the whole pattern together. Keep the same pitch across excluded
  // regions so that both panels can be cut from one deterministic plan.
  for (let phase=0; phase<phases && hits.length<count; phase++) {
    const row:HoleSite[]=[];
    let k=0;
    for (let i=0;i<count && row.length+count-i>hits.length;i++) {
      const s=(i+phase/phases)*pitchMm;
      while (k+1<spans.length && spans[k+1].start<=s) k++;
      const {center:p,foot,side}=spans[k].at(s-spans[k].start);
      if (blocked(p,foot) || !pointInPolygon(p,outer) || holes.some(h => pointInPolygon(p,h)) ||
          row.some(c => (c.center.x-p.x)**2+(c.center.y-p.y)**2 < (diameter+web-eps)**2)) continue;
      row.push({center:p,foot,side,slot:i});
    }
    if (row.length>hits.length) hits=row;
  }
  const circles=hits.map(({center})=>({cx:center.x,cy:center.y,r}));
  const skipped=count-circles.length;
  const warning=!circles.length ? '外圈没有足够空间，未生成穿线孔。请减小孔径或调整孔心边距。'
    : skipped ? `为避开外缘、切缝和其他孔并保留 0.5 mm 净料，每片已跳过 ${skipped} 个穿线孔位。` : undefined;
  return {circles,legs:stitchLegs(hits,edges,count),pitchMm,skipped,warning};
}
