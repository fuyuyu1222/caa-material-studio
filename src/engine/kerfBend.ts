import { Matrix4, Quaternion, Vector2, Vector3 } from 'three';
import type {
  DesignState,
  KerfCutSegment3D,
  KerfPattern,
  KerfPhysicsMetrics,
  LaserPart2D,
  Part3DMeshData,
  Point2D,
} from '../types/design';
import { bounded, meshPart, newLaserPart, normalizePart, signedArea, thickenSheet } from './geometry';
import { createSurfaceEvaluator, type SurfaceEvaluator } from './surfaces';

type Face = [number, number, number];
const matPoint = (p: Vector2) => new Vector3(p.x, 0, -p.y);

/** Circle-circle intersection on the left side of directed segment a -> b. */
function developLeft(a: Vector2, b: Vector2, ac: number, bc: number): Vector2 {
  const edge = b.clone().sub(a);
  const ab = edge.length();
  if (ab < 1e-8) return a.clone().add(new Vector2(Math.max(ac, 0.1), 0));
  const along = (ab * ab + ac * ac - bc * bc) / (2 * ab);
  const disc = ac * ac - along * along;
  const minH = Math.min(ac, bc, ab) * 0.04;
  const height = Math.max(minH, Math.sqrt(Math.max(0, disc)));
  edge.divideScalar(ab);
  return a
    .clone()
    .addScaledVector(edge, along)
    .addScaledVector(new Vector2(-edge.y, edge.x), height);
}

function triFrame(a: Vector3, b: Vector3, c: Vector3): Quaternion {
  const x = b.clone().sub(a);
  if (x.lengthSq() < 1e-12) return new Quaternion();
  x.normalize();
  const z = x.clone().cross(c.clone().sub(a));
  if (z.lengthSq() < 1e-12) return new Quaternion();
  z.normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, z.clone().cross(x), z));
}

function bendPoses(faces: Face[], flat: Vector2[], target: Vector3[], progress: number, matOffset: Vector3) {
  const poses: { rotation: Quaternion; translation: Vector3 }[] = [];
  let prevTarget = new Quaternion();
  for (const [a, b, c] of faces) {
    const origin = matPoint(flat[a]);
    const wanted = triFrame(target[a], target[b], target[c])
      .multiply(triFrame(origin, matPoint(flat[b]), matPoint(flat[c])).invert());
    const parent = poses[poses.length - 1];
    const relative = prevTarget.clone().invert().multiply(wanted);
    const rotation = (parent?.rotation.clone() ?? new Quaternion())
      .multiply(new Quaternion().slerp(relative, progress));
    const anchor = parent
      ? origin.clone().applyQuaternion(parent.rotation).add(parent.translation)
      : origin.clone().add(matOffset).lerp(target[a], progress);
    poses.push({ rotation, translation: anchor.sub(origin.applyQuaternion(rotation)) });
    prevTarget = wanted;
  }
  return poses;
}

interface PatternPrimitives {
  paths: Point2D[][];
  holes: Point2D[][];
}

function sampleSegment(x0: number, y0: number, x1: number, y1: number, steps = 5): Point2D[] {
  const pts: Point2D[] = [];
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    pts.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t });
  }
  return pts;
}

/**
 * Generates one of the 6 lattice-hinge kerf patterns from Aaron Porterfield's
 * "Curved Laser Bent Wood" in normalized unit-square coordinates:
 *   x in [0, 1] -> along strip length / bend direction (rows)
 *   y in [0, 1] -> across strip width (cols)
 */
function buildKerfPatternUV(
  pattern: KerfPattern,
  rows: number,
  cols: number,
  slitRatio: number,
): PatternPrimitives {
  const paths: Point2D[][] = [];
  const holes: Point2D[][] = [];
  const clamp01 = (v: number) => Math.max(0.005, Math.min(0.995, v));

  if (pattern === 'straight') {
    // Step 2: Straight Lattice — staggered transverse torsion slits
    const gap = Math.max(0.06, (1 - slitRatio) * 0.92);
    for (let r = 0; r < rows; r++) {
      const s = (r + 0.5) / rows;
      const odd = r % 2 === 1;
      const startC = odd ? -1 : 0;
      const endC = odd ? cols : cols - 1;
      for (let c = startC; c <= endC; c++) {
        const offset = odd ? 0.5 : 0;
        const y0 = Math.max(0.005, (c + offset + gap * 0.5) / cols);
        const y1 = Math.min(0.995, (c + 1 + offset - gap * 0.5) / cols);
        if (y1 - y0 > 0.015) {
          paths.push(sampleSegment(s, y0, s, y1, 5));
        }
      }
    }
    return { paths, holes };
  }

  if (pattern === 'wave') {
    // Step 3: Wave Lattice — interlocking rounded-stepped S-wave slits
    const gap = Math.max(0.07, (1 - slitRatio) * 0.85);
    const amp = 0.34 / rows;
    const tanhNorm = Math.tanh(2.2);
    for (let r = 0; r < rows; r++) {
      const sBase = (r + 0.5) / rows;
      const odd = r % 2 === 1;
      const startC = odd ? -1 : 0;
      const endC = odd ? cols : cols - 1;
      for (let c = startC; c <= endC; c++) {
        const offset = odd ? 0.5 : 0;
        const y0 = Math.max(0.005, (c + offset + gap * 0.5) / cols);
        const y1 = Math.min(0.995, (c + 1 + offset - gap * 0.5) / cols);
        if (y1 - y0 <= 0.02) continue;
        const pts: Point2D[] = [];
        const steps = 10;
        for (let k = 0; k <= steps; k++) {
          const y = y0 + ((y1 - y0) * k) / steps;
          const phase = y * cols * 2 * Math.PI + (odd ? Math.PI : 0);
          const wave = Math.tanh(2.2 * Math.sin(phase)) / tanhNorm;
          pts.push({ x: clamp01(sBase + amp * wave), y });
        }
        paths.push(pts);
      }
    }
    return { paths, holes };
  }

  if (pattern === 'cross') {
    // Step 4: Cross Lattice — most flexible oblique stepped-chevron / Z-link slits
    const gap = Math.max(0.06, (1 - slitRatio) * 0.78);
    const halfStep = 0.31 / rows;
    for (let r = 0; r < rows; r++) {
      const sMid = (r + 0.5) / rows;
      const odd = r % 2 === 1;
      const sign = odd ? -1 : 1;
      const startC = odd ? -1 : 0;
      const endC = odd ? cols : cols - 1;
      for (let c = startC; c <= endC; c++) {
        const offset = odd ? 0.5 : 0;
        const y0 = Math.max(0.005, (c + offset + gap * 0.5) / cols);
        const y1 = Math.min(0.995, (c + 1 + offset - gap * 0.5) / cols);
        const span = y1 - y0;
        if (span <= 0.02) continue;
        const sA = clamp01(sMid - sign * halfStep);
        const sB = clamp01(sMid + sign * halfStep);
        const yA = y0 + span * 0.24;
        const yB = y0 + span * 0.36;
        const yC = y0 + span * 0.64;
        const yD = y0 + span * 0.76;
        paths.push([
          { x: sA, y: y0 },
          { x: sA, y: yA },
          { x: sB, y: yB },
          { x: sB, y: yC },
          { x: sA, y: yD },
          { x: sA, y: y1 },
        ]);
      }
    }
    return { paths, holes };
  }

  if (pattern === 'fillet') {
    // Step 5: Fillet Lattice — stress-relieved rounded teardrop/spindle cutouts
    const gap = Math.max(0.14, (1 - slitRatio) * 0.95);
    const halfS = Math.min(0.36, 0.22 + 0.14 * slitRatio) / rows;
    for (let r = 0; r < rows; r++) {
      const sMid = (r + 0.5) / rows;
      const odd = r % 2 === 1;
      const cellCols = odd ? Math.max(1, cols - 1) : cols;
      for (let c = 0; c < cellCols; c++) {
        const yCenter = (c + (odd ? 1 : 0.5)) / cols;
        const halfY = Math.max(0.015, ((1 - gap) * 0.44) / cols);
        if (yCenter - halfY < 0.008 || yCenter + halfY > 0.992) continue;
        // Smooth dog-bone / teardrop spindle: wider rounded bulbs near ends, pinched waist,
        // or smooth rounded almond-dumbbell profile matching step5_fillet.jpg
        const loop: Point2D[] = [];
        const segs = 20;
        for (let k = 0; k < segs; k++) {
          const theta = (k / segs) * Math.PI * 2;
          const cosT = Math.cos(theta);
          const sinT = Math.sin(theta);
          // Modulate s-radius so ends stay plump/rounded (bulb) and middle swells organically
          const bulb = 0.68 + 0.32 * Math.cos(2 * theta);
          const x = clamp01(sMid + halfS * sinT * bulb);
          const y = clamp01(yCenter + halfY * cosT);
          loop.push({ x, y });
        }
        // Ensure clockwise (negative area) for internal hole consistency
        if (signedArea(loop) > 0) loop.reverse();
        holes.push(loop);
      }
    }
    return { paths, holes };
  }

  if (pattern === 'beehive') {
    // Step 6: Beehive Lattice — staggered hex cutouts + surrounding split-hex slit arcs
    const hexRows = Math.max(4, Math.round(rows * 0.55));
    const hexCols = Math.max(2, cols);
    const rS = 0.42 / hexRows;
    const rY = 0.44 / hexCols;
    const innerScale = 0.42 + 0.18 * slitRatio;
    const outerScale = 0.78;
    for (let r = 0; r < hexRows; r++) {
      const sCenter = (r + 0.5) / hexRows;
      const odd = r % 2 === 1;
      const countC = odd ? Math.max(1, hexCols - 1) : hexCols;
      for (let c = 0; c < countC; c++) {
        const yCenter = (c + (odd ? 1 : 0.5)) / hexCols;
        if (yCenter - rY < 0.005 || yCenter + rY > 0.995) continue;
        // Inner closed hexagonal cutout
        const inner: Point2D[] = [];
        for (let k = 0; k < 6; k++) {
          const ang = (k * Math.PI) / 3 + Math.PI / 6;
          inner.push({
            x: clamp01(sCenter + rS * innerScale * Math.cos(ang)),
            y: clamp01(yCenter + rY * innerScale * Math.sin(ang)),
          });
        }
        if (signedArea(inner) > 0) inner.reverse();
        holes.push(inner);

        // Two opposing C-shaped open hex-slit brackets leaving two short hinge bridges
        const outerVerts: Point2D[] = [];
        for (let k = 0; k < 6; k++) {
          const ang = (k * Math.PI) / 3 + Math.PI / 6;
          outerVerts.push({
            x: clamp01(sCenter + rS * outerScale * Math.cos(ang)),
            y: clamp01(yCenter + rY * outerScale * Math.sin(ang)),
          });
        }
        const trim = Math.max(0.14, (1 - slitRatio) * 0.45);
        const lerpPt = (a: Point2D, b: Point2D, t: number): Point2D => ({
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
        });
        // Bracket 1: from edge 5->0 (trimmed) through vertices 0,1,2 to edge 2->3 (trimmed)
        paths.push([
          lerpPt(outerVerts[5], outerVerts[0], 0.5 + trim),
          outerVerts[0],
          outerVerts[1],
          outerVerts[2],
          lerpPt(outerVerts[2], outerVerts[3], 0.5 - trim),
        ]);
        // Bracket 2: from edge 2->3 (trimmed) through vertices 3,4,5 to edge 5->0 (trimmed)
        paths.push([
          lerpPt(outerVerts[2], outerVerts[3], 0.5 + trim),
          outerVerts[3],
          outerVerts[4],
          outerVerts[5],
          lerpPt(outerVerts[5], outerVerts[0], 0.5 - trim),
        ]);
      }
    }
    return { paths, holes };
  }

  // Step 7: Bastian Lattice — Andreas Bastian mesostructured nested split-triangles
  const triRows = Math.max(4, Math.round(rows * 0.5));
  const triCols = Math.max(2, cols);
  const gapFrac = Math.max(0.14, (1 - slitRatio) * 0.42);
  const lerpPt = (a: Point2D, b: Point2D, t: number): Point2D => ({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  });

  function emitNestedTriangle(v0: Point2D, v1: Point2D, v2: Point2D, flip: number) {
    const cx = (v0.x + v1.x + v2.x) / 3;
    const cy = (v0.y + v1.y + v2.y) / 3;
    const shrink = (v: Point2D, k: number): Point2D => ({
      x: clamp01(cx + (v.x - cx) * k),
      y: clamp01(cy + (v.y - cy) * k),
    });
    const rings = [0.78, 0.46];
    rings.forEach((scale, ringIdx) => {
      const verts = [shrink(v0, scale), shrink(v1, scale), shrink(v2, scale)];
      // Leave a torsional hinge bridge centered on a rotating edge per concentric ring
      const bridgeEdge = (ringIdx + flip) % 3;
      const a = verts[bridgeEdge];
      const b = verts[(bridgeEdge + 1) % 3];
      const c = verts[(bridgeEdge + 2) % 3];
      const g = Math.min(0.36, gapFrac * (ringIdx === 0 ? 1 : 1.15));
      paths.push([
        lerpPt(a, b, 0.5 + g * 0.5),
        b,
        c,
        a,
        lerpPt(a, b, 0.5 - g * 0.5),
      ]);
    });
  }

  for (let r = 0; r < triRows; r++) {
    const x0 = r / triRows;
    const x1 = (r + 1) / triRows;
    for (let c = 0; c < triCols; c++) {
      const y0 = c / triCols;
      const y1 = (c + 1) / triCols;
      const yMid = (y0 + y1) * 0.5;
      const even = (r + c) % 2 === 0;
      if (even) {
        // Two complementary right/isosceles triangles tiling the cell cleanly
        emitNestedTriangle({ x: x0, y: y0 }, { x: x0, y: y1 }, { x: x1, y: yMid }, 0);
        emitNestedTriangle({ x: x0, y: y0 }, { x: x1, y: yMid }, { x: x1, y: y0 }, 1);
        emitNestedTriangle({ x: x0, y: y1 }, { x: x1, y: y1 }, { x: x1, y: yMid }, 2);
      } else {
        emitNestedTriangle({ x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: yMid }, 1);
        emitNestedTriangle({ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x0, y: yMid }, 2);
        emitNestedTriangle({ x: x0, y: y1 }, { x: x0, y: yMid }, { x: x1, y: y1 }, 0);
      }
    }
  }
  return { paths, holes };
}

const PATTERN_COMPLIANCE: Record<KerfPattern, { factor: number; rating: 'high' | 'medium' | 'low'; short: string }> = {
  cross: { factor: 1.32, rating: 'high', short: 'CROSS' },
  fillet: { factor: 1.14, rating: 'high', short: 'FILLET' },
  straight: { factor: 1.0, rating: 'high', short: 'STRAIGHT' },
  wave: { factor: 0.92, rating: 'medium', short: 'WAVE' },
  bastian: { factor: 0.64, rating: 'medium', short: 'BASTIAN' },
  beehive: { factor: 0.48, rating: 'low', short: 'BEEHIVE' },
};

function computeKerfPhysics(
  state: DesignState,
  avgStripLengthMm: number,
  avgStripWidthMm: number,
  surfaceMinRadiusMm: number,
): KerfPhysicsMetrics {
  const { pattern, kerfRows, kerfCols, slitRatio, borderMargin } = state.kerfBend;
  const thickness = bounded(state.material.thickness, 0.3, 5, 3);
  const activeLength = Math.max(10, avgStripLengthMm * (1 - 2 * borderMargin));
  const activeWidth = Math.max(8, avgStripWidthMm * (1 - 2 * borderMargin));

  const pitch = activeLength / Math.max(1, kerfRows); // spacing between adjacent kerf rows (spring width)
  const springWidth = Math.max(0.8, pitch * 0.85);
  const springLength = Math.max(2, (activeWidth / Math.max(1, kerfCols)) * slitRatio * 0.5);

  // Material elastic shear strain allowance (wood/cardboard/acrylic/metal)
  const matShearStrain: Record<string, number> = {
    cardboard: 0.026,
    walnut: 0.016,
    birch: 0.012,
    acrylic: 0.015,
    aluminum: 0.008,
    brass: 0.009,
    stainless: 0.006,
  };
  const gammaMax = matShearStrain[state.material.id] ?? 0.012;
  const compliance = PATTERN_COMPLIANCE[pattern];

  // Torsional twist angle per row: theta ~ gammaMax * (L_s / min(w_s, t)) * compliance
  const effectiveBar = Math.max(0.5, Math.min(springWidth, thickness));
  const twistPerRowRad = Math.min(0.32, Math.max(0.012, (gammaMax * springLength * compliance.factor) / effectiveBar));
  const achievableRadiusMm = Math.max(8, Math.min(999, pitch / twistPerRowRad));

  const ratio = surfaceMinRadiusMm / achievableRadiusMm;
  const bendSafety: KerfPhysicsMetrics['bendSafety'] =
    ratio >= 1.15 ? 'safe' : ratio >= 0.78 ? 'tight' : 'risk';

  const summaryZh =
    bendSafety === 'safe'
      ? `曲面最小弯折半径 ${Math.round(surfaceMinRadiusMm)} mm ≥ 切缝允许半径 ${Math.round(achievableRadiusMm)} mm（扭转安全）`
      : bendSafety === 'tight'
        ? `局部弯折较紧（曲面 R=${Math.round(surfaceMinRadiusMm)} mm / 允许 ${Math.round(achievableRadiusMm)} mm），建议开启曲率自适应或试切样条`
        : `局部曲率过急（曲面 R=${Math.round(surfaceMinRadiusMm)} mm < 允许 ${Math.round(achievableRadiusMm)} mm），易沿木纹断裂，请加密切缝或改用十字/圆角晶格`;

  return {
    avgSpringLengthMm: Number(springLength.toFixed(1)),
    avgSpringWidthMm: Number(springWidth.toFixed(1)),
    surfaceMinRadiusMm: Number(surfaceMinRadiusMm.toFixed(1)),
    achievableRadiusMm: Number(achievableRadiusMm.toFixed(1)),
    flexibilityRating: compliance.rating,
    bendSafety,
    summaryZh,
  };
}

/** Sample inverse CDF so pattern rows bunch densely in high-curvature zones. */
function sampleInverseCdf(cdf: number[], s: number): number {
  const target = Math.max(0, Math.min(1, s));
  const n = cdf.length - 1;
  let lo = 0;
  let hi = n;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (cdf[mid] <= target) lo = mid;
    else hi = mid;
  }
  const span = Math.max(1e-9, cdf[hi] - cdf[lo]);
  const frac = (target - cdf[lo]) / span;
  return (lo + frac) / n;
}

export function generateKerfBend(
  state: DesignState,
  evaluator: SurfaceEvaluator = createSurfaceEvaluator(state.surface),
): {
  parts2D: LaserPart2D[];
  parts3D: Part3DMeshData[];
  kerfCuts3D: Record<string, KerfCutSegment3D[]>;
  kerfPhysics: KerfPhysicsMetrics;
} {
  const cfg = state.kerfBend;
  const pattern: KerfPattern = cfg.pattern || 'straight';
  const rawStrips = Math.round(bounded(cfg.stripCount, 1, 8, 4));
  // Mobius is a full closed loop (~600mm perimeter), so keep at least 2 segments to fit standard laser beds cleanly
  const stripCount = state.surface.type === 'mobius' ? Math.max(2, rawStrips) : rawStrips;
  const kerfRows = Math.round(bounded(cfg.kerfRows, 10, 56, 26));
  const kerfCols = Math.round(bounded(cfg.kerfCols, 2, 10, 4));
  const slitRatio = bounded(cfg.slitRatio, 0.48, 0.88, 0.74);
  const curvatureAdaptive = bounded(cfg.curvatureAdaptive, 0, 1, 0.55);
  const bendProgress = bounded(cfg.bendProgress, 0, 1, 1);
  const borderMargin = bounded(cfg.borderMargin, 0.04, 0.2, 0.08);
  const thickness = bounded(state.material.thickness, 0.3, 5, 3);

  const stations = Math.max(32, Math.min(64, Math.round(kerfRows * 1.4)));
  const primitives = buildKerfPatternUV(pattern, kerfRows, kerfCols, slitRatio);
  const patternShort = PATTERN_COMPLIANCE[pattern].short;

  const parts2D: LaserPart2D[] = [];
  const parts3D: Part3DMeshData[] = [];
  const kerfCuts3D: Record<string, KerfCutSegment3D[]> = {};

  let totalLengthMm = 0;
  let totalWidthMm = 0;
  let globalMaxKappa = 0;
  let cursorX = 0;
  let cursorZ = 0;
  let rowDepth = 0;

  const isMobius = state.surface.type === 'mobius';
  const isTorus = state.surface.type === 'torus';

  for (let sIdx = 0; sIdx < stripCount; sIdx++) {
    const id = `KB${sIdx + 1}`;
    const stepIndex = 1 + Math.floor((Math.min(3, stripCount) * sIdx) / stripCount);
    const part = newLaserPart(id, 'STRIP', stepIndex);
    part.cutPaths = [];

    // Sample strip boundary rails L3[0..stations], R3[0..stations]
    const L3: Vector3[] = [];
    const R3: Vector3[] = [];
    const railNormals: Vector3[] = [];

    const uStart = isMobius ? sIdx / stripCount : 0;
    const uEnd = isMobius ? (sIdx + 1) / stripCount : 1;
    // Slight clearance on torus/saddle seams so petals read cleanly without z-fighting
    const vGap = stripCount > 1 && !isMobius ? 0.008 : 0;
    const v0 = isMobius ? 0.02 : sIdx / stripCount + vGap * 0.5;
    const v1 = isMobius ? 0.98 : (sIdx + 1) / stripCount - vGap * 0.5;

    for (let i = 0; i <= stations; i++) {
      const t = i / stations;
      const u = uStart + (uEnd - uStart) * t;
      const sL = evaluator.samplePoint(u, v0);
      const sR = evaluator.samplePoint(u, v1);
      L3.push(sL.pos);
      R3.push(sR.pos);
      const avgN = sL.normal.clone().add(sR.normal);
      if (avgN.lengthSq() < 1e-12) avgN.set(0, 1, 0);
      railNormals.push(avgN.normalize());
    }

    // Compute centerline arc lengths & discrete bending curvature kappa[i]
    const centers = L3.map((l, i) => l.clone().add(R3[i]).multiplyScalar(0.5));
    const ds: number[] = [];
    let stripLen = 0;
    let stripWidthSum = 0;
    for (let i = 0; i < stations; i++) {
      const segLen = Math.max(0.1, centers[i + 1].distanceTo(centers[i]));
      ds.push(segLen);
      stripLen += segLen;
      stripWidthSum += L3[i].distanceTo(R3[i]);
    }
    stripWidthSum += L3[stations].distanceTo(R3[stations]);
    const avgStripW = stripWidthSum / (stations + 1);
    totalLengthMm += stripLen;
    totalWidthMm += avgStripW;

    const kappa: number[] = new Array(stations + 1).fill(0);
    for (let i = 1; i < stations; i++) {
      const nDot = Math.max(-1, Math.min(1, railNormals[i - 1].dot(railNormals[i + 1])));
      const normalTurn = Math.acos(nDot);
      const tPrev = centers[i].clone().sub(centers[i - 1]).normalize();
      const tNext = centers[i + 1].clone().sub(centers[i]).normalize();
      const tDot = Math.max(-1, Math.min(1, tPrev.dot(tNext)));
      const tangentTurn = Math.acos(tDot);
      const localArc = Math.max(0.5, ds[i - 1] + ds[i]);
      // Bending curvature combines surface normal swing and centerline bend
      const kVal = (0.75 * normalTurn + 0.55 * tangentTurn) / localArc;
      kappa[i] = kVal;
      if (kVal > globalMaxKappa) globalMaxKappa = kVal;
    }
    kappa[0] = kappa[1];
    kappa[stations] = kappa[stations - 1];

    // Smooth kappa slightly (3-tap box filter) for organic density transitions
    const smoothK = kappa.map((k, i) => {
      const prev = kappa[Math.max(0, i - 1)];
      const next = kappa[Math.min(stations, i + 1)];
      return 0.25 * prev + 0.5 * k + 0.25 * next;
    });
    const meanK = smoothK.reduce((acc, v) => acc + v, 0) / smoothK.length;

    // Build cumulative distribution function (CDF) for curvature-adaptive kerf spacing
    const cdf: number[] = [0];
    for (let i = 0; i < stations; i++) {
      const kNorm = meanK > 1e-6 ? 0.5 * (smoothK[i] + smoothK[i + 1]) / meanK : 1;
      const densityWeight = (1 - curvatureAdaptive) + curvatureAdaptive * (0.3 + 1.45 * kNorm);
      cdf.push(cdf[i] + ds[i] * Math.max(0.15, densityWeight));
    }
    const cdfTotal = Math.max(1e-6, cdf[cdf.length - 1]);
    for (let i = 0; i < cdf.length; i++) cdf[i] /= cdfTotal;

    // True-length quad-by-quad 2D development (UnrollSrf)
    const L2: Vector2[] = [new Vector2(0, 0)];
    const R2: Vector2[] = [new Vector2(0, Math.max(1, L3[0].distanceTo(R3[0])))];
    const targetVerts: Vector3[] = [L3[0], R3[0]];
    const flatVerts: Vector2[] = [L2[0], R2[0]];
    const faces: Face[] = [];
    const owners: number[] = [0, 0];

    for (let i = 0; i < stations; i++) {
      const aL = L2[i];
      const aR = R2[i];
      const nextL = developLeft(aR, aL, R3[i].distanceTo(L3[i + 1]), L3[i].distanceTo(L3[i + 1]));
      const nextR = developLeft(aR, nextL, R3[i].distanceTo(R3[i + 1]), L3[i + 1].distanceTo(R3[i + 1]));
      L2.push(nextL);
      R2.push(nextR);
      targetVerts.push(L3[i + 1], R3[i + 1]);
      flatVerts.push(nextL, nextR);

      const iL0 = 2 * i;
      const iR0 = 2 * i + 1;
      const iL1 = 2 * (i + 1);
      const iR1 = 2 * (i + 1) + 1;
      const fA = faces.length;
      faces.push([iR0, iL0, iL1]);
      owners[iL1] = fA;
      const fB = faces.length;
      faces.push([iR0, iL1, iR1]);
      owners[iR1] = fB;
    }

    // Compute flat mat bounding offset for bendProgress < 1 preview
    let minFx = Infinity;
    let maxFx = -Infinity;
    let minFy = Infinity;
    let maxFy = -Infinity;
    for (const p of flatVerts) {
      if (p.x < minFx) minFx = p.x;
      if (p.x > maxFx) maxFx = p.x;
      if (p.y < minFy) minFy = p.y;
      if (p.y > maxFy) maxFy = p.y;
    }
    const flatW = maxFx - minFx;
    const flatH = maxFy - minFy;
    if (cursorX > 0 && cursorX + flatW > 520) {
      cursorX = 0;
      cursorZ += rowDepth + 14;
      rowDepth = 0;
    }
    const matOffset = new Vector3(cursorX - minFx, 0, cursorZ + maxFy);
    cursorX += flatW + 14;
    rowDepth = Math.max(rowDepth, flatH);

    // Posed 3D vertices interpolating smoothly from flat sheet (0) to bent surface (1)
    const poses = bendPoses(faces, flatVerts, targetVerts, bendProgress, matOffset);
    const posedVerts: Vector3[] = flatVerts.map((p, k) => {
      if (bendProgress >= 0.999) return targetVerts[k].clone();
      const pose = poses[owners[k] ?? 0];
      return matPoint(p).applyQuaternion(pose.rotation).add(pose.translation);
    });

    const posedL3: Vector3[] = [];
    const posedR3: Vector3[] = [];
    for (let i = 0; i <= stations; i++) {
      posedL3.push(posedVerts[2 * i]);
      posedR3.push(posedVerts[2 * i + 1]);
    }

    // Build thickened 3D strip mesh + per-vertex skin offsets for crisp 3D kerf overlay
    const triangles = faces.flat();
    const skinOffsets: Vector3[] = [];
    const geom = thickenSheet(posedVerts, triangles, thickness, false, skinOffsets);
    const part3D = meshPart(id, 'STRIP', stepIndex, geom);
    parts3D.push(part3D);

    // Helper: bilinear map from pattern UV (s, t) -> 2D unrolled point & 3D bent point + normal offset
    const marginU = borderMargin;
    const marginV = Math.max(0.055, borderMargin * 0.95);

    function mapStation(sPattern: number, tPattern: number) {
      const uNorm = marginU + sampleInverseCdf(cdf, sPattern) * (1 - 2 * marginU);
      const vNorm = marginV + tPattern * (1 - 2 * marginV);
      const fIdx = Math.max(0, Math.min(stations - 1e-6, uNorm * stations));
      const q = Math.min(stations - 1, Math.floor(fIdx));
      const lu = fIdx - q;
      const lv = vNorm;

      // 2D bilinear interpolation on developed quad
      const p2L = L2[q].clone().lerp(L2[q + 1], lu);
      const p2R = R2[q].clone().lerp(R2[q + 1], lu);
      const pt2D: Point2D = {
        x: p2L.x + (p2R.x - p2L.x) * lv,
        y: p2L.y + (p2R.y - p2L.y) * lv,
      };

      // 3D bilinear interpolation on posed quad + skin offset
      const p3L = posedL3[q].clone().lerp(posedL3[q + 1], lu);
      const p3R = posedR3[q].clone().lerp(posedR3[q + 1], lu);
      const pt3D = p3L.lerp(p3R, lv);

      const oL0 = skinOffsets[2 * q] ?? new Vector3(0, thickness / 2, 0);
      const oR0 = skinOffsets[2 * q + 1] ?? new Vector3(0, thickness / 2, 0);
      const oL1 = skinOffsets[2 * (q + 1)] ?? new Vector3(0, thickness / 2, 0);
      const oR1 = skinOffsets[2 * (q + 1) + 1] ?? new Vector3(0, thickness / 2, 0);
      const offL = oL0.clone().lerp(oL1, lu);
      const offR = oR0.clone().lerp(oR1, lu);
      const off3D = offL.lerp(offR, lv);

      return { pt2D, pt3D, off3D };
    }

    // Map all open kerf cut paths -> 2D red CUT polylines + 3D KerfCutOverlay segments
    const segs3D: KerfCutSegment3D[] = [];
    for (const uvPath of primitives.paths) {
      const mapped2D: Point2D[] = [];
      const mapped3D: { p: Vector3; o: Vector3 }[] = [];
      for (const uv of uvPath) {
        const m = mapStation(uv.x, uv.y);
        mapped2D.push(m.pt2D);
        mapped3D.push({ p: m.pt3D, o: m.off3D });
      }
      part.cutPaths.push(mapped2D);
      for (let k = 0; k < mapped3D.length - 1; k++) {
        segs3D.push({
          p1: mapped3D[k].p.toArray() as [number, number, number],
          p2: mapped3D[k + 1].p.toArray() as [number, number, number],
          offsets: [
            mapped3D[k].o.toArray() as [number, number, number],
            mapped3D[k + 1].o.toArray() as [number, number, number],
          ],
        });
      }
    }

    // Map all closed kerf holes (fillet / beehive) -> 2D red CUT holes + 3D KerfCutOverlay segments
    for (const uvHole of primitives.holes) {
      const mapped2D: Point2D[] = [];
      const mapped3D: { p: Vector3; o: Vector3 }[] = [];
      for (const uv of uvHole) {
        const m = mapStation(uv.x, uv.y);
        mapped2D.push(m.pt2D);
        mapped3D.push({ p: m.pt3D, o: m.off3D });
      }
      if (mapped2D.length >= 3 && Math.abs(signedArea(mapped2D)) > 0.08) {
        if (signedArea(mapped2D) > 0) mapped2D.reverse();
        part.cutHoles.push(mapped2D);
        for (let k = 0; k < mapped3D.length; k++) {
          const next = (k + 1) % mapped3D.length;
          segs3D.push({
            p1: mapped3D[k].p.toArray() as [number, number, number],
            p2: mapped3D[next].p.toArray() as [number, number, number],
            offsets: [
              mapped3D[k].o.toArray() as [number, number, number],
              mapped3D[next].o.toArray() as [number, number, number],
            ],
          });
        }
      }
    }

    kerfCuts3D[id] = segs3D;

    // Outer strip boundary polygon (closed CCW)
    const outerLoop: Point2D[] = [];
    const pushUnique = (pt: Point2D) => {
      const prev = outerLoop[outerLoop.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 1e-3) {
        outerLoop.push({ x: pt.x, y: pt.y });
      }
    };
    for (let i = 0; i <= stations; i++) pushUnique({ x: L2[i].x, y: L2[i].y });
    for (let i = stations; i >= 0; i--) pushUnique({ x: R2[i].x, y: R2[i].y });
    if (signedArea(outerLoop) < 0) outerLoop.reverse();
    part.cutPolygons.push(outerLoop);

    // Optional mating seam alignment / rivet holes inside solid side borders (Bloom Lamp style)
    if (cfg.seamHoles && stripCount > 1) {
      const holeCount = isMobius ? 2 : 4;
      const holeR = Math.min(1.5, Math.max(0.8, avgStripW * marginV * 0.28));
      if (avgStripW * marginV > holeR * 2.6) {
        for (let h = 0; h < holeCount; h++) {
          const uFrac = isMobius
            ? h === 0 ? marginU * 0.48 : 1 - marginU * 0.48
            : marginU + ((h + 0.5) / holeCount) * (1 - 2 * marginU);
          const fIdx = Math.max(0, Math.min(stations - 1e-6, uFrac * stations));
          const q = Math.min(stations - 1, Math.floor(fIdx));
          const lu = fIdx - q;
          const p2L = L2[q].clone().lerp(L2[q + 1], lu);
          const p2R = R2[q].clone().lerp(R2[q + 1], lu);
          const sides = isMobius
            ? [0.28, 0.72]
            : isTorus
              ? [marginV * 0.48, 1 - marginV * 0.48]
              : [
                  ...(sIdx > 0 ? [marginV * 0.48] : []),
                  ...(sIdx < stripCount - 1 ? [1 - marginV * 0.48] : []),
                ];
          for (const lv of sides) {
            part.cutCircles.push({
              cx: p2L.x + (p2R.x - p2L.x) * lv,
              cy: p2L.y + (p2R.y - p2L.y) * lv,
              r: holeR,
            });
          }
        }
      }
    }

    // Subtle blue SCORE alignment guide along start & end bend margins
    const startIdx = Math.max(1, Math.round(marginU * stations));
    const endIdx = Math.min(stations - 1, Math.round((1 - marginU) * stations));
    const tick = (idx: number) => {
      const a = L2[idx].clone().lerp(R2[idx], 0.08);
      const b = L2[idx].clone().lerp(R2[idx], 0.92);
      part.scoreLines.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    };
    tick(startIdx);
    tick(endIdx);

    // Green ENGRAVE part ID + pattern code inside solid start margin
    const labelCenter = L2[0]
      .clone()
      .lerp(L2[startIdx], 0.45)
      .add(R2[0].clone().lerp(R2[startIdx], 0.45))
      .multiplyScalar(0.5);
    const labelSize = Math.max(2.6, Math.min(4.8, avgStripW * 0.12));
    part.engraveTexts.push({
      x: labelCenter.x,
      y: labelCenter.y,
      text: `${id} ${patternShort}`,
      size: labelSize,
    });

    normalizePart(part);
    parts2D.push(part);
  }

  // Shift kerfCuts3D together with parts3D when pipeline grounds parts onto y = 0
  // (We compute the floor shift here or align via groundKerfCuts in pipeline.ts.)
  const surfaceMinRadiusMm = globalMaxKappa > 1e-4 ? Math.min(999, 1 / globalMaxKappa) : 999;
  const kerfPhysics = computeKerfPhysics(
    state,
    totalLengthMm / stripCount,
    totalWidthMm / stripCount,
    surfaceMinRadiusMm,
  );

  return { parts2D, parts3D, kerfCuts3D, kerfPhysics };
}
