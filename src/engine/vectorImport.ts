import type { ImportedVector2D, Point2D } from '../types/design';
import { signedArea } from './geometry';

type Mat2D = [number, number, number, number, number, number]; // [a, b, c, d, e, f]

const IDENTITY: Mat2D = [1, 0, 0, 1, 0, 0];

function mulMat(m1: Mat2D, m2: Mat2D): Mat2D {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMat(m: Mat2D, p: Point2D): Point2D {
  return {
    x: m[0] * p.x + m[2] * p.y + m[4],
    y: m[1] * p.x + m[3] * p.y + m[5],
  };
}

function parseSvgTransform(raw?: string): Mat2D {
  if (!raw) return IDENTITY;
  let mat: Mat2D = [...IDENTITY];
  const fnRe = /(matrix|translate|scale|rotate)\s*\(([^)]+)\)/gi;
  let match: RegExpExecArray | null;
  while ((match = fnRe.exec(raw)) !== null) {
    const fn = match[1].toLowerCase();
    const nums = match[2]
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter(Number.isFinite);
    let next: Mat2D = IDENTITY;
    if (fn === 'matrix' && nums.length >= 6) {
      next = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
    } else if (fn === 'translate' && nums.length >= 1) {
      next = [1, 0, 0, 1, nums[0], nums[1] ?? 0];
    } else if (fn === 'scale' && nums.length >= 1) {
      next = [nums[0], 0, 0, nums[1] ?? nums[0], 0, 0];
    } else if (fn === 'rotate' && nums.length >= 1) {
      const a = (nums[0] * Math.PI) / 180;
      const c = Math.cos(a);
      const s = Math.sin(a);
      if (nums.length >= 3) {
        const cx = nums[1];
        const cy = nums[2];
        next = mulMat([1, 0, 0, 1, cx, cy], mulMat([c, s, -s, c, 0, 0], [1, 0, 0, 1, -cx, -cy]));
      } else {
        next = [c, s, -s, c, 0, 0];
      }
    }
    mat = mulMat(mat, next);
  }
  return mat;
}

export function pointInPolygon(p: Point2D, loop: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const xi = loop[i].x;
    const yi = loop[i].y;
    const xj = loop[j].x;
    const yj = loop[j].y;
    const intersect = yi > p.y !== yj > p.y && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function cleanLoop(pts: Point2D[], eps = 1e-3): Point2D[] {
  const out: Point2D[] = [];
  for (const p of pts) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > eps) {
      out.push({ x: p.x, y: p.y });
    }
  }
  while (out.length > 2 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= eps) {
    out.pop();
  }
  // Remove near-collinear redundant vertices
  if (out.length <= 4) return out;
  const reduced: Point2D[] = [];
  const n = out.length;
  for (let i = 0; i < n; i++) {
    const prev = out[(i - 1 + n) % n];
    const curr = out[i];
    const next = out[(i + 1) % n];
    const ux = curr.x - prev.x;
    const uy = curr.y - prev.y;
    const vx = next.x - curr.x;
    const vy = next.y - curr.y;
    const lu = Math.hypot(ux, uy);
    const lv = Math.hypot(vx, vy);
    if (lu < eps || lv < eps) continue;
    const cross = Math.abs(ux * vy - uy * vx) / (lu * lv);
    const dot = (ux * vx + uy * vy) / (lu * lv);
    if (cross < 1e-4 && dot > 0) continue;
    reduced.push(curr);
  }
  return reduced.length >= 3 ? reduced : out;
}

function dpSimplifyOpen(pts: Point2D[], tol: number): Point2D[] {
  if (pts.length <= 2) return pts;
  let maxDist = 0;
  let maxIdx = 0;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const dist =
      lenSq < 1e-12
        ? Math.hypot(p.x - a.x, p.y - a.y)
        : Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / Math.sqrt(lenSq);
    if (dist > maxDist) {
      maxDist = dist;
      maxIdx = i;
    }
  }
  if (maxDist > tol) {
    const left = dpSimplifyOpen(pts.slice(0, maxIdx + 1), tol);
    const right = dpSimplifyOpen(pts.slice(maxIdx), tol);
    return [...left.slice(0, -1), ...right];
  }
  return [a, b];
}

export function simplifyPolygon(loop: Point2D[], maxPoints = 180): Point2D[] {
  let pts = cleanLoop(loop, 0.05);
  if (pts.length <= maxPoints) return pts;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const diag = Math.hypot(maxX - minX, maxY - minY);
  let tol = Math.max(0.15, diag * 0.0012);
  while (pts.length > maxPoints && tol < diag * 0.05) {
    const simplified = dpSimplifyOpen([...pts, pts[0]], tol);
    simplified.pop();
    if (simplified.length < 3) break;
    pts = cleanLoop(simplified, 0.05);
    tol *= 1.45;
  }
  return pts;
}

function sampleCubic(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, steps = 12): Point2D[] {
  const out: Point2D[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    out.push({
      x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
      y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
    });
  }
  return out;
}

function sampleQuad(p0: Point2D, p1: Point2D, p2: Point2D, steps = 10): Point2D[] {
  const out: Point2D[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    out.push({
      x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
      y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
    });
  }
  return out;
}

/** SVG elliptical arc endpoint-to-center parameterization (W3C SVG 1.1 F.6.5). */
function sampleSvgArc(
  p0: Point2D,
  rxIn: number,
  ryIn: number,
  xAxisRotDeg: number,
  largeArc: number,
  sweep: number,
  p1: Point2D,
): Point2D[] {
  if (Math.hypot(p1.x - p0.x, p1.y - p0.y) < 1e-6) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-6 || ry < 1e-6) return [{ ...p1 }];

  const phi = (xAxisRotDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const dx2 = (p0.x - p1.x) * 0.5;
  const dy2 = (p0.y - p1.y) * 0.5;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;

  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }

  const rx2 = rx * rx;
  const ry2 = ry * ry;
  const x1p2 = x1p * x1p;
  const y1p2 = y1p * y1p;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2);
  const den = Math.max(1e-12, rx2 * y1p2 + ry2 * x1p2);
  const coef = (largeArc === sweep ? -1 : 1) * Math.sqrt(num / den);
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;

  const cx = cosPhi * cxp - sinPhi * cyp + (p0.x + p1.x) * 0.5;
  const cy = sinPhi * cxp + cosPhi * cyp + (p0.y + p1.y) * 0.5;

  const vecAngle = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const len = Math.max(1e-12, Math.hypot(ux, uy) * Math.hypot(vx, vy));
    const ang = Math.acos(Math.max(-1, Math.min(1, dot / len)));
    return ux * vy - uy * vx < 0 ? -ang : ang;
  };

  const theta1 = vecAngle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = vecAngle(
    (x1p - cxp) / rx,
    (y1p - cyp) / ry,
    (-x1p - cxp) / rx,
    (-y1p - cyp) / ry,
  );
  if (!sweep && dTheta > 0) dTheta -= Math.PI * 2;
  if (sweep && dTheta < 0) dTheta += Math.PI * 2;

  const steps = Math.max(6, Math.min(36, Math.ceil((Math.abs(dTheta) / (Math.PI * 2)) * 36)));
  const pts: Point2D[] = [];
  for (let i = 1; i <= steps; i++) {
    const a = theta1 + (dTheta * i) / steps;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    pts.push({
      x: cx + cosPhi * rx * ca - sinPhi * ry * sa,
      y: cy + sinPhi * rx * ca + cosPhi * ry * sa,
    });
  }
  return pts;
}

function parseSvgPathData(d: string): Point2D[][] {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return [];

  const loops: Point2D[][] = [];
  let current: Point2D[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastCtrl: Point2D | null = null;
  let lastCmd = '';
  let idx = 0;

  const nextNum = () => Number(tokens[idx++]);
  const hasNum = () => idx < tokens.length && !/^[a-zA-Z]$/.test(tokens[idx]);

  const flush = () => {
    if (current.length >= 3) loops.push(current);
    current = [];
  };

  let cmd = '';
  while (idx < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[idx])) {
      cmd = tokens[idx++];
    }
    const rel = cmd === cmd.toLowerCase();
    const upper = cmd.toUpperCase();

    if (upper === 'Z') {
      cx = sx;
      cy = sy;
      flush();
      lastCtrl = null;
      lastCmd = upper;
      continue;
    }

    if (upper === 'M') {
      let first = true;
      while (hasNum()) {
        const nx = nextNum() + (rel ? cx : 0);
        const ny = nextNum() + (rel ? cy : 0);
        if (first) {
          flush();
          sx = nx;
          sy = ny;
          current = [{ x: nx, y: ny }];
          first = false;
        } else {
          current.push({ x: nx, y: ny });
        }
        cx = nx;
        cy = ny;
      }
      lastCtrl = null;
      lastCmd = upper;
      continue;
    }

    if (upper === 'L') {
      while (hasNum()) {
        cx = nextNum() + (rel ? cx : 0);
        cy = nextNum() + (rel ? cy : 0);
        current.push({ x: cx, y: cy });
      }
      lastCtrl = null;
      lastCmd = upper;
      continue;
    }

    if (upper === 'H') {
      while (hasNum()) {
        cx = nextNum() + (rel ? cx : 0);
        current.push({ x: cx, y: cy });
      }
      lastCtrl = null;
      lastCmd = upper;
      continue;
    }

    if (upper === 'V') {
      while (hasNum()) {
        cy = nextNum() + (rel ? cy : 0);
        current.push({ x: cx, y: cy });
      }
      lastCtrl = null;
      lastCmd = upper;
      continue;
    }

    if (upper === 'C') {
      while (hasNum()) {
        const x1 = nextNum() + (rel ? cx : 0);
        const y1 = nextNum() + (rel ? cy : 0);
        const x2 = nextNum() + (rel ? cx : 0);
        const y2 = nextNum() + (rel ? cy : 0);
        const x = nextNum() + (rel ? cx : 0);
        const y = nextNum() + (rel ? cy : 0);
        current.push(...sampleCubic({ x: cx, y: cy }, { x: x1, y: y1 }, { x: x2, y: y2 }, { x, y }));
        lastCtrl = { x: x2, y: y2 };
        cx = x;
        cy = y;
      }
      lastCmd = upper;
      continue;
    }

    if (upper === 'S') {
      while (hasNum()) {
        const x1 = lastCmd === 'C' || lastCmd === 'S' ? 2 * cx - (lastCtrl?.x ?? cx) : cx;
        const y1 = lastCmd === 'C' || lastCmd === 'S' ? 2 * cy - (lastCtrl?.y ?? cy) : cy;
        const x2 = nextNum() + (rel ? cx : 0);
        const y2 = nextNum() + (rel ? cy : 0);
        const x = nextNum() + (rel ? cx : 0);
        const y = nextNum() + (rel ? cy : 0);
        current.push(...sampleCubic({ x: cx, y: cy }, { x: x1, y: y1 }, { x: x2, y: y2 }, { x, y }));
        lastCtrl = { x: x2, y: y2 };
        cx = x;
        cy = y;
        lastCmd = 'S';
      }
      continue;
    }

    if (upper === 'Q') {
      while (hasNum()) {
        const x1 = nextNum() + (rel ? cx : 0);
        const y1 = nextNum() + (rel ? cy : 0);
        const x = nextNum() + (rel ? cx : 0);
        const y = nextNum() + (rel ? cy : 0);
        current.push(...sampleQuad({ x: cx, y: cy }, { x: x1, y: y1 }, { x, y }));
        lastCtrl = { x: x1, y: y1 };
        cx = x;
        cy = y;
      }
      lastCmd = upper;
      continue;
    }

    if (upper === 'T') {
      while (hasNum()) {
        const x1 = lastCmd === 'Q' || lastCmd === 'T' ? 2 * cx - (lastCtrl?.x ?? cx) : cx;
        const y1 = lastCmd === 'Q' || lastCmd === 'T' ? 2 * cy - (lastCtrl?.y ?? cy) : cy;
        const x = nextNum() + (rel ? cx : 0);
        const y = nextNum() + (rel ? cy : 0);
        current.push(...sampleQuad({ x: cx, y: cy }, { x: x1, y: y1 }, { x, y }));
        lastCtrl = { x: x1, y: y1 };
        cx = x;
        cy = y;
        lastCmd = 'T';
      }
      continue;
    }

    if (upper === 'A') {
      while (hasNum()) {
        const rx = nextNum();
        const ry = nextNum();
        const rot = nextNum();
        const largeArc = nextNum();
        const sweep = nextNum();
        const x = nextNum() + (rel ? cx : 0);
        const y = nextNum() + (rel ? cy : 0);
        current.push(...sampleSvgArc({ x: cx, y: cy }, rx, ry, rot, largeArc, sweep, { x, y }));
        cx = x;
        cy = y;
      }
      lastCtrl = null;
      lastCmd = upper;
      continue;
    }

    // Unknown command: skip one token to avoid infinite loop
    idx++;
  }
  flush();
  return loops;
}

function parseLengthToMm(raw?: string): number | null {
  if (!raw) return null;
  const m = raw.trim().match(/^([-+]?(?:\d+\.?\d*|\.\d+))\s*([a-z%]*)$/i);
  if (!m) return null;
  const val = Number(m[1]);
  if (!Number.isFinite(val) || val <= 0) return null;
  const unit = m[2].toLowerCase();
  if (unit === 'mm') return val;
  if (unit === 'cm') return val * 10;
  if (unit === 'in') return val * 25.4;
  if (unit === 'pt') return (val * 25.4) / 72;
  if (unit === 'pc') return (val * 25.4) / 6;
  if (unit === 'px' || unit === '') return (val * 25.4) / 96;
  return null;
}

function readAttrs(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = m[2] ?? m[3] ?? '';
  }
  return attrs;
}

function finalizeLoops(rawLoops: Point2D[][], name: string): ImportedVector2D {
  const cleaned = rawLoops
    .map((l) => simplifyPolygon(l, 180))
    .filter((l) => l.length >= 3 && Math.abs(signedArea(l)) > 1e-2);

  if (cleaned.length === 0) {
    throw new Error('未在文件中识别到有效的闭合矢量轮廓，请确认 SVG / DXF 包含闭合路径或外框。');
  }

  // Sort by area descending: largest is the outer sheet boundary
  cleaned.sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)));

  const rawOuter = [...cleaned[0]];
  if (signedArea(rawOuter) < 0) rawOuter.reverse();

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of rawOuter) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  let rawW = maxX - minX;
  let rawH = maxY - minY;
  if (rawW < 1e-3 || rawH < 1e-3) {
    throw new Error('导入图形尺寸过小或已退化为直线，请检查导出比例。');
  }

  // Normalize tiny (e.g. meters/inches) or huge (e.g. high-DPI px) drawings to sensible mm scale
  let autoScale = 1;
  if (rawW < 25 || rawW > 950 || rawH > 750) {
    autoScale = 280 / rawW;
    if (rawH * autoScale > 340) autoScale = 300 / rawH;
  }

  const normPt = (p: Point2D): Point2D => ({
    x: Number(((p.x - minX) * autoScale).toFixed(3)),
    y: Number(((p.y - minY) * autoScale).toFixed(3)),
  });

  const outerLoop = rawOuter.map(normPt);
  const origWidth = Number((rawW * autoScale).toFixed(2));
  const origHeight = Number((rawH * autoScale).toFixed(2));

  // Collect interior holes strictly inside the outer contour
  const holes: Point2D[][] = [];
  for (let i = 1; i < cleaned.length; i++) {
    const candidate = cleaned[i];
    const cx = candidate.reduce((s, p) => s + p.x, 0) / candidate.length;
    const cy = candidate.reduce((s, p) => s + p.y, 0) / candidate.length;
    const areaRatio = Math.abs(signedArea(candidate)) / Math.abs(signedArea(rawOuter));
    if (areaRatio < 0.0005 || areaRatio > 0.85) continue;
    if (pointInPolygon({ x: cx, y: cy }, rawOuter)) {
      const hole = candidate.map(normPt);
      if (signedArea(hole) > 0) hole.reverse(); // holes are CW
      holes.push(hole);
    }
  }

  return {
    name,
    outerLoop,
    holes,
    origWidth,
    origHeight,
  };
}

export function parseSVGToVector(content: string, name = 'imported.svg'): ImportedVector2D {
  const cleanedXml = content.replace(/<!--[\s\S]*?-->/g, '');
  let scaleX = 1;
  let scaleY = 1;
  const svgTag = cleanedXml.match(/<svg\b([^>]*)>/i);
  if (svgTag) {
    const attrs = readAttrs(svgTag[1]);
    const vb = attrs.viewBox?.trim().split(/[\s,]+/).map(Number);
    const wMm = parseLengthToMm(attrs.width);
    const hMm = parseLengthToMm(attrs.height);
    if (vb && vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
      if (wMm && hMm) {
        scaleX = wMm / vb[2];
        scaleY = hMm / vb[3];
      } else if (wMm) {
        scaleX = scaleY = wMm / vb[2];
      } else if (hMm) {
        scaleX = scaleY = hMm / vb[3];
      }
    } else if (attrs.width && !/mm/i.test(attrs.width)) {
      scaleX = scaleY = 25.4 / 96;
    }
  }

  const loops: Point2D[][] = [];
  const stack: Mat2D[] = [IDENTITY];
  const tagRe = /<(\/?)([a-zA-Z][\w:-]*)([^>]*?)(\/?)>/g;
  let m: RegExpExecArray | null;
  let skipDepth = 0;

  while ((m = tagRe.exec(cleanedXml)) !== null) {
    const isClose = m[1] === '/';
    const tag = m[2].toLowerCase();
    const attrStr = m[3];
    const selfClose = m[4] === '/';

    if (tag === 'defs' || tag === 'clippath' || tag === 'mask' || tag === 'symbol') {
      if (!isClose && !selfClose) skipDepth++;
      else if (isClose && skipDepth > 0) skipDepth--;
      continue;
    }
    if (skipDepth > 0) continue;

    if (isClose) {
      if (tag === 'g' && stack.length > 1) stack.pop();
      continue;
    }

    const attrs = readAttrs(attrStr);
    const localMat = parseSvgTransform(attrs.transform);
    const curMat = mulMat(stack[stack.length - 1], localMat);

    if (tag === 'g') {
      if (!selfClose) stack.push(curMat);
      continue;
    }

    const pushLoop = (pts: Point2D[]) => {
      if (pts.length < 3) return;
      loops.push(
        pts.map((p) => {
          const t = applyMat(curMat, p);
          // Flip SVG Y-down into CAD Y-up
          return { x: t.x * scaleX, y: -t.y * scaleY };
        }),
      );
    };

    if (tag === 'path' && attrs.d) {
      for (const sub of parseSvgPathData(attrs.d)) pushLoop(sub);
    } else if (tag === 'rect') {
      const x = Number(attrs.x ?? 0);
      const y = Number(attrs.y ?? 0);
      const w = Number(attrs.width ?? 0);
      const h = Number(attrs.height ?? 0);
      if (w > 0 && h > 0) {
        const rx = Math.min(w * 0.5, Math.max(0, Number(attrs.rx ?? attrs.ry ?? 0)));
        const ry = Math.min(h * 0.5, Math.max(0, Number(attrs.ry ?? attrs.rx ?? 0)));
        if (rx > 1e-3 && ry > 1e-3) {
          const pts: Point2D[] = [];
          const corners: [number, number, number, number][] = [
            [x + w - rx, y + ry, -Math.PI / 2, 0],
            [x + w - rx, y + h - ry, 0, Math.PI / 2],
            [x + rx, y + h - ry, Math.PI / 2, Math.PI],
            [x + rx, y + ry, Math.PI, Math.PI * 1.5],
          ];
          for (const [cx, cy, a0, a1] of corners) {
            for (let k = 0; k <= 6; k++) {
              const a = a0 + ((a1 - a0) * k) / 6;
              pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
            }
          }
          pushLoop(pts);
        } else {
          pushLoop([
            { x, y },
            { x: x + w, y },
            { x: x + w, y: y + h },
            { x, y: y + h },
          ]);
        }
      }
    } else if (tag === 'circle') {
      const cx = Number(attrs.cx ?? 0);
      const cy = Number(attrs.cy ?? 0);
      const r = Number(attrs.r ?? 0);
      if (r > 0) {
        const pts: Point2D[] = [];
        for (let k = 0; k < 48; k++) {
          const a = (k / 48) * Math.PI * 2;
          pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
        }
        pushLoop(pts);
      }
    } else if (tag === 'ellipse') {
      const cx = Number(attrs.cx ?? 0);
      const cy = Number(attrs.cy ?? 0);
      const rx = Number(attrs.rx ?? 0);
      const ry = Number(attrs.ry ?? 0);
      if (rx > 0 && ry > 0) {
        const pts: Point2D[] = [];
        for (let k = 0; k < 48; k++) {
          const a = (k / 48) * Math.PI * 2;
          pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
        }
        pushLoop(pts);
      }
    } else if ((tag === 'polygon' || tag === 'polyline') && attrs.points) {
      const nums = attrs.points
        .trim()
        .split(/[\s,]+/)
        .map(Number)
        .filter(Number.isFinite);
      const pts: Point2D[] = [];
      for (let i = 0; i + 1 < nums.length; i += 2) {
        pts.push({ x: nums[i], y: nums[i + 1] });
      }
      pushLoop(pts);
    }
  }

  return finalizeLoops(loops, name);
}

/** Sample a DXF bulge segment between two consecutive polyline vertices. */
function sampleDxfBulge(p0: Point2D, p1: Point2D, bulge: number): Point2D[] {
  if (Math.abs(bulge) < 1e-5) return [p1];
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-6) return [];
  const theta = 4 * Math.atan(bulge);
  const sinHalf = Math.sin(theta * 0.5);
  if (Math.abs(sinHalf) < 1e-6) return [p1];
  const radius = chord / (2 * Math.abs(sinHalf));
  const halfChord = chord * 0.5;
  const distToCenter = Math.sqrt(Math.max(0, radius * radius - halfChord * halfChord));
  const sign = bulge > 0 ? 1 : -1;
  const perpSign = Math.abs(theta) > Math.PI ? -sign : sign;
  const nx = (-dy / chord) * perpSign;
  const ny = (dx / chord) * perpSign;
  const cx = (p0.x + p1.x) * 0.5 + nx * distToCenter;
  const cy = (p0.y + p1.y) * 0.5 + ny * distToCenter;
  const a0 = Math.atan2(p0.y - cy, p0.x - cx);
  const steps = Math.max(4, Math.min(24, Math.ceil((Math.abs(theta) / (Math.PI * 2)) * 32)));
  const out: Point2D[] = [];
  for (let i = 1; i <= steps; i++) {
    const a = a0 + (theta * i) / steps;
    out.push({ x: cx + radius * Math.cos(a), y: cy + radius * Math.sin(a) });
  }
  return out;
}

/** Chain open DXF LINE / ARC segments into closed loops when endpoints match. */
function chainOpenSegments(segments: Point2D[][], tol = 0.35): Point2D[][] {
  const remaining = segments.filter((s) => s.length >= 2);
  const loops: Point2D[][] = [];
  const dist = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y);

  while (remaining.length > 0) {
    const chain = [...remaining.shift()!];
    let extended = true;
    while (extended) {
      extended = false;
      const tail = chain[chain.length - 1];
      for (let i = 0; i < remaining.length; i++) {
        const seg = remaining[i];
        if (dist(tail, seg[0]) <= tol) {
          chain.push(...seg.slice(1));
          remaining.splice(i, 1);
          extended = true;
          break;
        }
        if (dist(tail, seg[seg.length - 1]) <= tol) {
          chain.push(...[...seg].reverse().slice(1));
          remaining.splice(i, 1);
          extended = true;
          break;
        }
      }
      if (chain.length >= 3 && dist(chain[0], chain[chain.length - 1]) <= tol) {
        loops.push(chain);
        break;
      }
    }
  }
  return loops;
}

export function parseDXFToVector(content: string, name = 'imported.dxf'): ImportedVector2D {
  const lines = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const pairs: Array<[number, string]> = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    if (Number.isFinite(code)) pairs.push([code, lines[i + 1].trim()]);
  }

  let inEntities = false;
  let i = 0;
  const loops: Point2D[][] = [];
  const openSegments: Point2D[][] = [];

  while (i < pairs.length) {
    const [code, val] = pairs[i];
    if (code === 0 && val === 'SECTION') {
      const next = pairs[i + 1];
      if (next && next[0] === 2 && next[1].toUpperCase() === 'ENTITIES') {
        inEntities = true;
        i += 2;
        continue;
      }
    }
    if (code === 0 && val === 'ENDSEC') {
      inEntities = false;
      i++;
      continue;
    }
    if (!inEntities) {
      i++;
      continue;
    }

    if (code !== 0) {
      i++;
      continue;
    }

    const entity = val.toUpperCase();
    i++;

    if (entity === 'LWPOLYLINE') {
      const verts: Array<{ x: number; y: number; bulge: number }> = [];
      let closed = false;
      let curV: { x: number; y: number; bulge: number } | null = null;
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i++];
        if (c === 70) closed = (parseInt(v, 10) & 1) !== 0;
        else if (c === 10) {
          curV = { x: parseFloat(v), y: 0, bulge: 0 };
          verts.push(curV);
        } else if (c === 20 && curV) curV.y = parseFloat(v);
        else if (c === 42 && curV) curV.bulge = parseFloat(v);
      }
      if (verts.length >= 2) {
        const pts: Point2D[] = [{ x: verts[0].x, y: verts[0].y }];
        const count = closed ? verts.length : verts.length - 1;
        for (let k = 0; k < count; k++) {
          const a = verts[k];
          const b = verts[(k + 1) % verts.length];
          pts.push(...sampleDxfBulge(a, b, a.bulge));
        }
        if (closed || Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 0.35) {
          loops.push(pts);
        } else {
          openSegments.push(pts);
        }
      }
      continue;
    }

    if (entity === 'POLYLINE') {
      let closed = false;
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i++];
        if (c === 70) closed = (parseInt(v, 10) & 1) !== 0;
      }
      const verts: Array<{ x: number; y: number; bulge: number }> = [];
      while (i < pairs.length) {
        if (pairs[i][0] === 0 && pairs[i][1].toUpperCase() === 'VERTEX') {
          i++;
          const vert = { x: 0, y: 0, bulge: 0 };
          while (i < pairs.length && pairs[i][0] !== 0) {
            const [c, v] = pairs[i++];
            if (c === 10) vert.x = parseFloat(v);
            else if (c === 20) vert.y = parseFloat(v);
            else if (c === 42) vert.bulge = parseFloat(v);
          }
          verts.push(vert);
        } else if (pairs[i][0] === 0 && pairs[i][1].toUpperCase() === 'SEQEND') {
          i++;
          break;
        } else {
          i++;
        }
      }
      if (verts.length >= 2) {
        const pts: Point2D[] = [{ x: verts[0].x, y: verts[0].y }];
        const count = closed ? verts.length : verts.length - 1;
        for (let k = 0; k < count; k++) {
          const a = verts[k];
          const b = verts[(k + 1) % verts.length];
          pts.push(...sampleDxfBulge(a, b, a.bulge));
        }
        if (closed || Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 0.35) {
          loops.push(pts);
        } else {
          openSegments.push(pts);
        }
      }
      continue;
    }

    if (entity === 'CIRCLE') {
      let cx = 0, cy = 0, r = 0;
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i++];
        if (c === 10) cx = parseFloat(v);
        else if (c === 20) cy = parseFloat(v);
        else if (c === 40) r = parseFloat(v);
      }
      if (r > 0) {
        const pts: Point2D[] = [];
        for (let k = 0; k < 48; k++) {
          const a = (k / 48) * Math.PI * 2;
          pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
        }
        loops.push(pts);
      }
      continue;
    }

    if (entity === 'ARC') {
      let cx = 0, cy = 0, r = 0, a0 = 0, a1 = 360;
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i++];
        if (c === 10) cx = parseFloat(v);
        else if (c === 20) cy = parseFloat(v);
        else if (c === 40) r = parseFloat(v);
        else if (c === 50) a0 = parseFloat(v);
        else if (c === 51) a1 = parseFloat(v);
      }
      if (r > 0) {
        let sweep = a1 - a0;
        if (sweep <= 0) sweep += 360;
        const steps = Math.max(6, Math.ceil((sweep / 360) * 36));
        const pts: Point2D[] = [];
        for (let k = 0; k <= steps; k++) {
          const rad = ((a0 + (sweep * k) / steps) * Math.PI) / 180;
          pts.push({ x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) });
        }
        openSegments.push(pts);
      }
      continue;
    }

    if (entity === 'LINE') {
      let x1 = 0, y1 = 0, x2 = 0, y2 = 0;
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i++];
        if (c === 10) x1 = parseFloat(v);
        else if (c === 20) y1 = parseFloat(v);
        else if (c === 11) x2 = parseFloat(v);
        else if (c === 21) y2 = parseFloat(v);
      }
      if (Math.hypot(x2 - x1, y2 - y1) > 1e-4) {
        openSegments.push([{ x: x1, y: y1 }, { x: x2, y: y2 }]);
      }
      continue;
    }

    if (entity === 'SPLINE') {
      const ctrl: Point2D[] = [];
      let curX: number | null = null;
      while (i < pairs.length && pairs[i][0] !== 0) {
        const [c, v] = pairs[i++];
        if (c === 10 || c === 11) curX = parseFloat(v);
        else if ((c === 20 || c === 21) && curX !== null) {
          ctrl.push({ x: curX, y: parseFloat(v) });
          curX = null;
        }
      }
      if (ctrl.length >= 3) {
        if (Math.hypot(ctrl[0].x - ctrl[ctrl.length - 1].x, ctrl[0].y - ctrl[ctrl.length - 1].y) < 0.5) {
          loops.push(ctrl);
        } else {
          openSegments.push(ctrl);
        }
      }
      continue;
    }

    // Skip unhandled entity attributes
    while (i < pairs.length && pairs[i][0] !== 0) i++;
  }

  if (openSegments.length > 0) {
    loops.push(...chainOpenSegments(openSegments));
  }

  return finalizeLoops(loops, name);
}

export function parseVectorFile(filename: string, content: string): ImportedVector2D {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.dxf') || (/^\s*0\s*[\r\n]+\s*SECTION/i.test(content) && !content.includes('<svg'))) {
    return parseDXFToVector(content, filename);
  }
  if (lower.endsWith('.svg') || content.includes('<svg')) {
    return parseSVGToVector(content, filename);
  }
  throw new Error('暂仅支持导入 SVG (.svg) 或 DXF (.dxf) 平面矢量文件。');
}
