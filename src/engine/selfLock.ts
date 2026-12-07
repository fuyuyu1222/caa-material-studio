import { ShapeUtils, Vector2, Vector3 } from 'three';
import { isOrigamiPattern, resolveSelfLockJoinMode } from '../types/design';
import type {
  DesignState,
  LaserPart2D,
  ModuleTierSummary,
  Part3DMeshData,
  SelfLockJointFit,
  SelfLockJoinMode,
  SelfLockPattern,
} from '../types/design';
import { seamHardware, type HardwareSite } from './joinHardware';
import { bounded, meshPart, newLaserPart, normalizePart, thickenSheet } from './geometry';
import { buildOrigamiUnit, origamiMinimumRadius, type OrigamiLabelBox } from './selfLockOrigami';
import { createSurfaceEvaluator, type SurfaceEvaluator } from './surfaces';

const TIER_COLORS = ['#2546F0', '#0D9488', '#D97706', '#7C3AED', '#DC2626'];

interface UnitSculptParams {
  thickness: number;
  pattern: SelfLockPattern;
  joinMode: SelfLockJoinMode;
  radius: number;
  slotWidth: number;
  archLift: number;
  armWidth: number;
  waistCurve: number;
  slitDepth: number;
  apertureRatio: number;
}

interface Unit2DSpec {
  mesh: CurvedMesh;
  circles: LaserPart2D['cutCircles'];
  outer: Vector2[];
  holes: Vector2[][];
  scores: LaserPart2D['scoreLines'];
  radius: number;
  holeRadius: number;
  sites: JointSites[];
  hardwareSites: Map<Vector3, HardwareSite>;
  pitchFactor: number;
  twist: number;
}

interface SurfaceCell {
  pos: Vector3;
  normal: Vector3;
  axisX: Vector3;
  axisY: Vector3;
  idealRadius: number;
  rowOrder: number;
  rowSign: number;
}

export interface SelfLockGenerationResult {
  parts2D: LaserPart2D[];
  parts3D: Part3DMeshData[];
  moduleTiers: ModuleTierSummary[];
  jointFit?: SelfLockJointFit;
}

function polar(r: number, a: number): Vector2 {
  return new Vector2(r * Math.cos(a), r * Math.sin(a));
}

function regularPolygon(sides: number, r: number, phase = 0, cw = false): Vector2[] {
  return Array.from({ length: sides }, (_, i) => {
    const a = phase + (cw ? -1 : 1) * ((Math.PI * 2 * i) / sides);
    return polar(r, a);
  });
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

interface FlangeStation {
  crease: number;
  outward: Vector2;
  offsets: { index: number; distance: number }[];
}

interface CurvedMesh {
  points: Vector2[];
  faces: number[];
  strips: FlangeStation[];
}

function bisect(lo: number, hi: number, below: (t: number) => boolean) {
  for (let i = 0; i < 42; i++) {
    const mid = (lo + hi) / 2;
    if (below(mid)) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

interface CurveSample { t: number; p: Vector2 }

function intersectCurves(a: CurveSample[], b: CurveSample[]) {
  for (let i = 1; i < a.length; i++) {
    const u = a[i].p.clone().sub(a[i - 1].p);
    for (let j = 1; j < b.length; j++) {
      const v = b[j].p.clone().sub(b[j - 1].p);
      const det = u.cross(v);
      if (Math.abs(det) < 1e-12) continue;
      const delta = b[j - 1].p.clone().sub(a[i - 1].p);
      const x = delta.cross(v) / det, y = delta.cross(u) / det;
      if (x >= 0 && x <= 1 && y >= 0 && y <= 1) {
        return { lock: a[i - 1].t + x * (a[i].t - a[i - 1].t), cheek: b[j - 1].t + y * (b[j].t - b[j - 1].t) };
      }
    }
  }
}

function solveJointGeometry(N: number, R: number, width: number, slitDepth: number,
  frame: (t: number) => { crease: Vector3; direction: Vector3 },
  sin: number) {
  const step = 2 * Math.PI / N, origin = new Vector2();
  const target = N === 3 ? .85 : .80;
  const portal = frame(.5), bottom = portal.crease.z + width * portal.direction.z;
  let lead = bisect(0, .45, t => frame(t).crease.x > target * R), trail = 1 - lead;
  let cheekLo = .4, cheekHi = .6, center = new Vector2();
  const depths = () => {
    const roof = Math.min(frame(lead).crease.z, frame(trail).crease.z);
    const flat = sin < .15 || roof <= bottom + .02 * R;
    const z = bottom + clamp(.50 + (.26 - slitDepth) * .65, .35, .65) * (roof - bottom);
    const distance = (t: number, height: number) => {
      const { crease, direction } = frame(t);
      return (height - crease.z) / direction.z;
    };
    const middle = flat ? .56 * width : clamp(distance(.5, z), .34 * width, .78 * width);
    const bridge = flat ? .24 * width : clamp(distance(.5, roof + .012 * R), .14 * width, middle - .12 * width);
    const lockDepth = (t: number) => flat ? middle : clamp(distance(t, z + .004 * R), .18 * width, .78 * width);
    return { z, flat, middle, bridge, leadDepth: lockDepth(lead), trailDepth: lockDepth(trail) };
  };
  const grid = Array.from({ length: 81 }, (_, i) => ({ t: i / 80, ...frame(i / 80) }));
  let change = Infinity;
  for (let iter = 0; iter < 12 && change > 1e-10; iter++) {
    const { z, flat, middle } = depths();
    const midline = ({ crease, direction }: ReturnType<typeof frame>) => {
      const d = flat ? middle : (z - crease.z) / direction.z;
      return new Vector2(crease.x + d * direction.x, crease.y + d * direction.y);
    };
    const curve = grid.map(s => ({ t: s.t, p: midline(s) }));
    const rotate = ({ t, p }: CurveSample, angle: number) => ({ t, p: p.clone().rotateAround(origin, angle) });
    const leading = curve.filter(s => s.t <= .45);
    const trailing = curve.filter(s => s.t >= .55).reverse().map(s => rotate(s, -step));
    const receiver = curve.filter(s => s.t >= .12 && s.t <= .88).map(s => rotate(s, step));
    const midpoint = rotate(curve[40], step).p;
    let found = false;
    for (let k = 0; k <= (N === 3 ? 0 : 14); k++) {
      center = new Vector2(R * (target - .005 * k), 0).sub(midpoint);
      const wall = receiver.map(({ t, p }) => ({ t, p: p.clone().add(center) }));
      const a = intersectCurves(leading, wall), b = intersectCurves(trailing, wall);
      if (!a || !b) continue;
      // Polish the segment intersections on the smooth walls used to fold the mesh.
      for (const [hit, angle] of [[a, 0], [b, -step]] as const) {
        const point = (t: number, rotation: number) => midline(frame(t)).rotateAround(origin, rotation);
        for (let n = 0; n < 3; n++) {
          const p = point(hit.lock, angle), q = point(hit.cheek, step);
          const u = point(hit.lock + 1e-6, angle).sub(p).multiplyScalar(1e6);
          const v = point(hit.cheek + 1e-6, step).sub(q).multiplyScalar(1e6);
          const delta = q.add(center).sub(p), det = u.cross(v);
          if (Math.abs(det) < 1e-12) break;
          hit.lock += delta.cross(v) / det;
          hit.cheek += delta.cross(u) / det;
        }
      }
      if (a.lock <= 0 || b.lock >= 1 || a.lock >= a.cheek || b.cheek >= b.lock) continue;
      if (N === 4 && (a.lock < .08 || b.lock > .92)) continue;
      const next = N === 3 ? (a.lock + 1 - b.lock) / 2 : a.lock;
      change = Math.max(Math.abs(lead - next), Math.abs(trail - b.lock));
      lead = next;
      trail = N === 3 ? 1 - lead : b.lock;
      cheekLo = Math.min(a.cheek, b.cheek);
      cheekHi = Math.max(a.cheek, b.cheek);
      if (N === 3) {
        cheekLo = (cheekLo + 1 - cheekHi) / 2;
        cheekHi = 1 - cheekLo;
      }
      found = true;
      break;
    }
    if (!found) return undefined;
  }
  return { lead, trail, cheekLo, cheekHi, ...depths(), pitchFactor: center.length() / R,
    twist: N === 3 ? 0 : Math.atan2(-center.y, center.x) };
}

function curvedUnitProfile(params: UnitSculptParams) {
  const { radius: R, armWidth, waistCurve, slotWidth, slitDepth } = params;
  const N: 3 | 4 = params.pattern === 'tripodShell' ? 3 : 4;
  const angleStep = 2 * Math.PI / N;
  const beta = angleStep / 2;
  const halfW = R * (N === 3 ? clamp(armWidth * .44, .08, .17) : .037 + .09 * armWidth);
  const waistRadius = R * clamp((N === 3 ? .56 : .60) - waistCurve * .34, .24, .48);
  const flangeW = R * clamp(.18 + armWidth * .26, .20, .28);
  const tipX = Math.sqrt(R * R - halfW * halfW);
  const sag = tipX * Math.cos(beta) + halfW * Math.sin(beta) - waistRadius;
  const span = tipX * Math.sin(beta) - halfW * Math.cos(beta);
  function section(t: number) {
    const q = 2 * t - 1;
    if (N === 4) {
      // A circular fillet joins the axial arm wall to the diagonal portal.
      // Its radius exceeds the skirt so the developed lip remains regular.
      const fillet = flangeW + .03 * R;
      const intercept = Math.SQRT2 * halfW;
      const waist = .22 * R + .22 * waistRadius;
      const start = waist - intercept - fillet * Math.tan(Math.PI / 8);
      const y = span * (1.48 * q - .48 * q ** 3), distance = Math.abs(y) - start;
      if (distance <= 0) return { p: new Vector2(waist, y), n: new Vector2(1, 0) };
      const angle = Math.asin(Math.min(Math.SQRT1_2, distance / fillet));
      const x = distance >= fillet * Math.SQRT1_2 ? Math.abs(y) + intercept : waist + fillet * (1 - Math.cos(angle));
      return { p: new Vector2(x, y), n: new Vector2(Math.cos(angle), -Math.sign(y) * Math.sin(angle)) };
    }
    const p = new Vector2(waistRadius + sag * q * q, span * q);
    const n = new Vector2(span, -2 * sag * q).normalize();
    return { p, n };
  }
  const origin = new Vector2();
  const referenceFrame = (lift: number) => {
    const fold = foldedSurface(R, lift);
    const frame = (t: number) => {
      const { p, n } = section(t);
      return fold.frame(p.rotateAround(origin, beta), n.rotateAround(origin, beta));
    };
    return { frame, sin: fold.sin };
  };
  const { frame, sin } = referenceFrame(params.archLift);
  const deployed = referenceFrame(22);
  // An open sheet may not yet reach the mating wall. Retain the deployed
  // stations until the current fold admits two intersections.
  const joint = solveJointGeometry(N, R, flangeW, slitDepth, frame, sin)
    ?? solveJointGeometry(N, R, flangeW, slitDepth, deployed.frame, deployed.sin)!;
  if (sin < .15) {
    joint.flat = true;
    joint.bridge = .24 * flangeW;
    joint.middle = joint.leadDepth = joint.trailDepth = .56 * flangeW;
  }
  const { lead, trail, cheekLo, cheekHi } = joint;
  // Measure cut widths and webs on the developed lip, in fabrication units.
  const lip = (t: number) => {
    const { p, n } = section(t);
    return p.addScaledVector(n, flangeW);
  };
  const lipArc = [0];
  let previous = lip(0);
  for (let i = 1; i <= 160; i++) {
    const point = lip(i / 160);
    lipArc.push(lipArc[i - 1] + point.distanceTo(previous));
    previous = point;
  }
  const arc = (t: number) => {
    const i = Math.min(159, Math.floor(t * 160));
    return lipArc[i] + (t * 160 - i) * (lipArc[i + 1] - lipArc[i]);
  };
  const atArc = (length: number) => bisect(0, 1, t => arc(t) < length);
  const clearance = (t: number, cheek: number) =>
    Math.min(arc(t), arc(1) - arc(t), Math.abs(arc(t) - arc(cheek)));
  const room = Math.min(clearance(lead, cheekLo), clearance(trail, cheekHi));
  // Each slit needs half its width on either side and a solid web at the cheek.
  // The joint profile scales uniformly with radius.
  const minimumRadius = R * 1.3 * slotWidth / room;
  return { minimumRadius, N, angleStep, beta, waistRadius, halfW, flangeW, tipX, section, frame, joint, room, arc, atArc };
}

function buildUnit2D(params: UnitSculptParams): Unit2DSpec {
  const { radius: R, apertureRatio, slotWidth } = params;
  const { N, angleStep, beta, waistRadius, halfW, flangeW, tipX, section, frame, joint, room, arc, atArc } = curvedUnitProfile(params);
  const { lead, trail, cheekLo, cheekHi, bridge, middle, leadDepth, trailDepth } = joint;
  const slotted = params.joinMode === 'slot';
  const circles: LaserPart2D['cutCircles'] = [];
  const holeRadii = new Map<number, number>();
  const origin = new Vector2();
  const holeRadius = waistRadius * clamp(apertureRatio * 1.45, 0, .58);
  const holes = holeRadius ? [regularPolygon(N, holeRadius, 0, true)] : [];
  const outer: Vector2[] = [], points: Vector2[] = [], rim: number[] = [];
  const faces: number[] = [], strips: FlangeStation[] = [];
  const scores: Unit2DSpec['scores'] = [];
  const vertex = (p: Vector2) => points.push(p) - 1;
  function quad(a: number, b: number, c: number, d: number) {
    faces.push(a, b, c, a, c, d);
  }
  const half = slotWidth / 2;
  const leadLo = atArc(arc(lead) - half), leadHi = atArc(arc(lead) + half);
  const trailLo = atArc(arc(trail) - half), trailHi = atArc(arc(trail) + half);
  const web = Math.min(Math.max(.8 * slotWidth, .02 * R), room - half);
  const outerOffset = slotWidth / 2 + .014 * R, innerOffset = slotWidth / 2 + .028 * R;
  const outerLo = atArc(Math.max(arc(cheekLo) - outerOffset, Math.min(arc(cheekLo), arc(leadHi) + web)));
  const outerHi = atArc(Math.min(arc(cheekHi) + outerOffset, Math.max(arc(cheekHi), arc(trailLo) - web)));
  const innerLo = Math.min(.47, atArc(arc(cheekLo) + innerOffset));
  const innerHi = Math.max(.53, atArc(arc(cheekHi) - innerOffset));
  const stops = [...new Set([0, leadLo, lead, leadHi, outerLo, cheekLo, innerLo, .5,
    innerHi, cheekHi, outerHi, trailLo, trail, trailHi, 1])].sort((a, b) => a - b);
  const stations = [0];
  for (let j = 1; j < stops.length; j++) {
    const a = stops[j - 1], b = stops[j], count = Math.ceil((b - a) * 40);
    for (let n = 1; n <= count; n++) stations.push(n === count ? b : a + (b - a) * n / count);
  }
  // Interpolate the shared row only through solid material between cutouts.
  const portalDepth = (t: number) => {
    if (joint.flat) return middle;
    const { crease, direction } = frame(t);
    const depth = (joint.z - crease.z) / direction.z;
    const portal = frame(.5);
    const adjustment = middle - (joint.z - portal.crease.z) / portal.direction.z;
    const weight = t <= .5 ? (t - cheekLo) / (.5 - cheekLo) : (cheekHi - t) / (cheekHi - .5);
    return clamp(depth + adjustment * clamp(weight, 0, 1), .18 * flangeW, .90 * flangeW);
  };
  const midDepth = (t: number) => {
    if (t < outerLo) return leadDepth + (portalDepth(outerLo) - leadDepth)
      * clamp((t - leadHi) / (outerLo - leadHi), 0, 1);
    if (t > outerHi) return trailDepth + (portalDepth(outerHi) - trailDepth)
      * clamp((trailLo - t) / (trailLo - outerHi), 0, 1);
    return portalDepth(t);
  };
  // The trailing wall on the oblique joint has the higher roof. Ease the
  // ceiling up toward that cheek while maintaining clearance across the span.
  const highRoof = Math.max(frame(lead).crease.z, frame(trail).crease.z);
  const bridgeDepth = (t: number) => {
    const { crease, direction } = frame(t);
    const ceiling = joint.flat ? bridge : clamp((highRoof + .012 * R - crease.z) / direction.z, .06 * flangeW, bridge);
    return Math.min(ceiling, midDepth(t) * .9);
  };
  const bands = stations.slice(1).map((b, j) => {
    const t = (stations[j] + b) / 2;
    if (!slotted) return [true, true, true];
    return [true, t < outerLo || t > outerHi,
      (t < innerLo || t > innerHi) && (t < leadLo || t > leadHi) && (t < trailLo || t > trailHi)];
  });
  const innerAngles: number[] = [];
  for (let k = 0; k < N; k++) {
    const rotation = k * angleStep + beta;
    rim.push(vertex(polar(tipX, k * angleStep)));
    innerAngles.push(k * angleStep);
    const rows = stations.map((t, j) => {
      const { p, n } = section(t);
      p.rotateAround(origin, rotation);
      n.rotateAround(origin, rotation);
      const crease = vertex(p);
      rim.push(crease);
      const cornerAngle = Math.atan2(halfW, tipX);
      innerAngles.push(N === 4 ? Math.atan2(p.y, p.x) : k * angleStep + cornerAngle + t * (angleStep - 2 * cornerAngle));
      const strip: FlangeStation = { crease, outward: n, offsets: [] };
      strips.push(strip);
      return [crease, ...[bridgeDepth(t), midDepth(t), flangeW].map((distance, level) => {
        const used = (mask?: boolean[]) => mask && (mask[level] || mask[level + 1]);
        if (!used(bands[j - 1]) && !used(bands[j])) return -1;
        const index = vertex(p.clone().addScaledVector(n, distance));
        strip.offsets.push({ index, distance });
        return index;
      })];
    });
    for (let j = 0; j < bands.length; j++) {
      const a = rows[j], b = rows[j + 1];
      const p = points[a[0]], q = points[b[0]];
      scores.push({ x1: p.x, y1: p.y, x2: q.x, y2: q.y });
      if (!slotted) continue;
      bands[j].forEach((solid, level) => {
        if (solid) quad(b[level], a[level], a[level + 1], b[level + 1]);
      });
    }
    const trace = (from: number, to: number, level: number) => {
      const start = stations.indexOf(from), end = stations.indexOf(to), step = start <= end ? 1 : -1;
      for (let j = start; ; j += step) {
        outer.push(points[rows[j][level]]);
        if (j === end) break;
      }
    };
    outer.push(points[rows[0][0]]);
    if (!slotted) {
      trace(0, 1, 3);
      // Each consecutive pair of mating stations owns a separate flange patch.
      // Subdivide between holes so the curved flange retains its sampled bend.
      const contacts = [lead, cheekLo, cheekHi, trail].sort((a,b)=>a-b);
      const spans = contacts.map((t,i) => {
        const left = i ? (contacts[i-1]+t)/2 : 0, right = i+1<contacts.length ? (contacts[i+1]+t)/2 : 1;
        const begin = stations.findIndex(x=>x >= (left+t)/2), end = stations.findIndex(x=>x >= (right+t)/2);
        return {t,begin,end};
      });
      let start = 0;
      for (const {t,begin,end} of spans) {
        for (let j=start;j<begin;j++) quad(rows[j+1][0],rows[j][0],rows[j][3],rows[j+1][3]);
        const patchRows = rows.slice(begin,end+1);
        const loop = [...patchRows.map(r=>r[3]),...patchRows.map(r=>r[0]).reverse()];
        const {p,n}=section(t);
        p.rotateAround(origin,rotation); n.rotateAround(origin,rotation);
        const center=p.clone().addScaledVector(n,flangeW/2);
        const radius=Math.min(1.4,flangeW*.2, ...loop.map((index,i)=>{
          const a=points[index], d=points[loop[(i+1)%loop.length]].clone().sub(a);
          return center.distanceTo(a.clone().addScaledVector(d,clamp(center.clone().sub(a).dot(d)/d.lengthSq(),0,1)))*.55;
        }));
        holeRadii.set(t,radius);
        circles.push({cx:center.x,cy:center.y,r:radius});
        const tangent = new Vector2(-n.y,n.x);
        const ring = regularPolygon(16,radius).map(q=>center.clone().add(q));
        const ids=ring.map(q=>{
          const delta=q.clone().sub(center);
          const crease=vertex(p.clone().addScaledVector(tangent,delta.dot(tangent)));
          const index=vertex(q);
          strips.push({crease,outward:n,offsets:[{index,distance:flangeW/2+delta.dot(n)}]});
          return index;
        });
        const all=[...loop,...ids];
        for(const tri of ShapeUtils.triangulateShape(loop.map(i=>points[i]),[ring])) faces.push(...tri.map(i=>all[i]));
        start=end;
      }
      for(let j=start;j<stations.length-1;j++) quad(rows[j+1][0],rows[j][0],rows[j][3],rows[j+1][3]);
    } else {
      trace(0, leadLo, 3);
      trace(leadLo, leadHi, 2);
      trace(leadHi, innerLo, 3);
      trace(innerLo, outerLo, 2);
      trace(outerLo, outerHi, 1);
      trace(outerHi, innerHi, 2);
      trace(innerHi, trailLo, 3);
      trace(trailLo, trailHi, 2);
      trace(trailHi, 1, 3);
    }
    outer.push(points[rows[rows.length - 1][0]]);
  }

  // Six concentric rows share the exact rim indices with the flange strips.
  let ring = rim;
  const center = holeRadius ? -1 : vertex(new Vector2());
  for (let layer = 5; layer >= (holeRadius ? 0 : 1); layer--) {
    const inner = rim.map((i, j) => {
      const p = points[i];
      const sector = angleStep;
      const angle = Math.atan2(p.y, p.x);
      const offset = ((innerAngles[j] % sector + sector) % sector) - sector / 2;
      const start = holeRadius * Math.cos(sector / 2) / Math.cos(offset);
      const f = layer / 6;
      const innerPoint = p.clone().multiplyScalar(f)
        .addScaledVector(polar(start, innerAngles[j]), 1 - f);
      // A deeply scooped arm can overhang a radial ray near its tip. Narrow the
      // intermediate rings toward the arm axis so each row stays inside the rim.
      const armAngle = Math.round(angle / sector) * sector;
      const across = polar(1, armAngle + Math.PI / 2);
      const tipWeight = clamp((p.length() - waistRadius) / (R - waistRadius), 0, 1);
      if (N === 3) innerPoint.addScaledVector(across, -p.dot(across) * f * (1 - f) * tipWeight);
      return vertex(innerPoint);
    });
    ring.forEach((a, j) => {
      const next = (j + 1) % ring.length;
      quad(inner[j], a, ring[next], inner[next]);
    });
    ring = inner;
  }
  if (!holeRadius) ring.forEach((a, j) => faces.push(center, a, ring[(j + 1) % ring.length]));
  const site = (t: number, distance: number, angle: number) => {
    const { crease, direction } = frame(t);
    return crease.addScaledVector(direction, distance).applyAxisAngle(new Vector3(0, 0, 1), angle);
  };
  const hardwareSites = new Map<Vector3, HardwareSite>();
  const hardwareContact = (t: number, angle: number) => {
    const point = site(t, flangeW/2, angle);
    const outward = site(t, flangeW, angle).sub(point).normalize();
    const tangent = site(t+.00001, flangeW/2, angle).sub(site(t-.00001, flangeW/2, angle));
    const normal = outward.clone().cross(tangent).normalize();
    if (normal.z < 0) normal.negate();
    const cord = params.joinMode === 'cord';
    const contact = cord ? site(t, flangeW, angle) : point.clone();
    const radial = new Vector3(point.x,point.y,0).normalize();
    contact.addScaledVector(radial,(cord ? Math.max(1.2,params.thickness*.6) : params.thickness)/2);
    hardwareSites.set(contact,{point,normal,outward,radius:holeRadii.get(t)!,rimDistance:flangeW/2});
    return contact;
  };
  const lockSite = (t: number, depth: number, angle: number) => {
    const { crease, direction } = frame(t);
    if (!slotted) return hardwareContact(t,angle);
    const contact = joint.flat ? depth : (joint.z - crease.z) / direction.z;
    return site(t, clamp(contact, depth, flangeW), angle);
  };
  const sites = Array.from({ length: N }, (_, k) => ({
    arm: {
      left: lockSite(lead, leadDepth, k * angleStep),
      right: lockSite(trail, trailDepth, (k - 1) * angleStep),
    },
    portal: {
      left: slotted ? site(cheekLo, midDepth(cheekLo), k * angleStep) : hardwareContact(cheekLo,k * angleStep),
      right: slotted ? site(cheekHi, midDepth(cheekHi), k * angleStep) : hardwareContact(cheekHi,k * angleStep),
    },
  }));
  return { outer, holes, circles, scores, radius: R, holeRadius, sites, hardwareSites, pitchFactor: joint.pitchFactor, twist: joint.twist, mesh: { points, faces, strips } };
}

function foldedSurface(R: number, archLift: number) {
  const phi = clamp(archLift / 20, 0, 1) * 82 * Math.PI / 180;
  const sin = Math.sin(phi), shrink = .07 * sin * sin, height = R * .20 * sin;
  const roof = (p: Vector2) => {
    const rn = Math.min(1, p.length() / R);
    const scale = 1 - shrink * rn * rn;
    return new Vector3(p.x * scale, p.y * scale, height * (1 - rn ** 1.85));
  };
  const frame = (p: Vector2, outward: Vector2) => {
    const r = p.length(), rn = r / R;
    const radial = p.clone().divideScalar(r);
    const scale = 1 - shrink * rn * rn;
    const dr = 1 - 3 * shrink * rn * rn;
    const dz = -height / R * 1.85 * rn ** .85;
    const normal = new Vector3(-dz * radial.x, -dz * radial.y, dr).normalize();
    const tangent = new Vector2(-outward.y, outward.x);
    const dot = tangent.dot(radial);
    tangent.multiplyScalar(scale).addScaledVector(radial, (dr - scale) * dot);
    const direction = new Vector3(tangent.x, tangent.y, dz * dot).cross(normal).normalize()
      .multiplyScalar(Math.cos(phi)).addScaledVector(normal, -sin);
    return { crease: roof(p), direction };
  };
  return { roof, frame, sin };
}

function foldCurvedUnit(mesh: CurvedMesh, R: number, archLift: number) {
  const fold = foldedSurface(R, archLift);
  const vertices = mesh.points.map(fold.roof);
  for (const { crease, outward, offsets } of mesh.strips) {
    const { direction } = fold.frame(mesh.points[crease], outward);
    for (const { index, distance } of offsets) {
      vertices[index].copy(vertices[crease]).addScaledVector(direction, distance);
    }
  }
  return vertices;
}

/**
 * Builds a flat 1:1 LaserPart2D with crisp ASCII laser-engravable ID + diameter marking
 * placed strictly on solid material clear of any central cutout or locking slits.
 */
function buildLaserUnitPart(
  id: string,
  diameterMm: number,
  stepIndex: number,
  spec: Pick<Unit2DSpec, 'outer' | 'holes' | 'circles' | 'scores' | 'radius' | 'holeRadius'> & { labelBox?: OrigamiLabelBox },
): LaserPart2D {
  const part2D = newLaserPart(id, 'UNIT', stepIndex);
  part2D.label = `${id} · Ø${diameterMm}mm`;
  part2D.cutPolygons.push(spec.outer.map((p) => ({ x: p.x, y: p.y })));
  for (const hole of spec.holes) {
    part2D.cutHoles.push(hole.map((p) => ({ x: p.x, y: p.y })));
  }
  part2D.cutCircles.push(...spec.circles);
  part2D.scoreLines.push(...spec.scores);

  const R = spec.radius;
  const fontSize = clamp(R * 0.135, 2.8, 5.2);
  const approxCharW = fontSize * 0.62;
  const idW = id.length * approxCharW;

  if (spec.labelBox) {
    const { center, halfHeight } = spec.labelBox;
    const size = Math.min(fontSize, 8 * halfHeight / (id.length * .72), 2 * halfHeight / 1.25);
    part2D.engraveTexts.push({ x: center.x - id.length * .72 * size / 2, y: center.y - .35 * size, text: id, size });
  } else if (spec.holeRadius <= 0.1) {
    // Solid center hub: engrave assembly ID dead-center + compact diameter tag below
    part2D.engraveTexts.push({
      x: -idW * 0.5,
      y: fontSize * 0.25,
      text: id,
      size: fontSize,
    });
    const subText = `D${diameterMm}`;
    const subSize = clamp(fontSize * 0.72, 2.2, 3.8);
    part2D.engraveTexts.push({
      x: -(subText.length * subSize * 0.62) * 0.5,
      y: -subSize * 1.15,
      text: subText,
      size: subSize,
    });
  } else {
    // Center hole exists: place engraving cleanly on solid shoulder along Arm 0 (y=0, x > holeRadius)
    const solidStart = spec.holeRadius + 1.4;
    const solidEnd = R * 0.62;
    const labelSize = clamp(Math.min(fontSize * 0.88, (solidEnd - solidStart) / Math.max(2.6, id.length * 0.55)), 2.4, 4.4);
    const cx = (solidStart + solidEnd) * 0.5;
    part2D.engraveTexts.push({
      x: Math.max(solidStart, cx - (id.length * labelSize * 0.56) * 0.5),
      y: -labelSize * 0.36,
      text: id,
      size: labelSize,
    });
  }

  normalizePart(part2D);
  return part2D;
}

/**
 * Evaluates a point and coherent normal on the surface, safely handling periodic wrap
 * (including Mobius half-twist orientation) and smooth tangent extrapolation past open edges.
 */
function createExtendedSampler(state: DesignState, evaluator: SurfaceEvaluator) {
  const sType = state.surface.type;
  const periodicU = sType === 'mobius';
  const periodicV = sType === 'torus';
  const oddTwist = Math.max(1, Math.round(state.surface.twist)) % 2 === 1;
  return function sampleExtended(u: number, v: number) {
    if (periodicU) {
      const wraps = Math.floor(u);
      u -= wraps;
      if (oddTwist && Math.abs(wraps) % 2) v = 1 - v;
    }
    if (periodicV) v -= Math.floor(v);
    const cu = clamp(u, 0, 1), cv = clamp(v, 0, 1);
    const sample = evaluator.samplePoint(cu, cv);
    sample.pos.addScaledVector(sample.du, u - cu).addScaledVector(sample.dv, v - cv);
    return sample;
  };
}

function resolveOutwardSign(type: DesignState['surface']['type'], evaluator: SurfaceEvaluator) {
  if (type === 'torus') return evaluator.samplePoint(.5, 0).normal.y < 0 ? -1 : 1;
  const center = evaluator.bounds.getCenter(new Vector3());
  let sum = 0;
  for (let i = 0; i < 16; i++) for (let j = 0; j < 5; j++) {
    const { pos, normal } = evaluator.samplePoint((i + .5) / 16, (j + .5) / 5);
    sum += type === 'saddle' ? normal.y : pos.sub(center).dot(normal);
  }
  return sum < 0 ? -1 : 1;
}

/**
 * 1D k-means quantization into 3-5 discrete standardized module diameters (mm).
 */
function quantizeRadiiIntoTiers(
  rawRadii: number[],
  requestedK: number,
  minDiameter = 20,
): { assignments: number[]; tierRadii: number[]; tierDiametersMm: number[] } {
  const n = rawRadii.length;
  if (n === 0) return { assignments: [], tierRadii: [], tierDiametersMm: [] };

  const K = clamp(Math.round(requestedK), 3, 5);
  const sorted = [...rawRadii].sort((a, b) => a - b);
  if (sorted[n - 1] - sorted[0] < 1e-8) {
    const diameter = Math.max(minDiameter, Math.round(2 * sorted[0]));
    return { assignments: rawRadii.map(() => 0), tierRadii: [diameter / 2], tierDiametersMm: [diameter] };
  }
  const effectiveK = Math.min(K, n);

  // Initialize centroids at evenly spaced quantiles
  const centroids = Array.from({ length: effectiveK }, (_, m) => {
    const idx = Math.min(n - 1, Math.floor(((m + 0.5) / effectiveK) * n));
    return sorted[idx];
  });

  const assignments = new Array<number>(n).fill(0);

  for (let iter = 0; iter < 14; iter++) {
    let changed = false;
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bestDist = Infinity;
      for (let m = 0; m < centroids.length; m++) {
        const d = Math.abs(rawRadii[i] - centroids[m]);
        if (d < bestDist) {
          bestDist = d;
          best = m;
        }
      }
      if (assignments[i] !== best) {
        assignments[i] = best;
        changed = true;
      }
    }
    const sums = new Array<number>(centroids.length).fill(0);
    const counts = new Array<number>(centroids.length).fill(0);
    for (let i = 0; i < n; i++) {
      sums[assignments[i]] += rawRadii[i];
      counts[assignments[i]]++;
    }
    for (let m = 0; m < centroids.length; m++) {
      if (counts[m] > 0) centroids[m] = sums[m] / counts[m];
    }
    if (!changed) break;
  }

  // Group indices by non-empty cluster, sort smallest -> largest diameter
  const clusterBuckets: Array<{ members: number[]; radius: number; diameterMm: number }> = [];
  for (let m = 0; m < centroids.length; m++) {
    const members: number[] = [];
    for (let i = 0; i < n; i++) if (assignments[i] === m) members.push(i);
    if (!members.length) continue;
    const meanRadius = members.reduce((sum, idx) => sum + rawRadii[idx], 0) / members.length;
    const diameterMm = Math.max(minDiameter, Math.round(meanRadius * 2));
    clusterBuckets.push({ members, radius: diameterMm / 2, diameterMm });
  }

  clusterBuckets.sort((a, b) => a.diameterMm - b.diameterMm);

  // Merge duplicate rounded diameters so every M1..Mk tier has a genuinely distinct fabrication size
  const merged: Array<{ members: number[]; radius: number; diameterMm: number }> = [];
  for (const bucket of clusterBuckets) {
    const prev = merged[merged.length - 1];
    if (prev && prev.diameterMm === bucket.diameterMm) {
      prev.members.push(...bucket.members);
    } else {
      merged.push(bucket);
    }
  }

  if (merged.length < effectiveK) {
    // Near-uniform pitches can round to the same millimetre. Retain each requested
    // fabrication class with a nonempty rank band and the nearest distinct diameter.
    const order = rawRadii.map((_, i) => i).sort((a, b) => rawRadii[a] - rawRadii[b]);
    merged.length = 0;
    const minimumDiameter = Math.max(minDiameter, Math.round(2 * sorted[Math.floor(n / 2)] - (effectiveK - 1) / 2));
    for (let k = 0; k < effectiveK; k++) {
      const members = order.slice(Math.floor(n * k / effectiveK), Math.floor(n * (k + 1) / effectiveK));
      const representative = members[Math.floor(.5 * members.length)];
      const desired = Math.round(2 * rawRadii[representative]);
      const diameterMm = k === 0 ? Math.max(minDiameter, Math.min(desired, minimumDiameter))
        : Math.max(desired, merged[k - 1].diameterMm + 1);
      merged.push({ members, diameterMm, radius: diameterMm / 2 });
    }
  }

  const finalAssignments = new Array<number>(n).fill(0);
  merged.forEach((tier, tierIdx) => {
    for (const memberIdx of tier.members) {
      finalAssignments[memberIdx] = tierIdx;
    }
  });

  return {
    assignments: finalAssignments,
    tierRadii: merged.map((t) => t.radius),
    tierDiametersMm: merged.map((t) => t.diameterMm),
  };
}

/**
 * Measure mid-surface arc lengths along U and V to auto-balance cell aspect ratios on
 * elongated topologies (e.g. Mobius ribbon) so symmetric self-lock units stay connected.
 */
function resolveBalancedCounts(
  evaluator: SurfaceEvaluator,
  rawU: number,
  rawV: number,
  triangular = false,
): { nu: number; nv: number } {
  const samples = 24;
  let lenU = 0;
  let lenV = 0;
  for (let i = 0; i < samples; i++) {
    lenU += evaluator.pointAt(i / samples, 0.5).distanceTo(evaluator.pointAt((i + 1) / samples, 0.5));
    lenV += evaluator.pointAt(0.5, i / samples).distanceTo(evaluator.pointAt(0.5, (i + 1) / samples));
  }
  const ratio = lenU / Math.max(1, lenV) * (triangular ? Math.sqrt(3) / 2 : 1);
  const nu = clamp(Math.round(Math.sqrt(rawU * rawV * ratio)), 3, 18);
  return { nu, nv: clamp(Math.round(rawU * rawV / nu), 2, 12) };
}

interface WallPair { left: Vector3; right: Vector3 }
interface JointSites { arm: WallPair; portal: WallPair }

function placePoint(cell: SurfaceCell, p: Vector3) {
  return cell.pos.clone().addScaledVector(cell.axisX, p.x)
    .addScaledVector(cell.axisY, p.y).addScaledVector(cell.normal, p.z);
}

// Fit rigid modules to both cheek contacts of each neighboring lattice cell.
// The template and its laser pattern stay identical for every member of a tier.
function fitArrayJoints(cells: SurfaceCell[], sites: JointSites[][], nu: number, nv: number,
  periodicU: boolean, periodicV: boolean, halfTwist: boolean, center: Vector3, origami: boolean) {
  const links: { a: number; b: number; lock: Vector3; cheek: Vector3 }[] = [];
  let maxSpanMismatchMm = 0;
  const N = sites[0].length;
  const anchors = cells.map(c => c.pos.clone());
  const normals = cells.map(c => c.normal.clone());
  for (let i = 0; i < cells.length; i++) {
    const row = Math.floor(i / nu), col = i % nu, a = cells[i];
    for (let k = 0; k < N; k++) {
      const angle = k * 2 * Math.PI / N;
      const dy = Math.round(Math.sin(angle)) * a.rowSign;
      let y = row + dy;
      let x = col + Math.round(Math.cos(angle) + (N === 3 && dy ? row % 2 - .5 : 0));
      if (periodicV) y = (y + nv) % nv;
      if (periodicU && (x < 0 || x >= nu)) {
        x = (x + nu) % nu;
        if (halfTwist) y = nv - 1 - y;
      }
      if (x < 0 || x >= nu || y < 0 || y >= nv) continue;
      const j = y * nu + x, b = cells[j];
      if (origami && j < i) continue;
      const arm = sites[i][k].arm;
      const left = placePoint(a, arm.left), right = placePoint(a, arm.right);
      let best = Infinity, receiver = sites[j][0].portal, swap = false;
      const receivers = origami ? [sites[j][(k + 2) % 4]] : sites[j];
      for (const { portal } of receivers) {
        const lo = placePoint(b, portal.left), hi = placePoint(b, portal.right);
        const direct = left.distanceToSquared(lo) + right.distanceToSquared(hi);
        const reverse = left.distanceToSquared(hi) + right.distanceToSquared(lo);
        if (Math.min(direct, reverse) < best) {
          best = Math.min(direct, reverse);
          receiver = portal;
          swap = reverse < direct;
        }
      }
      if (origami) maxSpanMismatchMm = Math.max(maxSpanMismatchMm,
        Math.abs(arm.left.distanceTo(arm.right) - receiver.left.distanceTo(receiver.right)));
      links.push({ a: i, b: j, lock: arm.left, cheek: swap ? receiver.right : receiver.left },
        { a: i, b: j, lock: arm.right, cheek: swap ? receiver.left : receiver.right });
    }
  }
  for (let iter = 0; iter < 160; iter++) {
    const shifts = cells.map((c, i) => anchors[i].clone().sub(c.pos).multiplyScalar(.12));
    const weights = cells.map(() => .12), torque = cells.map(() => new Vector3()), inertia = cells.map(() => 0);
    for (const { a, b, lock, cheek } of links) {
      const p = placePoint(cells[a], lock), q = placePoint(cells[b], cheek), delta = q.clone().sub(p);
      for (const [i, point, sign] of [[a, p, 1], [b, q, -1]] as const) {
        shifts[i].addScaledVector(delta, sign);
        weights[i]++;
        const lever = point.clone().sub(cells[i].pos);
        torque[i].addScaledVector(lever.clone().cross(delta), sign);
        inertia[i] += lever.lengthSq();
      }
    }
    cells.forEach((cell, i) => {
      cell.pos.addScaledVector(shifts[i], .42 / weights[i]);
      const rotation = torque[i].multiplyScalar(.6 / Math.max(1, inertia[i]))
        .addScaledVector(cell.normal.clone().cross(normals[i]), .025);
      const angle = rotation.length();
      if (angle > 1e-10) {
        rotation.divideScalar(angle);
        cell.axisX.applyAxisAngle(rotation, angle);
        cell.normal.applyAxisAngle(rotation, angle);
      }
      const outward = periodicU ? cell.pos.clone().sub(center).normalize() : normals[i];
      if (!periodicU && !periodicV) outward.set(0, 1, 0);
      const projection = cell.normal.dot(outward);
      if (!origami && projection < .001) {
        cell.normal.addScaledVector(outward, .001 - projection).normalize();
        cell.axisX.projectOnPlane(cell.normal).normalize();
      }
      cell.axisY.crossVectors(cell.normal, cell.axisX);
    });
  }
  {
    let maxRootGapMm = 0;
    for (const { a, b, lock, cheek } of links) {
      maxRootGapMm = Math.max(maxRootGapMm, placePoint(cells[a], lock).distanceTo(placePoint(cells[b], cheek)));
    }
    return { links, fit: {jointCount: links.length / 2, maxRootGapMm, maxSpanMismatchMm} };
  }
}

/**
 * Generates self-interlocking modular units:
 * - viewMode === 'unit': Single sculptural module prototype centered at origin for form-finding.
 * - viewMode === 'surface': Array of folded modules (staggered triangular lattice for tripodShell,
 *   square lattice for the other three patterns) quantized into 3–5 standardized fabrication sizes
 *   (M1..Mk) with surface-conforming interlocking geometry.
 */
export function generateSelfLock(
  state: DesignState,
  evaluator: SurfaceEvaluator = createSurfaceEvaluator(state.surface),
): SelfLockGenerationResult {
  const cfg = state.selfLock;
  const origami = isOrigamiPattern(cfg.pattern);
  const pattern = origami || cfg.pattern === 'crossLattice' ? cfg.pattern : 'tripodShell';
  const viewMode = cfg.viewMode === 'unit' ? 'unit' : 'surface';
  const armWidth = bounded(cfg.armWidth, 0.18, 0.42, 0.28);
  const waistCurve = bounded(cfg.waistCurve, 0.28, 0.72, origami ? 0.50 : 0.46);
  const slitDepth = bounded(cfg.slitDepth, 0.16, 0.38, 0.26);
  const archLift = bounded(cfg.archLift, 0, 22, 15);
  const apertureRatio = bounded(cfg.apertureRatio, 0, 0.42, 0);
  const thickness = bounded(state.material.thickness, 0.3, 5, 1);
  const kerf = Number.isFinite(cfg.kerfTolerance) ? cfg.kerfTolerance : .12;
  const slotWidth = Math.max(.01, thickness + kerf);
  const joinMode = resolveSelfLockJoinMode(pattern, cfg.joinMode);
  const shape = { joinMode, thickness, pattern, slotWidth, archLift, armWidth, waistCurve, slitDepth, apertureRatio };
  const minRadius = isOrigamiPattern(pattern) ? origamiMinimumRadius(pattern, waistCurve, slotWidth)
    : curvedUnitProfile({ ...shape, radius: 100 }).minimumRadius;
  const buildSpec = (radius: number) => isOrigamiPattern(pattern)
    ? buildOrigamiUnit({ ...shape, pattern, radius, invertFold: cfg.invertFold })
    : buildUnit2D({ ...shape, radius });
  const foldSpec = (spec: ReturnType<typeof buildSpec>) => 'folded' in spec
    ? spec.folded : foldCurvedUnit(spec.mesh, spec.radius, archLift);

  // -------------------------------------------------------------------------
  // MODE 1: SINGLE MODULE PROTOTYPE (单模块造型)
  // -------------------------------------------------------------------------
  if (viewMode === 'unit') {
    const unitRadius = Math.max(Math.ceil(minRadius), Math.round(bounded(state.surface.scale * 0.17, 30, 78, 44)));
    const diameterMm = Math.round(unitRadius * 2);
    const id = 'M1-01';
    const spec = buildSpec(unitRadius);
    const part2D = buildLaserUnitPart(id, diameterMm, 1, spec);
    const vertices = foldSpec(spec).map(p => new Vector3(p.x, p.z, -p.y));
    const geom = thickenSheet(vertices, spec.mesh.faces, thickness, origami);
    geom.translate(0, -geom.boundingBox!.min.y, 0);
    const part3D = meshPart(id, 'UNIT', 1, geom);
    part3D.label = `${id} · Ø${diameterMm}mm`;
    part3D.sizeTier = 'M1';
    part3D.tierColor = TIER_COLORS[0];
    part3D.explodeDir = [0, 1, 0];

    return {
      parts2D: [part2D],
      parts3D: [part3D],
      moduleTiers: [
        {
          tier: 'M1',
          diameterMm,
          widthMm: Number(part2D.width.toFixed(1)),
          heightMm: Number(part2D.height.toFixed(1)),
          count: 1,
          color: TIER_COLORS[0],
          previewContours: part2D.cutPolygons,
          previewHoles: part2D.cutHoles,
          previewCircles: part2D.cutCircles,
          previewScores: part2D.scoreLines,
        },
      ],
    };
  }

  // -------------------------------------------------------------------------
  // MODE 2: CONNECTED SURFACE COMPOSITION (曲面构成)
  // -------------------------------------------------------------------------
  const rawU = Math.round(bounded(cfg.uCount, 3, 14, 6));
  const rawV = Math.round(bounded(cfg.vCount, 2, 10, 4));
  const balanced = resolveBalancedCounts(evaluator, rawU, rawV, pattern === 'tripodShell');
  const periodicU = state.surface.type === 'mobius';
  const periodicV = state.surface.type === 'torus';
  const nu = balanced.nu;
  let nv = balanced.nv;
  if (pattern === 'tripodShell') {
    if (periodicV) nv = Math.max(4, nv + nv % 2);
    // Across a half twist row j meets row nv-1-j. Their half-cell shifts must agree.
    if (periodicU && Math.max(1, Math.round(state.surface.twist)) % 2 && nv % 2 === 0) nv++;
  }
  const unitScale = bounded(cfg.unitScale, 0.95, 1.35, 1.16);
  const sizeClasses = Math.round(bounded(cfg.sizeClasses, 3, 5, 4));
  const sampleExt = createExtendedSampler(state, evaluator);

  const cells: SurfaceCell[] = [];

  const tripod = pattern === 'tripodShell';
  const outwardSign = resolveOutwardSign(state.surface.type, evaluator);
  const center = evaluator.bounds.getCenter(new Vector3());
  const { pitchFactor, twist } = buildSpec(Math.max(100, minRadius));
  const du = 1 / nu, dv = 1 / nv;
  const offsets = tripod ? [[1, 0], [-1, 0], [.5, 1], [-.5, 1], [.5, -1], [-.5, -1]]
    : [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (let row = 0; row < nv; row++) for (let col = 0; col < nu; col++) {
    const u = (col + (tripod ? .25 + .5 * (row % 2) : .5)) * du, v = (row + .5) * dv;
    const sample = sampleExt(u, v);
    const normal = sample.normal.multiplyScalar(outwardSign);
    // Origami edge indices follow the UV chart, including the Möbius seam reversal.
    if (!origami && state.surface.type === 'saddle' && normal.y < 0) normal.negate();
    if (!origami && periodicU && sample.pos.clone().sub(center).dot(normal) < 0) normal.negate();
    const neighbors = offsets.map(([x, y]) => [u + x * du, v + y * dv])
      .filter(([a, b]) => (periodicU || (a >= 0 && a <= 1)) && (periodicV || (b >= 0 && b <= 1)));
    const spacing = neighbors.reduce((sum, [a, b]) => sum + sample.pos.distanceTo(sampleExt(a, b).pos), 0) / neighbors.length;
    const axisX = sample.du.clone().projectOnPlane(normal).normalize().applyAxisAngle(normal, twist);
    cells.push({ pos: sample.pos, normal, axisX, axisY: normal.clone().cross(axisX),
      idealRadius: spacing / pitchFactor * unitScale / 1.16, rowOrder: row,
      rowSign: normal.clone().cross(axisX).dot(sample.dv) >= 0 ? 1 : -1 });
  }

  const { assignments, tierRadii, tierDiametersMm } = quantizeRadiiIntoTiers(
    cells.map(c => c.idealRadius), sizeClasses, Math.max(20, Math.ceil(2 * minRadius)),
  );
  const tierSpecs = tierRadii.map(radius => {
    const spec = buildSpec(radius);
    return { spec, folded: foldSpec(spec) };
  });

  let jointFit: SelfLockJointFit | undefined;
  const hardware: Part3DMeshData[] = [];
  if (joinMode !== 'slot' || origami || cells.some(cell => cell.normal.dot(cells[0].normal) < 1 - 1e-10) || tierSpecs.length > 1) {
    const {links,fit} = fitArrayJoints(cells, assignments.map(i => tierSpecs[i].spec.sites), nu, nv, periodicU, periodicV,
      Math.max(1, Math.round(state.surface.twist)) % 2 === 1, center, origami);
    if (origami) jointFit = fit;
    if (joinMode !== 'slot') {
      const seen = new Set<string>();
      for (let j=0;j<links.length;j+=2) {
        const {a,b}=links[j], key=Math.min(a,b)+'-'+Math.max(a,b);
        if(seen.has(key)) continue;
        seen.add(key);
        const pair=links.slice(j,j+2);
        const anchors=(idx:number, side:'lock'|'cheek')=>pair.map(link=>{
          const cell=cells[idx], spec=tierSpecs[assignments[idx]].spec;
          const site=spec.hardwareSites.get(link[side])!;
          const direction=(v: Vector3)=>cell.axisX.clone().multiplyScalar(v.x)
            .addScaledVector(cell.axisY,v.y).addScaledVector(cell.normal,v.z);
          return {...site,point:placePoint(cell,site.point),normal:direction(site.normal),outward:direction(site.outward)};
        });
        const left=anchors(a,'lock'),right=anchors(b,'cheek');
        hardware.push(...seamHardware('J'+key,1+Math.floor(4*Math.max(cells[a].rowOrder,cells[b].rowOrder)/nv),
          joinMode,left,right,left[1].point.clone().sub(left[0].point),thickness,
          Math.min(...[...left,...right].map(site=>site.radius))));
      }
    }
  }

  const parts2D: LaserPart2D[] = [];
  const parts3D: Part3DMeshData[] = [];
  const tierCounts = new Array<number>(tierRadii.length).fill(0);
  const tierRunningIndex = new Array<number>(tierRadii.length).fill(0);
  const tierRepresentative2D = new Array<LaserPart2D | undefined>(tierRadii.length);

  for (let idx = 0; idx < cells.length; idx++) {
    const cell = cells[idx];
    const tierIdx = assignments[idx];
    const tierName = `M${tierIdx + 1}`;
    const tierColor = TIER_COLORS[tierIdx % TIER_COLORS.length];
    const diameterMm = tierDiametersMm[tierIdx];
    tierCounts[tierIdx]++;
    tierRunningIndex[tierIdx]++;

    const seqStr = String(tierRunningIndex[tierIdx]).padStart(2, '0');
    const id = `${tierName}-${seqStr}`;
    const stepIndex = 1 + Math.min(3, Math.floor((4 * cell.rowOrder) / nv));

    const { spec, folded } = tierSpecs[tierIdx];

    // 1) Flat 1:1 laser cutting part with crisp ASCII engraving (e.g. M1-01 / D48)
    const part2D = buildLaserUnitPart(id, diameterMm, stepIndex, spec);
    if (!tierRepresentative2D[tierIdx]) tierRepresentative2D[tierIdx] = part2D;
    parts2D.push(part2D);

    const vertices3D = folded.map(p => cell.pos.clone().addScaledVector(cell.axisX, p.x)
      .addScaledVector(cell.axisY, p.y).addScaledVector(cell.normal, p.z));
    const geom = thickenSheet(vertices3D, spec.mesh.faces, thickness, origami);
    const part3D = meshPart(id, 'UNIT', stepIndex, geom);
    part3D.label = `${id} · Ø${diameterMm}mm`;
    part3D.sizeTier = tierName;
    part3D.tierColor = tierColor;
    part3D.explodeDir = cell.normal
      .clone()
      .multiplyScalar(0.85)
      .add(new Vector3(0, 0.3, 0))
      .normalize()
      .toArray();
    parts3D.push(part3D);
  }

  parts3D.push(...hardware);
  const moduleTiers: ModuleTierSummary[] = tierDiametersMm.map((diameterMm, i) => {
    const rep = tierRepresentative2D[i];
    return {
      tier: `M${i + 1}`,
      diameterMm,
      widthMm: Number((rep?.width ?? diameterMm).toFixed(1)),
      heightMm: Number((rep?.height ?? diameterMm).toFixed(1)),
      count: tierCounts[i],
      color: TIER_COLORS[i % TIER_COLORS.length],
      previewContours: rep?.cutPolygons ?? [],
      previewHoles: rep?.cutHoles ?? [],
      previewCircles: rep?.cutCircles ?? [],
      previewScores: rep?.scoreLines ?? [],
    };
  });

  return { parts2D, parts3D, moduleTiers, ...(jointFit && { jointFit }) };
}
