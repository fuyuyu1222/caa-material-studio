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

const matPoint = (p: Vector2) => new Vector3(p.x, 0, -p.y);
const matDir = (x: number, y: number) => new Vector3(x, 0, -y);

function makeFrame(xAxis: Vector3, yHint: Vector3): Quaternion {
  const x = xAxis.clone();
  if (x.lengthSq() < 1e-12) return new Quaternion();
  x.normalize();
  const z = x.clone().cross(yHint);
  if (z.lengthSq() < 1e-12) {
    const fallback = Math.abs(x.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
    z.copy(x).cross(fallback);
  }
  z.normalize();
  const y = z.clone().cross(x).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
}

function slerpUnitDir(a: Vector3, b: Vector3, t: number): Vector3 {
  const va = a.clone().normalize();
  const vb = b.clone().normalize();
  const dot = Math.max(-1, Math.min(1, va.dot(vb)));
  if (dot > 0.9995) return va.lerp(vb, t).normalize();
  if (dot < -0.9995) {
    const ortho = Math.abs(va.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 0, 1);
    const axis = ortho.sub(va.clone().multiplyScalar(ortho.dot(va))).normalize();
    return va.applyAxisAngle(axis, Math.PI * t).normalize();
  }
  const omega = Math.acos(dot);
  const sinO = Math.sin(omega);
  const wA = Math.sin((1 - t) * omega) / sinO;
  const wB = Math.sin(t * omega) / sinO;
  return va.multiplyScalar(wA).addScaledVector(vb, wB).normalize();
}

interface PatternPrimitives {
  paths: Point2D[][];
  holes: Point2D[][];
}

function sampleSegment(x0: number, y0: number, x1: number, y1: number, steps = 8): Point2D[] {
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
        if (y1 - y0 > 0.012) {
          paths.push(sampleSegment(s, y0, s, y1, 8));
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
        if (y1 - y0 <= 0.015) continue;
        const pts: Point2D[] = [];
        const steps = 12;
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
        if (span <= 0.015) continue;
        const sA = clamp01(sMid - sign * halfStep);
        const sB = clamp01(sMid + sign * halfStep);
        const yA = y0 + span * 0.24;
        const yB = y0 + span * 0.5;
        const yC = y0 + span * 0.76;
        paths.push([
          { x: sA, y: y0 },
          { x: sA, y: yA },
          { x: sMid, y: yB },
          { x: sB, y: yC },
          { x: sB, y: y1 },
        ]);
      }
    }
    return { paths, holes };
  }

  if (pattern === 'fillet') {
    // Step 5: Fillet Lattice — rounded teardrop/spindle cutouts preventing stress risers
    const gap = Math.max(0.09, (1 - slitRatio) * 0.95);
    const rx = Math.min(0.28, 0.24 * slitRatio) / rows;
    const segs = 12;
    for (let r = 0; r < rows; r++) {
      const sCenter = (r + 0.5) / rows;
      const odd = r % 2 === 1;
      const startC = odd ? -1 : 0;
      const endC = odd ? cols : cols - 1;
      for (let c = startC; c <= endC; c++) {
        const offset = odd ? 0.5 : 0;
        const y0 = Math.max(0.008, (c + offset + gap * 0.5) / cols);
        const y1 = Math.min(0.992, (c + 1 + offset - gap * 0.5) / cols);
        const ry = (y1 - y0) * 0.5;
        if (ry < 0.01) continue;
        const yMid = (y0 + y1) * 0.5;
        const loop: Point2D[] = [];
        for (let k = 0; k < segs; k++) {
          const a = (k / segs) * Math.PI * 2;
          const pinch = 0.72 + 0.28 * Math.sin(a) * Math.sin(a);
          loop.push({
            x: clamp01(sCenter + rx * Math.cos(a) * pinch),
            y: clamp01(yMid + ry * Math.sin(a)),
          });
        }
        holes.push(loop);
      }
    }
    return { paths, holes };
  }

  if (pattern === 'beehive') {
    // Step 6: Beehive Lattice — hexagonal cutouts + surrounding split-hex slit arcs
    const hexRows = Math.max(6, Math.round(rows * 0.65));
    const hexCols = Math.max(2, cols);
    const rxOuter = (0.44 * slitRatio) / hexRows;
    const ryOuter = (0.44 * slitRatio) / hexCols;
    const rxInner = rxOuter * 0.48;
    const ryInner = ryOuter * 0.48;

    for (let r = 0; r < hexRows; r++) {
      const cx = (r + 0.5) / hexRows;
      const odd = r % 2 === 1;
      const rowCols = odd ? hexCols - 1 : hexCols;
      for (let c = 0; c < rowCols; c++) {
        const cy = (c + (odd ? 1 : 0.5)) / hexCols;
        if (cy - ryOuter < 0.01 || cy + ryOuter > 0.99) continue;
        if (cx - rxOuter < 0.01 || cx + rxOuter > 0.99) continue;

        const innerHex: Point2D[] = [];
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
          innerHex.push({
            x: clamp01(cx + rxInner * Math.cos(a)),
            y: clamp01(cy + ryInner * Math.sin(a)),
          });
        }
        holes.push(innerHex);

        for (let arc = 0; arc < 3; arc++) {
          const base = (arc * 2) / 6;
          const pts: Point2D[] = [];
          for (let step = 0; step <= 4; step++) {
            const frac = base + (step / 4) * (1.55 / 6);
            const a = frac * Math.PI * 2 + Math.PI / 6;
            pts.push({
              x: clamp01(cx + rxOuter * Math.cos(a)),
              y: clamp01(cy + ryOuter * Math.sin(a)),
            });
          }
          paths.push(pts);
        }
      }
    }
    return { paths, holes };
  }

  // Step 7: Bastian Lattice — Andreas Bastian Mesostructured triangular split-concentric cuts
  const triRows = Math.max(6, Math.round(rows * 0.62));
  const triCols = Math.max(2, cols);
  const dx = 1 / triRows;
  const dy = 1 / triCols;
  const shrink = 0.84 * (0.72 + 0.28 * slitRatio);

  const addSplitTri = (v0: Point2D, v1: Point2D, v2: Point2D, scale: number, openEdge: number) => {
    const cx = (v0.x + v1.x + v2.x) / 3;
    const cy = (v0.y + v1.y + v2.y) / 3;
    const verts = [v0, v1, v2].map((v) => ({
      x: clamp01(cx + (v.x - cx) * scale),
      y: clamp01(cy + (v.y - cy) * scale),
    }));
    const edges: [Point2D, Point2D][] = [
      [verts[0], verts[1]],
      [verts[1], verts[2]],
      [verts[2], verts[0]],
    ];
    for (let e = 0; e < 3; e++) {
      const [a, b] = edges[e];
      if (e === openEdge) {
        paths.push(sampleSegment(a.x, a.y, a.x + (b.x - a.x) * 0.34, a.y + (b.y - a.y) * 0.34, 2));
        paths.push(sampleSegment(a.x + (b.x - a.x) * 0.66, a.y + (b.y - a.y) * 0.66, b.x, b.y, 2));
      } else {
        paths.push(sampleSegment(a.x, a.y, b.x, b.y, 3));
      }
    }
  };

  for (let r = 0; r < triRows; r++) {
    for (let c = 0; c < triCols; c++) {
      const x0 = r * dx;
      const x1 = (r + 1) * dx;
      const y0 = c * dy;
      const y1 = (c + 1) * dy;
      const flip = (r + c) % 2 === 1;
      const tA: [Point2D, Point2D, Point2D] = flip
        ? [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x0, y: y1 }]
        : [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }];
      const tB: [Point2D, Point2D, Point2D] = flip
        ? [{ x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]
        : [{ x: x0, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];

      addSplitTri(tA[0], tA[1], tA[2], shrink, (r + c) % 3);
      addSplitTri(tA[0], tA[1], tA[2], shrink * 0.56, (r + c + 1) % 3);
      addSplitTri(tB[0], tB[1], tB[2], shrink, (r + c + 2) % 3);
      addSplitTri(tB[0], tB[1], tB[2], shrink * 0.56, (r + c) % 3);
    }
  }
  return { paths, holes };
}

/** Empirical torsional compliance factors matched to Aaron Porterfield's 6-pattern tests. */
const PATTERN_COMPLIANCE: Record<KerfPattern, { factor: number; rating: 'high' | 'medium' | 'low'; short: string }> = {
  cross: { factor: 1.48, rating: 'high', short: 'CROSS' },
  wave: { factor: 1.24, rating: 'high', short: 'WAVE' },
  fillet: { factor: 1.15, rating: 'medium', short: 'FILLET' },
  straight: { factor: 1.0, rating: 'medium', short: 'STRAIGHT' },
  bastian: { factor: 0.92, rating: 'medium', short: 'BASTIAN' },
  beehive: { factor: 0.66, rating: 'low', short: 'BEEHIVE' },
};

function computeKerfPhysics(
  state: DesignState,
  avgStripLengthMm: number,
  avgStripWidthMm: number,
  surfaceMinRadiusMm: number,
): KerfPhysicsMetrics {
  const cfg = state.kerfBend;
  const t = bounded(state.material.thickness, 0.3, 5, 3);
  const rows = bounded(cfg.kerfRows, 10, 56, 30);
  const cols = bounded(cfg.kerfCols, 2, 10, 6);
  const slitRatio = bounded(cfg.slitRatio, 0.48, 0.88, 0.74);
  const margin = bounded(cfg.borderMargin, 0.04, 0.2, 0.08);
  const compliance = PATTERN_COMPLIANCE[cfg.pattern] ?? PATTERN_COMPLIANCE.straight;

  const activeLen = Math.max(10, avgStripLengthMm * (1 - 2 * margin));
  const activeWid = Math.max(8, avgStripWidthMm * (1 - 2 * margin));
  const pitch = activeLen / rows;
  const kerfWidthMm = 0.2;
  const springWidth = Math.max(0.5, pitch - kerfWidthMm);
  const springLength = Math.max(2, (activeWid / cols) * slitRatio * 0.5);

  const gammaMax =
    state.material.id === 'acrylic'
      ? 0.011
      : state.material.id === 'cardboard'
        ? 0.045
        : state.material.id === 'aluminum' || state.material.id === 'brass' || state.material.id === 'stainless'
          ? 0.016
          : 0.024;
  const effectiveBar = Math.min(springWidth, t) * 0.7 + Math.max(springWidth, t) * 0.3;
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
  // Default to 1 single whole board; supports splitting into 2..8 strips when desired
  const stripCount = Math.round(bounded(cfg.stripCount, 1, 8, 1));
  const kerfRows = Math.round(bounded(cfg.kerfRows, 10, 56, 30));
  const kerfCols = Math.round(bounded(cfg.kerfCols, 2, 10, 6));
  const slitRatio = bounded(cfg.slitRatio, 0.48, 0.88, 0.74);
  const curvatureAdaptive = bounded(cfg.curvatureAdaptive, 0, 1, 0.55);
  const bendProgress = bounded(cfg.bendProgress, 0, 1, 1);
  const borderMargin = bounded(cfg.borderMargin, 0.04, 0.2, 0.08);
  const thickness = bounded(state.material.thickness, 0.3, 5, 3);

  const isMobius = state.surface.type === 'mobius';
  const isTorus = state.surface.type === 'torus';

  const uSteps = Math.max(32, Math.min(60, Math.round(kerfRows * 1.4)));
  // Even vSteps so vMid = vSteps / 2 is an exact centerline grid rail;
  // full 12 transverse cells on a single whole sheet capture torus tube & saddle double curvature cleanly.
  const vSteps =
    stripCount === 1
      ? isMobius ? 6 : 12
      : Math.max(2, 2 * Math.round(6 / stripCount));
  const vMid = vSteps / 2;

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

  for (let sIdx = 0; sIdx < stripCount; sIdx++) {
    const id = stripCount === 1 ? 'KB1' : `KB${sIdx + 1}`;
    const stepIndex = stripCount === 1 ? 1 : 1 + Math.floor((Math.min(3, stripCount) * sIdx) / stripCount);
    const part = newLaserPart(id, 'STRIP', stepIndex);
    part.cutPaths = [];

    const uStart = isMobius
      ? stripCount === 1 ? 0.004 : sIdx / stripCount
      : 0;
    const uEnd = isMobius
      ? stripCount === 1 ? 0.996 : (sIdx + 1) / stripCount
      : 1;

    const vGap = stripCount > 1 && !isMobius ? 0.008 : 0;
    const v0 = isMobius
      ? 0.015
      : stripCount === 1
        ? isTorus ? 0.012 : 0
        : sIdx / stripCount + vGap * 0.5;
    const v1 = isMobius
      ? 0.985
      : stripCount === 1
        ? isTorus ? 0.988 : 1
        : (sIdx + 1) / stripCount - vGap * 0.5;

    // 1. Sample full 3D grid P3[i][j] and surface normals N3[i][j]
    const P3: Vector3[][] = [];
    const N3: Vector3[][] = [];
    for (let i = 0; i <= uSteps; i++) {
      const u = uStart + ((uEnd - uStart) * i) / uSteps;
      const rowP: Vector3[] = [];
      const rowN: Vector3[] = [];
      for (let j = 0; j <= vSteps; j++) {
        const v = v0 + ((v1 - v0) * j) / vSteps;
        const s = evaluator.samplePoint(u, v);
        rowP.push(s.pos);
        rowN.push(s.normal);
      }
      P3.push(rowP);
      N3.push(rowN);
    }

    // 2. Compute centerline C3[i], true transverse cumulative arc lengths yLocal[i][j], and step arc ds[i]
    const C3: Vector3[] = [];
    const yLocal: number[][] = [];
    let stripWidthSum = 0;
    for (let i = 0; i <= uSteps; i++) {
      C3.push(P3[i][vMid]);
      const ys = new Array<number>(vSteps + 1).fill(0);
      for (let j = vMid + 1; j <= vSteps; j++) {
        ys[j] = ys[j - 1] + Math.max(0.05, P3[i][j].distanceTo(P3[i][j - 1]));
      }
      for (let j = vMid - 1; j >= 0; j--) {
        ys[j] = ys[j + 1] - Math.max(0.05, P3[i][j].distanceTo(P3[i][j + 1]));
      }
      yLocal.push(ys);
      stripWidthSum += ys[vSteps] - ys[0];
    }

    const ds: number[] = [];
    let stripLen = 0;
    for (let i = 0; i < uSteps; i++) {
      const segLen = Math.max(0.1, C3[i + 1].distanceTo(C3[i]));
      ds.push(segLen);
      stripLen += segLen;
    }
    const avgStripW = stripWidthSum / (uSteps + 1);
    totalLengthMm += stripLen;
    totalWidthMm += avgStripW;

    // 3. Build orthonormal 3D centerline frames F1[i] and compute bending curvature kappa[i]
    const T3: Vector3[] = [];
    const B3: Vector3[] = [];
    const F1: Quaternion[] = [];
    for (let i = 0; i <= uSteps; i++) {
      const iPrev = Math.max(0, i - 1);
      const iNext = Math.min(uSteps, i + 1);
      const tang = C3[iNext].clone().sub(C3[iPrev]);
      if (tang.lengthSq() < 1e-12) tang.set(1, 0, 0);
      tang.normalize();
      T3.push(tang);

      const vHint = P3[i][Math.min(vSteps, vMid + 1)].clone().sub(P3[i][Math.max(0, vMid - 1)]);
      if (vHint.lengthSq() < 1e-12) vHint.set(0, 0, 1);
      vHint.normalize();
      const q = makeFrame(tang, vHint);
      F1.push(q);
      B3.push(new Vector3(0, 1, 0).applyQuaternion(q));
    }

    const kappa: number[] = new Array(uSteps + 1).fill(0);
    for (let i = 1; i < uSteps; i++) {
      const nDot = Math.max(-1, Math.min(1, N3[i - 1][vMid].dot(N3[i + 1][vMid])));
      const normalTurn = Math.acos(nDot);
      const tPrev = C3[i].clone().sub(C3[i - 1]).normalize();
      const tNext = C3[i + 1].clone().sub(C3[i]).normalize();
      const tangentTurn = Math.acos(Math.max(-1, Math.min(1, tPrev.dot(tNext))));
      const localArc = Math.max(0.5, ds[i - 1] + ds[i]);
      const kVal = (0.75 * normalTurn + 0.55 * tangentTurn) / localArc;
      kappa[i] = kVal;
      if (kVal > globalMaxKappa) globalMaxKappa = kVal;
    }
    kappa[0] = kappa[1];
    kappa[uSteps] = kappa[uSteps - 1];

    // Smooth kappa (3-tap box filter) for organic kerf density transitions
    const smoothK = kappa.map((k, i) => {
      const prev = kappa[Math.max(0, i - 1)];
      const next = kappa[Math.min(uSteps, i + 1)];
      return 0.25 * prev + 0.5 * k + 0.25 * next;
    });
    const meanK = smoothK.reduce((acc, v) => acc + v, 0) / smoothK.length;

    // Curvature-adaptive CDF along U
    const cdf: number[] = [0];
    for (let i = 0; i < uSteps; i++) {
      const kNorm = meanK > 1e-6 ? (0.5 * (smoothK[i] + smoothK[i + 1])) / meanK : 1;
      const densityWeight = (1 - curvatureAdaptive) + curvatureAdaptive * (0.3 + 1.45 * kNorm);
      cdf.push(cdf[i] + ds[i] * Math.max(0.15, densityWeight));
    }
    const cdfTotal = Math.max(1e-6, cdf[cdf.length - 1]);
    for (let i = 0; i < cdf.length; i++) cdf[i] /= cdfTotal;

    // 4. True-arc-length 2D development P2[i][j] (guaranteed simple non-self-intersecting sheet)
    const phi: number[] = new Array(uSteps + 1).fill(0);
    const maxCumPhi = 0.42 * Math.PI;
    // A single-piece Möbius strip unrolls cleanly as a straight rectangular wood strip
    const allowGeodesicSweep = !(isMobius && stripCount === 1);
    for (let i = 1; i <= uSteps; i++) {
      let dPhi = 0;
      if (allowGeodesicSweep && i < uSteps) {
        const rawTurn = Math.atan2(T3[i].dot(B3[i - 1]), T3[i].dot(T3[i - 1]));
        const maxHalfW = Math.max(Math.abs(yLocal[i][0]), Math.abs(yLocal[i][vSteps]), 1);
        const safeStepTurn = Math.min(0.11, (0.52 * ds[i - 1]) / maxHalfW);
        dPhi = Math.max(-safeStepTurn, Math.min(safeStepTurn, rawTurn));
      }
      phi[i] = Math.max(-maxCumPhi, Math.min(maxCumPhi, phi[i - 1] + dPhi));
    }

    const C2: Vector2[] = [new Vector2(0, 0)];
    for (let i = 0; i < uSteps; i++) {
      const midPhi = 0.5 * (phi[i] + phi[i + 1]);
      C2.push(
        new Vector2(
          C2[i].x + ds[i] * Math.cos(midPhi),
          C2[i].y + ds[i] * Math.sin(midPhi),
        ),
      );
    }

    const P2: Vector2[][] = [];
    const F0: Quaternion[] = [];
    for (let i = 0; i <= uSteps; i++) {
      const tx = Math.cos(phi[i]);
      const ty = Math.sin(phi[i]);
      const nx = -ty;
      const ny = tx;
      F0.push(makeFrame(matDir(tx, ty), matDir(nx, ny)));
      const row2: Vector2[] = [];
      for (let j = 0; j <= vSteps; j++) {
        row2.push(new Vector2(C2[i].x + yLocal[i][j] * nx, C2[i].y + yLocal[i][j] * ny));
      }
      P2.push(row2);
    }

    // Compute flat mat bounding offset for bendProgress < 1 preview (centered cleanly on table)
    let minFx = Infinity;
    let maxFx = -Infinity;
    let minFy = Infinity;
    let maxFy = -Infinity;
    for (let i = 0; i <= uSteps; i++) {
      for (let j = 0; j <= vSteps; j++) {
        const p = P2[i][j];
        if (p.x < minFx) minFx = p.x;
        if (p.x > maxFx) maxFx = p.x;
        if (p.y < minFy) minFy = p.y;
        if (p.y > maxFy) maxFy = p.y;
      }
    }
    const flatW = maxFx - minFx;
    const flatH = maxFy - minFy;
    let matOffset: Vector3;
    if (stripCount === 1) {
      matOffset = new Vector3(-(minFx + maxFx) * 0.5, 0, (minFy + maxFy) * 0.5);
    } else {
      if (cursorX > 0 && cursorX + flatW > 520) {
        cursorX = 0;
        cursorZ += rowDepth + 14;
        rowDepth = 0;
      }
      matOffset = new Vector3(cursorX - minFx, 0, cursorZ + maxFy);
      cursorX += flatW + 14;
      rowDepth = Math.max(rowDepth, flatH);
    }

    // 5. Center-outward arc-length-preserving 0% -> 100% flat-to-bent 3D grid Posed[i][j]
    const Posed: Vector3[][] = Array.from({ length: uSteps + 1 }, () => new Array<Vector3>(vSteps + 1));
    if (bendProgress >= 0.999) {
      for (let i = 0; i <= uSteps; i++) {
        for (let j = 0; j <= vSteps; j++) Posed[i][j] = P3[i][j].clone();
      }
    } else if (bendProgress <= 0.001) {
      for (let i = 0; i <= uSteps; i++) {
        for (let j = 0; j <= vSteps; j++) Posed[i][j] = matPoint(P2[i][j]).add(matOffset);
      }
    } else {
      const uMid = Math.floor(uSteps / 2);
      const RCenter: Quaternion[] = new Array(uSteps + 1);
      const CPosed: Vector3[] = new Array(uSteps + 1);

      RCenter[uMid] = F0[uMid].clone().slerp(F1[uMid], bendProgress);
      CPosed[uMid] = matPoint(C2[uMid]).add(matOffset).lerp(C3[uMid], bendProgress);

      const stepCenter = (prev: number, curr: number) => {
        const dR0 = F0[prev].clone().invert().multiply(F0[curr]);
        const dR1 = F1[prev].clone().invert().multiply(F1[curr]);
        RCenter[curr] = RCenter[prev].clone().multiply(dR0.slerp(dR1, bendProgress));

        const step0World = matPoint(C2[curr]).sub(matPoint(C2[prev]));
        const step1World = C3[curr].clone().sub(C3[prev]);
        const len = Math.max(1e-6, step0World.length() * (1 - bendProgress) + step1World.length() * bendProgress);
        const loc0 = step0World.applyQuaternion(F0[prev].clone().invert());
        const loc1 = step1World.applyQuaternion(F1[prev].clone().invert());
        const locDir = slerpUnitDir(loc0, loc1, bendProgress);
        CPosed[curr] = CPosed[prev].clone().addScaledVector(locDir.applyQuaternion(RCenter[prev]), len);
      };

      for (let i = uMid + 1; i <= uSteps; i++) stepCenter(i - 1, i);
      for (let i = uMid - 1; i >= 0; i--) stepCenter(i + 1, i);

      const plusY = new Vector3(0, 1, 0);
      const minusY = new Vector3(0, -1, 0);
      for (let i = 0; i <= uSteps; i++) {
        Posed[i][vMid] = CPosed[i].clone();
        const invF1 = F1[i].clone().invert();
        for (let j = vMid + 1; j <= vSteps; j++) {
          const seg1 = P3[i][j].clone().sub(P3[i][j - 1]);
          const segLen = Math.max(0.05, seg1.length());
          const loc1 = seg1.applyQuaternion(invF1);
          const dir = slerpUnitDir(plusY, loc1, bendProgress).applyQuaternion(RCenter[i]);
          Posed[i][j] = Posed[i][j - 1].clone().addScaledVector(dir, segLen);
        }
        for (let j = vMid - 1; j >= 0; j--) {
          const seg1 = P3[i][j].clone().sub(P3[i][j + 1]);
          const segLen = Math.max(0.05, seg1.length());
          const loc1 = seg1.applyQuaternion(invF1);
          const dir = slerpUnitDir(minusY, loc1, bendProgress).applyQuaternion(RCenter[i]);
          Posed[i][j] = Posed[i][j + 1].clone().addScaledVector(dir, segLen);
        }
      }
    }

    // 6. Flatten grid vertices & triangulate into a thickened 3D sheet mesh
    const colsCount = vSteps + 1;
    const gridIdx = (i: number, j: number) => i * colsCount + j;
    const posedVerts: Vector3[] = [];
    for (let i = 0; i <= uSteps; i++) {
      for (let j = 0; j <= vSteps; j++) posedVerts.push(Posed[i][j]);
    }
    const triangles: number[] = [];
    for (let i = 0; i < uSteps; i++) {
      for (let j = 0; j < vSteps; j++) {
        const a = gridIdx(i, j);
        const b = gridIdx(i + 1, j);
        const c = gridIdx(i + 1, j + 1);
        const d = gridIdx(i, j + 1);
        triangles.push(a, b, c, a, c, d);
      }
    }
    const skinOffsets: Vector3[] = [];
    const geom = thickenSheet(posedVerts, triangles, thickness, false, skinOffsets);
    const part3D = meshPart(id, 'STRIP', stepIndex, geom);
    parts3D.push(part3D);

    // 7. Bilinear Morph 2D mapper on full (uSteps x vSteps) grid -> exact 2D sheet & 3D curved skin
    const marginU = borderMargin;
    const marginV = Math.max(0.045, borderMargin * 0.85);

    function mapStation(sPattern: number, tPattern: number) {
      const uNorm = marginU + sampleInverseCdf(cdf, sPattern) * (1 - 2 * marginU);
      const vNorm = marginV + tPattern * (1 - 2 * marginV);

      const fu = Math.max(0, Math.min(uSteps - 1e-6, uNorm * uSteps));
      const fv = Math.max(0, Math.min(vSteps - 1e-6, vNorm * vSteps));
      const qu = Math.min(uSteps - 1, Math.floor(fu));
      const qv = Math.min(vSteps - 1, Math.floor(fv));
      const lu = fu - qu;
      const lv = fv - qv;

      // 2D bilinear interpolation
      const p2_00 = P2[qu][qv];
      const p2_10 = P2[qu + 1][qv];
      const p2_01 = P2[qu][qv + 1];
      const p2_11 = P2[qu + 1][qv + 1];
      const x0 = p2_00.x + (p2_10.x - p2_00.x) * lu;
      const y0 = p2_00.y + (p2_10.y - p2_00.y) * lu;
      const x1 = p2_01.x + (p2_11.x - p2_01.x) * lu;
      const y1 = p2_01.y + (p2_11.y - p2_01.y) * lu;
      const pt2D: Point2D = {
        x: x0 + (x1 - x0) * lv,
        y: y0 + (y1 - y0) * lv,
      };

      // 3D bilinear interpolation + skin normal offset
      const p3_00 = Posed[qu][qv];
      const p3_10 = Posed[qu + 1][qv];
      const p3_01 = Posed[qu][qv + 1];
      const p3_11 = Posed[qu + 1][qv + 1];
      const a3 = p3_00.clone().lerp(p3_10, lu);
      const b3 = p3_01.clone().lerp(p3_11, lu);
      const pt3D = a3.lerp(b3, lv);

      const fallbackOff = new Vector3(0, thickness * 0.5, 0);
      const o00 = skinOffsets[gridIdx(qu, qv)] ?? fallbackOff;
      const o10 = skinOffsets[gridIdx(qu + 1, qv)] ?? fallbackOff;
      const o01 = skinOffsets[gridIdx(qu, qv + 1)] ?? fallbackOff;
      const o11 = skinOffsets[gridIdx(qu + 1, qv + 1)] ?? fallbackOff;
      const oa = o00.clone().lerp(o10, lu);
      const ob = o01.clone().lerp(o11, lu);
      const off3D = oa.lerp(ob, lv);

      return { pt2D, pt3D, off3D };
    }

    // Map open kerf cut paths -> 2D red CUT polylines + 3D KerfCutOverlay segments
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

    // Map closed kerf holes (fillet / beehive) -> 2D red CUT holes + 3D KerfCutOverlay segments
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

    // 8. Outer 2D boundary contour walking all 4 edges of the unrolled sheet
    const outerLoop: Point2D[] = [];
    const pushUnique = (pt: Point2D) => {
      const prev = outerLoop[outerLoop.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 1e-3) {
        outerLoop.push({ x: pt.x, y: pt.y });
      }
    };
    for (let i = 0; i <= uSteps; i++) pushUnique({ x: P2[i][0].x, y: P2[i][0].y });
    for (let j = 1; j <= vSteps; j++) pushUnique({ x: P2[uSteps][j].x, y: P2[uSteps][j].y });
    for (let i = uSteps - 1; i >= 0; i--) pushUnique({ x: P2[i][vSteps].x, y: P2[i][vSteps].y });
    for (let j = vSteps - 1; j >= 1; j--) pushUnique({ x: P2[0][j].x, y: P2[0][j].y });
    if (signedArea(outerLoop) < 0) outerLoop.reverse();
    part.cutPolygons.push(outerLoop);

    // 9. Optional seam alignment / closure holes inside solid borders
    // Single-sheet torus (wraps into tube) & mobius (loops head-to-tail) benefit from closure pin holes;
    // multi-strip sheets add inter-strip seam holes.
    const needsClosureHoles = stripCount > 1 || isTorus || isMobius;
    if (cfg.seamHoles && needsClosureHoles) {
      const holeCount = isMobius ? 2 : 4;
      const holeR = Math.min(1.6, Math.max(0.9, avgStripW * marginV * 0.25));
      if (avgStripW * marginV > holeR * 2.6) {
        for (let h = 0; h < holeCount; h++) {
          const uFrac = isMobius
            ? h === 0 ? marginU * 0.48 : 1 - marginU * 0.48
            : marginU + ((h + 0.5) / holeCount) * (1 - 2 * marginU);
          const fu = Math.max(0, Math.min(uSteps - 1e-6, uFrac * uSteps));
          const qu = Math.min(uSteps - 1, Math.floor(fu));
          const lu = fu - qu;
          const sides = isMobius
            ? [0.28, 0.72]
            : isTorus
              ? [marginV * 0.48, 1 - marginV * 0.48]
              : [
                  ...(sIdx > 0 ? [marginV * 0.48] : []),
                  ...(sIdx < stripCount - 1 ? [1 - marginV * 0.48] : []),
                ];
          for (const vFrac of sides) {
            const fv = Math.max(0, Math.min(vSteps - 1e-6, vFrac * vSteps));
            const qv = Math.min(vSteps - 1, Math.floor(fv));
            const lv = fv - qv;
            const p00 = P2[qu][qv];
            const p10 = P2[qu + 1][qv];
            const p01 = P2[qu][qv + 1];
            const p11 = P2[qu + 1][qv + 1];
            const xa = p00.x + (p10.x - p00.x) * lu;
            const ya = p00.y + (p10.y - p00.y) * lu;
            const xb = p01.x + (p11.x - p01.x) * lu;
            const yb = p01.y + (p11.y - p01.y) * lu;
            part.cutCircles.push({
              cx: xa + (xb - xa) * lv,
              cy: ya + (yb - ya) * lv,
              r: holeR,
            });
          }
        }
      }
    }

    // 10. Blue SCORE guide lines marking solid start & end bend margins
    const startIdx = Math.max(1, Math.round(marginU * uSteps));
    const endIdx = Math.min(uSteps - 1, Math.round((1 - marginU) * uSteps));
    const tick = (idx: number) => {
      const a = P2[idx][0].clone().lerp(P2[idx][vSteps], 0.08);
      const b = P2[idx][0].clone().lerp(P2[idx][vSteps], 0.92);
      part.scoreLines.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    };
    tick(startIdx);
    tick(endIdx);

    // 11. Green ENGRAVE label inside solid start margin
    const labelCenter = P2[0][vMid].clone().lerp(P2[startIdx][vMid], 0.48);
    const labelSize = Math.max(2.8, Math.min(5.2, avgStripW * 0.08));
    part.engraveTexts.push({
      x: labelCenter.x,
      y: labelCenter.y,
      text: `${id} ${patternShort}`,
      size: labelSize,
    });

    normalizePart(part);
    parts2D.push(part);
  }

  const surfaceMinRadiusMm = globalMaxKappa > 1e-4 ? Math.min(999, 1 / globalMaxKappa) : 999;
  const kerfPhysics = computeKerfPhysics(
    state,
    totalLengthMm / stripCount,
    totalWidthMm / stripCount,
    surfaceMinRadiusMm,
  );

  return { parts2D, parts3D, kerfCuts3D, kerfPhysics };
}
