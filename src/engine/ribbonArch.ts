import { BufferGeometry, CylinderGeometry, Matrix4, Vector2, Vector3 } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RIBBON_ARCH_TINT_PRESETS } from '../data/presets';
import type { DesignState, LaserPart2D, Part3DMeshData, RibbonArchConfig, RibbonArchMetrics } from '../types/design';
import { meshPart, newLaserPart, normalizePart, thickenSheet } from './geometry';

const tau = 2 * Math.PI;
const radians = Math.PI / 180;
const at = (p: Vector2, d: Vector2, x: number) => p.clone().addScaledVector(d, x);
const normal = (d: Vector2) => new Vector2(d.y, -d.x);
const clamp = (x: number, limit: number) => Math.max(-limit, Math.min(x, limit));

// The short straight bearing at an extremum seats BOTH legs, even on tight bends.
// A key occurs on exactly two skins. A reversing layer can bear on both neighbours
// at the same angle but at two distinct stations across its width.
interface Pad { p: Vector2; d: Vector2; half: number; keys: string[] }
interface Sample { p: Vector2; pad?: Pad }
interface Piece { points: Sample[]; layer: number }
interface Seat { part: LaserPart2D; x: number; p: Vector3; d: Vector3; n: Vector3 }
interface Joint { a: Seat; b: Seat; splice: boolean }
const left = (v: Pad) => at(v.p, v.d, -v.half);
const right = (v: Pad) => at(v.p, v.d, v.half);

function arc(a: Vector2, da: Vector2, b: Vector2, db: Vector2): Sample[] {
  // Cubic Hermite in Bezier form. Match unit tangents (C1 in arc length);
  // concentrate samples at the shoulders where the radius is smallest.
  const length = a.distanceTo(b);
  const h = length * .39;
  const c = at(a, da, h), d = at(b, db, -h);
  const count = Math.max(24, Math.ceil(Math.sqrt(length) * 6));
  const samples: Sample[] = [];
  for (let i = 1; i <= count; i++) {
    const u = (1 - Math.cos(Math.PI * i / count)) / 2, v = 1 - u;
    samples.push({ p: a.clone().multiplyScalar(v ** 3).addScaledVector(c, 3*v*v*u)
      .addScaledVector(d, 3*v*u*u).addScaledVector(b, u ** 3) });
  }
  return samples;
}

function lengthOf(points: Sample[]) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += points[i].p.distanceTo(points[i-1].p);
  return total;
}

function padPoints(pad: Pad): Sample[] {
  return pad.half ? [{ p: left(pad) }, { p: pad.p, pad }, { p: right(pad) }] : [{ p: pad.p, pad }];
}

// A lap replaces part of a bend. Its two straight leaves are offset by ±t/2,
// and each lead-in joins the corresponding leaf tangentially. No doubled skin
// occupying the same volume, and no fictitious stock outside the 3D strip.
function gap(a: Pad, b: Pad, key: string, lap: number, t: number) {
  const p = right(a), q = left(b), d = q.clone().sub(p).normalize();
  const through = arc(p, a.d, q, b.d);
  const length = lengthOf([{ p }, ...through]);
  if (p.distanceTo(q) < lap + Math.max(7, 4*t) || Math.min(d.dot(a.d),d.dot(b.d)) < .17)
    return { through, length };
  const mid = p.clone().lerp(q, .5), n = normal(d);
  const leaf = (sign: number): Pad => ({ p: at(mid, n, sign*t/2), d, half: lap/2, keys: [key] });
  const before = leaf(1), after = leaf(-1);
  const end = [...arc(p, a.d, left(before), d), ...padPoints(before).slice(1)];
  const start = [...padPoints(after), ...arc(right(after), d, q, b.d)];
  return { through, length, seam: { start, end, prefix: lengthOf(start), suffix: lengthOf([{ p }, ...end]) } };
}

type Gap = ReturnType<typeof gap>;

// Dynamic programming over safe lap locations. Minimise the number of strips
// first, then their length variance. Use the actual two lead-ins in each cost.
function partition(pads: Pad[], gaps: Gap[], first: number, count: number, closed: boolean, limit: number, layer: number) {
  const index = (i: number) => (first + i) % pads.length;
  const seam = (i: number) => gaps[closed ? index(i) : first+i]?.seam;
  const costs = Array(count+1).fill(Infinity), prev = Array(count+1).fill(-1);
  costs[0] = 0;
  for (let i = 0; i < count; i++) {
    if (!Number.isFinite(costs[i])) continue;
    let len = seam(i)?.prefix ?? 0;
    for (let j = i+1; j <= count; j++) {
      len += 2*pads[index(j-1)].half;
      if (len > limit) break;
      const cut = seam(j);
      const total = len + (cut?.suffix ?? 0);
      if ((cut || j === count) && total <= limit) {
        const cost = costs[i] + 1e9 + total*total;
        if (cost < costs[j]) { costs[j] = cost; prev[j] = i; }
      }
      len += gaps[index(j)]?.length ?? 0;
    }
  }
  if (prev[count] < 0) return;
  const cuts = [count];
  while (cuts[0]) cuts.unshift(prev[cuts[0]]);
  return cuts.slice(1).map((end, k): Piece => {
    const start = cuts[k], points = [...(seam(start)?.start ?? [])];
    for (let i = start; i < end; i++) {
      if (i > start) points.push(...gaps[index(i)].through);
      points.push(...padPoints(pads[index(i)]).slice(points.length ? 1 : 0));
    }
    points.push(...(seam(end)?.end ?? []));
    return { points, layer };
  });
}

// Long outer bays may themselves exceed the stock length. Introduce tangent
// stations before planning seams so a single long bay can take multiple laps.
function subdivide(pads: Pad[], closed: boolean, limit: number) {
  const out: Pad[] = [];
  pads.forEach((a,i) => {
    out.push(a);
    if (i === pads.length-1 && !closed) return;
    const b = pads[(i+1)%pads.length], p = right(a), q = left(b);
    const n = Math.ceil(p.distanceTo(q)/(.62*limit));
    if (n < 2) return;
    const samples = arc(p,a.d,q,b.d);
    for (let j = 1; j < n; j++) {
      const k = Math.round(samples.length*Math.acos(1-2*j/n)/Math.PI)-1;
      const d = samples[k+1].p.clone().sub(samples[k-1].p).normalize();
      out.push({p:samples[k].p,d,keys:[],half:0});
    }
  });
  return out;
}

function solve(c: RibbonArchConfig, t: number, step: number, radius: number, limit: number) {
  const { layerCount: layers, waveCount: waves, layerSpacing, waveAmp, profileSwell: swell } = c;
  const tunnel = c.pattern === 'helicalTunnel', canopy = c.pattern === 'archedCanopy';
  const spiral = c.pattern === 'spiralRibbon';
  const span = canopy ? c.archSpanDeg*radians : tau;
  // Odd half-periods per revolution switch a crest into a trough after 2π.
  const m = 2*waves + (spiral ? 1 : 0), pitch = span/(m + (canopy ? 1 : 0));
  const twist = c.layerTwistDeg*radians;
  const advance = clamp(twist, pitch*.24);
  const rise = .55*layerSpacing + .45*waveAmp;
  const half = c.fastenerMode === 'staple' ? c.fastenerSizeMm/2+.65 :
    c.fastenerMode === 'cord' ? c.fastenerSizeMm+1.5 : c.fastenerSizeMm*.82;
  const lap = c.spliceOverlapMm;
  const ranks = [0];
  for (let i = 1; i < layers; i++) {
    // With three overlapping widths an immediate reversal would put the two
    // outer neighbours in the same volume. Use a monotone envelope in that case.
    const slope = .08 + Math.PI*swell*Math.cos(Math.PI*(i-.5)/(layers-1));
    const reverse = tunnel && 2*step > c.stripWidth+.01 && slope < 0;
    ranks.push(ranks[i-1] + (reverse ? -1 : 1));
  }
  const bottom = Math.min(...ranks);
  const level = (h: number) => {
    const k = h-bottom;
    return radius + k*(rise+t) + .62*rise*swell*layers/Math.PI * Math.sin(Math.PI*k/layers);
  };
  const footY = canopy ? -Math.cos(span/2)*level(span > Math.PI ? layers : 0) : 0;
  const pieces: Piece[] = [];
  const all: Pad[] = [];
  for (let k = 0; k < layers; k++) {
    let pads: Pad[] = [];
    const rank = ranks[k];
    for (let j = 0; j < m; j++) {
      const i = k*m+j;
      const high = spiral ? i%2 === 0 : (j+rank)%2 === 0;
      const sign = high ? 1 : -1;
      const h = spiral ? i/m + (high ? 1 : 0) : rank + (high ? 1 : 0);
      const u = (j+1)/(m+1);
      // Center the tunnel's twist between the first ring's crests and troughs.
      // Both sides of a shared bearing still use the same height h and phase.
      const theta = canopy ? Math.PI/2 + (u-.5)*span + Math.sin(Math.PI*u)*advance*Math.sin(h*.85)
        : j*pitch + (tunnel ? h-.5 : h)*advance + Math.PI/2;
      const radial = new Vector2(Math.cos(theta), Math.sin(theta));
      const d = new Vector2(-radial.y, radial.x);
      const phase = theta - h*twist;
      const modulation = tunnel ? (.21*rise*Math.sin(2*phase+.4) + .12*rise*Math.cos(3*phase-.6))*Math.min(1,Math.max(0,1.6*(radial.y+.65)))
        : .09*waveAmp*Math.sin(2*phase)*Math.sin(twist*2);
      const shift = clamp(c.layerShiftY, .42*rise)*(h-bottom);
      const p = radial.clone().multiplyScalar(level(h) + modulation - sign*t/2);
      p.y += footY + (canopy ? Math.sin(Math.PI*u)*shift : shift);
      const keys: string[] = [];
      if (spiral) {
        if (high && j < m-1 && i+m < layers*m) keys.push('J'+i);
        if (!high && j < m-1 && i >= m) keys.push('J'+(i-m));
      } else {
        if (ranks[k-1] === rank+sign) keys.push('J'+k+'-'+j);
        if (ranks[k+1] === rank+sign) keys.push('J'+(k+1)+'-'+j);
      }
      pads.push({ p, d, keys, half: keys.length ? half : 0 });
    }
    if (spiral) { all.push(...pads); continue; }
    if (canopy) {
      const x = level(rank+.5)*Math.sin(span/2);
      const foot = (side: number): Pad => ({ p: new Vector2(side*x,0), d: new Vector2(0,side), half: 0, keys: [] });
      pads.unshift(foot(1)); pads.push(foot(-1));
    }
    pads = subdivide(pads,!canopy,limit);
    const gaps = pads.map((pad,j) => gap(pads[(j+pads.length-1)%pads.length],pad,'S'+k+'-'+j,lap,t));
    if (canopy) delete gaps[0];
    const first = canopy ? 0 : gaps.reduce((best,g,j) =>
      g.seam && (best < 0 || g.length > gaps[best].length) ? j : best, -1);
    if (first < 0) return;
    const parts = partition(pads,gaps,first,pads.length,!canopy,limit,k);
    if (!parts) return;
    pieces.push(...parts);
  }
  if (spiral) {
    const expanded = subdivide(all,false,limit);
    const gaps = expanded.map((pad,j) => gap(expanded[Math.max(0,j-1)],pad,'S'+j,lap,t));
    delete gaps[0];
    for (let k = 0; k < layers; k++) {
      const first = expanded.indexOf(all[k*m]);
      const end = k===layers-1 ? expanded.length : expanded.indexOf(all[(k+1)*m]);
      if (k && !gaps[first].seam) return;
      const parts = partition(expanded,gaps,first,end-first,false,limit,k);
      if (!parts) return;
      pieces.push(...parts);
    }
  }
  return pieces;
}

function mark(c: RibbonArchConfig, part: LaserPart2D, x: number, y: number, splice: boolean) {
  const size = c.fastenerSizeMm;
  const line = (x1: number, y1: number, x2: number, y2: number) => part.scoreLines.push({ x1, y1, x2, y2 });
  if (splice) {
    const edge = x < part.width/2 ? c.spliceOverlapMm : part.width-c.spliceOverlapMm;
    line(edge, .4, edge, c.stripWidth-.4);
  }
  if (c.fastenerMode === 'staple') {
    line(x-size/2,y,x+size/2,y);
    for (const a of [x-size/2,x+size/2]) line(a,y-.8,a,y+.8);
  } else {
    const r = size/2, reach = Math.min(c.stripWidth/2, y, c.stripWidth-y, r+.65);
    const offsets = c.fastenerMode === 'rivet' ? [0] : [-r-1,r+1];
    for (const offset of offsets) {
      const cx = x+offset;
      part.cutCircles.push({ cx, cy: y, r });
      line(cx-reach,y,cx+reach,y);
      line(cx,y-reach,cx,y+reach);
    }
  }
}

// Build one reusable fastener in local coordinates. X follows the strip,
// Y is the stack normal and the contact plane is Y=0.
function hardware(c: RibbonArchConfig, t: number, overlap: number) {
  const size = c.fastenerSizeMm, rods: CylinderGeometry[] = [];
  function pin(x: number, y: number, a: number, b: number, r: number) {
    const rod = new CylinderGeometry(r,r,Math.hypot(a-x,b-y),10);
    rod.rotateZ(Math.atan2(x-a,b-y)).translate((x+a)/2,(y+b)/2,0);
    rods.push(rod);
  }
  if (c.fastenerMode === 'rivet') {
    const cap = Math.min(size*.83,overlap/2);
    pin(0,-t,0,t,size*.46);
    for (const s of [-1,1]) pin(0,s*t,0,s*(t+.48),cap);
  } else {
    const cord = c.fastenerMode === 'cord';
    const r = cord ? size*.23 : .28, x = cord ? size/2+1 : size/2, y = t+r;
    pin(-x-r,y,x+r,y,r);
    for (const s of [-1,1]) {
      pin(s*x,-y,s*x,y,r);
      if (!cord) pin(s*x,-y,s*(x-1.85),-y-.24,r);
    }
    if (cord) pin(-x-r,-y,x+r,-y,r);
  }
  const result = mergeGeometries(rods);
  rods.forEach(g => g.dispose());
  return result;
}

// Move the window center in 0.5 mm steps along the neutral line so a tight
// bend between two sample stations isn't lost to the phase of the sampling.
const bendStepMm = .5;
function sampleByLength(points: Sample[]) {
  const samples = [points[0].p];
  let travelled = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i-1].p, b = points[i].p;
    const length = a.distanceTo(b);
    if (!length) continue;
    while (samples.length * bendStepMm <= travelled + length) {
      samples.push(a.clone().lerp(b, (samples.length * bendStepMm - travelled) / length));
    }
    travelled += length;
  }
  return samples;
}

function bendRadius(samples: Vector2[], halfSpanMm: number) {
  const stride = Math.round(halfSpanMm / bendStepMm);
  let min = Infinity;
  for (let i = stride; i + stride < samples.length; i++) {
    const a = samples[i-stride], b = samples[i], c = samples[i+stride];
    const area2 = Math.abs((b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x));
    if (area2 > 1e-8) min = Math.min(min, a.distanceTo(b)*b.distanceTo(c)*c.distanceTo(a)/(2*area2));
  }
  return min;
}

export function generateRibbonArch(state: DesignState) {
  const t = state.material.thickness;
  const c = { ...state.ribbonArch };
  const staple = c.fastenerMode === 'staple';
  c.fastenerSizeMm = staple ? Math.max(6,Math.min(12,c.fastenerSizeMm)) : Math.max(1.6,Math.min(4,c.fastenerSizeMm));
  const { layerCount, stripWidth: w } = c;
  const spiral = c.pattern === 'spiralRibbon';
  const standing = c.pattern === 'helicalTunnel' || c.pattern === 'archedCanopy';
  const axis = standing ? new Vector3(0,0,1) : new Vector3(0,1,0);
  const world = (p: Vector2) => standing ? new Vector3(p.x,p.y,0) : new Vector3(p.x,0,-p.y);
  const step = Math.min(c.axialStep, .65*w, w-Math.max(4,staple ? 0 : c.fastenerSizeMm+1));
  const limit = Math.min(c.maxStripLength, Math.max(state.material.bedWidth,state.material.bedHeight));
  c.spliceOverlapMm = Math.max(c.spliceOverlapMm, staple ? c.fastenerSizeMm+2 :
    c.fastenerMode === 'cord' ? 2*c.fastenerSizeMm+4 : 0);
  const lap = c.spliceOverlapMm;
  // Increase the envelope only when a full lap won't fit between bearings.
  // Avoid a sharp kink or cutting through a fastener to meet a nominal radius.
  let radius = c.innerRadius;
  let parts: Piece[] | undefined;
  const stockLimit = Math.max(200,limit)*(spiral && step ? .99 : 1);
  for (let attempt = 0; attempt < 50 && !parts; attempt++) {
    parts = solve(c,t,step,radius,stockLimit);
    if (!parts) radius += Math.max(4,radius*.09);
  }
  if (!parts) throw new Error('弯带无法排料，请增大单条限长或减少波数。');

  // For a rising spiral, rotate the rectangle in the unrolled (arc, height)
  // plane. A shear of the end sections would change the cut length and width.
  const lengths = parts.map(p => lengthOf(p.points));
  let maxRun = 0;
  if (spiral && step) {
    const distances = new Map<string,number>();
    let s = 0;
    for (const { points } of parts) {
      points.forEach(({p,pad},j) => {
        if (j) s += p.distanceTo(points[j-1].p);
        for (const key of pad?.keys ?? []) {
          if (distances.has(key)) maxRun = Math.max(maxRun, s-distances.get(key)!);
          distances.set(key,s);
        }
      });
      s -= lap;
    }
  }
  const slope = maxRun ? step/maxRun : 0;
  const cos = 1/Math.hypot(1,slope), sin = slope*cos;
  const tint = RIBBON_ARCH_TINT_PRESETS.find(v => v.id === c.tint)?.color;
  const parts2D: LaserPart2D[] = [], parts3D: Part3DMeshData[] = [];
  const seats = new Map<string,Seat>(), joints: Joint[] = [];
  const serial = Array(layerCount).fill(0);
  const metrics: RibbonArchMetrics = { layerCount, stripCount: parts.length, jointCount: 0, spliceCount: 0,
    totalLengthMm: 0, minBendRadiusMm: Infinity, minLocalBendRadiusMm: Infinity, overlapWidthMm: w, maxJointGapMm: 0 };
  let origin = 0;
  parts.forEach(({ points, layer }, i) => {
    const stepIndex = layer+1;
    const sequence = serial[layer]++;
    const id = 'RA-L'+stepIndex+(sequence >= 26 ? String.fromCharCode(96+Math.floor(sequence/26)) : '')+
      String.fromCharCode(97+sequence%26);
    const flat = newLaserPart(id,'STRIP',stepIndex);
    const trim = lap*(1-cos)/2;
    const startTrim = i ? trim : 0;
    const endTrim = i < parts.length-1 ? trim : 0;
    const length = (lengths[i]-startTrim-endTrim)/cos;
    flat.cutPolygons.push([{x:0,y:0},{x:length,y:0},{x:length,y:w},{x:0,y:w}]);
    parts2D.push(normalizePart(flat));
    metrics.totalLengthMm += length;
    const samples = sampleByLength(points);
    // A 30 mm span includes the straight pad and shoulders. The 5 mm check
    // separately protects the craft warning against tight local returns.
    metrics.minBendRadiusMm = Math.min(metrics.minBendRadiusMm, bendRadius(samples, 15));
    metrics.minLocalBendRadiusMm = Math.min(metrics.minLocalBendRadiusMm, bendRadius(samples, 2.5));
    const vertices: Vector3[] = [], faces: number[] = [];
    let s = 0;
    points.forEach(({p,pad},j) => {
      if (j) s += p.distanceTo(points[j-1].p);
      const center = world(p).addScaledVector(axis,spiral ? (origin+s)*slope : (layer-(layerCount-1)/2)*step);
      const tangent = world(pad?.d ?? points[Math.min(j+1,points.length-1)].p.clone()
        .sub(points[Math.max(0,j-1)].p).normalize());
      for (const y of [-w/2,w/2]) {
        const ds = !j ? startTrim-y*sin : j===points.length-1 ? -endTrim-y*sin : 0;
        vertices.push(center.clone().addScaledVector(tangent,ds).addScaledVector(axis,y/cos+ds*slope));
      }
      const a = 2*j;
      if (j) faces.push(a-2,a,a+1,a-2,a+1,a-1);
      for (const key of pad?.keys ?? []) {
        const seat = { part: flat, x: (s-startTrim)/cos, p: center, d: tangent,
          n: tangent.clone().cross(axis).normalize() };
        const other = seats.get(key);
        if (!other) seats.set(key,seat);
        else {
          seats.delete(key);
          joints.push({ a: other, b: seat, splice: key.startsWith('S') });
        }
      }
    });
    origin += s-lap;
    const g = thickenSheet(vertices,faces,t);
    g.userData.flatAreaMm2 = length*w;
    g.userData.ribbonRadius = radius;
    g.userData.ribbonLap = lap;
    const mesh = meshPart(id,'STRIP',stepIndex,g);
    if (tint) mesh.accentTint = tint;
    const radial = new Vector3(...mesh.centroid).projectOnPlane(axis).normalize();
    mesh.explodeDir = radial.multiplyScalar(.6).addScaledVector(axis, 2*layer/(layerCount-1)-1).normalize().toArray();
    parts3D.push(mesh);
  });
  if (seats.size) throw new Error('弯带接点未配对');
  const template = c.showFasteners ? hardware(c,t,w-step) : null;
  const groups = new Map<number,BufferGeometry[]>();
  const counts = new Map<LaserPart2D,number>();
  for (const {a,b,splice} of joints) {
    const delta = b.p.clone().sub(a.p);
    const dz = delta.dot(axis);
    const sign = Math.sign(delta.dot(a.n));
    const mid = a.p.clone().lerp(b.p,.5);
    // Measure the separation on the facing skins, including tangential error.
    const gap = delta.addScaledVector(axis,-dz).addScaledVector(a.n,-sign*t/2).addScaledVector(b.n,-sign*t/2);
    metrics.maxJointGapMm = Math.max(metrics.maxJointGapMm,gap.length());
    if (splice) metrics.spliceCount++;
    else {
      metrics.jointCount++;
      metrics.overlapWidthMm = Math.min(metrics.overlapWidthMm,w-Math.abs(dz)*cos);
    }
    for (const seat of [a,b]) {
      const dy = (seat===a ? 1 : -1)*dz*cos/2;
      mark(c,seat.part,seat.x+dy*slope,w/2+dy,splice);
      if (!splice) counts.set(seat.part,(counts.get(seat.part) ?? 0)+1);
    }
    if (template) {
      const dir = a.d.clone().multiplyScalar(cos).addScaledVector(axis,sin);
      const matrix = new Matrix4().makeBasis(dir,a.n,dir.clone().cross(a.n)).setPosition(mid);
      const level = Math.max(a.part.stepIndex,b.part.stepIndex);
      if (!groups.has(level)) groups.set(level,[]);
      groups.get(level)!.push(template.clone().applyMatrix4(matrix));
    }
  }
  template?.dispose();
  for (const [level,geometries] of groups) {
    const group = meshPart('RA-F'+level,'RIVET',level,mergeGeometries(geometries));
    group.hardwareKind = c.fastenerMode === 'cord' ? 'cord' : 'metal';
    group.accentTint = group.hardwareKind === 'metal' ? '#495565' : '#C24322';
    group.explodeDir = parts3D.find(p => p.stepIndex === level)!.explodeDir;
    parts3D.push(group);
    geometries.forEach(g => g.dispose());
  }
  for (const part of parts2D) {
    const text = part.id+' · '+w+'×'+Number(part.width.toFixed(2))+'mm · '+(counts.get(part) ?? 0)+'接点';
    part.engraveTexts.push({ x: lap+1, y: .7, text, size: Math.min(2.5,w*.15,(part.width-2*lap-2)/text.length) });
  }
  return { parts2D, parts3D, ribbonArchMetrics: metrics };
}
