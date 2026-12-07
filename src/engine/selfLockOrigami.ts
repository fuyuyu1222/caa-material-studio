import { ShapeUtils, Vector2, Vector3 } from 'three';
import type { Circle2D, Line2D, SelfLockConfig, SelfLockJoinMode } from '../types/design';

import type { HardwareSite } from './joinHardware';

type OrigamiPattern = 'origamiStar' | 'origamiCrown';
type OrigamiParams = Pick<SelfLockConfig, 'armWidth' | 'waistCurve' | 'archLift' | 'slitDepth' | 'apertureRatio' | 'invertFold'>
  & { pattern: OrigamiPattern; radius: number; slotWidth: number; joinMode?: SelfLockJoinMode; thickness?: number };

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const diagonal = Math.SQRT2;

// Leave material on both sides of a full-width slot even on the smallest fabrication tier.
export function origamiMinimumRadius(pattern: OrigamiPattern, alpha: number, width: number, joinMode: SelfLockJoinMode = 'slot') {
  const span = joinMode === 'slot' ? Math.max(width * 4.6, 6) : Math.max(width * 2, 7);
  return diagonal * span / (pattern === 'origamiStar' ? 1 : alpha);
}

function circleIntersections(a: Vector2, ra: number, b: Vector2, rb: number) {
  const direction = b.clone().sub(a);
  const distance = direction.length();
  direction.divideScalar(distance);
  const along = (distance + (ra - rb) * (ra + rb) / distance) / 2;
  const mid = a.clone().addScaledVector(direction, along);
  // Factored triangle area retains precision when one of the circles is nearly tangent.
  const height = Math.sqrt(Math.max(0, (ra + rb + distance) * (ra + rb - distance)
    * (distance + ra - rb) * (distance - ra + rb))) / (2 * distance);
  const offset = new Vector2(-direction.y, direction.x).multiplyScalar(height);
  return [mid.clone().add(offset), mid.sub(offset)];
}

// The first octant consists of two rigid facets. Each map uses the orthonormal
// images of the paper's X and Y axes, also for points introduced by a laser cut.
function foldOctant(star: boolean, inverted: boolean, lift: number, s: number, alpha: number) {
  const gamma = clamp(lift / 22, 0, 1) * (star ? 32 : inverted ? 62 : 20) * Math.PI / 180;
  if (gamma === 0 || (star && gamma < 1e-5)) {
    const flat = (p: Vector2) => new Vector3(p.x, p.y, 0);
    return { inner: flat, outer: flat };
  }
  const cos = Math.cos(gamma), sin = Math.sin(gamma);
  const phi = Math.atan2(diagonal * sin, cos);
  const delta = Math.acos(clamp(1 / Math.hypot(cos, diagonal * sin), -1, 1));
  const beta = phi + (!star && inverted ? -delta : delta);
  const ex = new Vector3(Math.cos(beta), 0, -Math.sin(beta));
  const diag = new Vector3(cos, cos, -diagonal * sin);
  const ey = diag.clone().sub(ex);
  const inner = (p: Vector2) => ex.clone().multiplyScalar(p.x).addScaledVector(ey, p.y);
  const a = alpha * s;

  if (star) {
    const m = ex.clone().multiplyScalar(a), c = diag.multiplyScalar(s);
    const [p, q] = circleIntersections(new Vector2(m.x, m.z), s - a, new Vector2(c.x, c.z), s * sin);
    const upper = p.y > q.y ? p : q;
    const e = new Vector3(upper.x, 0, upper.y);
    if (inverted) {
      ex.z *= -1; ey.z *= -1; m.z *= -1; e.z *= -1; c.z *= -1;
    }
    const outerX = e.clone().sub(m).divideScalar(s - a);
    const outerY = c.sub(e).divideScalar(s);
    return { inner, outer: (p: Vector2) => e.clone().addScaledVector(outerX, p.x - s).addScaledVector(outerY, p.y) };
  }

  const d = diag.multiplyScalar(a), q = inner(new Vector2(s, a));
  const project = (p: Vector3) => new Vector2((p.x + p.y) / diagonal, p.z);
  const rd = project(d), rq = project(q), offset = (q.x - q.y) / diagonal;
  const side = s - a;
  const [p1, p2] = circleIntersections(rd, diagonal * side, rq, Math.sqrt(Math.max(0, side * side - offset * offset)));
  const unfolded = rd.clone().divideScalar(alpha);
  const corner = p1.distanceToSquared(unfolded) > p2.distanceToSquared(unfolded) ? p1 : p2;
  const c = new Vector3(corner.x / diagonal, corner.x / diagonal, corner.y);
  const outerY = c.sub(q).divideScalar(side);
  return { inner, outer: (p: Vector2) => q.clone().addScaledVector(ex, p.x - s).addScaledVector(outerY, p.y - a) };
}

// Exact quarter turns keep shared flat crease vertices identical across sectors.
function symmetry(x: number, y: number, sector: number) {
  if (sector % 2) [x, y] = [y, x];
  switch (Math.floor(sector / 2)) {
    case 0: return new Vector2(x, y);
    case 1: return new Vector2(-y, x);
    case 2: return new Vector2(-x, -y);
    default: return new Vector2(y, -x);
  }
}

export interface OrigamiLabelBox { center: Vector2; halfHeight: number }
// An axis-aligned 4:1 text box about the centroid, inset from all three edges.
function triangleLabelBox(a: Vector2, b: Vector2, c: Vector2): OrigamiLabelBox {
  const allowance = (p: Vector2, q: Vector2) => Math.abs(q.x - p.x) + 4 * Math.abs(q.y - p.y);
  const twiceArea = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  return { center: a.clone().add(b).add(c).divideScalar(3),
    halfHeight: .9 * twiceArea / (3 * Math.max(allowance(a, b), allowance(b, c), allowance(c, a))) };
}

export function buildOrigamiUnit(params: OrigamiParams) {
  const { radius, slotWidth, slitDepth, armWidth, apertureRatio } = params;
  const star = params.pattern === 'origamiStar';
  const s = radius / diagonal, alpha = clamp(params.waistCurve, .28, .72), a = alpha * s;
  const fold = foldOctant(star, params.invertFold === true, params.archLift, s, alpha);
  const h = a * apertureRatio; // Half-side of a square aperture entirely inside the central facets.
  const span = star ? s : a;
  const mode = params.joinMode ?? 'slot';
  const v = (x: number, y: number) => new Vector2(x, y);
  const edgeMap = star ? fold.outer : fold.inner;
  const base = edgeMap(v(s, 0)), ex = edgeMap(v(s+1, 0)).sub(base), ey = edgeMap(v(s, 1)).sub(base);
  const down = ex.clone().cross(ey).normalize().negate();
  const nominalStation = span * (.32 + .35 * (armWidth - .18));
  let yLock = nominalStation;
  const skirtHalf = Math.max(.8 * slotWidth, .09 * span), stemW = span * .13;
  const minReach = slotWidth * .65 + span * (.05 + slitDepth * .12);
  let finH = span*.36, dLock = minReach;
  const mirrorNormal = new Vector3(-ey.x, ey.y, ey.z);
  const vertical = new Vector3(0,0,-1).projectOnPlane(ey).normalize();
  let skirtDown = vertical.clone(), skirtY = yLock, skirtHeight = finH;
  const extent = Math.max(base.x,edgeMap(v(s,span)).x,fold.outer(v(s,s)).x,
    fold.inner(star?v(a,0):v(a,a)).x);
  // The Y-Z projection fixes the skirt station and root depth. Both are affine
  // in stem reach, so the vault clearance and all stock margins bound one interval.
  let best = Infinity;
  // Deep star folds can leave no room below the vault for both mating tabs.
  // In that case mirror both tab folds and solve the same clearance constraints.
  if (mode==='slot') for (const reverse of [false,true]) {
    if (reverse) {
      if (Number.isFinite(best)) break;
      down.negate();
    }
    for(let degrees=-88;degrees<=88;degrees+=2) {
      const dir=vertical.clone().applyAxisAngle(ey,degrees*Math.PI/180);
      if (dir.z >= 0) continue;
      if (reverse) dir.negate();
      const det=ey.y*dir.z-ey.z*dir.y;
      if (Math.abs(det)<1e-8) continue;
      const normal=ey.clone().cross(dir), cosine=Math.abs(normal.dot(mirrorNormal));
      for(const station of [nominalStation,span*.23,span*.48,span*.62,span*.77]) {
        for(const height of [span*.36,(span-station)*.91,(span-station)*.56,(span-station)*.28]) {
          if(station+height>span*.99)continue;
          const dz=ey.z*station+down.z*height/2, dy=ey.y*station+down.y*height/2;
          const y0=(dy*dir.z-dz*dir.y)/det, yd=-ex.z*dir.y/det;
          const h0=(ey.y*dz-ey.z*dy)/det, hd=ey.y*ex.z/det;
          const pitch0=2*base.x+ey.x*(station+y0)+down.x*height/2+dir.x*h0;
          const pitchSlope=ex.x+ey.x*yd+dir.x*hd;
          let lo=minReach,hi=4*s;
          const atLeast=(intercept:number,slope:number,min:number)=>{
            if(slope>1e-9)lo=Math.max(lo,(min-intercept)/slope);
            else if(slope< -1e-9)hi=Math.min(hi,(min-intercept)/slope);
            else if(intercept<min)hi=-1;
          };
          atLeast(y0,yd,skirtHalf+.01*span);
          atLeast(-y0,-yd,skirtHalf-span*.99);
          atLeast(h0,hd,Math.max(.05*span,.6*slotWidth));
          atLeast(pitch0,pitchSlope,2*extent+slotWidth*.25);
          if(lo>hi) continue;
          const depth=h0+hd*lo;
          const cost=100*Math.max(0,cosine-Math.cos(80*Math.PI/180))+
            (1-Math.abs(normal.x))*2+.12*lo/span+.04*depth/span+
            .14*Math.abs(station-nominalStation)/span+.09*Math.abs(height-2*depth)/span;
          if(cost<best) {
            best=cost;skirtDown=dir;skirtY=y0+yd*lo;skirtHeight=2*depth;
            yLock=station;finH=height;dLock=lo;
          }
        }
      }
    }
  }
  const stemEnd=s+dLock-slotWidth/2, noseStart=stemEnd+slotWidth;
  const noseEnd=noseStart+.09*span, relief=(stemEnd-s)*.18;
  const finRoot=edgeMap(v(s+dLock,yLock)).addScaledVector(down,finH/2);
  const points: Vector2[] = [], folded: Vector3[] = [], faces: number[] = [];
  const outer: Vector2[] = [], holes: Vector2[][] = [], circles: Circle2D[] = [], scores: Line2D[] = [];
  const indices = new Map<string, number>();
  let labelBox: OrigamiLabelBox = { center: v(0,0), halfHeight: h ? 0 : .13*s };
  const rotate = (p: Vector2, k: number) => symmetry(p.x,p.y,2*k);
  function rotate3(p: Vector3, k: number) {
    const xy = symmetry(p.x,p.y,2*k);
    return new Vector3(xy.x,xy.y,p.z);
  }
  const score = (p: Vector2,q: Vector2) => scores.push({x1:p.x,y1:p.y,x2:q.x,y2:q.y});
  function polygon(loop: Vector2[], map: (p: Vector2)=>Vector3, k: number, punch?: Circle2D, label = false) {
    const ring = punch ? Array.from({length:16},(_,i)=>v(punch.cx+punch.r*Math.cos(i*Math.PI/8),
      punch.cy+punch.r*Math.sin(i*Math.PI/8))) : [];
    if (punch) {
      const center = rotate(v(punch.cx,punch.cy),k);
      circles.push({cx:center.x,cy:center.y,r:punch.r});
    }
    const polygonPoints = [...loop,...ring];
    const ids = polygonPoints.map(p=>{
      const xy = rotate(p,k), key = xy.x.toFixed(9)+','+xy.y.toFixed(9);
      let id = indices.get(key);
      if (id === undefined) { id=points.push(xy)-1; folded.push(rotate3(map(p),k)); indices.set(key,id); }
      return id;
    });
    for (const [a,b,c] of ShapeUtils.triangulateShape(loop,ring.length?[ring]:[])) {
      faces.push(ids[a],ids[b],ids[c]);
      if (label && h) {
        const box = triangleLabelBox(polygonPoints[a],polygonPoints[b],polygonPoints[c]);
        if (box.halfHeight>labelBox.halfHeight) labelBox=box;
      }
    }
  }
  const skirtMap = (p: Vector2) => edgeMap(v(s,p.y)).addScaledVector(skirtDown,p.x-s);
  const finMap = (p: Vector2) => {
    const q=edgeMap(v(p.x,yLock)).addScaledVector(down,-p.y-yLock);
    q.y *= -1;
    return q;
  };
  const skirtRoot = skirtMap(v(s+skirtHeight/2,skirtY));
  const reflectedFin = finRoot.clone(); reflectedFin.y *= -1;
  let pitch = skirtRoot.x+reflectedFin.x;
  const flangeDepth = span*.22, eyeInset = Math.min(span*.12,(s-a)*.24,5.5);
  const flangeUp = vertical.clone().negate();
  const thickness = params.thickness ?? 1;
  const seamGap = Math.max(1.2, thickness * .6);
  const hardwareSites = new Map<Vector3, HardwareSite>();
  const sites = [];
  for (let k=0;k<4;k++) {
    const rim: Vector2[] = [];
    const anchors: Vector3[] = [];
    function hardwareAnchor(contact: Vector3, hole: Vector3, sign: number, radius: number, normal: Vector3) {
      const orient = (q: Vector3) => rotate3(new Vector3(q.x, sign*q.y, q.z), k);
      const anchor = orient(contact);
      hardwareSites.set(anchor, {point:orient(hole), normal:orient(normal), outward:orient(flangeUp),
        radius, rimDistance:flangeDepth/2});
      anchors.push(anchor);
    }
    for (const sign of [-1,1]) {
      const sym = (p: Vector2) => v(p.x,sign*p.y);
      const map = (fn: typeof fold.inner) => (p: Vector2) => {
        const q=fn(sym(p)); q.y*=sign; return q;
      };
      const hinge = (p: Vector2,q: Vector2) => score(rotate(sym(p),k),rotate(sym(q),k));
      const junction = star?v(a,0):v(a,a), corner=v(s,s), end=v(s,span);
      const edge: Vector2[] = [], trace: Vector2[] = [];
      let eye: Circle2D|undefined;
      if (mode==='slot' && sign<0) {
        const y=yLock, t=y-stemW;
        edge.push(v(s,t),v(s,y));
        const stem=[v(s,t),v(stemEnd,t),v(stemEnd,y),v(s+relief,y),v(s,y)];
        const fin=[v(s+relief,y),v(stemEnd,y),v(stemEnd,y+finH/2),v(noseStart,y+finH/2),
          v(noseStart,y),v(noseEnd,y),v(noseEnd,y+finH),v(s+relief,y+finH)];
        polygon(stem.map(sym),map(edgeMap),k);
        polygon(fin.map(sym),finMap,k);
        hinge(v(s+relief,y),v(stemEnd,y));
        trace.push(stem[0],stem[1],...fin.slice(1),fin[0],stem[4]);
        anchors.push(rotate3(reflectedFin,k));
      } else if (mode!=='cord') {
        const slot=mode==='slot', y=slot?skirtY:yLock, bottom=slot?skirtHeight:flangeDepth;
        const w=slot?skirtHalf:span*.15;
        const flap=[v(s,y-w),v(s+bottom,y-w)];
        if(slot) flap.push(v(s+bottom,y-slotWidth/2),v(s+bottom/2,y-slotWidth/2),
          v(s+bottom/2,y+slotWidth/2),v(s+bottom,y+slotWidth/2));
        flap.push(v(s+bottom,y+w),v(s,y+w));
        const flangeMap = (p:Vector2)=>edgeMap(v(s,p.y)).addScaledVector(flangeUp,p.x-s);
        const r=Math.min(1.5,w*.65,bottom*.32);
        polygon(flap.map(sym),map(slot?skirtMap:flangeMap),k,slot?undefined:{cx:s+bottom/2,cy:sign*y,r});
        const root=slot?skirtRoot:flangeMap(v(s+bottom/2,y));
        if (slot) anchors.push(rotate3(new Vector3(root.x,sign*root.y,root.z),k));
        else hardwareAnchor(root.clone().add(new Vector3(thickness/2,0,0)),root,sign,r,ey.clone().cross(flangeUp).normalize());
        edge.push(flap[0],flap[flap.length-1]);trace.push(...flap);hinge(edge[0],edge[1]);
      } else {
        const center=v(s-eyeInset,yLock), root=edgeMap(center);
        eye={cx:center.x,cy:sign*center.y,r:Math.min(1.4,eyeInset*.55)};
        const contact=edgeMap(v(s,yLock));
        contact.x+=seamGap/2;
        hardwareAnchor(contact,root,sign,eye.r,down.clone().negate());
      }
      const aperture = h?[v(h,h)]:[];
      const inner = star?[v(h,0),junction,corner,...aperture]:[v(h,0),v(s,0),...edge,end,junction,...aperture];
      const outside = star?[junction,v(s,0),...edge,corner]:[junction,end,corner];
      polygon(inner.map(sym),map(fold.inner),k,star?undefined:eye,k===0&&sign===1);
      polygon(outside.map(sym),map(fold.outer),k,star?eye:undefined,k===0&&sign===1);
      hinge(junction,star?corner:end);
      if(sign===1) {hinge(v(h,0),star?junction:v(s,0));if(star)hinge(junction,v(s,0));}
      if(sign===1) {hinge(v(h,h),star?corner:junction);if(!star)hinge(junction,corner);}
      const path=[v(s,0),...trace,...(!star?[end]:[]),corner].map(sym);
      if(sign<0)rim.push(...path.reverse());else rim.push(...path.slice(1,-1));
    }
    outer.push(...rim.map(p=>rotate(p,k)));
    const pair={left:anchors[0],right:anchors[1]};
    sites.push({arm:pair,portal:pair});
    if(mode!=='slot' && k===0) pitch=2*pair.left.x;
  }
  if(h)holes.push([v(-h,-h),v(-h,h),v(h,h),v(h,-h)]);
  return {mesh:{points,faces},folded,outer,holes,circles,scores,radius,holeRadius:h,labelBox,sites,hardwareSites,
    pitchFactor:pitch/radius,twist:0};
}
