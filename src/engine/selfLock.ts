import { ShapeUtils, Vector2, Vector3 } from 'three';
import type {
  DesignState,
  LaserPart2D,
  ModuleTierSummary,
  Part3DMeshData,
  SelfLockPattern,
} from '../types/design';
import { bounded, meshPart, newLaserPart, normalizePart, signedArea, thickenSheet } from './geometry';
import { createSurfaceEvaluator, type SurfaceEvaluator } from './surfaces';

const TIER_COLORS = ['#2546F0', '#0D9488', '#D97706', '#7C3AED', '#DC2626'];

interface UnitSculptParams {
  pattern: SelfLockPattern;
  radius: number;
  slotWidth: number;
  armWidth: number;
  waistCurve: number;
  slitDepth: number;
  apertureRatio: number;
}

interface Unit2DSpec {
  tripod?: TripodMesh;
  outer: Vector2[];
  holes: Vector2[][];
  scores: LaserPart2D['scoreLines'];
  radius: number;
  waistRadius: number;
  holeRadius: number;
}

interface SurfaceCell {
  u: number;
  v: number;
  pos: Vector3;
  normal: Vector3;
  axisX: Vector3;
  axisY: Vector3;
  duVec: Vector3;
  dvVec: Vector3;
  idealRadius: number;
  parity: number;
  layerOffsetSign: number;
  rowOrder: number;
  colOrder: number;
  neighborCount: number;
}

export interface SelfLockGenerationResult {
  parts2D: LaserPart2D[];
  parts3D: Part3DMeshData[];
  moduleTiers: ModuleTierSummary[];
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

interface TripodStrip {
  crease: number;
  outward: Vector2;
  offsets: { index: number; distance: number }[];
}

interface TripodMesh {
  points: Vector2[];
  faces: number[];
  strips: TripodStrip[];
}

function buildTripod(params: UnitSculptParams): Unit2DSpec {
  const { radius: R, armWidth, waistCurve, apertureRatio } = params;
  const halfW = R * clamp(armWidth * .44, .09, .19);
  const waistRadius = R * clamp(.56 - waistCurve * .40, .22, .45);
  const flangeW = R * clamp(.14 + armWidth * .34, .16, .28);
  const bridge = flangeW * (1 - clamp(params.slitDepth * 2, .30, .70));
  const holeRadius = apertureRatio > .04 ? waistRadius * clamp(apertureRatio * 1.45, .16, .58) : 0;
  const holes = holeRadius ? [regularPolygon(6, holeRadius, 0, true)] : [];
  const outer: Vector2[] = [], points: Vector2[] = [], rim: number[] = [];
  const faces: number[] = [], strips: TripodStrip[] = [];
  const scores: Unit2DSpec['scores'] = [];
  const vertex = (p: Vector2) => points.push(p) - 1;
  function quad(a: number, b: number, c: number, d: number) {
    if (a !== b && b !== c && c !== a) faces.push(a, b, c);
    if (a !== c && c !== d && d !== a) faces.push(a, c, d);
  }

  // A quadratic in the bisector frame. Its endpoints are the adjacent foot corners.
  const tipX = Math.sqrt(R * R - halfW * halfW);
  const sag = tipX / 2 + Math.sqrt(3) * halfW / 2 - waistRadius;
  const span = Math.sqrt(3) * tipX / 2 - halfW / 2;
  function section(t: number) {
    const q = 2 * t - 1;
    const p = new Vector2(waistRadius + sag * q * q, span * q);
    const n = new Vector2(span, -2 * sag * q).normalize();
    return { p, n };
  }
  const lip = (t: number) => {
    const { p, n } = section(t);
    return p.addScaledVector(n, flangeW);
  };
  // Solve the chord width at the mouth, including the curvature of the offset edge.
  const slotCenter = lip(.04).distanceTo(lip(.36)) >= params.slotWidth ? .20 : .25;
  let lo = 0, hi = slotCenter - .036;
  for (let i = 0; i < 40; i++) {
    const h = (lo + hi) / 2;
    if (lip(slotCenter - h).distanceTo(lip(slotCenter + h)) < params.slotWidth) lo = h;
    else hi = h;
  }
  const left = slotCenter - hi, right = slotCenter + hi;
  const stops = [0, .035, left, right, .5, 1 - right, 1 - left, .965, 1];
  const counts = [1, 2, 1, 4, 4, 1, 2, 1];
  const stations = [0];
  counts.forEach((n, j) => {
    for (let i = 1; i <= n; i++) stations.push(stops[j] + (stops[j + 1] - stops[j]) * i / n);
  });
  const origin = new Vector2();
  for (let k = 0; k < 3; k++) {
    const angle = k * 2 * Math.PI / 3;
    const foot = polar(tipX, angle);
    rim.push(vertex(foot));
    outer.push(foot);
    const rows = stations.map((t, j) => {
      const { p, n } = section(t);
      p.rotateAround(origin, angle + Math.PI / 3);
      n.rotateAround(origin, angle + Math.PI / 3);
      const crease = vertex(p);
      rim.push(crease);
      const strip: TripodStrip = { crease, outward: n, offsets: [] };
      strips.push(strip);
      if (j === 0 || j === stations.length - 1) return [crease, crease, crease];
      return [crease, ...[bridge, flangeW].map(distance => {
        const index = vertex(p.clone().addScaledVector(n, distance));
        strip.offsets.push({ index, distance });
        return index;
      })];
    });
    outer.push(points[rows[0][0]]);
    for (let j = 0; j < rows.length - 1; j++) {
      const a = rows[j], b = rows[j + 1];
      const p = points[a[0]], q = points[b[0]];
      scores.push({ x1: p.x, y1: p.y, x2: q.x, y2: q.y });
      quad(b[0], a[0], a[1], b[1]);
      const mid = (stations[j] + stations[j + 1]) / 2;
      const mirrored = Math.min(mid, 1 - mid);
      const slot = mirrored > left && mirrored < right;
      if (!slot) quad(b[1], a[1], a[2], b[2]);
      if (slot) outer.push(points[a[1]], points[b[1]]);
      outer.push(points[b[2]]);
    }
  }

  // Six concentric rows share the exact rim indices with the flange strips.
  let ring = rim;
  const center = holeRadius ? -1 : vertex(new Vector2());
  for (let layer = 5; layer >= (holeRadius ? 0 : 1); layer--) {
    const inner = rim.map(i => {
      const p = points[i];
      const sector = Math.PI / 3;
      const angle = Math.atan2(p.y, p.x);
      const offset = ((angle % sector + sector) % sector) - sector / 2;
      const start = holeRadius * Math.cos(sector / 2) / Math.cos(offset);
      return vertex(p.clone().multiplyScalar(layer / 6 + (1 - layer / 6) * start / p.length()));
    });
    ring.forEach((a, j) => {
      const next = (j + 1) % ring.length;
      quad(inner[j], a, ring[next], inner[next]);
    });
    ring = inner;
  }
  if (!holeRadius) ring.forEach((a, j) => faces.push(center, a, ring[(j + 1) % ring.length]));
  return { outer, holes, scores, radius: R, waistRadius, holeRadius, tripod: { points, faces, strips } };
}

function foldTripod(mesh: TripodMesh, R: number, archLift: number) {
  const phi = clamp(archLift / 20, 0, 1) * 82 * Math.PI / 180;
  const sin = Math.sin(phi), shrink = .07 * sin * sin, height = R * .30 * sin;
  const vertices = mesh.points.map(p => {
    const rn = Math.min(1, p.length() / R);
    const scale = 1 - shrink * rn * rn;
    return new Vector3(p.x * scale, p.y * scale, height * (1 - rn ** 1.85));
  });
  for (const { crease, outward, offsets } of mesh.strips) {
    const p = mesh.points[crease], r = p.length(), rn = r / R;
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
    for (const { index, distance } of offsets) {
      vertices[index].copy(vertices[crease]).addScaledVector(direction, distance);
    }
  }
  return vertices;
}

/**
 * Generates a guaranteed-simple (non-self-intersecting) 2D laser-cut self-interlocking module
 * with exact kerf-compensated locking slits, fold score lines, and optional central aperture.
 */
function buildUnit2D(params: UnitSculptParams): Unit2DSpec {
  const { pattern, radius: R, apertureRatio } = params;
  const sw = bounded(params.slotWidth, 0.5, R * 0.16, 1.5);
  const armWidth = bounded(params.armWidth, 0.18, 0.42, 0.28);
  const waistCurve = bounded(params.waistCurve, 0.28, 0.72, 0.46);
  const slitDepth = bounded(params.slitDepth, 0.16, 0.38, 0.26);

  const outer: Vector2[] = [];
  const scores: LaserPart2D['scoreLines'] = [];
  const holes: Vector2[][] = [];
  let waistRadius = R * 0.42;
  let holeRadius = 0;

  if (pattern === 'tripodShell') return buildTripod(params);
  if (pattern === 'crossLattice') {
    const arms = 4;
    const halfW = clamp(Math.max(sw * 2.1, R * armWidth * 0.56), sw * 2.0, R * 0.22);
    waistRadius = R * clamp(0.74 - waistCurve * 0.56, 0.28, 0.56);
    const rRoot = Math.max(waistRadius * 1.08, halfW * 1.56);
    const sideNotch = clamp(2 * halfW * slitDepth * 1.42, sw * 1.35, halfW * 0.9);
    const tipSlotDepth = clamp(R * slitDepth * 0.72, sw * 1.6, Math.max(sw * 1.8, (R - rRoot) * 0.42));
    const rSideSlit = clamp(R * 0.73, rRoot + sw * 1.4, R - tipSlotDepth - sw * 1.6);
    const armStartAngle = Math.min(0.62, Math.asin(Math.min(0.84, halfW / Math.max(halfW * 1.25, rRoot))));

    for (let k = 0; k < arms; k++) {
      // Arms aligned directly along 0°, 90°, 180°, 270° to lock into quad-mesh neighbors
      const a0 = (Math.PI * 2 * k) / arms;
      const dir = new Vector2(Math.cos(a0), Math.sin(a0));
      const perp = new Vector2(-Math.sin(a0), Math.cos(a0));

      const pRootL = polar(rRoot, a0 - armStartAngle);
      // Chiral left-side locking slit (mates with opposing neighbor's left-side slit at shared edge)
      const pSlitLA = dir.clone().multiplyScalar(rSideSlit - sw * 0.5).addScaledVector(perp, -halfW * 0.96);
      const pSlitLInA = pSlitLA.clone().addScaledVector(perp, sideNotch);
      const pSlitLInB = dir.clone().multiplyScalar(rSideSlit + sw * 0.5).addScaledVector(perp, -halfW * 0.96 + sideNotch);
      const pSlitLB = dir.clone().multiplyScalar(rSideSlit + sw * 0.5).addScaledVector(perp, -halfW * 0.94);

      // Tip with centered axial locking slot for curved fold seating
      const pTipL = dir.clone().multiplyScalar(R).addScaledVector(perp, -halfW * 0.84);
      const pMouthL = dir.clone().multiplyScalar(R).addScaledVector(perp, -sw * 0.5);
      const pSlotInL = dir.clone().multiplyScalar(R - tipSlotDepth).addScaledVector(perp, -sw * 0.5);
      const pSlotInR = dir.clone().multiplyScalar(R - tipSlotDepth).addScaledVector(perp, sw * 0.5);
      const pMouthR = dir.clone().multiplyScalar(R).addScaledVector(perp, sw * 0.5);
      const pTipR = dir.clone().multiplyScalar(R).addScaledVector(perp, halfW * 0.84);
      const pRootR = polar(rRoot, a0 + armStartAngle);

      outer.push(
        pRootL,
        pSlitLA, pSlitLInA, pSlitLInB, pSlitLB,
        pTipL, pMouthL, pSlotInL, pSlotInR, pMouthR, pTipR,
        pRootR,
      );

      // Concave fillet bridge to next arm
      const aFrom = a0 + armStartAngle;
      const aTo = a0 + (Math.PI * 2) / arms - armStartAngle;
      for (let s = 1; s < 4; s++) {
        const t = s / 4;
        const a = aFrom + t * (aTo - aFrom);
        const r = rRoot - (rRoot - waistRadius) * Math.sin(Math.PI * t);
        outer.push(polar(r, a));
      }

      // Hinge score across arm shoulder for curvature compliance
      const scL = dir.clone().multiplyScalar(rRoot * 1.08).addScaledVector(perp, -halfW * 0.86);
      const scR = dir.clone().multiplyScalar(rRoot * 1.08).addScaledVector(perp, halfW * 0.86);
      scores.push({ x1: scL.x, y1: scL.y, x2: scR.x, y2: scR.y });
    }

    if (apertureRatio > 0.04) {
      holeRadius = waistRadius * clamp(apertureRatio * 1.38, 0.16, 0.58);
      holes.push(regularPolygon(4, holeRadius, Math.PI / 4, true));
    }
  }

  if (signedArea(outer) < 0) outer.reverse();
  return { outer, holes, scores, radius: R, waistRadius, holeRadius };
}

/**
 * Triangulates the 2D unit with an internal dome ring when solid so 3D archLift creates a smooth
 * double-curved arched shell rather than a flat faceted polygon.
 */
function triangulateUnitWithDome(spec: Unit2DSpec): { pts2D: Vector2[]; faces: number[] } {
  const { outer, holes, waistRadius } = spec;
  const faces: number[] = [];

  if (holes.length === 0) {
    const ringSegs = 12;
    const rInner = Math.max(2.2, waistRadius * 0.48);
    const innerRingCW = regularPolygon(ringSegs, rInner, 0, true);
    const tris = ShapeUtils.triangulateShape(outer, [innerRingCW]);
    const pts2D = [...outer, ...innerRingCW, new Vector2(0, 0)];
    const ringStart = outer.length;
    const centerIdx = pts2D.length - 1;

    for (const [a, b, c] of tris) {
      faces.push(a, b, c);
    }
    // Cap inner ring with CCW fan around center vertex
    for (let i = 0; i < ringSegs; i++) {
      const a = centerIdx;
      const b = ringStart + ((i + 1) % ringSegs);
      const c = ringStart + i;
      const pa = pts2D[a], pb = pts2D[b], pc = pts2D[c];
      const cross = (pb.x - pa.x) * (pc.y - pa.y) - (pb.y - pa.y) * (pc.x - pa.x);
      if (cross >= 0) faces.push(a, b, c);
      else faces.push(a, c, b);
    }
    return { pts2D, faces };
  }

  const tris = ShapeUtils.triangulateShape(outer, holes);
  const pts2D = [outer, ...holes].flat();
  for (const [a, b, c] of tris) faces.push(a, b, c);
  return { pts2D, faces };
}

/**
 * Builds a flat 1:1 LaserPart2D with crisp ASCII laser-engravable ID + diameter marking
 * placed strictly on solid material clear of any central cutout or locking slits.
 */
function buildLaserUnitPart(
  id: string,
  diameterMm: number,
  stepIndex: number,
  spec: Unit2DSpec,
): LaserPart2D {
  const part2D = newLaserPart(id, 'UNIT', stepIndex);
  part2D.label = `${id} · Ø${diameterMm}mm`;
  part2D.cutPolygons.push(spec.outer.map((p) => ({ x: p.x, y: p.y })));
  for (const hole of spec.holes) {
    part2D.cutHoles.push(hole.map((p) => ({ x: p.x, y: p.y })));
  }
  part2D.scoreLines.push(...spec.scores);

  const R = spec.radius;
  const fontSize = clamp(R * 0.135, 2.8, 5.2);
  const approxCharW = fontSize * 0.62;
  const idW = id.length * approxCharW;

  if (spec.holeRadius <= 0.1) {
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
  const mobiusOddTwist = sType === 'mobius' && Math.abs(Math.round(state.surface.twist)) % 2 === 1;

  return function sampleExtended(uRaw: number, vRaw: number, refNormal?: Vector3) {
    let u = uRaw;
    let v = vRaw;

    if (periodicU) {
      const wraps = Math.floor(u);
      u = u - wraps;
      if (mobiusOddTwist && Math.abs(wraps) % 2 === 1) {
        v = 1 - v;
      }
    }
    if (periodicV) {
      v = ((v % 1) + 1) % 1;
    }

    const uClamped = clamp(u, 0, 1);
    const vClamped = clamp(v, 0, 1);
    const s = evaluator.samplePoint(uClamped, vClamped);
    const flipped = periodicU && mobiusOddTwist && Math.abs(Math.floor(uRaw)) % 2 === 1;
    const pos = s.pos.clone();
    if (u !== uClamped) pos.addScaledVector(s.du, u - uClamped);
    if (v !== vClamped) pos.addScaledVector(s.dv, v - vClamped);
    const normal = s.normal.clone();
    if (refNormal && normal.dot(refNormal) < 0) {
      normal.negate();
    }
    const dv = flipped ? s.dv.clone().negate() : s.dv.clone();
    return { pos, normal, du: s.du.clone(), dv };
  };
}

/**
 * Optimal n-fold circular mean alignment angle so symmetric arms point directly toward actual
 * mesh neighbor edge midpoints on curved/deformed surfaces.
 */
function alignAngleToTargets(
  center: Vector3,
  axisU: Vector3,
  axisV: Vector3,
  targets: Vector3[],
  foldSymmetry: number,
): number {
  if (!targets.length) return 0;
  let sumSin = 0;
  let sumCos = 0;
  const step = (Math.PI * 2) / foldSymmetry;

  // Sort target angles around center so index k matches arm k cleanly
  const angles = targets
    .map((pt) => {
      const d = pt.clone().sub(center);
      return Math.atan2(d.dot(axisV), d.dot(axisU));
    })
    .sort((a, b) => a - b);

  for (let k = 0; k < angles.length; k++) {
    const residual = angles[k] - k * step;
    sumCos += Math.cos(residual);
    sumSin += Math.sin(residual);
  }
  if (sumCos * sumCos + sumSin * sumSin < 1e-8) return angles[0] ?? 0;
  return Math.atan2(sumSin, sumCos);
}

/**
 * 1D k-means quantization into 3-5 discrete standardized module diameters (mm).
 * Uses 70th-percentile radius per tier so arms reliably span & interlock across every edge.
 */
function quantizeRadiiIntoTiers(
  rawRadii: number[],
  requestedK: number,
  preserveTierCount = false,
): { assignments: number[]; tierRadii: number[]; tierDiametersMm: number[] } {
  const n = rawRadii.length;
  if (n === 0) return { assignments: [], tierRadii: [], tierDiametersMm: [] };

  const K = clamp(Math.round(requestedK), 3, 5);
  const sorted = [...rawRadii].sort((a, b) => a - b);
  const effectiveK = Math.min(K, n);

  // Initialize centroids at evenly spaced quantiles
  let centroids = Array.from({ length: effectiveK }, (_, m) => {
    const idx = Math.min(n - 1, Math.floor(((m + 0.5) / effectiveK) * n));
    return sorted[idx];
  });

  let assignments = new Array<number>(n).fill(0);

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
    const vals = members.map((idx) => rawRadii[idx]).sort((a, b) => a - b);
    const p72 = vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.72))];
    const maxVal = vals[vals.length - 1];
    // Guarantee even the largest cell in the bucket still reaches its neighbor slits
    const chosenR = Math.max(10, Math.max(p72, maxVal * 0.94));
    const diameterMm = Math.max(20, Math.round(chosenR * 2));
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

  if (preserveTierCount && merged.length < effectiveK) {
    // Near-uniform pitches can round to the same millimetre. Retain each requested
    // fabrication class with a nonempty rank band and the nearest distinct diameter.
    const order = rawRadii.map((_, i) => i).sort((a, b) => rawRadii[a] - rawRadii[b]);
    merged.length = 0;
    for (let k = 0; k < effectiveK; k++) {
      const members = order.slice(Math.floor(n * k / effectiveK), Math.floor(n * (k + 1) / effectiveK));
      const representative = members[Math.floor(.72 * members.length)];
      const diameterMm = Math.max(20, Math.round(2 * rawRadii[representative]), (merged[k - 1]?.diameterMm ?? 0) + 1);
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
  if (triangular) {
    // Equilateral rows have altitude sqrt(3)/2 times their horizontal pitch.
    const ratio = lenU * Math.sqrt(3) / (2 * Math.max(1, lenV));
    const nu = clamp(Math.round(Math.sqrt(rawU * rawV * ratio)), 3, 18);
    return { nu, nv: clamp(Math.round(rawU * rawV / nu), 2, 12) };
  }
  const cellAspect = (lenU / Math.max(1, rawU)) / Math.max(1e-3, lenV / Math.max(1, rawV));
  if (cellAspect >= 0.52 && cellAspect <= 1.92) {
    return { nu: rawU, nv: rawV };
  }
  // Preserve total cell budget while balancing U:V proportions
  const budget = Math.max(6, rawU * rawV);
  const surfAspect = clamp(lenU / Math.max(1, lenV), 0.25, 6.5);
  const balancedU = clamp(Math.round(Math.sqrt(budget * surfAspect)), 3, 18);
  const balancedV = clamp(Math.round(budget / balancedU), 2, 12);
  return { nu: balancedU, nv: balancedV };
}

/**
 * Generates self-interlocking modular units:
 * - viewMode === 'unit': Single sculptural module prototype centered at origin for form-finding.
 * - viewMode === 'surface': Connected manifold mesh (staggered triangular lattice for tripodShell,
 *   quad checkerboard for crossLattice) quantized into 3–5 standardized fabrication sizes
 *   (M1..Mk) with surface-conforming interlocking geometry.
 */
export function generateSelfLock(
  state: DesignState,
  evaluator: SurfaceEvaluator = createSurfaceEvaluator(state.surface),
): SelfLockGenerationResult {
  const cfg = state.selfLock;
  const pattern: SelfLockPattern = cfg.pattern === 'crossLattice' ? 'crossLattice' : 'tripodShell';
  const viewMode = cfg.viewMode === 'unit' ? 'unit' : 'surface';
  const armWidth = bounded(cfg.armWidth, 0.18, 0.42, 0.28);
  const waistCurve = bounded(cfg.waistCurve, 0.28, 0.72, 0.46);
  const slitDepth = bounded(cfg.slitDepth, 0.16, 0.38, 0.26);
  const archLift = bounded(cfg.archLift, 0, 22, pattern === 'tripodShell' ? 15 : 10);
  const apertureRatio = bounded(cfg.apertureRatio, 0, 0.42, pattern === 'tripodShell' ? 0 : 0.12);
  const thickness = bounded(state.material.thickness, 0.05, 20, 1);
  const slotWidth = Math.max(pattern === 'tripodShell' ? .01 : .45, thickness + (Number.isFinite(cfg.kerfTolerance) ? cfg.kerfTolerance : 0.12));

  // -------------------------------------------------------------------------
  // MODE 1: SINGLE MODULE PROTOTYPE (单模块造型)
  // -------------------------------------------------------------------------
  if (viewMode === 'unit') {
    const unitRadius = Math.round(bounded(state.surface.scale * 0.17, 30, 78, 44));
    const diameterMm = Math.round(unitRadius * 2);
    const id = 'M1-01';
    const spec = buildUnit2D({
      pattern,
      radius: unitRadius,
      slotWidth,
      armWidth,
      waistCurve,
      slitDepth,
      apertureRatio,
    });

    const part2D = buildLaserUnitPart(id, diameterMm, 1, spec);
    const geom = (() => {
      if (spec.tripod) {
        const vertices = foldTripod(spec.tripod, unitRadius, archLift).map(p => new Vector3(p.x, p.z, p.y));
        const geometry = thickenSheet(vertices, [...spec.tripod.faces].reverse(), thickness, false);
        geometry.translate(0, -geometry.boundingBox!.min.y, 0);
        return geometry;
      }
      const { pts2D, faces } = triangulateUnitWithDome(spec);

      // Rest the single arched module horizontally on the XZ ground plane (Y up)
      const vertices3D = pts2D.map((pt) => {
        const rNorm = Math.min(1.06, pt.length() / unitRadius);
        // Arched dome profile: center arches upward, foot tips dip slightly to stand cleanly on y=0
        const domeY = archLift * Math.max(0, 1 - rNorm * rNorm);
        return new Vector3(pt.x, domeY, pt.y);
      });

      return thickenSheet(vertices3D, faces, thickness, false);
    })();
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
  // MODE 2: CONNECTED SURFACE COMPOSITION (曲面构成 · 真正物理互锁)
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
    if (periodicU && Math.round(state.surface.twist) % 2 && nv % 2 === 0) nv++;
  }
  const unitScale = bounded(cfg.unitScale, 0.95, 1.35, 1.16);
  const sizeClasses = Math.round(bounded(cfg.sizeClasses, 3, 5, 4));
  const sampleExt = createExtendedSampler(state, evaluator);

  const cells: SurfaceCell[] = [];

  if (pattern === 'tripodShell') {
    const du = 1 / nu, dv = 1 / nv;
    const twist = 22 * Math.PI / 180;
    for (let row = 0; row < nv; row++) {
      for (let col = 0; col < nu; col++) {
        const u = (col + .25 + .5 * (row % 2)) * du, v = (row + .5) * dv;
        const sample = sampleExt(u, v);
        const neighbors = [[-1, 0], [1, 0], [-.5, -1], [.5, -1], [-.5, 1], [.5, 1]]
          .map(([x, y]) => [u + x * du, v + y * dv])
          .filter(([a, b]) => (periodicU || (a >= 0 && a <= 1)) && (periodicV || (b >= 0 && b <= 1)));
        const spacing = neighbors.reduce((sum, [a, b]) => sum + sample.pos.distanceTo(sampleExt(a, b).pos), 0)
          / neighbors.length;
        const axisX = sample.du.clone().normalize().applyAxisAngle(sample.normal, twist);
        cells.push({
          u, v, pos: sample.pos, normal: sample.normal, axisX,
          axisY: new Vector3().crossVectors(sample.normal, axisX),
          duVec: sample.du, dvVec: sample.dv, idealRadius: spacing * .78 * unitScale,
          rowOrder: row, colOrder: col, parity: 0, layerOffsetSign: 0, neighborCount: neighbors.length,
        });
      }
    }
  } else if (pattern === 'crossLattice') {
    // Connected quad manifold mesh with checkerboard bipartite interlocking
    const vMargin = periodicV ? 0 : 0.03;
    const vSpan = 1 - 2 * vMargin;
    const uMargin = periodicU ? 0 : 0.03;
    const uSpan = 1 - 2 * uMargin;

    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const u0 = periodicU ? i / nu : uMargin + (i / nu) * uSpan;
        const u1 = periodicU ? (i + 1) / nu : uMargin + ((i + 1) / nu) * uSpan;
        const v0 = periodicV ? j / nv : vMargin + (j / nv) * vSpan;
        const v1 = periodicV ? (j + 1) / nv : vMargin + ((j + 1) / nv) * vSpan;
        const uC = (u0 + u1) * 0.5;
        const vC = (v0 + v1) * 0.5;

        const centerSample = sampleExt(uC, vC);
        const midpoints = [
          sampleExt(u1, vC, centerSample.normal).pos, // East
          sampleExt(uC, v1, centerSample.normal).pos, // North
          sampleExt(u0, vC, centerSample.normal).pos, // West
          sampleExt(uC, v0, centerSample.normal).pos, // South
        ];
        const dists = midpoints.map((m) => m.distanceTo(centerSample.pos));
        const maxD = Math.max(...dists);
        const meanD = dists.reduce((s, d) => s + d, 0) / dists.length;
        const idealRadius = Math.max(10, (0.3 * meanD + 0.7 * maxD) * 1.24 * unitScale);

        const tangentU = centerSample.du.clone().normalize();
        if (tangentU.lengthSq() < 1e-8) tangentU.set(1, 0, 0);
        const tangentV = new Vector3().crossVectors(centerSample.normal, tangentU).normalize();
        const orthoU = new Vector3().crossVectors(tangentV, centerSample.normal).normalize();

        const alpha = alignAngleToTargets(centerSample.pos, orthoU, tangentV, midpoints, 4);
        const cA = Math.cos(alpha), sA = Math.sin(alpha);
        const axisX = orthoU.clone().multiplyScalar(cA).addScaledVector(tangentV, sA);
        const axisY = orthoU.clone().multiplyScalar(-sA).addScaledVector(tangentV, cA);

        const parity = (i + j) % 2;
        cells.push({
          u: uC,
          v: vC,
          pos: centerSample.pos,
          normal: centerSample.normal,
          axisX,
          axisY,
          duVec: centerSample.du,
          dvVec: centerSample.dv,
          idealRadius,
          parity,
          layerOffsetSign: parity === 0 ? 1 : -1,
          rowOrder: j,
          colOrder: i,
          neighborCount: 4,
        });
      }
    }
  }

  // Quantize all surface cells into 3–5 standardized fabrication diameters (M1..Mk)
  const { assignments, tierRadii, tierDiametersMm } = quantizeRadiiIntoTiers(
    cells.map((c) => c.idealRadius),
    sizeClasses,
    pattern === 'tripodShell',
  );

  // Pre-build the 2D spec & dome triangulation once per size tier (all parts in M_k share identical 2D cut geometry!)
  const tierSpecs = tierRadii.map((r) => {
    const spec = buildUnit2D({
      pattern,
      radius: r,
      slotWidth,
      armWidth,
      waistCurve,
      slitDepth,
      apertureRatio,
    });
    if (spec.tripod) return { spec, folded: foldTripod(spec.tripod, r, archLift),
      triangulated: { pts2D: spec.tripod.points, faces: spec.tripod.faces } };
    const triangulated = triangulateUnitWithDome(spec);
    return { spec, triangulated };
  });

  const parts2D: LaserPart2D[] = [];
  const parts3D: Part3DMeshData[] = [];
  const tierCounts = new Array<number>(tierRadii.length).fill(0);
  const tierRunningIndex = new Array<number>(tierRadii.length).fill(0);
  const tierRepresentative2D = new Array<LaserPart2D | undefined>(tierRadii.length);

  // Order cells cleanly by row & column so assembly IDs flow naturally across the shell
  const orderedIndices = cells
    .map((_, idx) => idx)
    .sort((a, b) => cells[a].rowOrder - cells[b].rowOrder || cells[a].colOrder - cells[b].colOrder);

  const totalRows = Math.max(1, nv);

  for (const idx of orderedIndices) {
    const cell = cells[idx];
    const tierIdx = assignments[idx];
    const tierName = `M${tierIdx + 1}`;
    const tierColor = TIER_COLORS[tierIdx % TIER_COLORS.length];
    const diameterMm = tierDiametersMm[tierIdx];
    const tierR = tierRadii[tierIdx];
    tierCounts[tierIdx]++;
    tierRunningIndex[tierIdx]++;

    const seqStr = String(tierRunningIndex[tierIdx]).padStart(2, '0');
    const id = `${tierName}-${seqStr}`;
    const stepIndex = 1 + Math.min(3, Math.floor((4 * cell.rowOrder) / totalRows));

    const { spec, triangulated, folded } = tierSpecs[tierIdx];

    // 1) Flat 1:1 laser cutting part with crisp ASCII engraving (e.g. M1-01 / D48)
    const part2D = buildLaserUnitPart(id, diameterMm, stepIndex, spec);
    if (!tierRepresentative2D[tierIdx]) tierRepresentative2D[tierIdx] = part2D;
    parts2D.push(part2D);

    // 2) Surface-conforming 3D curved/arched unit mesh so arms genuinely hug curvature & lock into neighbors
    const a11 = cell.axisX.dot(cell.duVec);
    const a12 = cell.axisX.dot(cell.dvVec);
    const a21 = cell.axisY.dot(cell.duVec);
    const a22 = cell.axisY.dot(cell.dvVec);
    const det = a11 * a22 - a12 * a21;
    const canProjectToSurface = Math.abs(det) > 1e-5;

    const layerLift = cell.layerOffsetSign * thickness * 0.56;
    const vertices3D = folded ? folded.map(p => {
      const reach = clamp((Math.hypot(p.x, p.y) / tierR - .65) / .35, 0, 1);
      const lead = (1 + Math.sin(3 * Math.atan2(p.y, p.x))) / 2;
      return cell.pos.clone().addScaledVector(cell.axisX, p.x).addScaledVector(cell.axisY, p.y)
        .addScaledVector(cell.normal, p.z + thickness * reach * reach * lead * clamp(archLift / 20, 0, 1));
    }) : triangulated.pts2D.map((pt) => {
      const rNorm = Math.min(1.1, pt.length() / Math.max(1, tierR));
      const domeOffset = archLift * Math.max(0, 1 - rNorm * rNorm) + layerLift;

      // Rigid tangent point as reference fallback
      const rigidPos = cell.pos
        .clone()
        .addScaledVector(cell.axisX, pt.x)
        .addScaledVector(cell.axisY, pt.y)
        .addScaledVector(cell.normal, domeOffset);

      if (!canProjectToSurface) return rigidPos;

      const du = clamp((a22 * pt.x - a12 * pt.y) / det, -0.35, 0.35);
      const dv = clamp((-a21 * pt.x + a11 * pt.y) / det, -0.35, 0.35);
      const surf = sampleExt(cell.u + du, cell.v + dv, cell.normal);

      // Keep physical elastic stretch bounded so the curved 3D part stays faithful to the flat laser-cut sheet
      const targetLen = pt.length();
      const surfDelta = surf.pos.clone().sub(cell.pos);
      const surfLen = surfDelta.length();
      const mappedPos =
        targetLen > 1 && surfLen > 1 && (surfLen > targetLen * 1.28 || surfLen < targetLen * 0.78)
          ? cell.pos.clone().addScaledVector(surfDelta, clamp(surfLen, targetLen * 0.82, targetLen * 1.22) / surfLen)
          : surf.pos;

      return mappedPos.addScaledVector(surf.normal, domeOffset);
    });

    if (!triangulated.faces.length) continue;
    const geom = thickenSheet(vertices3D, triangulated.faces, thickness, false);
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

  return { parts2D, parts3D, moduleTiers };
}
