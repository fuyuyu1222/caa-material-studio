import { Quaternion, ShapeUtils, Vector2, Vector3 } from 'three';
import type {
  DesignState,
  KerfBendConfig,
  KerfBendZone,
  KerfCutSegment3D,
  KerfPattern,
  KerfPhysicsMetrics,
  Point2D,
} from '../types/design';
import { bounded, meshPart, newLaserPart, normalizePart, signedArea, thickenSheet } from './geometry';
import { assembleKerf, distToLoops, holeDiameter, pointInSheet, pointToSegmentDist, resolveKerfConnectionPoints2D } from './kerfHinge';
import { pointInPolygon } from './vectorImport';

export interface ResolvedKerfSheet {
  outerLoop: Point2D[];
  holes: Point2D[][];
  width: number;
  height: number;
}

export interface ResolvedKerfZone {
  id: string;
  center: Point2D;
  /** Bend direction unit vector (perpendicular to slits) */
  u: Point2D;
  /** Slit direction unit vector (parallel to slits) */
  v: Point2D;
  /** Half width of bending strip along u (mm) */
  halfWidthMm: number;
  /** Span of board along v inside this zone [vMin, vMax] (mm relative to center) */
  vMinMm: number;
  vMaxMm: number;
  /** Target bend angle in degrees (positive = arch downward, negative = cradle upward) */
  bendAngleDeg: number;
  /** Effective bend angle in radians with bendProgress applied */
  effectiveAlphaRad: number;
  /** Target full bend angle in radians (used for safety check regardless of bendProgress) */
  targetAlphaRad: number;
}

export function createDefaultKerfZone(id = 'Z1', overrides?: Partial<KerfBendZone>): KerfBendZone {
  return {
    id,
    centerX: 0.5,
    centerY: 0.5,
    angleDeg: 0,
    zoneWidth: 0.5,
    bendAngleDeg: 135,
    ...overrides,
  };
}

/** Build the 2D flat board silhouette (built-in shape or scaled imported SVG/DXF). */
export function resolveKerfSheetOutline(cfg: KerfBendConfig): ResolvedKerfSheet {
  const targetW = bounded(cfg.sheetWidth, 100, 560, 280);
  const targetH = bounded(cfg.sheetHeight, 60, 380, 160);

  if (cfg.sheetShape === 'custom' && cfg.customVector && cfg.customVector.outerLoop.length >= 3) {
    const cv = cfg.customVector;
    const origW = Math.max(1e-3, cv.origWidth);
    const scale = targetW / origW;
    const outerLoop = cv.outerLoop.map((p) => ({ x: p.x * scale, y: p.y * scale }));
    if (signedArea(outerLoop) < 0) outerLoop.reverse();
    const holes = cv.holes.map((h) => {
      const scaled = h.map((p) => ({ x: p.x * scale, y: p.y * scale }));
      if (signedArea(scaled) > 0) scaled.reverse();
      return scaled;
    });
    return {
      outerLoop,
      holes,
      width: targetW,
      height: Math.max(10, cv.origHeight * scale),
    };
  }

  if (cfg.sheetShape === 'rounded') {
    const r = Math.min(targetW, targetH) * 0.18;
    const pts: Point2D[] = [];
    const corners: [number, number, number, number][] = [
      [targetW - r, r, -Math.PI / 2, 0],
      [targetW - r, targetH - r, 0, Math.PI / 2],
      [r, targetH - r, Math.PI / 2, Math.PI],
      [r, r, Math.PI, Math.PI * 1.5],
    ];
    for (const [cx, cy, a0, a1] of corners) {
      for (let k = 0; k <= 6; k++) {
        const a = a0 + ((a1 - a0) * k) / 6;
        pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
      }
    }
    return { outerLoop: pts, holes: [], width: targetW, height: targetH };
  }

  if (cfg.sheetShape === 'arch') {
    const shoulderY = targetH * 0.46;
    const rx = targetW * 0.5;
    const ry = targetH - shoulderY;
    const pts: Point2D[] = [
      { x: 0, y: 0 },
      { x: targetW, y: 0 },
      { x: targetW, y: shoulderY },
    ];
    const steps = 20;
    for (let k = 1; k < steps; k++) {
      const a = (k / steps) * Math.PI;
      pts.push({
        x: rx + rx * Math.cos(a),
        y: shoulderY + ry * Math.sin(a),
      });
    }
    pts.push({ x: 0, y: shoulderY });
    return { outerLoop: pts, holes: [], width: targetW, height: targetH };
  }

  // Default: 'rect'
  return {
    outerLoop: [
      { x: 0, y: 0 },
      { x: targetW, y: 0 },
      { x: targetW, y: targetH },
      { x: 0, y: targetH },
    ],
    holes: [],
    width: targetW,
    height: targetH,
  };
}

export function resolveKerfZones(cfg: KerfBendConfig, sheet: ResolvedKerfSheet): ResolvedKerfZone[] {
  const rawZones = cfg.zones && cfg.zones.length > 0 ? cfg.zones.slice(0, 3) : [createDefaultKerfZone()];
  const bendProgress = bounded(cfg.bendProgress, 0, 1, 1);

  return rawZones.map((z, idx) => {
    const centerX = bounded(z.centerX, 0.05, 0.95, 0.5);
    const centerY = bounded(z.centerY, 0.05, 0.95, 0.5);
    const angleDeg = bounded(z.angleDeg, -90, 90, 0);
    const zoneWidth = bounded(z.zoneWidth, 0.12, 0.95, 0.5);
    const bendAngleDeg = bounded(z.bendAngleDeg, -180, 180, 135);

    const theta = (angleDeg * Math.PI) / 180;
    // angleDeg = 0 -> vertical slits v=(0,1), bends horizontally along u=(1,0)
    const u: Point2D = { x: Math.cos(theta), y: -Math.sin(theta) };
    const v: Point2D = { x: Math.sin(theta), y: Math.cos(theta) };
    const center: Point2D = { x: centerX * sheet.width, y: centerY * sheet.height };

    let uMin = Infinity, uMax = -Infinity;
    let vMin = Infinity, vMax = -Infinity;
    for (const p of sheet.outerLoop) {
      const rx = p.x - center.x;
      const ry = p.y - center.y;
      const pu = rx * u.x + ry * u.y;
      const pv = rx * v.x + ry * v.y;
      if (pu < uMin) uMin = pu;
      if (pu > uMax) uMax = pu;
      if (pv < vMin) vMin = pv;
      if (pv > vMax) vMax = pv;
    }
    const spanU = Math.max(20, uMax - uMin);
    const halfWidthMm = Math.max(8, 0.5 * zoneWidth * spanU);

    // Positive bendAngleDeg bends downward into a standing arch (negative alpha in Z-up)
    const targetAlphaRad = -(bendAngleDeg * Math.PI) / 180;
    const effectiveAlphaRad = targetAlphaRad * bendProgress;

    return {
      id: z.id || `Z${idx + 1}`,
      center,
      u,
      v,
      halfWidthMm,
      vMinMm: vMin,
      vMaxMm: vMax,
      bendAngleDeg,
      effectiveAlphaRad,
      targetAlphaRad,
    };
  });
}

interface PatternPrimitives {
  paths: Point2D[][];
  holes: Point2D[][];
}

function sampleSegment(x0: number, y0: number, x1: number, y1: number, steps = 6): Point2D[] {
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
 *   x in [0, 1] -> across the bending strip (bend axis u, rows)
 *   y in [0, 1] -> along the slit direction (slit axis v, cols)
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
          paths.push(sampleSegment(s, y0, s, y1, 6));
        }
      }
    }
    return { paths, holes };
  }

  if (pattern === 'wave') {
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
    const hexRows = Math.max(5, Math.round(rows * 0.65));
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

  // Bastian triangular lattice
  const triRows = Math.max(5, Math.round(rows * 0.62));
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
        paths.push(sampleSegment(a.x, a.y, b.x, b.y, 2));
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
  zones: ResolvedKerfZone[],
): KerfPhysicsMetrics {
  const cfg = state.kerfBend;
  const t = bounded(state.material.thickness, 0.3, 5, 3);
  const rows = Math.round(bounded(cfg.kerfRows, 8, 48, 22));
  const cols = Math.round(bounded(cfg.kerfCols, 2, 12, 5));
  const slitRatio = bounded(cfg.slitRatio, 0.48, 0.88, 0.74);
  const edgeMargin = bounded(cfg.edgeMarginMm, 1.5, 12, 3);
  const compliance = PATTERN_COMPLIANCE[cfg.pattern] ?? PATTERN_COMPLIANCE.straight;

  let avgZoneLen = 0;
  let avgZoneWid = 0;
  let tightestRadius = 999;

  for (const z of zones) {
    const zLen = Math.max(12, z.halfWidthMm * 2);
    const zWid = Math.max(12, z.vMaxMm - z.vMinMm - 2 * edgeMargin);
    avgZoneLen += zLen;
    avgZoneWid += zWid;
    const absAlpha = Math.abs(z.targetAlphaRad);
    if (absAlpha > 0.04) {
      const r = zLen / absAlpha;
      if (r < tightestRadius) tightestRadius = r;
    }
  }
  avgZoneLen /= Math.max(1, zones.length);
  avgZoneWid /= Math.max(1, zones.length);

  const pitch = avgZoneLen / rows;
  const kerfWidthMm = 0.2;
  const springWidth = Math.max(0.5, pitch - kerfWidthMm);
  const springLength = Math.max(2, (avgZoneWid / cols) * slitRatio * 0.5);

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

  const ratio = tightestRadius / achievableRadiusMm;
  const bendSafety: KerfPhysicsMetrics['bendSafety'] =
    ratio >= 1.15 ? 'safe' : ratio >= 0.78 ? 'tight' : 'risk';

  const summaryZh =
    bendSafety === 'safe'
      ? `弯折安全（当前最急弯 R=${Math.round(tightestRadius)} mm ≥ 建议最小 ${Math.round(achievableRadiusMm)} mm）`
      : bendSafety === 'tight'
        ? `弯折略紧（当前 R=${Math.round(tightestRadius)} mm，建议 ≥ ${Math.round(achievableRadiusMm)} mm），建议加宽切缝区或增加切缝排数`
        : `弯折过急（当前 R=${Math.round(tightestRadius)} mm < 建议 ${Math.round(achievableRadiusMm)} mm），容易折断，请加宽切缝区、减小弯折角度或改用「十字切缝」`;

  return {
    avgSpringLengthMm: Number(springLength.toFixed(1)),
    avgSpringWidthMm: Number(springWidth.toFixed(1)),
    surfaceMinRadiusMm: Number(tightestRadius.toFixed(1)),
    achievableRadiusMm: Number(achievableRadiusMm.toFixed(1)),
    flexibilityRating: compliance.rating,
    bendSafety,
    summaryZh,
  };
}

// ============================================================================
// 2D Geometry Clipping Helpers (strictly inside arbitrary vector outline + holes)
// ============================================================================

function segmentIntersectT(a: Point2D, b: Point2D, c: Point2D, d: Point2D): number | null {
  const rX = b.x - a.x;
  const rY = b.y - a.y;
  const sX = d.x - c.x;
  const sY = d.y - c.y;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < 1e-10) return null;
  const qpx = c.x - a.x;
  const qpy = c.y - a.y;
  const t = (qpx * sY - qpy * sX) / denom;
  const u = (qpx * rY - qpy * rX) / denom;
  if (t >= -1e-7 && t <= 1 + 1e-7 && u >= -1e-7 && u <= 1 + 1e-7) {
    return Math.max(0, Math.min(1, t));
  }
  return null;
}

function loopsIntersect(a: Point2D[], b: Point2D[]): boolean {
  const na = a.length;
  const nb = b.length;
  for (let i = 0; i < na; i++) {
    const a0 = a[i], a1 = a[(i + 1) % na];
    for (let j = 0; j < nb; j++) {
      if (segmentIntersectT(a0, a1, b[j], b[(j + 1) % nb]) !== null) return true;
    }
  }
  return false;
}

/** Clip a 2D polyline strictly inside (outerLoop \ holes) with inward edgeMarginMm clearance. */
function clipPolylineToSheet(
  poly: Point2D[],
  outerLoop: Point2D[],
  holes: Point2D[][],
  edgeMarginMm: number,
  pins: Point2D[],
  keepOut: number,
): Point2D[][] {
  const allBoundaries = [outerLoop, ...holes];
  const result: Point2D[][] = [];
  let currentRun: Point2D[] = [];

  const flush = () => {
    if (currentRun.length >= 2) {
      let totalLen = 0;
      for (let i = 1; i < currentRun.length; i++) {
        totalLen += Math.hypot(currentRun[i].x - currentRun[i - 1].x, currentRun[i].y - currentRun[i - 1].y);
      }
      if (totalLen >= 2.0) result.push(currentRun);
    }
    currentRun = [];
  };

  for (let i = 0; i < poly.length - 1; i++) {
    const a = poly[i];
    const b = poly[i + 1];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    if (segLen < 1e-4) continue;

    // Sample segment at fine intervals for exact inward clearance against arbitrary concave edges
    const steps = Math.max(2, Math.ceil(segLen / 1.6));

    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      const pt: Point2D = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      const ok = pointInSheet(pt, outerLoop, holes) && distToLoops(pt, allBoundaries) >= edgeMarginMm
        && pins.every(p => Math.hypot(pt.x-p.x,pt.y-p.y) >= keepOut);
      if (ok) {
        let prev = currentRun[currentRun.length - 1];
        // Check the actual laser chord too, including grazing passes between samples.
        if (prev && pins.some(p => pointToSegmentDist(p,prev,pt) < keepOut)) {
          flush();
          currentRun.push(pt);
          continue;
        }
        if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) > 0.2) {
          currentRun.push(pt);
        }
      } else {
        flush();
      }
    }
  }
  flush();
  return result;
}

// ============================================================================
// Exact Convex Triangle Slicing along Zone Bend Lines (Manifold Mesh Builder)
// ============================================================================

type Tri2D = [Point2D, Point2D, Point2D];

function canonicalLineIntersect(a: Point2D, b: Point2D, da: number, db: number): Point2D {
  // Always orient segment endpoints canonically so shared edges produce identical coordinates
  const swap = a.x > b.x || (a.x === b.x && a.y > b.y);
  const p0 = swap ? b : a;
  const p1 = swap ? a : b;
  const d0 = swap ? db : da;
  const d1 = swap ? da : db;
  const t = d0 / (d0 - d1);
  return {
    x: p0.x + (p1.x - p0.x) * t,
    y: p0.y + (p1.y - p0.y) * t,
  };
}

// Keep the uncut remainder convex through the whole sweep. Triangulating it
// after every slice re-cuts artificial diagonals, especially around pin holes.
function sliceZone(tris: Tri2D[], zone: ResolvedKerfZone, slices: number) {
  const out: Tri2D[] = [];
  const coord = (p: Point2D) => (p.x-zone.center.x)*zone.u.x+(p.y-zone.center.y)*zone.u.y;
  function emit(poly:Point2D[]) {
    for (let i=2;i<poly.length;i++) out.push([poly[0],poly[i-1],poly[i]]);
  }
  for (const tri of tris) {
    let rest: Point2D[] = tri;
    for (let j=0;j<=slices && rest.length>=3;j++) {
      const s = zone.halfWidthMm*(2*j/slices-1);
      const below:Point2D[] = [], above:Point2D[] = [];
      for (let i=0;i<rest.length;i++) {
        const a = rest[i], b = rest[(i+1)%rest.length];
        const da = coord(a)-s, db = coord(b)-s;
        if (da <= 1e-6) below.push(a);
        if (da >= -1e-6) above.push(a);
        if ((da < -1e-6 && db > 1e-6) || (da > 1e-6 && db < -1e-6)) {
          const point = canonicalLineIntersect(a,b,da,db);
          below.push(point);
          above.push(point);
        }
      }
      emit(below);
      rest = above;
    }
    emit(rest);
  }
  return out;
}

function triangulateAndSliceSheet(
  sheet: ResolvedKerfSheet,
  zones: ResolvedKerfZone[],
): { points2D: Point2D[]; triangles: number[] } {
  const outerV2 = sheet.outerLoop.map((p) => new Vector2(p.x, p.y));
  const holesV2 = sheet.holes.map((h) => h.map((p) => new Vector2(p.x, p.y)));

  const allFlat: Point2D[] = [...sheet.outerLoop];
  for (const h of sheet.holes) allFlat.push(...h);

  const faces = ShapeUtils.triangulateShape(outerV2, holesV2);
  let tris: Tri2D[] = [];
  for (const [i0, i1, i2] of faces) {
    const a = allFlat[i0];
    const b = allFlat[i1];
    const c = allFlat[i2];
    if (!a || !b || !c) continue;
    const area2 = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    if (Math.abs(area2) < 1e-6) continue;
    tris.push(area2 > 0 ? [a, b, c] : [a, c, b]);
  }

  // Slice triangles finely along every active kerf zone so cylindrical bending is silky smooth
  const slicesPerZone = zones.length === 1 ? 20 : 14;
  for (const z of zones) tris = sliceZone(tris,z,slicesPerZone);

  // Weld shared vertices cleanly (1e-3 mm grid) so thickenSheet builds watertight manifold sidewalls
  const vertMap = new Map<string, number>();
  const points2D: Point2D[] = [];
  const triangles: number[] = [];

  const getVert = (p: Point2D): number => {
    const key = `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`;
    const existing = vertMap.get(key);
    if (existing !== undefined) return existing;
    const idx = points2D.length;
    points2D.push({ x: p.x, y: p.y });
    vertMap.set(key, idx);
    return idx;
  };

  for (const [a, b, c] of tris) {
    const ia = getVert(a);
    const ib = getVert(b);
    const ic = getVert(c);
    if (ia === ib || ib === ic || ic === ia) continue;
    const pa = points2D[ia], pb = points2D[ib], pc = points2D[ic];
    const area2 = (pb.x - pa.x) * (pc.y - pa.y) - (pb.y - pa.y) * (pc.x - pa.x);
    if (Math.abs(area2) < 1e-5) continue;
    if (area2 > 0) triangles.push(ia, ib, ic);
    else triangles.push(ia, ic, ib);
  }

  return { points2D, triangles };
}

// ============================================================================
// Sequential Isometric Cylindrical Bend Evaluator (Exact Arc-Length Preserving)
// ============================================================================

interface ZoneFrame3D {
  zone: ResolvedKerfZone;
  origin3: Vector3;
  u3: Vector3;
  v3: Vector3;
  n3: Vector3;
}

function applySingleZoneBend(
  pos: Vector3,
  normal: Vector3,
  pt2D: Point2D,
  zf: ZoneFrame3D,
): { pos: Vector3; normal: Vector3 } {
  const { zone, origin3, u3, v3, n3 } = zf;
  const alpha = zone.effectiveAlphaRad;
  if (Math.abs(alpha) < 1e-5) {
    return { pos: pos.clone(), normal: normal.clone() };
  }

  const h = zone.halfWidthMm;
  const kappa = alpha / (2 * h);
  const phiHalf = kappa * h;
  const sinH = Math.sin(phiHalf);
  const cosH = Math.cos(phiHalf);

  // Use 2D flat distance along bend axis to classify rigid wing vs cylindrical strip
  const s = (pt2D.x - zone.center.x) * zone.u.x + (pt2D.y - zone.center.y) * zone.u.y;

  const rel = pos.clone().sub(origin3);
  const a = rel.dot(u3);
  const b = rel.dot(v3);
  const c = rel.dot(n3);

  let aNew: number;
  let cNew: number;
  let rotAngle: number;

  if (s > h) {
    aNew = sinH / kappa + (a - h) * cosH - c * sinH;
    cNew = (1 - cosH) / kappa + (a - h) * sinH + c * cosH;
    rotAngle = phiHalf;
  } else if (s < -h) {
    aNew = -sinH / kappa + (a + h) * cosH + c * sinH;
    cNew = (1 - cosH) / kappa - (a + h) * sinH + c * cosH;
    rotAngle = -phiHalf;
  } else {
    const phi = kappa * s;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    aNew = sinP / kappa - c * sinP;
    cNew = (1 - cosP) / kappa + c * cosP;
    rotAngle = phi;
  }

  const nextPos = origin3
    .clone()
    .addScaledVector(u3, aNew)
    .addScaledVector(v3, b)
    .addScaledVector(n3, cNew);

  // Rotating u3 -> cos(phi)*u3 + sin(phi)*n3 is a rotation of -rotAngle around +v3
  const qRot = new Quaternion().setFromAxisAngle(v3, -rotAngle);
  const nextNormal = normal.clone().applyQuaternion(qRot).normalize();
  return { pos: nextPos, normal: nextNormal };
}

function createBendEvaluator(zones: ResolvedKerfZone[], sheet: ResolvedKerfSheet) {
  const frames: ZoneFrame3D[] = [];

  for (const zone of zones) {
    let origin3 = new Vector3(zone.center.x, zone.center.y, 0);
    let u3 = new Vector3(zone.u.x, zone.u.y, 0);
    let v3 = new Vector3(zone.v.x, zone.v.y, 0);
    let n3 = new Vector3(0, 0, 1);

    // Propagate this zone's 3D hinge frame through all previously applied zones
    for (const prev of frames) {
      const alpha = prev.zone.effectiveAlphaRad;
      if (Math.abs(alpha) < 1e-5) continue;
      const h = prev.zone.halfWidthMm;
      const kappa = alpha / (2 * h);
      const s = (zone.center.x - prev.zone.center.x) * prev.zone.u.x + (zone.center.y - prev.zone.center.y) * prev.zone.u.y;
      const rotAngle = kappa * Math.max(-h, Math.min(h, s));

      const moved = applySingleZoneBend(origin3, n3, zone.center, prev);
      origin3 = moved.pos;
      const qRot = new Quaternion().setFromAxisAngle(prev.v3, -rotAngle);
      u3 = u3.clone().applyQuaternion(qRot).normalize();
      v3 = v3.clone().applyQuaternion(qRot).normalize();
      n3 = n3.clone().applyQuaternion(qRot).normalize();
    }

    frames.push({ zone, origin3, u3, v3, n3 });
  }

  const halfW = sheet.width * 0.5;
  const halfH = sheet.height * 0.5;

  return function mapPoint(pt2D: Point2D): { pos: Vector3; normal: Vector3 } {
    let pos = new Vector3(pt2D.x, pt2D.y, 0);
    let normal = new Vector3(0, 0, 1);
    for (const zf of frames) {
      const res = applySingleZoneBend(pos, normal, pt2D, zf);
      pos = res.pos;
      normal = res.normal;
    }
    // Convert sheet-local (X, Y, Z_up) to Three.js world (X_right, Y_up, Z_depth)
    return {
      pos: new Vector3(pos.x - halfW, pos.z, -(pos.y - halfH)),
      normal: new Vector3(normal.x, normal.z, -normal.y).normalize(),
    };
  };
}

// ============================================================================
// Main Entrypoint: Standalone Whole-Sheet Kerf Bend Generator
// ============================================================================

let cached: {key:string; base:ReturnType<typeof buildBaseSheet>} | undefined;

export function generateKerfBend(state: DesignState) {
  const { pivotMotionDeg, hingedUnits, gridRows, gridCols, chainCount, ...sheetConfig } = state.kerfBend;
  const key = JSON.stringify([sheetConfig,state.material.id,state.material.thickness]);
  if (cached?.key !== key) cached = {key,base:buildBaseSheet(state)};
  return {...assembleKerf(state.kerfBend,cached.base),kerfPhysics:cached.base.kerfPhysics};
}

function buildBaseSheet(state: DesignState) {
  const cfg = state.kerfBend;
  const pattern: KerfPattern = cfg.pattern || 'straight';
  const kerfRows = Math.round(bounded(cfg.kerfRows, 8, 48, 22));
  const kerfCols = Math.round(bounded(cfg.kerfCols, 2, 12, 5));
  const slitRatio = bounded(cfg.slitRatio, 0.48, 0.88, 0.74);
  const edgeMarginMm = bounded(cfg.edgeMarginMm, 1.5, 12, 3);
  const thickness = bounded(state.material.thickness, 0.3, 5, 3);

  const sheet = resolveKerfSheetOutline(cfg);
  const zones = resolveKerfZones(cfg, sheet);
  const mapPoint = createBendEvaluator(zones, sheet);

  // 1. Triangulate exact 2D vector outline + holes, sliced along every zone's bend lines
  const pins = resolveKerfConnectionPoints2D(cfg,sheet);
  const radius = holeDiameter(cfg)/2, keepOut = radius+2.5;
  const circles = pins.map(p=>Array.from({length:16},(_,i)=>({
    x:p.x+radius*Math.cos(i*Math.PI/8), y:p.y-radius*Math.sin(i*Math.PI/8),
  })));
  const { points2D, triangles } = triangulateAndSliceSheet({...sheet,holes:[...sheet.holes,...circles]}, zones);
  const posedVerts = points2D.map((p) => mapPoint(p).pos);
  const skinOffsets: Vector3[] = [];
  const geom = thickenSheet(posedVerts, triangles, thickness, false, skinOffsets);
  const part3D = meshPart('KB1', 'STRIP', 1, geom);

  // 2. Build 2D laser cutting part (outer vector contour + original holes + clipped kerf slits/holes)
  const part = newLaserPart('KB1', 'STRIP', 1);
  part.cutPolygons.push(sheet.outerLoop.map((p) => ({ x: p.x, y: p.y })));
  for (const h of sheet.holes) {
    const holeCopy = h.map((p) => ({ x: p.x, y: p.y }));
    if (signedArea(holeCopy) > 0) holeCopy.reverse();
    part.cutHoles.push(holeCopy);
  }
  part.cutPaths = [];
  for (const p of pins) {
    part.cutCircles.push({cx:p.x,cy:p.y,r:radius});
    const dx = p.x < sheet.width/2 ? radius+1 : -radius-5;
    part.engraveTexts.push({x:p.x+dx,y:p.y-.8,text:p.id,size:2.4});
  }

  const primitives = buildKerfPatternUV(pattern, kerfRows, kerfCols, slitRatio);
  const segs3D: KerfCutSegment3D[] = [];
  const allBoundaries: Point2D[][] = [sheet.outerLoop, ...sheet.holes];
  const addedKerfHoles: Point2D[][] = [];

  for (const zone of zones) {
    const spanV = Math.max(8, zone.vMaxMm - zone.vMinMm);
    const uvToSheet = (uv: Point2D): Point2D => {
      const s = -zone.halfWidthMm + uv.x * (2 * zone.halfWidthMm);
      const t = zone.vMinMm + uv.y * spanV;
      return {
        x: zone.center.x + s * zone.u.x + t * zone.v.x,
        y: zone.center.y + s * zone.u.y + t * zone.v.y,
      };
    };

    // Open cut paths -> clip strictly inside sheet with edgeMarginMm clearance
    for (const uvPath of primitives.paths) {
      const sheetPoly = uvPath.map(uvToSheet);
      const clippedRuns = clipPolylineToSheet(sheetPoly, sheet.outerLoop, sheet.holes, edgeMarginMm,pins,keepOut);
      for (const run of clippedRuns) {
        part.cutPaths.push(run);
        const mapped3D = run.map((p) => {
          const m = mapPoint(p);
          return { p: m.pos, o: m.normal.multiplyScalar(thickness * 0.5) };
        });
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
    }

    // Closed kerf holes (fillet / beehive) -> keep only strictly interior, non-overlapping holes
    for (const uvHole of primitives.holes) {
      const hole2D = uvHole.map(uvToSheet);
      if (hole2D.length < 3 || Math.abs(signedArea(hole2D)) <= 0.12) continue;

      if (pins.some(p => pointInPolygon(p,hole2D) || distToLoops(p,[hole2D]) < keepOut)) continue;
      let valid = true;
      for (const v of hole2D) {
        if (!pointInSheet(v, sheet.outerLoop, sheet.holes) || distToLoops(v, allBoundaries) < edgeMarginMm) {
          valid = false;
          break;
        }
      }
      if (!valid) continue;

      // Ensure no overlap with previously added kerf holes (e.g. if two zones are placed close together)
      for (const prev of addedKerfHoles) {
        if (loopsIntersect(hole2D, prev) || pointInPolygon(hole2D[0], prev) || pointInPolygon(prev[0], hole2D)) {
          valid = false;
          break;
        }
      }
      if (!valid) continue;

      if (signedArea(hole2D) > 0) hole2D.reverse();
      part.cutHoles.push(hole2D);
      addedKerfHoles.push(hole2D);

      const mapped3D = hole2D.map((p) => {
        const m = mapPoint(p);
        return { p: m.pos, o: m.normal.multiplyScalar(thickness * 0.5) };
      });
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

  // Green engrave label inside an uncut corner or sheet centroid
  const patternShort = PATTERN_COMPLIANCE[pattern].short;
  const labelCandidates: Point2D[] = [
    { x: Math.min(sheet.width * 0.12, edgeMarginMm + 12), y: Math.min(sheet.height * 0.14, edgeMarginMm + 8) },
    { x: sheet.width * 0.5, y: sheet.height * 0.12 },
    { x: sheet.width * 0.5, y: sheet.height * 0.5 },
  ];
  const labelPos =
    labelCandidates.find((p) => pointInSheet(p, sheet.outerLoop, sheet.holes) &&
      pins.every(pin=>pointToSegmentDist(pin,p,{x:p.x+28,y:p.y}) > keepOut+4)) ?? labelCandidates[2];
  part.engraveTexts.push({
    x: labelPos.x,
    y: labelPos.y,
    text: `KB1 ${patternShort}`,
    size: 4.5,
  });

  normalizePart(part);

  const kerfPhysics = computeKerfPhysics(state, zones);

  return {
    part, mesh:part3D, cuts:segs3D, thickness, kerfPhysics,
    sites:pins.map(p=>({id:p.id,label:p.label ?? p.id,...mapPoint(p)})),
  };
}
