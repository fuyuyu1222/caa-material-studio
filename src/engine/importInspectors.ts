import { Vector3 } from 'three';
import { createVertexWelder } from './unitModelImport';
import type { ImportedUnitMesh3D } from '../types/design';
import { classifyCreaseRole, dxfRecords, dxfStyle, field, ignoredLayer, svgElements, type DXFRecord } from './origamiImport';
import { parseLengthToMm } from './vectorImport';

type EntityKind = 'path' | 'curve' | 'block' | 'annotation' | 'image' | 'unsupported';

interface ColorGroup {
  kind: EntityKind;
  color?: string;
  role: ReturnType<typeof classifyCreaseRole>;
  hidden: boolean;
  auxiliary: boolean;
  skipCut: boolean;
  count: number;
}

interface DrawingLayer {
  name: string;
  count: number;
  types: Record<string, number>;
  groups: ColorGroup[];
  hidden: boolean;
  frozen: boolean;
  aciColor?: number;
  stroke?: string;
  nonPlanarCount: number;
}

interface DrawingStats {
  layers: DrawingLayer[];
  textCount: number;
  hiddenCount: number;
  rasterCount: number;
  fillOnlyCount: number;
  nonPlanarCount: number;
  insertCount: number;
  curveCount: number;
}

interface DxfStats extends DrawingStats {
  insUnits?: number;
  unitLabel: string;
  hiddenEntityCount: number;
}

interface SvgStats extends DrawingStats {
  width?: string;
  height?: string;
  viewBox?: string;
  physicalUnits: boolean;
  millimeters: boolean;
  shapeCount: number;
}

function drawingStats(): DrawingStats {
  return { layers: [], textCount: 0, hiddenCount: 0, rasterCount: 0, fillOnlyCount: 0,
    nonPlanarCount: 0, insertCount: 0, curveCount: 0 };
}

// Keep separate buckets for entity overrides on a single ByLayer layer.
function layerCollector(stats: DrawingStats): (name: string) => DrawingLayer {
  const layers = new Map<string, DrawingLayer>();
  return (name: string): DrawingLayer => {
    const key = name.toUpperCase();
    let layer = layers.get(key);
    if (!layer) {
      layer = { name, count: 0, types: Object.create(null), groups: [], hidden: false, frozen: false, nonPlanarCount: 0 };
      layers.set(key, layer);
      stats.layers.push(layer);
    }
    return layer;
  };
}

function groupCollector(): (layer: DrawingLayer, type: string, data: Omit<ColorGroup, 'count'>) => void {
  const groups = new Map<string, ColorGroup>();
  return (layer, type, data): void => {
    layer.count++;
    layer.types[type] = (layer.types[type] ?? 0) + 1;
    const key = JSON.stringify([layer.name, data.kind, data.color, data.role, data.hidden, data.auxiliary, data.skipCut]);
    const group = groups.get(key);
    if (group) group.count++;
    else {
      const item = { ...data, count: 1 };
      groups.set(key, item);
      layer.groups.push(item);
    }
  };
}

function dxfKind(type: string): EntityKind {
  if (['LINE', 'LWPOLYLINE', 'POLYLINE'].includes(type)) return 'path';
  if (['ARC', 'CIRCLE', 'ELLIPSE', 'SPLINE'].includes(type)) return 'curve';
  if (['TEXT', 'MTEXT', 'DIMENSION'].includes(type)) return 'annotation';
  if (type === 'INSERT') return 'block';
  if (type === 'IMAGE') return 'image';
  return 'unsupported';
}

const dxfUnits = ['无单位', '英寸 in', '英尺 ft', '英里', '毫米 mm', '厘米 cm', '米 m', '千米 km',
  '微英寸', '密耳', '码', '埃', '纳米', '微米', '分米', '十米', '百米', '吉米', '天文单位', '光年', '秒差距'];

export function inspectDxfRaw(content: string): DxfStats {
  const { layers, entities, insUnits } = dxfRecords(content);
  const result: DxfStats = { ...drawingStats(), insUnits, hiddenEntityCount: 0,
    unitLabel: insUnits === undefined ? '未声明' : dxfUnits[insUnits] ?? '未知单位' };
  const getLayer = layerCollector(result), add = groupCollector();
  for (const record of layers.values()) {
    const layer = getLayer(field(record, 2) || '0');
    const color = field(record, 62), rgb = field(record, 420);
    if (color !== undefined) layer.aciColor = Number(color);
    if (rgb !== undefined) layer.stroke = '#' + Number(rgb).toString(16).padStart(6, '0');
    layer.frozen = !!(Number(field(record, 70)) & 1);
    layer.hidden = layer.frozen || Number(color) < 0;
  }
  const hasZ = (r: DXFRecord): boolean => r.fields.some(([code, value]) =>
    code >= 30 && code <= 38 && Math.abs(Number(value)) > .05);
  for (let i = 0; i < entities.length; i++) {
    const r = entities[i], type = r.type;
    if (['SEQEND', 'VERTEX', 'EOF'].includes(type)) continue;
    const style = dxfStyle(r, layers), layer = getLayer(style.layer);
    const { stroke, aciColor, hidden, skipCut } = style;
    const color = stroke ?? (aciColor && Math.abs(aciColor) !== 256 ? 'ACI ' + Math.abs(aciColor) : 'ByLayer');
    const kind = dxfKind(type);
    add(layer, type, { kind, color, hidden, skipCut, auxiliary: ignoredLayer.test(style.layer), role: classifyCreaseRole(style) });
    if (hidden) result.hiddenEntityCount++;
    if (kind === 'block') result.insertCount++;
    if (kind === 'annotation') result.textCount++;
    if (kind === 'curve') result.curveCount++;
    if (kind === 'image') result.rasterCount++;
    let elevated = hasZ(r);
    if (type === 'POLYLINE') {
      while (entities[i + 1]?.type === 'VERTEX') elevated = hasZ(entities[++i]) || elevated;
    }
    if (elevated) { result.nonPlanarCount++; layer.nonPlanarCount++; }
  }
  result.hiddenCount = result.hiddenEntityCount;
  return result;
}

export function inspectSvgRaw(content: string): SvgStats {
  const result: SvgStats = { ...drawingStats(), shapeCount: 0, physicalUnits: false, millimeters: false };
  const getLayer = layerCollector(result), add = groupCollector();
  let root = true;
  for (const { tag, attrs, layer, group, stroke, fill, hidden, auxiliary, skipCut } of svgElements(content)) {
    if (tag === 'svg' && root) {
      root = false;
      const { width, height, viewBox } = attrs;
      Object.assign(result, { width, height, viewBox });
      const dims = [width, height];
      result.physicalUnits = dims.every(v => !!parseLengthToMm(v) && /(?:mm|cm|in)\s*$/i.test(v));
      result.millimeters = result.physicalUnits && dims.every(v => /mm\s*$/i.test(v));
    }
    const shape = /^(path|line|rect|polygon|polyline|circle|ellipse)$/.test(tag);
    if (!shape && tag !== 'image' && tag !== 'text') continue;
    if (hidden) result.hiddenCount++;
    if (tag === 'image') result.rasterCount++;
    if (tag === 'text') result.textCount++;
    const kind: EntityKind = tag === 'image' ? 'image' : tag === 'text' ? 'annotation' :
      tag === 'circle' || tag === 'ellipse' ? 'curve' : 'path';
    if (shape) result.shapeCount++;
    if (kind === 'curve') result.curveCount++;
    const role = classifyCreaseRole({ layer, stroke });
    if (shape && !hidden && tag !== 'line' && (!stroke || stroke === 'none') && fill !== 'none' && fill !== 'transparent') {
      result.fillOnlyCount++;
    }
    const name = group || layer || stroke || '默认图层';
    add(getLayer(name), tag, { kind, role, color: stroke, hidden, auxiliary, skipCut: skipCut || auxiliary });
  }
  return result;
}

interface PdfStats {
  validHeader: boolean;
  imageCount: number;
  flateCount: number;
  unsupportedCount: number;
  vectorPathCount: number;
  hasVectorPaths: boolean;
}

export function inspectPdfRaw(bytes: Uint8Array): PdfStats {
  const doc = new TextDecoder('latin1').decode(bytes);
  let vectorPathCount = 0;
  // Only scan plain drawing streams. Binary image bytes can resemble PDF operators.
  const marker = /\bstream[ \t]*(?:\r\n?|\n)/g;
  let match: RegExpExecArray | null;
  while ((match = marker.exec(doc))) {
    const begin = marker.lastIndex, end = doc.indexOf('endstream', begin);
    if (end < 0) break;
    marker.lastIndex = end + 9;
    const dict = doc.slice(Math.max(0, doc.lastIndexOf('obj', match.index)), match.index);
    if (/\/(?:Image|Filter|ObjStm|XRef|Metadata|FontFile\w*)\b/.test(dict)) continue;
    const ops = doc.slice(begin, end).replace(/%[^\r\n]*|\((?:\\.|[^()])*\)|\bBT\b[\s\S]*?\bET\b/g, ' ');
    vectorPathCount += ops.match(/[\d.]\s+(?:m|l|c|re)\b/g)?.length ?? 0;
  }
  return { validHeader: doc.startsWith('%PDF-'), imageCount: doc.match(/\/Image\b/g)?.length ?? 0,
    flateCount: doc.match(/\/FlateDecode\b/g)?.length ?? 0,
    unsupportedCount: doc.match(/\/(?:DCTDecode|JPXDecode|CCITTFaxDecode)\b/g)?.length ?? 0,
    vectorPathCount, hasVectorPaths: vectorPathCount > 0 };
}

interface MeshTopology {
  boundaryEdges: number;
  nonManifoldEdges: number;
  degenerateTris: number;
}

export function inspectMeshTopology(mesh: ImportedUnitMesh3D): MeshTopology {
  let xyz = mesh.positions;
  const indices = mesh.indices;
  const length = indices?.length ?? xyz.length / 3;
  let ids: Uint32Array | undefined;
  // STL indices are already welded. OCCT repeats vertices at B-Rep seams.
  const tolerance = Math.max(...mesh.origSizeMm) * 1e-4;
  if ((!indices || mesh.format === 'step') && tolerance > 0) {
    const min = new Vector3(...mesh.origSizeMm).multiplyScalar(-.5);
    const { positions, vertex } = createVertexWelder(min, tolerance);
    ids = new Uint32Array(xyz.length / 3);
    const point = new Vector3();
    for (let i = 0; i < ids.length; i++) ids[i] = vertex(point.fromArray(xyz, 3*i));
    xyz = positions;
  }

  // Open-addressed table with exact integer keys. Keep load below 75% even
  // for disconnected triangles, and count each problematic edge only once.
  const size = 2 ** Math.ceil(Math.log2(Math.max(8, length * 4 / 3)));
  const keys = new Float64Array(size), uses = new Uint8Array(size);
  const n = xyz.length / 3, mask = size - 1;
  let boundaryEdges = 0, nonManifoldEdges = 0, degenerateTris = mesh.removedDegenerates ?? 0;
  function edge(a: number, b: number): void {
    const u = Math.min(a,b), v = Math.max(a,b), key = u*n + v;
    let slot = (Math.imul(u, 73856093) ^ Math.imul(v, 19349663)) & mask;
    while (uses[slot] && keys[slot] !== key) slot = (slot + 1) & mask;
    if (!uses[slot]) { keys[slot] = key; boundaryEdges++; }
    else if (uses[slot] === 1) boundaryEdges--;
    else if (uses[slot] === 2) nonManifoldEdges++;
    if (uses[slot] < 3) uses[slot]++;
  }
  const index = (i: number): number => {
    const k = indices ? indices[i] : i;
    return ids ? ids[k] : k;
  };
  for (let i = 0; i + 2 < length; i += 3) {
    const a = index(i), b = index(i+1), c = index(i+2);
    const x = xyz[3*b] - xyz[3*a], y = xyz[3*b+1] - xyz[3*a+1], z = xyz[3*b+2] - xyz[3*a+2];
    const u = xyz[3*c] - xyz[3*a], v = xyz[3*c+1] - xyz[3*a+1], w = xyz[3*c+2] - xyz[3*a+2];
    if (y*w === z*v && z*u === x*w && x*v === y*u) { degenerateTris++; continue; }
    edge(a,b); edge(b,c); edge(c,a);
  }
  return { boundaryEdges, nonManifoldEdges, degenerateTris };
}
