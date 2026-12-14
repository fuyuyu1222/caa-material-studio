import type { ImportedOrigami2D, ImportedOrigamiCrease, OrigamiCreaseKind, Point2D } from '../types/design';
import { faceRings, PlanarVertices, signedArea } from './planarGraph';
import {
  applyMat, IDENTITY, mulMat, parseLengthToMm, parseSvgPathData, parseSvgTransform,
  readAttrs, sampleDxfBulge, type Mat2D,
} from './vectorImport';

type Role = 'B' | OrigamiCreaseKind | 'ignore';
type Path = { points: Point2D[]; role: Role; foldStrength?: number };
type Attrs = Record<string, string>;
const noCreases = '未识别到有效的山折（红色 #FF0000）或谷折（蓝色 #0000FF）折痕线，请参照下方图层颜色说明检查文件。';
export const ignoredLayer = /engrave|text|bed|guide|aux|辅助|标注|刻字/i;
const colors: Record<string, string> = {
  black: '#000000', red: '#ff0000', crimson: '#dc143c', orangered: '#ff4500', orange: '#ffa500',
  blue: '#0000ff', navy: '#000080', cyan: '#00ffff', aqua: '#00ffff', teal: '#008080',
  green: '#008000', gray: '#808080', grey: '#808080', yellow: '#ffff00',
};

function namedRole(layer: string): Role | undefined {
  if (ignoredLayer.test(layer)) return 'ignore';
  if (/mountain|山折|山线|^m(?:$|[-_])/i.test(layer)) return 'M';
  if (/valley|谷折|谷线|^v(?:$|[-_])/i.test(layer)) return 'V';
  if (/border|cut|outline|boundary|外框|外轮廓|切割/i.test(layer)) return 'B';
}

export function classifyCreaseRole({ stroke, layer = '', aciColor }: {
  stroke?: string; layer?: string; aciColor?: number;
}): Role {
  if (ignoredLayer.test(layer)) return 'ignore';
  const value = stroke?.trim().toLowerCase();
  if (value && !['bylayer', 'currentcolor', 'inherit'].includes(value)) {
    const color = colors[value] ?? value;
    let rgb: number[];
    if (/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(color)) {
      const hex = color.length === 4 ? color.slice(1).replace(/./g, '$&$&') : color.slice(1);
      rgb = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
    } else {
      const match = color.match(/^rgb\(([^)]+)\)$/);
      if (!match) return 'ignore';
      rgb = match[1].trim().split(/[\s,]+/).map(v =>
        Math.max(0, Math.min(255, parseFloat(v) * (v.endsWith('%') ? 2.55 : 1))));
      if (rgb.length !== 3 || !rgb.every(Number.isFinite)) return 'ignore';
    }
    const [r, g, b] = rgb;
    if (r < 65 && g < 65 && b < 65) return 'B';
    if (r > 190 && g > 190 && b < 100) return 'ignore';
    if (r >= 150 && r > g * 1.25 && r > b * 1.5) return 'M';
    if ((b >= 120 && b > r * 1.35) || (g >= 110 && b >= 100 && r < 90)) return 'V';
    return 'ignore';
  }
  if (aciColor !== undefined && aciColor !== 0 && aciColor !== 256) {
    if (aciColor === 7) return 'B';
    if ([1, 10, 20, 30].includes(aciColor)) return 'M';
    if ([3, 4, 5, 140, 150, 160].includes(aciColor)) return 'V';
    return 'ignore';
  }
  return namedRole(layer.trim()) ?? 'ignore';
}

function bounds(points: Point2D[]) {
  let x = Infinity, y = Infinity, right = -Infinity, top = -Infinity;
  for (const p of points) {
    x = Math.min(x, p.x); y = Math.min(y, p.y);
    right = Math.max(right, p.x); top = Math.max(top, p.y);
  }
  return { x, y, right, top, width: right - x, height: top - y };
}

/** Normalize imported files and serialized designs through the same geometry contract. */
export function normalizeOrigamiPattern(name: string, outer: Point2D[], lines: ImportedOrigamiCrease[]): ImportedOrigami2D {
  const box = bounds(outer), area = signedArea(outer);
  if (!Number.isFinite(area) || !area || !(box.width > 0 && box.height > 0)) {
    throw new Error('折纸外框面积为零，请检查闭合轮廓与图纸单位。');
  }
  const normalize = (p: Point2D) => ({ x: p.x - box.x, y: p.y - box.y });
  const outerLoop = (area < 0 ? [...outer].reverse() : outer).map(normalize);
  const vertices = new PlanarVertices(Math.max(box.width, box.height) * 1e-8);
  const seen = new Set<string>(), creases: ImportedOrigamiCrease[] = [];
  for (const { x1, y1, x2, y2, kind, foldStrength } of lines) {
    if (![x1, y1, x2, y2].every(Number.isFinite)) continue;
    const a = vertices.index({ x: x1, y: y1 }), b = vertices.index({ x: x2, y: y2 });
    const key = Math.min(a, b) + ',' + Math.max(a, b);
    if (a === b || seen.has(key)) continue;
    seen.add(key);
    creases.push({ x1: x1 - box.x, y1: y1 - box.y, x2: x2 - box.x, y2: y2 - box.y, kind,
      ...(foldStrength !== undefined && Number.isFinite(foldStrength) && { foldStrength: Math.max(.1, Math.min(1, foldStrength)) }) });
  }
  if (!creases.length) throw new Error(noCreases);
  const mountainCount = creases.filter(c => c.kind === 'M').length;
  return { name, outerLoop, creases, origWidth: box.width, origHeight: box.height,
    mountainCount, valleyCount: creases.length - mountainCount };
}

function finishPaths(paths: Path[], name: string) {
  const lines: ImportedOrigamiCrease[] = [], borderPoints: Point2D[] = [], creasePoints: Point2D[] = [];
  const borderPaths: Point2D[][] = [];
  for (const { points, role, foldStrength } of paths) {
    if (points.length < 2 || points.some(p => !Number.isFinite(p.x) || !Number.isFinite(p.y))) continue;
    if (role === 'B') {
      borderPaths.push(points);
      for (const p of points) borderPoints.push(p);
    } else if (role === 'M' || role === 'V') {
      for (let i = 1; i < points.length; i++) {
        const a = points[i-1], b = points[i];
        if (a.x === b.x && a.y === b.y) continue;
        lines.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, kind: role, foldStrength });
        creasePoints.push(a, b);
      }
    }
  }
  if (!lines.length) throw new Error(noCreases);
  let outer = closedBorder(borderPaths, borderPoints);
  const inferredOutline = !outer.length;
  if (!outer.length) {
    const { x, y, right, top, width, height } = bounds(creasePoints);
    // Parallel crease-only drawings need material on both sides of the outermost hinge.
    const vertical = lines.every(l => l.x1 === l.x2), horizontal = lines.every(l => l.y1 === l.y2);
    const padX = vertical ? width / Math.max(1, lines.length - 1) || height / 2 : 0;
    const padY = horizontal ? height / Math.max(1, lines.length - 1) || width / 2 : 0;
    outer = [{ x: x-padX, y: y-padY }, { x: right+padX, y: y-padY },
      { x: right+padX, y: top+padY }, { x: x-padX, y: top+padY }];
  }
  return { ...normalizeOrigamiPattern(name, outer, lines), inferredOutline };
}

function closedBorder(borderPaths: Point2D[][], borderPoints: Point2D[]): Point2D[] {
  const box = bounds(borderPoints);
  const pool = new PlanarVertices(Math.max(1e-7, Math.min(.25, Math.max(box.width, box.height)*.0002)));
  const borderEdges: { a: number; b: number }[] = [];
  for (const path of borderPaths) {
    let a = pool.index(path[0]);
    for (const p of path.slice(1)) {
      const b = pool.index(p); borderEdges.push({ a, b }); a = b;
    }
  }
  let outer: Point2D[] = [], area = 0;
  for (const indices of faceRings(pool.points, borderEdges)) {
    const loop = indices.map(i => pool.points[i]), size = Math.abs(signedArea(loop));
    if (size > area) { outer = loop; area = size; }
  }
  return outer;
}

// Used when the crease check failed before a normalized pattern was returned.
export function hasOrigamiBorder(paths: Path[]): boolean {
  const borders = paths.filter(p => p.role === 'B' && p.points.length > 1 &&
    p.points.every(q => Number.isFinite(q.x) && Number.isFinite(q.y))).map(p => p.points);
  return closedBorder(borders, borders.flat()).length > 0;
}

function declarations(text = ''): Attrs {
  const style: Attrs = {};
  for (const item of text.split(';')) {
    const colon = item.indexOf(':');
    if (colon > 0) style[item.slice(0, colon).trim()] = item.slice(colon+1).replace(/\s*!important\s*$/i, '').trim();
  }
  return style;
}

function svgViewport(attrs: Attrs): Mat2D {
  const vb = attrs.viewBox?.trim().split(/[\s,]+/).map(Number);
  const w = parseLengthToMm(attrs.width), h = parseLengthToMm(attrs.height);
  if (!vb || vb.length !== 4 || !(vb[2] > 0 && vb[3] > 0)) {
    const mm = w || h ? 25.4 / 96 : 1;
    return [mm, 0, 0, -mm, 0, 0];
  }
  let sx = w ? w / vb[2] : h ? h / vb[3] : 1, sy = h ? h / vb[3] : sx;
  const aspect = attrs.preserveAspectRatio ?? 'xMidYMid meet';
  if (!aspect.includes('none')) sx = sy = aspect.includes('slice') ? Math.max(sx, sy) : Math.min(sx, sy);
  // Alignment within the viewport is a global translation, removed at normalization.
  return [sx, 0, 0, -sy, -vb[0]*sx, vb[1]*sy];
}

function svgCoordinate(raw = '0') {
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) return Number(raw);
    const mm = parseLengthToMm(raw.replace(/^-/, ''));
    return mm === null ? NaN : Math.sign(parseFloat(raw)) * mm * 96 / 25.4;
}

function svgPaths(tag: string, attrs: Attrs): Point2D[][] {
  const coord = (key: string) => svgCoordinate(attrs[key]);
  if (tag === 'path') return parseSvgPathData(attrs.d ?? '');
  if (tag === 'line') return [[{ x: coord('x1'), y: coord('y1') }, { x: coord('x2'), y: coord('y2') }]];
  if (tag === 'rect') {
    const x = coord('x'), y = coord('y'), w = coord('width'), h = coord('height');
    if (w <= 0 || h <= 0) return [];
    const rx = Math.min(w/2, Math.max(0, coord(attrs.rx ? 'rx' : 'ry')));
    const ry = Math.min(h/2, Math.max(0, coord(attrs.ry ? 'ry' : 'rx')));
    if (rx && ry) {
      const arc = 'a ' + rx + ' ' + ry + ' 0 0 1 ';
      return parseSvgPathData(['M', x+rx, y, 'h', w-2*rx, arc, rx, ry, 'v', h-2*ry, arc, -rx, ry,
        'h', 2*rx-w, arc, -rx, -ry, 'v', 2*ry-h, arc, rx, -ry, 'Z'].join(' '));
    }
    return [[{ x, y }, { x: x+w, y }, { x: x+w, y: y+h }, { x, y: y+h }, { x, y }]];
  }
  if (tag === 'polygon' || tag === 'polyline') {
    const nums = (attrs.points ?? '').match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi)?.map(Number) ?? [];
    const points: Point2D[] = [];
    for (let i = 0; i+1 < nums.length; i += 2) points.push({ x: nums[i], y: nums[i+1] });
    if (tag === 'polygon' && points.length) points.push(points[0]);
    return [points];
  }
  return [];
}

export function parseOrigamiSVG(content: string, name = 'imported.svg'): ImportedOrigami2D {
  return finishPaths(readSvgDrawing(content), name);
}

interface SvgFrame {
  matrix: Mat2D;
  stroke?: string;
  fill?: string;
  opacity?: string;
  layer: string;
  group: string;
  definition: boolean;
  hidden: boolean;
  auxiliary: boolean;
  skipCut: boolean;
}

export function* svgElements(content: string): Generator<SvgFrame & { tag: string; attrs: Attrs }> {
  const css: { classes: string[]; style: Attrs }[] = [];
  const xml = content.replace(/<!--[\s\S]*?-->/g, '').replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_, body: string) => {
    const rules = body.replace(/<!\[CDATA\[|\]\]>|\/\*[\s\S]*?\*\//g, '');
    for (const [, selectors, values] of rules.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const classes = selectors.split(',').map(s => s.trim()).filter(s => /^\.[\w-]+$/.test(s)).map(s => s.slice(1));
      css.push({ classes, style: declarations(values) });
    }
    return '';
  });
  const stack: SvgFrame[] = [{ matrix: IDENTITY, layer: '', group: '', definition: false,
    hidden: false, auxiliary: false, skipCut: false }];
  for (const [, close, name, raw, selfClose] of xml.matchAll(/<(\/?)([\w:-]+)\b([^>]*?)(\/?)>/g)) {
    if (close) { if (stack.length > 1) stack.pop(); continue; }
    const tag = name.toLowerCase(), attrs = readAttrs(raw), parent = stack[stack.length-1];
    const classes = attrs.class?.trim().split(/\s+/) ?? [];
    const style = { ...attrs };
    for (const rule of css) if (rule.classes.some(c => classes.includes(c))) Object.assign(style, rule.style);
    Object.assign(style, declarations(attrs.style));
    const names = [attrs['inkscape:label'], attrs.id, ...classes].filter(Boolean);
    const definition = parent.definition || ['defs', 'clippath', 'mask', 'symbol', 'metadata', 'pattern', 'marker'].includes(tag);
    const hidden = parent.hidden || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0;
    const auxiliary = parent.auxiliary || names.some(n => ignoredLayer.test(n));
    const skipCut = parent.skipCut || names.some(n => /hidden|score|隐藏|雕刻/i.test(n));
    const group = tag === 'g' ? attrs['inkscape:label'] || attrs.id || parent.group : parent.group;
    const layer = names.find(n => namedRole(n)) ?? parent.layer;
    const inherit = (value: string | undefined, fallback?: string) => !value || value === 'inherit' ? fallback : value;
    const stroke = inherit(style.stroke, parent.stroke), opacity = inherit(style['stroke-opacity'], parent.opacity);
    const viewport = tag === 'svg' ? svgViewport(attrs) : IDENTITY;
    const matrix = mulMat(parent.matrix, mulMat(viewport, parseSvgTransform(attrs.transform)));
    const frame: SvgFrame = { matrix, layer, group, stroke, opacity, fill: inherit(style.fill, parent.fill),
      definition, hidden, auxiliary, skipCut };
    if (!selfClose) stack.push(frame);
    if (!definition) yield { ...frame, tag, attrs };
  }
}

export function readSvgDrawing(content: string, cutsOnly = false): Path[] {
  const paths: Path[] = [];
  for (const element of svgElements(content)) {
    const { matrix, tag, attrs, layer, stroke, opacity, hidden, auxiliary, skipCut } = element;
    if (hidden || auxiliary || (cutsOnly && skipCut)) continue;
    const role = cutsOnly ? 'B' : classifyCreaseRole({ stroke, layer });
    if (cutsOnly && (tag === 'circle' || tag === 'ellipse')) {
      const coord = (key: string) => svgCoordinate(attrs[key]);
      const rx = coord(tag === 'circle' ? 'r' : 'rx'), ry = coord(tag === 'circle' ? 'r' : 'ry');
      if (rx > 0 && ry > 0) paths.push({ role, points: Array.from({length: 181}, (_, i) => {
        const a = i * Math.PI / 90;
        return applyMat(matrix, { x: coord('cx') + rx*Math.cos(a), y: coord('cy') + ry*Math.sin(a) });
      }) });
      continue;
    }
    if (role === 'ignore') continue;
    const foldStrength = opacity ? parseFloat(opacity) / (opacity.endsWith('%') ? 100 : 1) : undefined;
    for (const path of svgPaths(tag, attrs)) paths.push({ role, foldStrength, points: path.map(p => applyMat(matrix, p)) });
  }
  return paths;
}

export type DXFRecord = { type: string; fields: [number, string][] };
export const field = (r: DXFRecord, code: number) => r.fields.find(([c]) => c === code)?.[1];

export function parseOrigamiDXF(content: string, name = 'imported.dxf'): ImportedOrigami2D {
  return finishPaths(readDxfDrawing(content), name);
}

interface DxfDrawing {
  layers: Map<string, DXFRecord>;
  entities: DXFRecord[];
  mm: number;
  insUnits?: number;
}

export function dxfRecords(content: string): DxfDrawing {
  const rows = content.trim().split(/\r\n?|\n/), records: DXFRecord[] = [];
  let current: DXFRecord | undefined;
  for (let i = 0; i + 1 < rows.length; i += 2) {
    const code = Number(rows[i].trim()), value = rows[i+1].trim();
    if (code === 0) { current = { type: value.toUpperCase(), fields: [] }; records.push(current); }
    else current?.fields.push([code, value]);
  }

  let section = '', mm = 1, insUnits: number | undefined;
  const layers = new Map<string, DXFRecord>(), entities: DXFRecord[] = [];
  for (const r of records) {
    if (r.type === 'SECTION') {
      section = field(r, 2)?.toUpperCase() ?? '';
      if (section === 'HEADER') {
        const units = r.fields.findIndex(([code, v]) => code === 9 && v === '$INSUNITS');
        const toMm: Record<number, number> = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 8: .0000254, 9: .0254, 14: 100 };
        if (units >= 0 && r.fields[units+1]?.[0] === 70) {
          insUnits = Number(r.fields[units+1][1]);
          mm = toMm[insUnits] ?? 1;
        }
      }
    } else if (r.type === 'ENDSEC') section = '';
    else if (section === 'TABLES' && r.type === 'LAYER') layers.set((field(r, 2) ?? '').toUpperCase(), r);
    else if (section === 'ENTITIES') entities.push(r);
  }

  if (!records.some(r => r.type === 'SECTION')) entities.push(...records);
  return { layers, entities, mm, insUnits };
}

interface DxfStyle {
  layer: string;
  stroke?: string;
  aciColor: number;
  hidden: boolean;
  skipCut: boolean;
}

export function dxfStyle(r: DXFRecord, layers: DxfDrawing['layers']): DxfStyle {
  const layer = field(r, 8) ?? '0', table = layers.get(layer.toUpperCase());
  const entityColor = Number(field(r, 62) ?? 256);
  const byLayer = entityColor === 0 || entityColor === 256;
  const rgb = field(r, 420) ?? (byLayer && table ? field(table, 420) : undefined);
  const aciColor = byLayer && table ? Number(field(table, 62) ?? 256) : entityColor;
  const stroke = rgb === undefined ? undefined : '#' + Number(rgb).toString(16).padStart(6, '0');
  const hidden = aciColor < 0 || field(r, 60) === '1' ||
    !!(table && (Number(field(table, 62)) < 0 || (Number(field(table, 70)) & 1)));
  return { layer, stroke, aciColor, hidden, skipCut: ignoredLayer.test(layer) || /hidden|score|隐藏|雕刻/i.test(layer) };
}

export function readDxfDrawing(content: string, curve?: (record: DXFRecord, scale: number) => Point2D[]): Path[] {
  const { entities, layers, mm } = dxfRecords(content);
  const paths: Path[] = [];
  for (let i = 0; i < entities.length; i++) {
    const r = entities[i];
    const { layer, stroke, aciColor, hidden, skipCut } = dxfStyle(r, layers);
    if (hidden || (curve && skipCut)) continue;
    const role = curve ? 'B' : classifyCreaseRole({ layer, stroke, aciColor });
    if (!['LINE', 'POLYLINE', 'LWPOLYLINE'].includes(r.type)) {
      if (curve) paths.push({ role, points: curve(r, mm) });
      continue;
    }
    if (role === 'ignore') continue;
    const point = (r: DXFRecord, xCode: number, yCode: number) =>
      ({ x: Number(field(r, xCode))*mm, y: Number(field(r, yCode))*mm });
    if (r.type === 'LINE') {
      paths.push({ role, points: [point(r, 10, 20), point(r, 11, 21)] });
      continue;
    }
    const verts: (Point2D & { bulge: number })[] = [];
    if (r.type === 'POLYLINE') {
      while (entities[i+1]?.type === 'VERTEX') {
        const v = entities[++i];
        verts.push({ ...point(v, 10, 20), bulge: Number(field(v, 42) ?? 0) });
      }
    } else {
      for (const [code, v] of r.fields) {
        if (code === 10) verts.push({ x: Number(v)*mm, y: NaN, bulge: 0 });
        else if (code === 20 && verts.length) verts[verts.length-1].y = Number(v)*mm;
        else if (code === 42 && verts.length) verts[verts.length-1].bulge = Number(v);
      }
    }
    if (verts.length < 2) continue;
    const closed = Boolean(Number(field(r, 70)) & 1), points: Point2D[] = [verts[0]];
    for (let k = 0; k < verts.length - (closed ? 0 : 1); k++) {
      points.push(...sampleDxfBulge(verts[k], verts[(k+1) % verts.length], verts[k].bulge));
    }
    paths.push({ role, points });
  }
  return paths;
}

export function parseOrigamiFile(filename: string, content: string): ImportedOrigami2D {
  if (/\.svg$/i.test(filename)) return parseOrigamiSVG(content, filename);
  if (/\.dxf$/i.test(filename)) return parseOrigamiDXF(content, filename);
  if (/<svg\b/i.test(content)) return parseOrigamiSVG(content, filename);
  if (/^\s*0\s+SECTION\b/im.test(content)) return parseOrigamiDXF(content, filename);
  throw new Error('请选择 SVG (.svg) 或 DXF (.dxf) 折纸图案文件。');
}

export function generateOrigamiTemplateSVG(): string {
  // Four by three parallelogram cells. At each interior vertex the straight
  // crease changes assignment, giving the three-to-one Miura mountain/valley rule.
  const point = (i: number, j: number) => [60*i + 20*(j%2), +(200*j/3).toFixed(6)];
  const creases: Record<OrigamiCreaseKind, string[]> = { M: [], V: [] };
  function line(kind: OrigamiCreaseKind, a: number[], b: number[]) {
    creases[kind].push('    <line x1="' + a[0] + '" y1="' + a[1] + '" x2="' + b[0] + '" y2="' + b[1] + '"/>');
  }
  for (let j = 0; j < 3; j++) for (let i = 1; i < 4; i++) {
    line(i%2 ? 'V' : 'M', point(i, j), point(i, j+1));
  }
  for (let j = 1; j < 3; j++) for (let i = 0; i < 4; i++) {
    line((i+j)%2 ? 'M' : 'V', point(i, j), point(i+1, j));
  }
  const border = [point(0, 0), ...[0, 1, 2, 3].map(j => point(4, j)), ...[3, 2, 1].map(j => point(0, j))];
  return ['<?xml version="1.0" encoding="UTF-8"?>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="260mm" height="200mm" viewBox="0 0 260 200" fill="none" stroke-width="0.35">',
    '  <title>Miura-ori · 4 × 3</title>', '  <g id="BORDER" stroke="#000000">',
    '    <polygon points="' + border.map(p => p.join(',')).join(' ') + '"/>', '  </g>',
    '  <g id="MOUNTAIN" stroke="#FF0000">', ...creases.M, '  </g>',
    '  <g id="VALLEY" stroke="#0000FF">', ...creases.V, '  </g>', '</svg>', ''].join('\n');
}
