/// <reference types="vite/client" />
import { getLatestImportReport } from '../engine/importCheck';
import { hingeEdgeKey, SNAP_UNIT_LIMIT, validUnitMesh } from '../engine/unitModel';
import { ribbonArchName, RIBBON_ARCH_PATTERN_PRESETS, RIBBON_ARCH_FASTENER_PRESETS, RIBBON_ARCH_TINT_PRESETS } from '../data/presets';
import { PULLCUT_CONNECT_LAYOUTS, RIM_THREAD_COLORS, maxRimThreadMm, UNIT_MODEL_CONNECT_LAYOUTS, UNIT_MODEL_PRESETS } from '../data/presets';
import { resolveKerfSheetOutline } from '../engine/kerfBend';
import { defaultKerfConnectionPoints, effectiveKerfPoints, validKerfTree } from '../engine/kerfHinge';
import { buildOrigamiAssembly } from '../engine/origami';
import { findNextSnapAttachment } from '../engine/origamiModular';
import { normalizeOrigamiPattern } from '../engine/origamiImport';
import { resolveOrigamiHingeMode, resolveSelfLockJoinMode, getAllowedSelfLockJoinModes, isOrigamiPattern } from '../types/design';
import { createDefaultControlPoints, DEFAULT_DESIGN_STATE, PULLCUT_PATTERN_PRESETS, PULLCUT_PROFILE_PRESETS, pullCutName, KERF_HINGE_LAYOUT_PRESETS, KERF_PATTERN_PRESETS, ORIGAMI_PATTERN_PRESETS, ORIGAMI_KNIFE_VARIANTS, ORIGAMI_HINGE_PRESETS, INTERLOCKING_PATTERN_PRESETS, MATERIAL_PRESETS, SELFLOCK_PATTERN_PRESETS, SURFACE_PRESETS } from '../data/presets';
import type {
  RibbonArchConfig, UnitConnectionConfig, UnitModelConfig, UnitModelConnectLayout, UnitModelPortDef, UnitModelSnappedUnit,
  AgentMessage, DeepPartial, DeepSeekSettings, DesignState, DesignVariantProposal,
  ImportedPullCut2D, PullCutConfig, PullCutControlPoint, ImportedOrigami2D, ImportedVector2D, InterlockingPattern, KerfBendZone, KerfPattern, KirigamiCutoutPattern, MaterialId, ModuleType, OrigamiPattern,
  Point2D, SelfLockPattern, StabilityMetrics, SurfaceControlPoint, SurfaceType,
} from '../types/design';

const official = 'https://api.deepseek.com';
const presetKey = import.meta.env.VITE_DEEPSEEK_API_KEY || '';
export const DEFAULT_DEEPSEEK_SETTINGS: DeepSeekSettings = {
  mode: presetKey ? 'custom' : 'passcode',
  passcode: '',
  apiKey: presetKey,
  baseUrl: import.meta.env.VITE_DEEPSEEK_BASE_URL || official,
  model: import.meta.env.VITE_DEEPSEEK_MODEL === 'deepseek-reasoner' ? 'deepseek-reasoner' : 'deepseek-chat',
};

export function isDeepSeekConfigured(settings: DeepSeekSettings): boolean {
  return settings.mode === 'passcode'
    ? Boolean(settings.passcode.trim())
    : Boolean(settings.apiKey.trim());
}

export const DEEPSEEK_PROMPT_CHIPS: Array<{ label: string; prompt: string }> = [
  '十字切缝整板弯板', '三爪拼片圆环拱门', '鱼鳞斜插桦木拱门', '波浪穿插亚克力马鞍',
  '莫比乌斯蜂巢切折', '对比3种结构方案',
].map(prompt => ({ label: prompt, prompt }));

type Patch = DeepPartial<DesignState>;
interface AgentResult {
  reply: string;
  craftAdvice: string[];
  patch?: Patch;
  appliedSummary?: string;
  variants?: DesignVariantProposal[];
  engineSource: 'deepseek' | 'local';
}

type Rule = readonly [min: number, max: number, integer?: boolean] | readonly string[];
const modules = ['kirigami', 'interlocking', 'weaving', 'selfLock', 'origami', 'kerfBend', 'pullCut', 'unitModel', 'ribbonArch'] as const;
const rules: Record<string, Rule> = {
  module: modules,
  'ribbonArch.pattern': RIBBON_ARCH_PATTERN_PRESETS.map(p => p.id),
  'ribbonArch.fastenerMode': RIBBON_ARCH_FASTENER_PRESETS.map(p => p.id),
  'ribbonArch.tint': RIBBON_ARCH_TINT_PRESETS.map(p => p.id),
  'ribbonArch.layerCount': [2,14,true], 'ribbonArch.stripWidth': [10,40],
  'ribbonArch.maxStripLength': [240,600], 'ribbonArch.waveCount': [4,16,true],
  'ribbonArch.waveAmp': [6,42], 'ribbonArch.layerSpacing': [8,36],
  'ribbonArch.innerRadius': [22,110], 'ribbonArch.axialStep': [0,24],
  'ribbonArch.layerShiftY': [-24,24], 'ribbonArch.layerTwistDeg': [-45,45],
  'ribbonArch.archSpanDeg': [120,300], 'ribbonArch.profileSwell': [-.45,.75],
  'ribbonArch.spliceOverlapMm': [10,32], 'ribbonArch.fastenerSizeMm': [1.6,12],
  'unitModel.sourceMode': ['preset','custom'],
  'unitModel.preset': UNIT_MODEL_PRESETS.map(p => p.id),
  'unitModel.assemblyMode': ['single','surface','connect'],
  'unitModel.connectLayout': UNIT_MODEL_CONNECT_LAYOUTS.map(p => p.id),
  'unitModel.hingeMode': ['curve','zigzag'],
  'unitModel.hingePairIndex': [0,5,true],
  'unitModel.hingeCols': [1,6,true],
  'unitModel.hingeColAngleDeg': [-120,120],
  'unitModel.hingeColSide': [-1,1,true],
  'unitModel.pivotMotionDeg': [-120,120],
  'unitModel.connectorKind': ['face','point'],
  'unitModel.orientation': ['orig','zToY','xToY'],
  'unitModel.targetSizeMm': [25,220],
  'unitModel.unitRotateX': [-180,180], 'unitModel.unitRotateY': [-180,180], 'unitModel.unitRotateZ': [-180,180],
  'unitModel.surfaceCols': [3,12,true], 'unitModel.surfaceRows': [2,8,true],
  'unitModel.surfaceUnitScale': [.5,1.8], 'unitModel.chainCount': [2,12,true],
  'pullCut.sourceMode': ['preset','custom'],
  'pullCut.assemblyMode': ['single','connect'],
  'pullCut.connectLayout': PULLCUT_CONNECT_LAYOUTS.map(p => p.id),
  'pullCut.rimHoleMm': [.8,5],
  'pullCut.rimPitchMm': [4,60],
  'pullCut.rimInsetMm': [1,12],
  'pullCut.rimThreadMm': [.1,4],
  'pullCut.connectorKind': ['point','face'],
  'pullCut.hingeMode': ['curve','zigzag'],
  'pullCut.hingePairIndex': [0,5,true],
  'pullCut.hingeCols': [1,6,true],
  'pullCut.hingeColAngleDeg': [-120,120],
  'pullCut.hingeColSide': [-1,1,true],
  'pullCut.pivotMotionDeg': [-120,120],
  'pullCut.chainCount': [2,12,true],
  'pullCut.pattern': PULLCUT_PATTERN_PRESETS.map(p => p.id),
  'pullCut.profileShape': PULLCUT_PROFILE_PRESETS.map(p => p.id),
  'pullCut.pullMode': ['liftCenter','doublePull'],
  polygonSides: [4,8,true], sheetDiameter: [100,450], ringCount: [4,18,true], bridgesPerRing: [3,12,true],
  bridgeRatio: [.04,.22], innerHoleRatio: [0,.35], pullProgress: [0,1], pullHeight: [20,320],
  twistDeg: [-180,180], pullOffsetX: [-.38,.38], pullOffsetY: [-.38,.38],
  'origami.assemblyMode': ['single','surface','snap'],
  'origami.connectorKind': ['face','point'],
  surfaceCols:[2,14,true], surfaceRows:[1,8,true], surfaceUnitScale:[.5,1.6],
  'origami.pattern': ORIGAMI_PATTERN_PRESETS.map(p => p.id),
  'origami.knifeVariant': ORIGAMI_KNIFE_VARIANTS.map(p => p.id),
  'origami.hingeMode': ORIGAMI_HINGE_PRESETS.map(p => p.id),
  laceHoleMm: [1, 5], lacePitchMm: [5, 30], laceInsetMm: [1, 10],
  foldDotMm: [.5, 3], foldDashMm: [2, 15], foldBridgeMm: [.5, 6],
  cols: [2, 48, true], rows: [1, 24, true], sheetWidth: [20, 3000], sheetHeight: [20, 3000],
  pleatAngle: [45, 135], curvature: [0, 1], fingerTeeth: [3, 7, true], 'origami.kerfTolerance': [-0.2, 0.5],
  'kerfBend.assemblyMode': ['single','hinge'],
  'kerfBend.hingeLayout': KERF_HINGE_LAYOUT_PRESETS.map(p=>p.id),
  rivetHoleMm:[1.8,6], gridRows:[2,4,true], gridCols:[2,4,true], chainCount:[2,10,true], pivotMotionDeg:[-65,65],
  'kerfBend.pattern': KERF_PATTERN_PRESETS.map(p => p.id),
  'kerfBend.sheetShape': ['rect', 'rounded', 'arch', 'custom'],
  'kerfBend.sheetWidth': [100, 560],
  'kerfBend.sheetHeight': [60, 380],
  kerfRows: [8, 48, true], kerfCols: [2, 12, true],
  slitRatio: [0.48, 0.88], bendProgress: [0, 1], edgeMarginMm: [1.5, 12],
  type: SURFACE_PRESETS.map(p => p.type),
  id: Object.keys(MATERIAL_PRESETS),
  'weaving.pattern': ['plain', 'twill', 'bias'],
  'interlocking.pattern': ['waffle', 'diagrid', 'staggeredBaffle', 'waveTenon'],
  'selfLock.pattern': SELFLOCK_PATTERN_PRESETS.map(p => p.id),
  'selfLock.joinMode': ['slot', 'pinch', 'cord', 'rivet'],
  'kirigami.joinMode': ['tabSlot', 'pinch', 'rivet', 'cord', 'glueTab'],
  'selfLock.viewMode': ['unit', 'surface'],
  cutoutPattern: ['diamond', 'slitLattice', 'hexCell', 'chevron'],
  scale: [180, 450], widthRatio: [0.25, 1.2], heightScale: [0.5, 1.8],
  twist: [-8, 8], arcSpan: [0.45, 1], waveAmp: [0, 1], waveFreq: [1, 5],
  baseFlare: [0.7, 1.6], tiltX: [-45, 45],
  'kirigami.uCount': [3, 48, true], 'kirigami.vCount': [2, 24, true],
  'selfLock.uCount': [3, 14, true], 'selfLock.vCount': [2, 10, true],
  armWidth: [0.18, 0.42], waistCurve: [0.28, 0.72], slitDepth: [0.16, 0.38],
  sizeClasses: [3, 5, true],
  unitScale: [0.95, 1.35], archLift: [0, 22], apertureRatio: [0, 0.42],
  foldDepth: [0, 30], cutoutRatio: [0, 0.62], foldProgress: [0, 1],
  xSlices: [2, 32, true], zSlices: [2, 32, true], ribDepth: [16, 55],
  kerfTolerance: [-0.2, 0.6], uStrips: [2, 32, true], vStrips: [2, 32, true],
  stripWidth: [10, 34], weaveAmp: [1, 8], rivetDiameter: [1.5, 5],
  thickness: [0.3, 5], bedWidth: [50, 3000], bedHeight: [50, 3000],
};

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function cleanControlPoints(input: unknown, type: SurfaceType): SurfaceControlPoint[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const defaults = createDefaultControlPoints(type);
  return defaults.map((base, idx) => {
    const raw = record(input[idx]);
    const clamp = (v: unknown, lo: number, hi: number, fb: number) =>
      typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fb;
    return {
      ...base,
      u: clamp(raw.u, 0, 1, base.u),
      v: clamp(raw.v, 0, 1, base.v),
      dx: clamp(raw.dx, -0.35, 0.35, 0),
      dy: clamp(raw.dy, -0.35, 0.35, 0),
      dz: clamp(raw.dz, -0.35, 0.35, 0),
      radius: clamp(raw.radius, 0.08, 0.6, base.radius),
    };
  });
}

function cleanKerfZones(input: unknown): KerfBendZone[] | undefined {
  if (!Array.isArray(input) || input.length === 0) return undefined;
  const clamp = (v: unknown, lo: number, hi: number, fb: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fb;
  const cleaned = input.slice(0, 3).map((item, idx) => {
    const raw = record(item);
    return {
      id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 12) : `Z${idx + 1}`,
      centerX: clamp(raw.centerX, 0.05, 0.95, 0.5),
      centerY: clamp(raw.centerY, 0.05, 0.95, 0.5),
      angleDeg: clamp(raw.angleDeg, -90, 90, 0),
      zoneWidth: clamp(raw.zoneWidth, 0.12, 0.92, 0.5),
      bendAngleDeg: clamp(raw.bendAngleDeg, -180, 180, 135),
    };
  });
  return cleaned.length > 0 ? cleaned : undefined;
}

function cleanPointLoop(input: unknown): Point2D[] | undefined {
  if (!Array.isArray(input) || input.length < 3) return undefined;
  const pts: Point2D[] = [];
  for (const item of input) {
    const p = record(item);
    if (typeof p.x === 'number' && Number.isFinite(p.x) && typeof p.y === 'number' && Number.isFinite(p.y)) {
      pts.push({ x: p.x, y: p.y });
    }
  }
  return pts.length >= 3 ? pts : undefined;
}

function cleanImportedVector(input: unknown): ImportedVector2D | undefined {
  const raw = record(input);
  const outerLoop = cleanPointLoop(raw.outerLoop);
  if (!outerLoop) return undefined;
  const holes: Point2D[][] = Array.isArray(raw.holes)
    ? raw.holes.map(cleanPointLoop).filter((h): h is Point2D[] => Boolean(h))
    : [];
  const origWidth = typeof raw.origWidth === 'number' && Number.isFinite(raw.origWidth) && raw.origWidth > 0 ? raw.origWidth : 200;
  const origHeight = typeof raw.origHeight === 'number' && Number.isFinite(raw.origHeight) && raw.origHeight > 0 ? raw.origHeight : 120;
  return {
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 120) : 'custom.svg',
    outerLoop,
    holes,
    origWidth,
    origHeight,
  };
}

// Reuse normalized immutable patterns while sliding fold progress.
const normalizedPatterns = new WeakMap<object, ImportedOrigami2D>();
function cleanOrigamiPattern(input: unknown) {
  const raw = record(input), known = normalizedPatterns.get(raw);
  if (known) return known;
  const outer = cleanPointLoop(raw.outerLoop);
  if (!outer || !Array.isArray(raw.creases)) return;
  const creases = raw.creases.filter(c => c && (c.kind === 'M' || c.kind === 'V'));
  try {
    const pattern = normalizeOrigamiPattern(typeof raw.name === 'string' ? raw.name : '导入图案',outer,creases);
    normalizedPatterns.set(raw,pattern);
    normalizedPatterns.set(pattern,pattern);
    return pattern;
  } catch { return undefined; }
}

const pullPatterns = new WeakMap<object, ImportedPullCut2D>();
function cleanPullPattern(input: unknown) {
  const raw=record(input), cached=pullPatterns.get(raw);
  if (cached) return cached;
  function path(line:unknown, min=3): line is Point2D[] {
    return Array.isArray(line) && line.length>=min && line.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y));
  }
  if (!path(raw.outerLoop) || !Array.isArray(raw.slits) || !raw.slits.every(line => path(line,2)) ||
      !Array.isArray(raw.holes) || !raw.holes.every(line => path(line)) ||
      typeof raw.origWidth!=='number' || typeof raw.origHeight!=='number' ||
      !(raw.origWidth>0 && raw.origHeight>0 && Number.isFinite(raw.origWidth+raw.origHeight))) return;
  const result:ImportedPullCut2D = {
    ...(raw.inferredOutline === true && {inferredOutline:true}),
    name:typeof raw.name==='string' ? raw.name.slice(0,180) : '导入图纸',
    outerLoop:raw.outerLoop, holes:raw.holes, slits:raw.slits, slitCount:raw.slits.length,
    origWidth:raw.origWidth, origHeight:raw.origHeight,
    ...(typeof raw.ringEstimate==='number' && Number.isSafeInteger(raw.ringEstimate) && {ringEstimate:raw.ringEstimate}),
  };
  pullPatterns.set(raw,result); pullPatterns.set(result,result);
  return result;
}

function cleanPullControls(input: unknown[]) {
  const points: PullCutControlPoint[] = [], ids = new Set<string>();
  const triple = (v: unknown): v is [number,number,number] =>
    Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  const limit = (v: number) => Math.max(-.35, Math.min(.35,v));
  for (const item of input) {
    const {id,unitId,sheetPoint,faceHint,offset,radius} = record(item);
    if (typeof id !== 'string' || !id.trim() || id.length>32 || ids.has(id) ||
        (unitId !== 'PC1' && unitId !== 'PC2') || !triple(sheetPoint) ||
        sheetPoint.some(v=>Math.abs(v)>1.00001) || !triple(offset) ||
        typeof radius !== 'number' || !Number.isFinite(radius)) continue;
    ids.add(id);
    points.push({id,unitId,sheetPoint,
      ...(triple(faceHint) && faceHint.every(v=>Number.isSafeInteger(v) && v>=0) && {faceHint}),
      offset:[limit(offset[0]),limit(offset[1]),limit(offset[2])],radius:Math.max(.04,Math.min(.6,radius))});
    if (points.length===12) break;
  }
  return points;
}

// Walk the preset's known fields only. Preserve sparse patches for variant cards and later edits.
function cleanUnitConnections(data: Record<string,unknown>, pullCut: boolean) {
  const result: Partial<UnitModelConfig> = {};
  const ids = new Set<string>();
  const xyz = (p: unknown): p is [number,number,number] =>
    Array.isArray(p) && p.length === 3 && p.every(x => Number.isFinite(x) && Math.abs(x) <= 2);
  const port = (id: unknown): id is string => typeof id === 'string' && /^P[1-9]\d*$/.test(id);
  const unitId = pullCut ? /^PC[1-9]\d*$/ : /^M[1-9]\d*$/;
  const unit = (id: unknown): id is string => typeof id === 'string' && unitId.test(id);
  if (Array.isArray(data.connectionPorts)) {
    const ports: UnitModelPortDef[] = [];
    for (const item of data.connectionPorts) {
      const {id,kind,label,targetIndex,customPosition,customNormal,customTangent,sheetPoint} = record(item);
      if (!port(id) || ids.has(id) || (kind !== 'face' && kind !== 'point') ||
          typeof targetIndex !== 'number' || !Number.isInteger(targetIndex) || targetIndex < -1 ||
          targetIndex >= (pullCut ? 10 : kind === 'face' ? 32 : 28) ||
          (targetIndex === -1 && !xyz(pullCut ? sheetPoint : customPosition))) continue;
      ids.add(id);
      ports.push({id,kind,targetIndex,...(typeof label === 'string' && {label:label.slice(0,80)}),
        ...(pullCut && xyz(sheetPoint) && {sheetPoint}),
        ...(xyz(customPosition) && {customPosition}),...(xyz(customNormal) && {customNormal}),
        ...(xyz(customTangent) && {customTangent})});
      if (pullCut && ports.length >= 8) break;
    }
    result.connectionPorts = ports;
  }
  if (Array.isArray(data.snappedUnits)) {
    const units: UnitModelSnappedUnit[] = [];
    const angle = (v: unknown,limit: number) => typeof v === 'number' && Number.isFinite(v)
      ? Math.max(-limit,Math.min(limit,v)) : 0;
    const parents = new Set([pullCut ? 'PC1' : 'M1']), occupiedPorts = new Set<string>();
    const occupiedEdges = new Set<string>(), hingedPorts = new Set<string>();
    for (const item of data.snappedUnits) {
      const {id,parentId,parentPortId,childPortId,parentPortId2,childPortId2,rollDeg,tiltDeg,flip,colGroup} = record(item);
      if (!unit(id) || !unit(parentId) || !parents.has(parentId) || parents.has(id) ||
          !port(parentPortId) || !port(childPortId) || occupiedPorts.has(parentId+':'+parentPortId)) continue;
      const second: Partial<UnitModelSnappedUnit> = {};
      if (parentPortId2 !== undefined || childPortId2 !== undefined) {
        if (!port(parentPortId2) || !port(childPortId2) || parentPortId2 === parentPortId ||
            childPortId2 === childPortId || occupiedPorts.has(parentId+':'+parentPortId2) ||
            occupiedEdges.has(hingeEdgeKey(parentId,parentPortId,parentPortId2))) continue;
        second.parentPortId2 = parentPortId2;
        second.childPortId2 = childPortId2;
        occupiedEdges.add(hingeEdgeKey(parentId,parentPortId,parentPortId2));
        occupiedEdges.add(hingeEdgeKey(id,childPortId,childPortId2));
        hingedPorts.add(parentId+':'+parentPortId).add(parentId+':'+parentPortId2);
        hingedPorts.add(id+':'+childPortId).add(id+':'+childPortId2);
      } else {
        if (hingedPorts.has(parentId+':'+parentPortId)) continue;
        occupiedPorts.add(parentId+':'+parentPortId).add(id+':'+childPortId);
      }
      parents.add(id);
      units.push({id,parentId,parentPortId,childPortId,...second,rollDeg:angle(rollDeg,180),
        ...(typeof colGroup === 'string' && /^C[1-9]\d*$/.test(colGroup) && {colGroup}),
        ...(tiltDeg !== undefined && {tiltDeg:angle(tiltDeg,60)}),...(typeof flip === 'boolean' && {flip})});
      if (units.length === SNAP_UNIT_LIMIT-1) break;
    }
    result.snappedUnits = units;
  }
  return result;
}

function clean(input: unknown, shape: object, surfaceType: SurfaceType, section = ''): Record<string, unknown> {
  const data = record(input);
  const result: Record<string, unknown> = {};
  const mobius = surfaceType === 'mobius';
  const fields = section === 'origami' ? {...shape,assemblyMode:'single',connectorKind:'face',
    surfaceCols:6,surfaceRows:3,surfaceUnitScale:1} : section === 'kerfBend' ? {...shape,assemblyMode:'single',hingeLayout:'staggeredGrid',
      rivetHoleMm:3.2,gridRows:2,gridCols:3,chainCount:5,pivotMotionDeg:24} : shape;
  for (const [key, example] of Object.entries(fields)) {
    const value = data[key];
    if (value == null) continue;
    if (key === 'controlPoints' && section === 'surface') {
      const cleanedPts = cleanControlPoints(value, surfaceType);
      if (cleanedPts) result[key] = cleanedPts;
      continue;
    }
    if (key === 'zones' && section === 'kerfBend') {
      const cleanedZones = cleanKerfZones(value);
      if (cleanedZones) result[key] = cleanedZones;
      continue;
    }
    const scopedKey = section ? `${section}.${key}` : key;
    const rule = rules[scopedKey] ?? rules[key];
    if (typeof example === 'object' && !Array.isArray(example)) {
      const nested = clean(value, example, surfaceType, key);
      if (Object.keys(nested).length) result[key] = nested;
    } else if (typeof example === 'number' && typeof value === 'number' && Number.isFinite(value)) {
      const numRule = (key === 'twist' && mobius ? [1, 3, true] : rule) as
        readonly [number, number, boolean?] | undefined;
      if (numRule) {
        const [min, max, integer] = numRule;
        result[key] = Math.min(max, Math.max(min, integer ? Math.round(value) : value));
      }
    } else if (typeof example === 'boolean' && typeof value === 'boolean') {
      result[key] = value;
    } else if (typeof value === 'string' && typeof example === 'string') {
      if (key === 'title' && value.trim()) result[key] = value.trim().slice(0, 120);
      else if (scopedKey === 'pullCut.rimThreadColor' && /^#[0-9a-f]{6}$/i.test(value)) result[key] = value.toUpperCase();
      else if (Array.isArray(rule) && (rule as readonly string[]).includes(value)) result[key] = value;
    }
  }
  if (section === 'unitModel' || section === 'pullCut') {
    Object.assign(result,cleanUnitConnections(data,section === 'pullCut'));
    if (result.hingeColSide !== undefined) result.hingeColSide = result.hingeColSide === -1 ? -1 : 1;
  }
  if (section === 'origami') {
    const identifier = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim().slice(0,120) : undefined;
    if (Array.isArray(data.connectionPorts)) {
      const ids = new Set<string>(), targets = new Set<string>();
      result.connectionPorts = data.connectionPorts.flatMap(item => {
        const {kind,targetIndex,label} = record(item), id = identifier(record(item).id);
        if (!id || (kind !== 'face' && kind !== 'point') || typeof targetIndex !== 'number' ||
          !Number.isSafeInteger(targetIndex) || targetIndex < 0) return [];
        const target = kind+'-'+targetIndex;
        if (ids.has(id) || targets.has(target)) return [];
        ids.add(id); targets.add(target);
        return [{id,kind,targetIndex,...(identifier(label) && {label:identifier(label)})}];
      });
    }
    if (Array.isArray(data.snappedUnits)) {
      result.snappedUnits = data.snappedUnits.flatMap(item => {
        const raw = record(item), id = identifier(raw.id), parentId = identifier(raw.parentId);
        const parentPortId = identifier(raw.parentPortId), childPortId = identifier(raw.childPortId);
        if (!id || !parentId || !parentPortId || !childPortId) return [];
        const angle = (n: unknown) => typeof n === 'number' && Number.isFinite(n) ? n % 360 : undefined;
        return [{id,parentId,parentPortId,childPortId,...(angle(raw.rollDeg) !== undefined && {rollDeg:angle(raw.rollDeg)}),
          ...(angle(raw.tiltDeg) !== undefined && {tiltDeg:angle(raw.tiltDeg)})}];
      }).slice(0,23);
    }
    if (data.sourceMode === 'preset' || data.sourceMode === 'custom') result.sourceMode = data.sourceMode;
    if (typeof data.customFoldAngle === 'number' && Number.isFinite(data.customFoldAngle))
      result.customFoldAngle = Math.max(30,Math.min(165,data.customFoldAngle));
    if (Object.prototype.hasOwnProperty.call(data,'customPattern')) result.customPattern = cleanOrigamiPattern(data.customPattern);
  }
  if (section === 'pullCut') {
    if (Array.isArray(data.controlPoints)) result.controlPoints=cleanPullControls(data.controlPoints);
    if (typeof result.polygonSides==='number') result.polygonSides=2*Math.round(result.polygonSides/2);
    const pattern=cleanPullPattern(data.customPattern);
    if (pattern) result.customPattern=pattern;
  }
  if (section === 'kerfBend') {
    const ids = new Set<string>();
    const pinId = (v:unknown): v is string => typeof v === 'string' && /^J[1-8]$/.test(v);
    const unitId = (v:unknown): v is string => typeof v === 'string' && /^KB(?:[1-9]|1[0-6])$/.test(v);
    if (Array.isArray(data.connectionPoints)) result.connectionPoints = data.connectionPoints.flatMap(item=>{
      const {id,x,y,label} = record(item);
      if (!pinId(id) || ids.has(id) || typeof x !== 'number' || typeof y !== 'number' ||
          !Number.isFinite(x) || !Number.isFinite(y)) return [];
      ids.add(id);
      return [{id,x:Math.max(.04,Math.min(.96,x)),y:Math.max(.04,Math.min(.96,y)),
        ...(typeof label==='string' && {label:label.slice(0,32)})}];
    });
    if (Array.isArray(data.hingedUnits)) result.hingedUnits = data.hingedUnits.flatMap(item=>{
      const {id,parentId,parentPointId,childPointId,pivotAngleDeg,flip} = record(item);
      if (!unitId(id) || !unitId(parentId) || !pinId(parentPointId) || !pinId(childPointId)) return [];
      return [{id,parentId,parentPointId,childPointId,pivotAngleDeg:typeof pivotAngleDeg==='number' && Number.isFinite(pivotAngleDeg)
        ? Math.max(-180,Math.min(180,pivotAngleDeg)) : 0, ...(typeof flip==='boolean' && {flip})}];
    }).slice(0,15);
  }
  if (section === 'kerfBend' && data.customVector != null) {
    const vec = cleanImportedVector(data.customVector);
    if (vec) result.customVector = vec;
  }
  return result;
}

function safePatch(base: DesignState, input: unknown): Patch {
  const incomingType = record(record(input).surface).type;
  const resolvedType: SurfaceType = SURFACE_PRESETS.some(p => p.type === incomingType)
    ? (incomingType as SurfaceType)
    : base.surface.type;
  const patch: Patch = clean(input, DEFAULT_DESIGN_STATE, resolvedType);
  if (patch.ribbonArch) {
    const r = patch.ribbonArch;
    const mode = r.fastenerMode ?? base.ribbonArch?.fastenerMode ?? 'staple';
    if (r.fastenerMode && r.fastenerMode !== base.ribbonArch?.fastenerMode && r.fastenerSizeMm === undefined)
      r.fastenerSizeMm = RIBBON_ARCH_FASTENER_PRESETS.find(p => p.id === mode)!.size;
    if (r.fastenerSizeMm !== undefined) r.fastenerSizeMm = mode === 'staple'
      ? Math.max(6,r.fastenerSizeMm) : Math.min(4,r.fastenerSizeMm);
    if (r.pattern === 'concentricRosette' && r.pattern !== base.ribbonArch?.pattern && r.axialStep === undefined) r.axialStep = 0;
  }
  if (patch.selfLock?.pattern || patch.selfLock?.joinMode) {
    patch.selfLock.joinMode = resolveSelfLockJoinMode(
      patch.selfLock.pattern ?? base.selfLock.pattern, patch.selfLock.joinMode ?? base.selfLock.joinMode,
    );
  }
  // Older saved designs and patches only carry the boolean tab control.
  if (patch.kirigami?.joinMode) patch.kirigami.addTabs = patch.kirigami.joinMode !== 'cord';
  else if (patch.kirigami?.addTabs !== undefined) patch.kirigami.joinMode = patch.kirigami.addTabs ? 'glueTab' : 'cord';
  if (resolvedType === 'mobius' && patch.surface?.type && patch.surface.twist === undefined) {
    patch.surface.twist = Math.min(3, Math.max(1, Math.round(base.surface.twist)));
  }
  if (patch.surface?.type && patch.surface.type !== base.surface.type && !patch.surface.controlPoints) {
    patch.surface.controlPoints = createDefaultControlPoints(resolvedType);
  }
  return patch;
}

export function applyDesignPatch(base: DesignState, patch: Patch): DesignState {
  const merge = (a: DesignState, b: Patch): DesignState => ({
    ...a, ...b,
    surface: {
      ...a.surface,
      ...b.surface,
      controlPoints: (b.surface?.controlPoints as SurfaceControlPoint[] | undefined) ?? a.surface.controlPoints,
    },
    material: { ...a.material, ...b.material },
    kirigami: { ...a.kirigami, ...b.kirigami },
    interlocking: { ...a.interlocking, ...b.interlocking },
    ribbonArch: { ...a.ribbonArch, ...b.ribbonArch },
    weaving: { ...a.weaving, ...b.weaving },
    origami: { ...a.origami, ...b.origami },
    selfLock: { ...a.selfLock, ...b.selfLock },
    pullCut: {
      ...a.pullCut, ...b.pullCut,
      connectionPorts: (b.pullCut?.connectionPorts as UnitModelPortDef[] | undefined) ?? a.pullCut.connectionPorts,
      snappedUnits: (b.pullCut?.snappedUnits as UnitModelSnappedUnit[] | undefined) ?? a.pullCut.snappedUnits,
    },
    unitModel: {
      ...a.unitModel, ...b.unitModel,
      connectionPorts: (b.unitModel?.connectionPorts as UnitModelPortDef[] | undefined) ?? a.unitModel.connectionPorts,
      snappedUnits: (b.unitModel?.snappedUnits as UnitModelSnappedUnit[] | undefined) ?? a.unitModel.snappedUnits,
    },
    kerfBend: {
      ...a.kerfBend,
      ...b.kerfBend,
      zones: (b.kerfBend?.zones as KerfBendZone[] | undefined) ?? a.kerfBend.zones,
      customVector: (b.kerfBend?.customVector as ImportedVector2D | undefined) ?? a.kerfBend.customVector,
    },
  });
  const valid = merge(DEFAULT_DESIGN_STATE, safePatch(DEFAULT_DESIGN_STATE, base));
  const next = merge(valid, safePatch(valid, patch));
  // Only local imports and snapshots can supply geometry. Remote patches pass
  // through safePatch before reaching here and never carry raw mesh arrays.
  const mesh = patch.unitModel?.customMesh ?? base.unitModel?.customMesh;
  if (validUnitMesh(mesh)) next.unitModel.customMesh = mesh;
  if (patch.unitModel?.preset && !patch.unitModel.sourceMode) next.unitModel.sourceMode = 'preset';
  if (next.unitModel.connectLayout === 'ring') next.unitModel.chainCount = Math.max(3,next.unitModel.chainCount);
  if (valid.origami.sourceMode === 'custom' && patch.origami?.pattern && !patch.origami.sourceMode && !patch.origami.customPattern)
    next.origami.sourceMode = 'preset';
  if (patch.pullCut?.pattern && !patch.pullCut.sourceMode) next.pullCut.sourceMode='preset';
  const pc=next.pullCut;
  pc.rimInsetMm=Math.max(pc.rimInsetMm,Math.ceil(pc.rimHoleMm*5+5)/10);
  pc.rimPitchMm=Math.max(pc.rimPitchMm,pc.rimHoleMm+1);
  pc.rimThreadMm=Math.min(maxRimThreadMm(pc.rimHoleMm),Math.round(pc.rimThreadMm*10)/10);
  // Changing stock invalidates picked faces. Poses, layout changes and rescaling
  // preserve the material coordinates, including lower picks while editing PC1.
  if (!patch.pullCut?.controlPoints && (valid.pullCut.sourceMode!==pc.sourceMode ||
      (pc.sourceMode==='custom' ? valid.pullCut.customPattern!==pc.customPattern : valid.pullCut.pattern!==pc.pattern))) {
    pc.controlPoints=[];
  }
  if (patch.pullCut?.connectLayout && patch.pullCut.connectLayout !== valid.pullCut.connectLayout &&
      patch.pullCut.pivotMotionDeg === undefined) {
    const layout = next.pullCut.connectLayout;
    next.pullCut.pivotMotionDeg = layout === 'staggeredGrid' ? 45 : layout === 'hingeStrip' ? 20 : 0;
  }
  if (next.pullCut.connectLayout === 'ring') next.pullCut.chainCount = Math.max(3,next.pullCut.chainCount);
  if (next.pullCut.assemblyMode === 'connect' && next.pullCut.connectLayout === 'hingeStrip') {
    next.pullCut.connectorKind = 'point';
    next.pullCut.connectionPorts = next.pullCut.connectionPorts.map(p => ({...p,kind:'point'}));
  }
  const k = next.kerfBend;
  if (k.assemblyMode === 'hinge') {
    k.connectionPoints = effectiveKerfPoints(k,resolveKerfSheetOutline(k));
    if (k.hingeLayout === 'ring') k.chainCount = Math.max(3,k.chainCount ?? 5);
  }
  if (k.hingedUnits) k.hingedUnits = validKerfTree(k.hingedUnits,k.connectionPoints ?? []);
  next.origami.fingerTeeth |= 1;
  next.origami.laceInsetMm = Math.max(next.origami.laceInsetMm, Math.ceil(next.origami.laceHoleMm*5+5)/10);
  next.origami.lacePitchMm = Math.max(next.origami.lacePitchMm, Math.ceil(next.origami.laceHoleMm+1));
  next.selfLock.joinMode = resolveSelfLockJoinMode(next.selfLock.pattern, next.selfLock.joinMode);
  return next;
}

const surfaceWords: [RegExp, SurfaceType][] = [
  [/莫比乌斯|莫比斯|m[öo]bius/i, 'mobius'],
  [/圆环|环面|环拱|拱门|torus|toroidal|arch/i, 'torus'],
  [/马鞍|双曲|鞍面|saddle|hyperbolic/i, 'saddle'],
];
const materialWords: [RegExp, MaterialId][] = [
  [/黄铜|brass/i, 'brass'], [/不锈钢|stainless/i, 'stainless'], [/铝|金属|alumin[iu]*m|metal/i, 'aluminum'],
  [/胡桃|薄木|木皮|walnut|veneer/i, 'walnut'], [/桦木|birch|plywood/i, 'birch'],
  [/椴木|basswood/i, 'basswood'], [/聚丙烯|polypropylene/i, 'polypropylene'],
  [/卡纸|纸板|cardboard|cardstock/i, 'cardboard'], [/亚克力|acrylic|pmma/i, 'acrylic'],
];
const baffleWords = /错位|叠鳞|人字插接|鳞片|鱼鳞|瓦片|斜插|shingle|scale|staggered|baffle/i;
const waveTenonWords = /波浪穿插|波浪编织|编织穿榫|龙骨穿榫|wave[\s-]*weave|波浪|穿榫|榫卯|腰圆|wave[\s-]*tenon|mortise/i;
const kerfModuleWords = /四角连接点|铰接网|铰接链|铰接折扇链|辐射环|铰接方案|逐个点选铰接|切缝弯板|切缝弯木|弯板|弯木|晶格铰链|活页铰链|活页木|kerf[\s-]*bend|lattice[\s-]*hinge|living[\s-]*hinge/i;
const kerfExplicitPatternWords: [RegExp, KerfPattern][] = [
  [/直线切缝|直线晶格|straight[\s-]*lattice/i, 'straight'],
  [/波浪切缝|波浪晶格|wave[\s-]*lattice/i, 'wave'],
  [/十字切缝|十字晶格|cross[\s-]*lattice/i, 'cross'],
  [/圆角水滴|圆角晶格|圆角切缝|fillet[\s-]*lattice/i, 'fillet'],
  [/蜂巢切缝|蜂巢晶格|beehive[\s-]*lattice|beehive/i, 'beehive'],
  [/三角切缝|巴斯蒂安|bastian/i, 'bastian'],
];
const kerfContextualPatternWords: [RegExp, KerfPattern][] = [
  [/直线|straight/i, 'straight'],
  [/波浪|wave/i, 'wave'],
  [/十字|斜叉|cross/i, 'cross'],
  [/圆角|水滴|梭形|fillet/i, 'fillet'],
  [/蜂巢|六角|beehive|hex/i, 'beehive'],
  [/巴斯蒂安|三角|bastian|triangle/i, 'bastian'],
];
const foldWords: [RegExp, OrigamiPattern][] = [
  [/环形折筒|环形\s*V|灯筒|cylindrical\s*v/i, 'cylindricalV'],
  [/V\s*折|v[\s-]*fold/i, 'vFoldSpan'],
  [/X\s*折|Yoshimura|x[\s-]*form/i, 'xFormSpan'],
  [/折叠扇翼|刀折|knife/i, 'knifePleat'],
  [/风琴折囊|风琴荚|收束风琴|gathered\s*(accordion|pod)/i, 'gatheredAccordion'],
  [/螺旋折带|螺旋斜折|spiral/i, 'spiralPleat'],
  [/波纹折面|滑移波纹|glide/i, 'glideChevron'],
  [/水雷|waterbomb/i, 'waterbomb'],
];
const origamiWords: [RegExp, SelfLockPattern][] = [
  [/折角|星冠|origami[\s-]*crown|crown[\s-]*origami|corner[\s-]*folded star/i, 'origamiCrown'],
  [/星形折拱|星穹|折拱|星形折纸|origami[\s-]*star|star[\s-]*origami/i, 'origamiStar'],
];
const moduleWords: [RegExp, ModuleType][] = [
  [kerfModuleWords, 'kerfBend'],
  [waveTenonWords, 'interlocking'], [baffleWords, 'interlocking'],
  [/自锁拼片|自锁|三爪|十字星|self.?lock|tripod|modular/i, 'selfLock'],
  [/开槽插接|开槽互锁|互锁|插接|肋片|华夫|十字格栅|斜交|菱格|interlock|waffle|diagrid/i, 'interlocking'],
  [/编织|斜纹|平纹|weav|twill|bias/i, 'weaving'],
  [/折纸|origami|pleat/i, 'origami'],
  [/切割折叠|切折|折面|蜂巢|百叶|镂空|kirigami/i, 'kirigami'],
];
const moduleNames: Record<ModuleType, string> = {
  kirigami: '切割折叠',
  interlocking: '开槽插接',
  weaving: '条带编织',
  origami: '折纸成型',
  selfLock: '自锁拼片',
  kerfBend: '切缝弯板',
  pullCut: '拉花成型',
  ribbonArch: '弯带叠拱',
  unitModel: '单元构成',
};
const comparison = /对比|比较|方案|三个|三种|多种|灵感|compar|variant|inspir|alternatives/i;

function proposals(patch: Patch): DesignVariantProposal[] {
  return [
    {
      name: '十字切缝整板弯板',
      tagline: '一整块平板激光切出柔韧十字切缝，可手动设定切缝位置与方向并自动弯折。',
      patch: {
        ...patch,
        module: 'kerfBend',
        kerfBend: { pattern: 'cross', sheetShape: 'rect', sheetWidth: 300, sheetHeight: 160, kerfRows: 22, kerfCols: 5, ...patch.kerfBend },
      },
    },
    {
      name: '三爪自锁拼片',
      tagline: '三爪单片靠卡槽直接互锁，按 4 种标准尺寸拼成完整曲面。',
      patch: {
        ...patch,
        module: 'selfLock',
        selfLock: { pattern: 'tripodShell', viewMode: 'surface', uCount: 6, vCount: 4, sizeClasses: 4, archLift: 10, ...patch.selfLock },
      },
    },
    {
      name: '斜交菱格插接',
      tagline: '45° 斜交板条互相插接，侧光下有丰富的菱形镂空光影。',
      patch: {
        ...patch,
        module: 'interlocking',
        interlocking: { pattern: 'diagrid', xSlices: 11, zSlices: 9, ribDepth: 26, ...patch.interlocking },
      },
    },
  ];
}

const pullWords = /拉花|切花|pull[\s-]*cut/i;
function readRimLacing(prompt:string, current:PullCutConfig, change:Partial<PullCutConfig>) {
  const read=(label:string) => {
    const match=prompt.match(new RegExp('(?:'+label+')\\s*(?:调到|调成|改为|改成|设为|设置为|到|为|是|[：:=])?\\s*(\\d*\\.?\\d+)'));
    return match ? Number(match[1]) : undefined;
  };
  // Thread visibility and styling must not toggle the fabrication holes.
  const threadPrompt=prompt.replace(/穿线(?:固定)?孔/g,'孔').replace(/\s+/g,'');
  const visibility=threadPrompt.replace(/三维|3D|外圈|[红蓝绿黄黑白]色?/gi,'');
  if (/(?:隐藏|关闭|关掉|取消|去掉|不要|不再|不需要|不)(?:显示)?[穿缝绑]?线|线条?(?:隐藏|关闭|关掉)/.test(visibility))
    change.showRimThread=false;
  else if (/(?:显示|打开|开启|恢复)[穿缝绑]?线|线条?(?:显示|打开|开启)/.test(visibility)) change.showRimThread=true;
  const threadMm=read('线径|线粗');
  if (threadMm!==undefined) change.rimThreadMm=threadMm;
  else if (/线.{0,3}(?:加粗|粗一点)/.test(threadPrompt)) change.rimThreadMm=current.rimThreadMm+.1;
  else if (/线.{0,3}(?:变细|细一点)/.test(threadPrompt)) change.rimThreadMm=current.rimThreadMm-.1;
  if (threadPrompt.includes('线')) {
    const hex=threadPrompt.match(/#[0-9a-f]{6}(?![0-9a-z])/i)?.[0];
    const named=Object.entries(RIM_THREAD_COLORS).find(([name]) =>
      new RegExp(name+'色?的?[穿缝绑]?线|线[^，。,.]{0,8}'+name+'(?!铜)').test(threadPrompt));
    if (hex || named) change.rimThreadColor=hex ?? named?.[1];
  }
  const thread=change.showRimThread!==undefined || change.rimThreadMm!==undefined || change.rimThreadColor!==undefined;
  const off=/(?:关闭|关掉|取消|去掉|删除|不要|不需要|不再|不)\s*(?:外圈|外缘)?\s*(?:打孔|开孔|穿线孔|固定孔|绑扎孔)|(?:穿线孔|固定孔)\s*(?:关闭|关掉)/.test(prompt.replace(/不要?关闭/g,'保留'));
  const lace=/穿线孔|穿孔绑扎|绑扎孔|固定孔|(?:打孔|开孔)穿线|(?:外圈|外缘|双片).{0,6}(?:打孔|开孔)/.test(prompt)
    || (!thread && /穿线(?:固定|绑扎|[。！!]?$)/.test(prompt));
  const diameter=read('孔径|[ØøΦφ]');
  const pitch=read(lace?'孔距|孔心距|间距|每隔':'孔距|孔心距|孔间距');
  const inset=read('边距|孔心距边|距外缘|距边');
  if (diameter!==undefined) change.rimHoleMm=diameter;
  if (pitch!==undefined) change.rimPitchMm=pitch;
  if (inset!==undefined) change.rimInsetMm=inset;
  if (off) change.rimLacing=false;
  else if (lace || diameter!==undefined || pitch!==undefined || inset!==undefined) change.rimLacing=true;
  return thread;
}
function offlinePullCut(prompt:string,state:DesignState): AgentResult {
  const c=state.pullCut;
  // A hole diameter must not resize the sheet or select a circular preset.
  prompt=prompt.replace(/圆形孔/g,'圆孔').replace(/孔\s*(?:的|[，,])?\s*直径/g,'孔径').replace(/中心孔径/g,'中心开口');
  prompt=prompt.replace(/线\s*的?\s*(?:直径|厚度?|宽度|粗细)/g,'线径');
  const pattern = /螺旋|spiral/i.test(prompt) ? 'spiralCut' : /花瓣|petal/i.test(prompt) ? 'petalWave'
    : /多边|[四六八468]边|polygon/i.test(prompt) ? 'polygonRing' : /菱格|linear/i.test(prompt) ? 'linearGrid'
    : /同心|圆形|concentric/i.test(prompt) ? 'concentricCircle' : undefined;
  const preset=PULLCUT_PATTERN_PRESETS.find(p => p.id===pattern);
  const change:Partial<PullCutConfig> = preset ? {sourceMode:'preset',pattern,...preset.defaults} : {};
  const thread=readRimLacing(prompt,c,change);
  const layout = change.rimLacing || /(?:双片|两片|上下|外圈|外缘|开口|大口).{0,6}(?:对接|相对|贴合|合拢)|[拉切]花(?:结构)?对接|rimPair/i.test(prompt)
    ? 'rimPair' : connectionLayout(prompt);
  if (layout || /自由连接|自由组合/.test(prompt)) {
    change.assemblyMode='connect';
    if (layout) change.connectLayout=layout;
  } else if (/单片|单件|取消组合/.test(prompt)) change.assemblyMode='single';
  const activeLayout = (change.assemblyMode ?? c.assemblyMode)==='connect' ? layout ?? c.connectLayout : undefined;
  readConnectionOptions(prompt,c,change,activeLayout);
  if (pattern==='polygonRing') change.polygonSides=/[四4]边/.test(prompt) ? 4 : /[八8]边/.test(prompt) ? 8 : 6;
  const height=prompt.match(/(?:拉伸高度|高度|拉高到?|提拉到?)\s*(\d+)/);
  const size=prompt.match(/(?:直径|宽度|尺寸)\s*(\d+(?:\.\d+)?)/);
  const count=prompt.match(activeLayout==='staggeredGrid' ? /(\d+)\s*圈/ : /(\d+)\s*(?:圈|排)/);
  const progress=prompt.match(/(\d+)\s*[%％]/);
  const angle=prompt.match(/扭转(?:角度|到)?\s*([+-]?\d+)/);
  const shape=PULLCUT_PROFILE_PRESETS.find(p => prompt.replace('花瓣波浪','花瓣').includes(p.nameZh));
  if (height) change.pullHeight=+height[1];
  else if (/拉高|增高|高一点|raise/i.test(prompt)) change.pullHeight=c.pullHeight+20;
  else if (/压低|降低|矮一点/.test(prompt)) change.pullHeight=c.pullHeight-20;
  if (size) change.sheetDiameter=+size[1];
  if (count) change.ringCount=+count[1];
  if (shape) change.profileShape=shape.id;
  if (angle) change.twistDeg=+angle[1];
  else if (/取消扭转|不扭转/.test(prompt)) change.twistDeg=0;
  else if (/扭转|twist/i.test(prompt)) change.twistDeg=c.twistDeg+30;
  if (progress) change.pullProgress=+progress[1]/100;
  if (/展平|平铺|放平/.test(prompt)) change.pullProgress=0;
  if (/双向|对拉/.test(prompt)) change.pullMode='doublePull';
  if (/单向/.test(prompt)) change.pullMode='liftCenter';
  if (/回中/.test(prompt)) change.pullOffsetX=change.pullOffsetY=0;
  if (/加宽桥|加固|稳固/.test(prompt)) change.bridgeRatio=c.bridgeRatio+.03;
  const id=materialWords.find(([re]) => re.test(prompt))?.[1];
  const gauge=prompt.replace(/线(?:径|粗)[^，。,.\d]{0,5}\d*\.?\d+\s*(?:mm|毫米)\s*厚?/ig,'')
    .match(/(?:板厚|厚度|厚)\s*(\d*\.?\d+)|(\d*\.?\d+)\s*(?:mm|毫米)\s*(?:厚|卡纸|纸板|聚丙烯|木皮)/i);
  const patch:Patch={module:'pullCut',pullCut:change};
  if (id || gauge) patch.material={id:id ?? state.material.id,thickness:gauge ? Number(gauge[1] ?? gauge[2]) : MATERIAL_PRESETS[id!].defaultThickness};
  const safe=safePatch(state,patch), next=applyDesignPatch(state,safe).pullCut;
  const craftAdvice=['用薄卡纸试切，保留交错的连接桥。提拉时观察切缝端部，发现撕裂就降低高度或加宽桥。'];
  if (comparison.test(prompt)) return {
    reply:'可以比较同心环带、连续螺旋和菱格的透光效果。',craftAdvice,engineSource:'local',
    variants:PULLCUT_PATTERN_PRESETS.filter(p => ['concentricCircle','spiralCut','linearGrid'].includes(p.id))
      .map(p => ({name:p.nameZh,tagline:p.noteZh,patch:{...safe,pullCut:{...safe.pullCut,...p.defaults,sourceMode:'preset',pattern:p.id}}})),
  };
  const layoutName = next.assemblyMode==='connect' && PULLCUT_CONNECT_LAYOUTS.find(p => p.id===next.connectLayout)?.nameZh;
  const paired=next.assemblyMode==='connect' && next.connectLayout==='rimPair';
  const lacing=paired && next.rimLacing;
  const rimSummary=lacing ? ' · 穿线孔径 '+next.rimHoleMm+' mm · 目标孔距 '+next.rimPitchMm+' mm · 孔心边距 '+next.rimInsetMm+' mm'
    : paired || change.rimLacing===false ? ' · 外圈穿线孔已关闭' : '';
  const threadSummary=thread ? (next.showRimThread ? ' · 穿线显示已开启' : ' · 穿线已隐藏')+' · 线径 '+next.rimThreadMm+' mm · '+next.rimThreadColor : '';
  const summary=pullCutName(next)+(layoutName ? ' · '+layoutName : '')+(paired?' · 单片高度 ':' · 高度 ')+next.pullHeight+' mm · 扭转 '+next.twistDeg+'°'+rimSummary+threadSummary;
  const sculpt=/控制点|单条|纸带|纸条/.test(prompt);
  const hint = sculpt ? (layoutName && !paired ? '先点「修改单片」。' : '')+'在左侧「局部塑形」中点「添加控制点」或「编辑控制点」，点选一条纸带，再拖动小球或坐标轴。缩小「影响半径」可以单独提拉一条纸带。'
    : thread ? '穿线仅在双片外圈对接有成对孔位时显示。线径至少比孔径小 0.2 mm。隐藏或调整线材只影响三维预览和 GLB，激光图孔位保持不变。'
    : lacing ? '沿外圈均分孔位，避开切缝和已有孔。左侧可核对每片孔数和均分孔距。试切前请检查两张激光图的红色圆孔，切好后同向叠齐、逐孔穿线。'
    : paired ? '上下两片分别拉展，外圈贴合。可在任一片上添加控制点，切割图保留两片原始切缝。'
    : !layoutName ? '拖动「拉展进度」可查看切缝从平面逐步张开的过程。'
    : next.connectLayout==='snap' ? '点击橙色端口挂接新片，或选「双点铰接」后依次点同一片上的两个端口。'
    : '可分别调整拉展进度和自由转动角，检查相邻片材是否干涉。';
  if (sculpt && state.module==='pullCut' && !safe.pullCut && !safe.material)
    return {reply:hint,craftAdvice,engineSource:'local'};
  return {reply:'当前为'+summary+'。'+hint,
    craftAdvice,engineSource:'local',patch:safe,appliedSummary:summary};
}

const hingeWords = /双点|两点|铰接延伸|同向弯卷|交替折扇|整列复制|复制\s*(?:\d+|[一二两三四五六])\s*列|列间(?:侧向)?转角/;
const unitWords = /单元构成|导入单元|单元(?:铺|\s*旋转|交错动网|连动折?链|星形辐射环|辐射环|逐个)|拱形瓦片|切角八面体|四面折壳|星形联块|STL|STEP|\bSTP\b|unitModel/i;

function connectionLayout(prompt: string) {
  const layouts: [RegExp,UnitModelConnectLayout][] = [
    [hingeWords,'hingeStrip'],
    [/交错动网|四角联动/,'staggeredGrid'], [/连动折?链|折链/,'chain'],
    [/辐射环|可动星环/,'ring'], [/逐个|搭接/,'snap'],
  ];
  return layouts.find(([re]) => re.test(prompt))?.[1];
}

function readConnectionOptions(prompt: string, cfg: UnitConnectionConfig, edit: Partial<UnitConnectionConfig>,
  layout?: UnitModelConnectLayout) {
  if (/连接面|面连接/.test(prompt)) edit.connectorKind = 'face';
  if (/连接点|点连接/.test(prompt)) edit.connectorKind = 'point';
  const columnAngle = prompt.match(/列间(?:侧向)?转角\s*(?:到|为)?\s*([+-]?\d+(?:\.\d+)?)/);
  if (layout === 'hingeStrip') {
    edit.connectorKind = 'point';
    if (/折扇|交替|波浪/.test(prompt)) edit.hingeMode = 'zigzag';
    else if (/弯卷|同向|拱/.test(prompt)) edit.hingeMode = 'curve';
    const cols = prompt.match(/(\d+|[一二两三四五六])\s*列/);
    if (cols && cols[1] !== '一') {
      edit.hingeCols = cols[1] === '两' ? 2 : '一二三四五六'.indexOf(cols[1])+1 || Number(cols[1]);
    } else if (/整列复制|复制\s*一\s*列/.test(prompt)) edit.hingeCols = (cfg.hingeCols ?? 1)+1;
    if (columnAngle) edit.hingeColAngleDeg = Number(columnAngle[1]);
    if (/另一侧|反侧|[Bb]\s*侧/.test(prompt)) edit.hingeColSide = -1;
    else if (/同侧|[Aa]\s*侧/.test(prompt)) edit.hingeColSide = 1;
  }
  const angle = (columnAngle ? prompt.replace(columnAngle[0],'') : prompt)
    .match(/(?:联动|转角|转动|旋转|折角|铰角)\s*(?:角度|到|为)?\s*([+-]?\d+(?:\.\d+)?)/);
  if (angle) edit.pivotMotionDeg = Number(angle[1]);
  const count = prompt.match(/(\d+)\s*(?:件|片|个单元)/);
  if (count) edit.chainCount = Number(count[1]);
  if (layout === 'staggeredGrid') {
    const rows = prompt.match(/(\d+)\s*(?:排|行)/), cols = prompt.match(/(\d+)\s*列/);
    if (rows) edit.gridRows = Number(rows[1]);
    if (cols) edit.gridCols = Number(cols[1]);
  }
}

function offlineUnit(prompt: string, state: DesignState): AgentResult {
  const cfg = state.unitModel ?? DEFAULT_DESIGN_STATE.unitModel;
  const edit: Partial<UnitModelConfig> = {};
  const patch: Patch = {module:'unitModel',unitModel:edit};
  const preset = UNIT_MODEL_PRESETS.find(p => prompt.includes(p.nameZh) || prompt.includes(p.id));
  const importing = /导入|STL|STEP|\bSTP\b/i.test(prompt);
  if (importing) Object.assign(edit,{sourceMode:'custom',assemblyMode:'single'});
  if (preset) Object.assign(edit,{sourceMode:'preset',preset:preset.id});
  // Consume unit rotations before reading hinge motion, which also accepts “旋转”.
  const remaining = prompt.replace(/重置\s*(?:单元|单件)?\s*旋转|(?:单元|单件)?\s*旋转(?:角度)?\s*重置/g,() => {
    Object.assign(edit,{unitRotateX:0,unitRotateY:0,unitRotateZ:0});
    return '';
  }).replace(/(?:(?:单元|单件)?\s*(?:绕\s*)?([xyz])\s*轴?|单元|单件)\s*旋转\s*(?:角度)?\s*(?:到|为)?\s*([+-]?\d+(?:\.\d+)?)\s*[°度]?/gi,
    (_,axis,angle) => {
      const key = axis?.toUpperCase();
      edit[key === 'X' ? 'unitRotateX' : key === 'Z' ? 'unitRotateZ' : 'unitRotateY'] = Number(angle);
      return '';
    });
  const layout = connectionLayout(prompt);
  const type = /环形/.test(prompt) ? 'torus' : surfaceWords.find(([re]) => re.test(prompt))?.[1];
  if (layout) {
    edit.assemblyMode = 'connect';
    edit.connectLayout = layout;
    if (layout === 'staggeredGrid') edit.connectorKind = 'point';
  } else if (type) {
    edit.assemblyMode = 'surface';
    patch.surface = type === state.surface.type ? {type} : {...SURFACE_PRESETS.find(p => p.type === type)!.config};
  } else if (/单件|单元与连接/.test(remaining) || state.module !== 'unitModel') edit.assemblyMode = 'single';
  readConnectionOptions(remaining,cfg,edit,layout);
  const size = prompt.match(/(\d+(?:\.\d+)?)\s*(?:mm|毫米)/i);
  if (size) edit.targetSizeMm = Number(size[1]);
  const id = materialWords.find(([re]) => re.test(prompt))?.[1];
  if (id) patch.material = {id,thickness:MATERIAL_PRESETS[id].defaultThickness};
  const safe = safePatch(state,patch);
  const craftAdvice = ['先制作一对样件，核对连接面贴合范围或销轴间隙，再检查整组运动时的干涉。'];
  if (comparison.test(prompt)) return {
    engineSource:'local',craftAdvice,reply:'可以对比曲面铺排、四角联动和闭合辐射环。',variants:[
      {name:'莫比乌斯拱壳',tagline:'沿半扭曲带排列拱形瓦片。',patch:{...safe,surface:{type:'mobius',twist:1},
        unitModel:{...safe.unitModel,sourceMode:'preset',preset:'archedShell',assemblyMode:'surface',connectorKind:'face'}}},
      {name:'切角动网',tagline:'四角联动改变网格疏密。',patch:{...safe,unitModel:{...safe.unitModel,sourceMode:'preset',
        preset:'octaPod',assemblyMode:'connect',connectLayout:'staggeredGrid',connectorKind:'point'}}},
      {name:'星形辐射环',tagline:'六件星形联块首尾闭合。',patch:{...safe,unitModel:{...safe.unitModel,sourceMode:'preset',
        preset:'starBlock',assemblyMode:'connect',connectLayout:'ring',chainCount:6,connectorKind:'point'}}},
    ],
  };
  const next = {...cfg,...safe.unitModel};
  const summary = '单元构成 · '+(next.assemblyMode === 'surface'
    ? SURFACE_PRESETS.find(p => p.type === (type ?? state.surface.type))?.nameZh
    : next.assemblyMode === 'connect' ? UNIT_MODEL_CONNECT_LAYOUTS.find(p => p.id === next.connectLayout)?.nameZh : '单元与连接')
    + (edit.hingeCols !== undefined ? ' · '+next.hingeCols+' 列' : '')
    + (remaining !== prompt ? ' · 旋转 X '+(next.unitRotateX ?? 0)+'° / Y '+(next.unitRotateY ?? 0)+'° / Z '+(next.unitRotateZ ?? 0)+'°' : '');
  return {engineSource:'local',craftAdvice,patch:safe,appliedSummary:summary,
    reply:summary+'。'+(importing && !cfg.customMesh ? '请提供 STL、STEP 或 STP 文件，载入前暂用预设预览。' : '')};
}

const ribbonWords = /弯带叠拱|波浪花环|螺旋拱筒|波浪拱壳|层叠拱壳|螺旋波带|订书钉条带|ribbon\s*arch|helical\s*tunnel|concentric\s*rosette|arched\s*canopy|spiral\s*ribbon/i;

function offlineRibbon(prompt: string, state: DesignState): AgentResult {
  const c = state.ribbonArch;
  const pattern = [/螺旋拱筒|helical\s*tunnel/i,/花环|rosette/i,/拱壳|canopy/i,/螺旋波带|spiral\s*ribbon/i]
    .findIndex(re => re.test(prompt));
  const chosen = RIBBON_ARCH_PATTERN_PRESETS[pattern];
  const edit: Partial<RibbonArchConfig> = chosen && chosen.id !== c.pattern ? { pattern:chosen.id, ...chosen.defaults } : {};
  const mode = RIBBON_ARCH_FASTENER_PRESETS.find(p => prompt.includes(p.nameZh) || prompt.toLowerCase().includes(p.nameEn.toLowerCase()));
  if (mode) edit.fastenerMode = mode.id;
  const tint = RIBBON_ARCH_TINT_PRESETS.find(p => prompt.includes(p.nameZh) || prompt.includes(p.id));
  if (tint) edit.tint = tint.id;
  if (/隐藏|关闭|去掉/.test(prompt)) edit.showFasteners = false;
  if (/显示|打开/.test(prompt)) edit.showFasteners = true;
  const preset = { ...c, ...edit };
  if (/加多层数|加层|多[一两]?层|增加层数|层数.*(?:加|多)/.test(prompt)) edit.layerCount = preset.layerCount+1;
  if (/减少层数|减层|少一层/.test(prompt)) edit.layerCount = preset.layerCount-1;
  if (/加大波幅|增大波幅|波幅.*(?:加|大)/.test(prompt)) edit.waveAmp = preset.waveAmp+3;
  if (/减小波幅|波幅.*小/.test(prompt)) edit.waveAmp = preset.waveAmp-3;
  if (/加长错位|增大错位|错位.*(?:加|长)/.test(prompt)) edit.axialStep = preset.axialStep+2;
  if (/平放|平卧/.test(prompt)) edit.axialStep = 0;
  if (/鼓腹/.test(prompt)) edit.profileSwell = preset.profileSwell+.15;
  if (/收口/.test(prompt)) edit.profileSwell = preset.profileSwell-.15;
  const numbers: [Exclude<keyof RibbonArchConfig,'pattern'|'tint'|'showFasteners'|'fastenerMode'>, RegExp][] = [
    ['layerCount',/(\d+)\s*层|层数\s*(?:改为|为|到)?\s*(\d+)/], ['waveCount',/波数\s*(\d+)|(\d+)\s*个?波/],
    ['stripWidth',/(?:条带宽|带宽|条宽)\s*(\d+\.?\d*)/], ['maxStripLength',/(?:单条限长|限长|条长)\s*(\d+)/],
    ['waveAmp',/(?:波幅|波拱幅度)\s*(\d+\.?\d*)/], ['layerSpacing',/层间(?:距|距离)\s*(\d+\.?\d*)/],
    ['innerRadius',/(?:内圈半径|半径)\s*(\d+\.?\d*)/], ['axialStep',/(?:错位|步距)\s*(\d+\.?\d*)/],
    ['layerShiftY',/(?:偏心|平移)\s*(-?\d+\.?\d*)/], ['layerTwistDeg',/(?:旋转角?|扭转角?)\s*(-?\d+\.?\d*)/],
    ['archSpanDeg',/跨角\s*(\d+)/], ['profileSwell',/(?:鼓腹|收口)\s*(-?\d*\.\d+)/],
    ['spliceOverlapMm',/搭接\s*(\d+\.?\d*)/], ['fastenerSizeMm',/(?:冠长|孔径|钉长)\s*(\d+\.?\d*)/],
  ];
  for (const [key,re] of numbers) {
    const match = prompt.match(re);
    if (match) edit[key] = Number(match[1] ?? match[2]);
  }
  const diameter = prompt.match(/内径\s*(\d+\.?\d*)/);
  if (diameter) edit.innerRadius = Number(diameter[1])/2;
  const id = materialWords.find(([re]) => re.test(prompt))?.[1];
  const thickness = prompt.match(/(?:板厚|厚度|厚)\s*(\d*\.?\d+)/);
  const change: Patch = { module:'ribbonArch', ribbonArch:edit };
  if (id || thickness) change.material = { id:id ?? state.material.id, thickness:thickness ? Number(thickness[1]) : .5 };
  const patch = safePatch(state,change);
  const r = applyDesignPatch(state,patch).ribbonArch;
  const joint = RIBBON_ARCH_FASTENER_PRESETS.find(p => p.id === r.fastenerMode)!;
  const summary = ribbonArchName(r)+' · '+r.layerCount+' 层 · '+r.waveCount+' 波 · 波幅 '+r.waveAmp+' mm · 目标错位 '+r.axialStep+' mm · '+joint.nameZh;
  const craftAdvice = ['先沿端部通宽线搭接，再将相邻层的蓝色短线对齐。实际步距受条宽与孔径限制，请核对重叠宽度。'];
  if (comparison.test(prompt)) return { engineSource:'local', craftAdvice, reply:'可比较拱筒、平面花环和开放拱壳。居中对齐标记后逐层固定。',
    variants:RIBBON_ARCH_PATTERN_PRESETS.slice(0,3).map(p => ({name:p.nameZh,tagline:p.nameEn,
      patch:{ ...patch, ribbonArch:{...patch.ribbonArch, ...p.defaults, pattern:p.id} }})) };
  return { engineSource:'local', craftAdvice, patch, appliedSummary:summary, reply:'弯带叠拱 · '+summary+'。' };
}

function offline(prompt: string, state: DesignState, stability: StabilityMetrics): AgentResult {
  const latest = getLatestImportReport();
  if (latest && /检查.{0,6}(文件|图纸|模型)|图层.*(?:问题|不对|怎么改)|导入.*(?:失败|问题|怎么修|怎么改|检查)|(?:文件|图纸|模型).*(?:问题|检查|怎么改)|修改意见/i.test(prompt)) {
    const status = { pass: '检查通过', warn: '发现可优化项', error: '未通过检查' }[latest.status];
    const issues = latest.checks.filter(c => c.status !== 'pass').map(c => c.label + ' · ' + c.detail);
    const advice = latest.suggestions.map((tip, i) => (i + 1) + '. ' + tip);
    return { engineSource: 'local', craftAdvice: [],
      reply: [latest.fileName + ' · ' + status, latest.summary, ...issues, ...advice].join('\n') };
  }
  if (ribbonWords.test(prompt) || (state.module === 'ribbonArch' && !pullWords.test(prompt) && !unitWords.test(prompt) &&
    !/开槽|插接|拉花|折纸|编织|自锁|折叠|切缝|铰接/.test(prompt))) return offlineRibbon(prompt,state);
  if (pullWords.test(prompt) || (state.module==='pullCut' && !unitWords.test(prompt) &&
      !/折纸|弯板|切缝板|铰接网|铰接折扇链/.test(prompt) && connectionLayout(prompt))) return offlinePullCut(prompt,state);
  if (hingeWords.test(prompt) || unitWords.test(prompt) || (state.module === 'unitModel' &&
      /交错动网|连动折?链|辐射环|逐个搭接|连接点|连接面|联动|转角|旋转|单件|单元与连接|铺.*面/.test(prompt) &&
      !/折纸|切缝|铰接|弯板|拉花/.test(prompt))) return offlineUnit(prompt,state);
  if (state.module==='pullCut' &&
      (/菱格|花瓣|波浪轮廓|轮廓.*波浪/.test(prompt) || !moduleWords.some(([re]) => re.test(prompt)))) {
    return offlinePullCut(prompt,state);
  }
  const patch: Patch = {};
  const edits: string[] = [];
  const type = surfaceWords.find(([re]) => re.test(prompt))?.[1];
  const preset = SURFACE_PRESETS.find(p => p.type === type);
  if (preset) {
    if (type !== state.surface.type) {
      patch.surface = { ...preset.config, scale: state.surface.scale, controlPoints: createDefaultControlPoints(preset.type) };
    }
    edits.push(preset.nameZh);
  }
  const s = { ...state.surface, ...patch.surface };
  const surface = { ...patch.surface };
  if (/拉高|增高|taller|raise/i.test(prompt)) { surface.heightScale = s.heightScale + 0.16; edits.push('拉高曲面'); }
  if (/压低|降低|lower|flatten/i.test(prompt)) { surface.heightScale = s.heightScale - 0.16; edits.push('压低曲面'); }
  if (/加宽|拓宽|widen/i.test(prompt.replace(/加宽底座|widen (the )?base/gi, ''))) { surface.widthRatio = s.widthRatio + 0.12; edits.push('加宽曲面'); }
  if (/收窄|变窄|narrow/i.test(prompt)) { surface.widthRatio = s.widthRatio - 0.12; edits.push('收窄曲面'); }
  if (/扭转|twist/i.test(prompt)) { surface.twist = s.twist + (s.type === 'mobius' ? 1 : 0.25); edits.push('增加扭转'); }
  if (/加大波浪|增加起伏|increase wave/i.test(prompt)) { surface.waveAmp = s.waveAmp + 0.2; edits.push('加大起伏'); }
  const reinforce = /稳固|加固|更稳|加宽底座|稳定些|reinforce|sturdier|more stable|widen (the )?base/i.test(prompt);
  if (reinforce) {
    surface.baseFlare = s.baseFlare + 0.18;
    if (surface.heightScale === undefined) surface.heightScale = s.heightScale * 0.9;
    edits.push('放宽支脚');
  }
  if (Object.keys(surface).length) patch.surface = surface;

  const structurePrompt = prompt.replace(/加大波浪|卡槽自锁/g, '');
  const origami = origamiWords.find(([re]) => re.test(structurePrompt))?.[1];
  const fold = foldWords.find(([re]) => re.test(structurePrompt))?.[1];
  const explicitKerfPattern = kerfExplicitPatternWords.find(([re]) => re.test(structurePrompt))?.[1];
  const explicitKerfModule = kerfModuleWords.test(structurePrompt) || Boolean(explicitKerfPattern);
  const hingeMode = /齿形拼插|齿状榫卯|齿榫|finger[\s-]*joint/i.test(prompt) ? 'fingerJoint'
    : /打孔穿线|边缘打孔|孔边穿线|穿线固定|穿孔绑扎|edge[\s-]*lac(?:e|ing)/i.test(prompt) ? 'edgeLace'
    : /金属折叠|折叠金属|点划(?:线|折痕|折叠)|一点一横|dot[\s-]*dash/i.test(prompt) ? 'metalFold'
    : /激光折痕|压痕/i.test(prompt) ? 'scoreCrease' : undefined;
  const snap = /吸附|拼接模块|多拼几个|再接几个|拼\s*(?:\d+|[一二两三四五六七八九十]+)\s*个模块/.test(prompt);
  const single = /单个折纸|回到单元|编辑连接/.test(prompt);
  const kind = /连接面|面连接/.test(prompt) ? 'face' : /连接点|点连接/.test(prompt) ? 'point' : undefined;
  const wantsSurface = Boolean(type || /曲面|自动生成形态/.test(prompt));
  const modular = snap || single || Boolean(kind) || wantsSurface && /折纸/.test(prompt) && !origami;
  const module = explicitKerfModule || (state.module==='kerfBend' && kind && !/折纸/.test(prompt)) ? 'kerfBend'
    : modular || fold ? 'origami'
    : origami ? 'selfLock'
      : hingeMode ? 'origami'
        : moduleWords.find(([re]) => re.test(structurePrompt))?.[1];
  if (module) { patch.module = module; edits.push(moduleNames[module]); }
  if (module === 'origami') {
    const preset = ORIGAMI_PATTERN_PRESETS.find(p => p.id === fold);
    if (preset) {
      patch.origami = { pattern: preset.id, ...preset.defaults };
      edits.push(preset.nameZh);
    }
    if (hingeMode) {
      patch.origami = { ...patch.origami, hingeMode };
      edits.push(ORIGAMI_HINGE_PRESETS.find(p => p.id === hingeMode)!.nameZh);
    }
  }
  const active = module ?? state.module;

  let stockPrompt = prompt;
  if (active === 'origami') {
    const mode = hingeMode ?? state.origami.hingeMode;
    if (mode === 'edgeLace' || mode === 'metalFold') {
      // Do not interpret a hole diameter or bridge length as stock thickness.
      stockPrompt = prompt.replace(/(圆点孔径|孔径|孔距|孔心边距|孔边距|短缝长度|缝长|留桥长度|留桥|桥宽)\s*(?:调成|改成|设为|为|=)?\s*(\d+(?:\.\d+)?|\.\d+)\s*(?:mm|毫米)?/gi,
        (_,label:string,value:string) => {
          const field = mode === 'edgeLace'
            ? /孔径/.test(label) ? 'laceHoleMm' : label === '孔距' ? 'lacePitchMm' : /边距/.test(label) ? 'laceInsetMm' : undefined
            : /孔径/.test(label) ? 'foldDotMm' : /缝/.test(label) ? 'foldDashMm' : /桥/.test(label) ? 'foldBridgeMm' : undefined;
          if (field) {
            patch.origami = {...patch.origami,[field]:Number(value)};
            edits.push(label+' '+value+' mm');
          }
          return '';
        });
    }
    const grid = prompt.match(/(\d+)\s*[x×*]\s*(\d+)/i);
    const density = /密一点|加密/.test(prompt) ? 1 : /疏一点|稀疏/.test(prompt) ? -1 : 0;
    if (kind) {
      patch.origami = {...patch.origami,connectorKind:kind};
      edits.push(kind === 'face' ? '面连接' : '点连接');
    }
    if (single) {
      patch.origami = {...patch.origami,assemblyMode:'single'};
      edits.push('编辑单元连接');
    } else if (snap) {
      const next = applyDesignPatch(state,patch);
      const unit = buildOrigamiAssembly({...next,origami:{...next.origami,assemblyMode:'snap',snappedUnits:[]}});
      const anchors = unit.origamiAssembly.ports;
      unit.parts3D.forEach(p => p.geometry.dispose());
      const ports = anchors.map(({portId:id,kind,targetIndex}) => ({id,kind,targetIndex}));
      const units = [...(next.origami.snappedUnits ?? [])];
      const match = prompt.match(/(?:吸附|拼接?|再接)\s*(\d+|[一二两三四五六七八九十])\s*个?/);
      const digits = '零一二三四五六七八九十';
      const count = match ? (/\d/.test(match[1]) ? Number(match[1]) : digits.indexOf(match[1].replace('两','二'))) : /几个/.test(prompt) ? 3 : 1;
      for (let i=0;i<Math.min(count,23) && units.length<23;i++) {
        const attachment = findNextSnapAttachment(anchors,ports,units);
        if (!attachment) break;
        units.push(attachment);
      }
      patch.origami = {...patch.origami,assemblyMode:'snap',snappedUnits:units};
      edits.push('新增 '+(units.length-(next.origami.snappedUnits?.length ?? 0))+' 个吸附模块');
    } else if (wantsSurface || state.origami.assemblyMode === 'surface' && (grid || density)) {
      patch.module = 'origami';
      patch.origami = {...patch.origami,assemblyMode:'surface'};
      if (type) patch.surface = {...patch.surface,type};
      if (grid || density) {
        patch.origami.surfaceCols = grid ? Number(grid[1]) : (state.origami.surfaceCols ?? 6)+density;
        patch.origami.surfaceRows = grid ? Number(grid[2]) : (state.origami.surfaceRows ?? 3)+density;
      }
      edits.push('沿曲面布置折纸单元');
    }
  }

  if (active === 'kerfBend') {
    const kerfPat = explicitKerfPattern
      ?? kerfContextualPatternWords.find(([re]) => re.test(structurePrompt))?.[1];
    if (kerfPat) {
      const kPreset = KERF_PATTERN_PRESETS.find(p => p.id === kerfPat);
      patch.kerfBend = { ...patch.kerfBend, pattern: kerfPat, ...(kPreset?.defaults ?? {}) };
      if (kPreset) edits.push(kPreset.nameZh);
    }
    if (/拱形板|拱形轮廓/i.test(prompt)) {
      patch.kerfBend = { ...patch.kerfBend, sheetShape: 'arch' };
      edits.push('拱形板');
    } else if (/圆角板|圆角矩形/i.test(prompt)) {
      patch.kerfBend = { ...patch.kerfBend, sheetShape: 'rounded' };
      edits.push('圆角板');
    } else if (/矩形板|方板/i.test(prompt)) {
      patch.kerfBend = { ...patch.kerfBend, sheetShape: 'rect' };
      edits.push('矩形板');
    }

    const k = {...state.kerfBend,...patch.kerfBend,zones:state.kerfBend.zones};
    if (/四角连接点|加连接点/.test(prompt)) {
      patch.kerfBend = {...patch.kerfBend,assemblyMode:'single',
        connectionPoints:defaultKerfConnectionPoints('corners4',resolveKerfSheetOutline(k),k.edgeMarginMm,k.rivetHoleMm)};
      edits.push('四角连接点');
    }
    const layout = /辐射环/.test(prompt) ? 'ring' : /铰接(折扇)?链/.test(prompt) ? 'chain'
      : /逐个点选铰接/.test(prompt) ? 'customSnap' : /铰接网|铰接弯板/.test(prompt) ? 'staggeredGrid' : undefined;
    if (layout) {
      patch.kerfBend = {...patch.kerfBend,assemblyMode:'hinge',hingeLayout:layout};
      edits.push(KERF_HINGE_LAYOUT_PRESETS.find(p=>p.id===layout)!.nameZh);
    }
    if (/转大一点|反向转动/.test(prompt)) {
      const current = k.pivotMotionDeg ?? 24;
      const pivotMotionDeg = /反向/.test(prompt) ? -(current || 24) : Math.sign(current || 1)*Math.min(65,Math.abs(current)+10);
      patch.kerfBend = {...patch.kerfBend,assemblyMode:'hinge',pivotMotionDeg};
      edits.push('自由转动 '+pivotMotionDeg+'°');
    }

    let zones: KerfBendZone[] | undefined;
    const ensureZones = () => {
      if (!zones) {
        zones = (state.kerfBend.zones.length > 0 ? state.kerfBend.zones : [
          { id: 'Z1', centerX: 0.5, centerY: 0.5, angleDeg: 0, zoneWidth: 0.52, bendAngleDeg: 145 },
        ]).map((z) => ({ ...z }));
      }
      return zones;
    };

    if (/双弯|U形|U型|两处切缝|双切缝/i.test(prompt)) {
      zones = [
        { id: 'Z1', centerX: 0.3, centerY: 0.5, angleDeg: 0, zoneWidth: 0.25, bendAngleDeg: 95 },
        { id: 'Z2', centerX: 0.7, centerY: 0.5, angleDeg: 0, zoneWidth: 0.25, bendAngleDeg: 95 },
      ];
      edits.push('双弯折区');
    }
    if (/斜缝|斜向切缝|45°|45度/i.test(prompt)) {
      for (const z of ensureZones()) z.angleDeg = 45;
      edits.push('45° 斜缝');
    } else if (/横缝|横向切缝|90°/i.test(prompt)) {
      for (const z of ensureZones()) z.angleDeg = 90;
      edits.push('90° 横缝');
    } else if (/竖缝|竖向切缝|0°/i.test(prompt)) {
      for (const z of ensureZones()) z.angleDeg = 0;
      edits.push('0° 竖缝');
    }
    if (/反弯|向上弯|凹槽/i.test(prompt)) {
      for (const z of ensureZones()) z.bendAngleDeg = -Math.abs(z.bendAngleDeg || 110);
      edits.push('反向弯折');
    }
    const bendDegMatch = prompt.match(/弯(?:折|曲)?\s*(-?\d{2,3})\s*(?:度|°)/);
    if (bendDegMatch) {
      const deg = Math.max(-180, Math.min(180, Number(bendDegMatch[1])));
      for (const z of ensureZones()) z.bendAngleDeg = deg;
      edits.push(`弯折 ${deg}°`);
    }
    if (zones) {
      patch.kerfBend = { ...patch.kerfBend, zones };
    }

    if (/展开|摊平|平铺|flatten|unroll/i.test(prompt)) {
      patch.kerfBend = { ...patch.kerfBend, bendProgress: 0 };
      edits.push('展开为平板');
    } else if (/弯折|合拢|弯曲成形|bend/i.test(prompt) && !/切缝弯板|切缝弯木|弯板|弯木|kerf[\s-]*bend/i.test(prompt)) {
      patch.kerfBend = { ...patch.kerfBend, bendProgress: 1 };
      edits.push('弯折成形');
    }
    if (/更柔|加密|更弯|flexible|denser/i.test(prompt)) {
      patch.kerfBend = { ...patch.kerfBend, kerfRows: Math.min(48, state.kerfBend.kerfRows + 6) };
      edits.push('加密切缝');
    }
  }

  // Sub-pattern recognition for all modules
  const selfPattern: SelfLockPattern | undefined = origami ?? (
    /三爪|弧拱|tripod/i.test(prompt) ? 'tripodShell'
      : /十字(?!格栅)|星环|cross/i.test(prompt) ? 'crossLattice' : undefined);
  if (selfPattern && module !== 'origami' && active !== 'kerfBend') {
    patch.module = 'selfLock';
    patch.selfLock = { ...patch.selfLock, pattern: selfPattern };
    if (origami) edits.push(SELFLOCK_PATTERN_PRESETS.find(p => p.id === origami)!.nameZh);
  }
  if ((patch.module ?? state.module) === 'selfLock') {
    const normalFold = /正折|恢复正面|(?:取消|关闭)(?:反转|反折)|inside.?out\s+off/i.test(prompt);
    if (normalFold || /反转|反折|inside.?out/i.test(prompt)) {
      patch.selfLock = { ...patch.selfLock, invertFold: !normalFold };
      edits.push(normalFold ? '正折' : '反折');
    }
    if (/调单片|单模块|单个模块|只看单个|single unit/i.test(prompt)) {
      patch.selfLock = { ...patch.selfLock, viewMode: 'unit' };
      edits.push('调单片');
    } else if (preset || /拼曲面|曲面构成|生成曲面|铺满|搭成曲面|surface/i.test(prompt)) {
      patch.selfLock = { ...patch.selfLock, viewMode: 'surface' };
    }
  }

  const interPattern: InterlockingPattern | undefined =
    waveTenonWords.test(structurePrompt) ? 'waveTenon'
      : baffleWords.test(structurePrompt) ? 'staggeredBaffle'
      : /斜交|菱格|diagrid/i.test(prompt) ? 'diagrid'
      : /十字格栅|华夫|正交|waffle/i.test(prompt) ? 'waffle' : undefined;
  if (interPattern && !origami && module !== 'origami' && active !== 'kerfBend') {
    patch.module = 'interlocking';
    patch.interlocking = { ...patch.interlocking, pattern: interPattern };
    edits.push(INTERLOCKING_PATTERN_PRESETS.find(p => p.id === interPattern)!.nameZh);
  }

  const kiriPattern: KirigamiCutoutPattern | undefined =
    /拉花|切缝|slit|auxetic/i.test(prompt) ? 'slitLattice'
      : /蜂巢|六角|hex/i.test(prompt) ? 'hexCell'
        : /百叶|折翼|chevron|louver/i.test(prompt) ? 'chevron'
          : /菱形开孔|菱形窗|diamond/i.test(prompt) ? 'diamond' : undefined;
  if (kiriPattern && !origami && module !== 'origami' && active !== 'kerfBend') {
    patch.module = 'kirigami';
    patch.kirigami = { ...patch.kirigami, cutoutPattern: kiriPattern };
  }

  const joinModule = patch.module ?? state.module;
  if (joinModule === 'selfLock' || joinModule === 'kirigami') {
    const fastener = /夹扣|金属夹|pinch|边夹/i.test(prompt) ? 'pinch'
      : /绳索|绑扎|穿绳|缝合|cord|lace/i.test(prompt) ? 'cord'
      : /铆钉|鸡眼|气眼|rivet/i.test(prompt) ? 'rivet' : undefined;
    if (joinModule === 'selfLock') {
      const requested = fastener ?? (/卡槽互锁|开槽自锁|穿插自锁|slot/i.test(prompt) ? 'slot' : undefined);
      if (requested) {
        const effectivePattern = patch.selfLock?.pattern ?? state.selfLock.pattern;
        const pattern = requested === 'pinch' && !selfPattern && !isOrigamiPattern(effectivePattern)
          ? 'origamiStar' : effectivePattern;
        const joinMode = resolveSelfLockJoinMode(pattern, requested);
        patch.selfLock = { ...patch.selfLock, ...(pattern !== effectivePattern && { pattern }), joinMode };
        edits.push(joinMode);
      }
    } else {
      const joinMode = fastener ?? (/插舌|卡槽自锁|tabSlot/i.test(prompt) ? 'tabSlot'
        : /胶水粘边|胶粘|折耳|glueTab/i.test(prompt) ? 'glueTab' : undefined);
      if (joinMode) { patch.kirigami = { ...patch.kirigami, joinMode }; edits.push(joinMode); }
    }
  }

  if (reinforce && active === 'interlocking') patch.interlocking = { ...patch.interlocking, ribDepth: state.interlocking.ribDepth + 5 };
  if (reinforce && active === 'weaving') patch.weaving = { ...patch.weaving, stripWidth: state.weaving.stripWidth + 2 };
  if (reinforce && active === 'kirigami') patch.kirigami = { ...patch.kirigami, foldDepth: state.kirigami.foldDepth + 2 };
  if (reinforce && active === 'selfLock') patch.selfLock = { ...patch.selfLock, unitScale: state.selfLock.unitScale + 0.08 };
  if (reinforce && active === 'kerfBend') patch.kerfBend = { ...patch.kerfBend, edgeMarginMm: Math.min(12, state.kerfBend.edgeMarginMm + 1.5) };
  if (/透光|镂空|aperture|perforat/i.test(prompt) && active === 'kirigami') {
    patch.kirigami = { ...patch.kirigami, cutoutRatio: state.kirigami.cutoutRatio + 0.1 };
    edits.push('放大折片间的透光孔');
  }
  const weavePattern = /斜纹|twill/i.test(prompt) ? 'twill' : /平纹|plain/i.test(prompt) ? 'plain'
    : /斜向编织|45°|斜编|bias/i.test(prompt) ? 'bias' : undefined;
  if (weavePattern && active !== 'kerfBend') patch.weaving = { ...patch.weaving, pattern: weavePattern };

  const id = materialWords.find(([re]) => re.test(prompt.replace(/金属夹扣/g, '')))?.[1];
  const material = MATERIAL_PRESETS[id ?? state.material.id];
  const gauge = stockPrompt.match(/(-?(?:\d+(?:\.\d+)?|\.\d+))\s*(?:mm|毫米)/i);
  if (id || gauge) {
    patch.material = { ...(id && { id }), thickness: gauge ? Number(gauge[1]) : material.defaultThickness };
    const thickness = applyDesignPatch(state, patch).material.thickness;
    edits.push(`${thickness} mm ${material.nameZh}`);
  }

  const safe = safePatch(state, patch);
  const craftAdvice = [material.laserNotes];
  if (active === 'origami') {
    const mode = resolveOrigamiHingeMode(patch.origami?.hingeMode ?? state.origami.hingeMode, patch.material?.thickness ?? state.material.thickness);
    craftAdvice.push({
      edgeLace: '按折板编号对齐两排边孔，逐对穿线，调好角度后打结固定。',
      metalFold: '红色 CUT 层包含圆孔和短缝。保留连接桥，先用同材同厚试片检查折弯、开裂和回弹。',
      scoreCrease: '先用边角料试刻，再按橙色山折与绿色谷折预折。',
      fingerJoint: '先试切一对齿形拼插，确认松紧再组装。',
    }[mode]);
  } else if (active === 'kerfBend') {
    craftAdvice.push('切缝弯板支持导入 SVG / DXF 平面轮廓，拖动左侧蓝点调位置、橙点调切缝方向；木纹尽量与切缝平行。');
  } else if (reinforce) craftAdvice.push('改动后再看看底部支撑是否稳定，也可以直接在 3D 画面里拖圆点调形。');
  else if (stability.craftWarnings[0]) craftAdvice.push(stability.craftWarnings[0]);
  if (active === 'kerfBend' && comparison.test(prompt) && /铰接|转动|铆钉/.test(prompt)) {
    return {reply:'选择一种铰接方式，拖动自由转动角观察开合。',craftAdvice,engineSource:'local',
      variants:KERF_HINGE_LAYOUT_PRESETS.slice(0,3).map(p=>({name:p.nameZh,tagline:p.noteZh,
        patch:{...safe,module:'kerfBend',kerfBend:{...safe.kerfBend,assemblyMode:'hinge',hingeLayout:p.id}}}))};
  }
  if (active === 'origami' && comparison.test(prompt) && !snap) {
    const names = {mobius:'莫比乌斯折纸环',torus:'拱门折纸亭',saddle:'双曲马鞍折纸壳'};
    const taglines = {mobius:'沿扭转带排列，绕一圈后连接对侧边缘。',torus:'沿拱轴逐排拼接，围合拱门截面。',saddle:'沿两个方向铺排，形成双曲折纸壳。'};
    return {reply:'选择一个曲面方案，即可查看当前折纸单元的排列效果。',craftAdvice,engineSource:'local',
      variants:SURFACE_PRESETS.map(p => ({name:names[p.type],tagline:taglines[p.type],
        patch:{...safe,module:'origami',origami:{...safe.origami,assemblyMode:'surface'},
          surface:{...p.config,type:p.type,scale:state.surface.scale,controlPoints:p.type === state.surface.type ? state.surface.controlPoints : createDefaultControlPoints(p.type)}}}))};
  }
  if (comparison.test(prompt) && !snap) return {
    reply: '对比三种典型做法：十字切缝整板弯板、三爪自锁拼片、斜交菱格插接。点卡片即可直接切换。',
    craftAdvice, variants: proposals(safe), engineSource: 'local',
  };
  const summary = edits.join('、');
  return {
    reply: active === 'origami'
      ? `当前使用${summary || '折纸成型'}。可拖动「折叠进度」查看展开和折叠效果。`
      : active === 'kerfBend'
        ? `当前使用${summary || '切缝弯板'}。在单板上放置连接点，进入铰接成型后可拖动「自由转动角」或播放演示。`
        : edits.length
          ? `已切换为${summary}。你也可以在 3D 画面里直接拖圆点微调形状。`
          : `当前使用${moduleNames[active]}。${stability.verdictZh} 想换一种结构，还是直接拖圆点调形？`,
    craftAdvice, engineSource: 'local', ...(Object.keys(safe).length && { patch: safe, appliedSummary: summary }),
  };
}

const SYSTEM_PROMPT = `你是中国美术学院材料探索工作坊的设计助手。用通俗自然的中文回答。仅输出 JSON 对象，字段为 reply（非空文字）、craftAdvice（具体制作建议字符串数组）、patch（只含需改变的 DesignState 字段）、appliedSummary（简述改动）、variants（对比时给三张不同结构的 {name,tagline,patch} 卡片）。弯带叠拱选择 module=ribbonArch，参数置于 ribbonArch。pattern 有 helicalTunnel 错位螺旋拱筒、concentricRosette 平面波浪花环（axialStep 默认 0）、archedCanopy 层叠拱壳（archSpanDeg 跨角）、spiralRibbon 连续螺旋波带。加多层数、加大波幅、加长错位分别编辑 layerCount、waveAmp、axialStep，偏心平移和逐层旋转用 layerShiftY 和 layerTwistDeg。innerRadius 为半径。fastenerMode 为 staple 订书钉、rivet 铆钉或 cord 穿线，fastenerSizeMm 为钉冠长 6–12 或孔径 1.6–4。showFasteners 为布尔值，tint 控制薄膜色调。折纸的 origami.hingeMode 可选 auto、scoreCrease、fingerJoint、edgeLace（折板边缘配对打孔穿线）或 metalFold（整板点划折叠）。穿线参数 laceHoleMm、lacePitchMm、laceInsetMm 分别为孔径、孔距和孔心边距，showLacing 控制蓝线。金属折叠参数 foldDotMm、foldDashMm、foldBridgeMm 分别为圆孔直径、短缝长度和留桥长度，孔和短缝均属于 CUT。折纸成型的 origami.assemblyMode 可为 single（单元编辑）、surface（铺排曲面）、snap（逐个吸附）。仅在明确请求时修改装配参数。connectorKind 为 face 或 point。connectionPorts 为 {id,kind,targetIndex,label?} 数组，空数组清空选择。surfaceCols、surfaceRows 与 surfaceUnitScale 控制排数和尺度。surface.type 可为 mobius、torus 或 saddle。snappedUnits 为 {id,parentId,parentPortId,childPortId,rollDeg?,tiltDeg?} 数组，根单元 U1，每次新增须保留已有连接并使用空闲端口，含根最多24个。折纸成型支持在「导入图案」中载入 SVG/DXF 山谷折纹。无需修改时 patch 与 appliedSummary 用 null，无方案时 variants 用空数组。拉花成型（pullCut）可选预设 concentricCircle 同心圆、polygonRing 多边环（polygonSides 仅 4、6、8）、spiralCut 螺旋、petalWave 花瓣、linearGrid 菱格，或由用户导入 PDF/SVG/DXF。使用 pullHeight、pullProgress、twistDeg 调整拉展，保留导入模式，切换预设时设置 sourceMode 为 preset。不要生成 customPattern 坐标。切花成型也是 pullCut。拉花自由连接组合使用 pullCut.assemblyMode=connect，单片为 single。双片外圈对接用 connectLayout=rimPair，切两片同向图案，开口相对，外圈贴合，上下分开提拉，不需要连接点或销钉。拉花外圈穿线仅用于双片对接。请求开孔或调节外圈孔时，设 pullCut.assemblyMode=connect、connectLayout=rimPair、rimLacing=true，关闭穿线孔时设 rimLacing=false。拉花使用 pullCut.rimHoleMm 孔径、rimPitchMm 目标孔距（至少孔径加 1）、rimInsetMm 孔心边距（至少孔半径加 0.5），单位 mm。保留图案和板材直径，不改折纸参数。三维穿线对应上下片配对孔位，没有孔时不会生成线。显示、隐藏或关闭穿线只改 pullCut.showRimThread 布尔值。调整线粗细用 rimThreadMm（线径 0.1 到 min(4,孔径减 0.2)，步长 0.1 mm），线色用 rimThreadColor（仅 #RRGGBB）。线材外观及显隐只影响三维预览和随形态导出的 GLB。仅调整线时保持 rimLacing、孔参数、板厚、布局和折纸设置不变。两张激光图会同步切出穿线孔，外圈均分后会跳过冲突孔位，实际孔距和数量以界面及图纸为准。单片和双片可在左侧「添加控制点」后点击三维纸带、拖小球或坐标轴局部塑形，影响半径控制范围。控制点由用户拾取，不能生成或改写 pullCut.controlPoints。其它connectLayout 与转动、双点、整列、逐个搭接参数同单元构成，但根片为 PC1，后续为 PC2、PC3 等。保留用户已有连接位及 sheetPoint，不生成自选坐标。其余拉花布局的连接位与销钉仅作示意，未自动开孔。切缝弯板（kerfBend）支持单板 single 和铰接 hinge。hingeLayout 可选 staggeredGrid、chain、ring、customSnap。connectionPoints 为最多8个 {id:J1到J8,x,y,label?}，坐标归一化到0.04至0.96。hingedUnits 为按父件在先排列的 {id,parentId,parentPointId,childPointId,pivotAngleDeg,flip?}，根 KB1，最多16片，每孔只用一次。pivotMotionDeg 控制联动，rivetHoleMm 是孔径。单板，支持导入平面 SVG/DXF 或使用 rect/rounded/arch 平面轮廓，提供 straight/wave/cross/fillet/beehive/bastian 六种切缝样式，支持手动设置 1-3 个切缝区（位置、切缝方向角度、切缝区宽与弯折角度）自动弯折。自锁拼片连接方式按结构限定：tripodShell/crossLattice 支持 ${getAllowedSelfLockJoinModes('tripodShell').join('|')}，origamiStar/origamiCrown 支持 ${getAllowedSelfLockJoinModes('origamiStar').join('|')}。单元构成（unitModel）支持 STL 或 STEP/STP。sourceMode 为 preset 或 custom，保留用户导入的 customMesh，禁止生成网格或声称已读取未提供的文件。预设为 archedShell 拱形瓦片、octaPod 切角八面体、tetArch 四面折壳、starBlock 星形联块。assemblyMode 为 single、surface 或 connect。unitRotateX、unitRotateY、unitRotateZ（各 ±180°）调整形成曲面前及曲面铺排时的单元姿态，Y 绕法向自转。仅调姿态时保留当前阶段、连接位与搭接，不改联动角。surface 通过 surface.type 选曲面。connectLayout 可选 staggeredGrid 交错动网、chain 连动折链、ring 辐射环、hingeStrip 双点铰接延伸、snap 逐个搭接。双点延伸使用 connect 和 point，hingeMode 为 curve 同向弯卷或 zigzag 交替折扇，hingePairIndex 选择点对，chainCount 为每列 2 至 12 件，pivotMotionDeg 范围为 ±120°，其他布局为 ±65°。整列复制使用 hingeCols 总列数 1 至 6、hingeColAngleDeg 列间侧向转角 ±120°、hingeColSide 同侧 A 为 1，另一侧 B 为 -1。connectorKind 为 face 或 point。connectionPorts 使用 P1 起的 id、kind 和分类内 targetIndex，保留自定义端口。snappedUnits 以 M1 为根，父件在前，含根最多 48 件，使用 id、parentId、parentPortId、childPortId、rollDeg、tiltDeg、flip。单点独占端口，双点独占整条边，相邻铰边可共享角点。双点复制只用所选两点，parentPortId 和 parentPortId2 不同，childPortId 取 parentPortId2，childPortId2 取 parentPortId。flip 为 false 时直立，为 true 时对折，rollDeg 为铰角，tiltDeg 为 0。整列搭接时逐件选同侧边，同一列共享 colGroup（从 C2 起），原列无 colGroup。pivotMotionDeg 控制联动，showPins 控制销轴。参数范围及枚举：${JSON.stringify(rules)}`;

type Message = { role: 'system' | 'assistant' | 'user'; content: string };

class StudioApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StudioApiError';
  }
}

async function completion(settings: DeepSeekSettings, messages: Message[]): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    let res: Response;
    if (settings.mode === 'passcode') {
      res = await fetch('/api/studio-ai', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'X-Studio-Passcode': settings.passcode.trim(),
        },
        body: JSON.stringify({ model: settings.model, messages }),
      });
    } else {
      const base = (settings.baseUrl.trim() || official).replace(/\/+$/, '');
      const endpoint = import.meta.env.DEV && base === official ? '/api/deepseek/v1'
        : base.endsWith('/v1') ? base : base + '/v1';
      res = await fetch(endpoint + '/chat/completions', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + settings.apiKey.trim() },
        body: JSON.stringify({ model: settings.model, messages, response_format: { type: 'json_object' }, stream: false }),
      });
    }

    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const errBody = await res.json();
        if (typeof errBody?.error === 'string' && errBody.error.trim()) detail = errBody.error.trim();
        else if (typeof errBody?.error?.message === 'string' && errBody.error.message.trim()) detail = errBody.error.message.trim();
      } catch {
        // fallback to HTTP status code
      }
      if (settings.mode === 'passcode' && res.status === 404) {
        detail = '当前站点未启用云端转发接口 /api/studio-ai，请确认已部署至 Cloudflare Pages 或 Vercel';
      }
      throw new StudioApiError(detail);
    }

    const body = await res.json();
    return record(JSON.parse(body.choices[0].message.content));
  } finally {
    clearTimeout(timer);
  }
}

function failure(error: unknown): string {
  if (error instanceof StudioApiError) return error.message;
  if (error instanceof Error && /^HTTP \d{3}$/.test(error.message)) return error.message;
  if (error instanceof Error && error.name === 'AbortError') return '请求超时';
  return '网络连接或响应格式异常';
}

export async function testDeepSeekConnection(settings: DeepSeekSettings): Promise<{ ok: boolean; message: string }> {
  if (!isDeepSeekConfigured(settings)) {
    return {
      ok: false,
      message: settings.mode === 'passcode' ? '请输入课程访问口令以测试连接。' : '请输入 API Key 以测试连接。',
    };
  }
  try {
    const data = await completion(settings, [{ role: 'user', content: '仅返回 JSON 对象 {"ok":true}' }]);
    return data.ok === true
      ? { ok: true, message: settings.mode === 'passcode' ? '口令验证通过，DeepSeek 云端连接成功。' : 'DeepSeek 连接成功。' }
      : { ok: false, message: '模型返回了意外的测试结果。' };
  } catch (error) {
    return { ok: false, message: `连接失败（${failure(error)}）。` };
  }
}

export async function askMaterialAgent(userPrompt: string, currentState: DesignState, stability: StabilityMetrics,
  history: AgentMessage[], settings: DeepSeekSettings): Promise<AgentResult> {
  if (!isDeepSeekConfigured(settings)) return offline(userPrompt, currentState, stability);
  try {
    const latest = getLatestImportReport();
    const latestImportCheck = latest && {
      fileName: latest.fileName, module: latest.module, format: latest.format, status: latest.status,
      checks: latest.checks, suggestions: latest.suggestions,
    };
    const pattern = currentState.origami.customPattern, vector = currentState.kerfBend.customVector;
    const messages: Message[] = [{
      role: 'system', content: SYSTEM_PROMPT,
    }, ...history.slice(-10).map(({ role, content }) => ({ role, content })),
    { role: 'user', content: JSON.stringify({ latestImportCheck, currentState: { ...currentState, origami: {
      ...currentState.origami, customPattern: pattern && {
        mountainCount: pattern.mountainCount, valleyCount: pattern.valleyCount,
        origWidth: pattern.origWidth, origHeight: pattern.origHeight,
      },
    }, kerfBend: {
      ...currentState.kerfBend, customVector: vector && {
        origWidth: vector.origWidth, origHeight: vector.origHeight, holeCount: vector.holes.length,
      },
    }, unitModel: {
      ...currentState.unitModel, customMesh: currentState.unitModel?.customMesh && {
        format:currentState.unitModel.customMesh.format,origSizeMm:currentState.unitModel.customMesh.origSizeMm,
        triangleCount:currentState.unitModel.customMesh.triangleCount,
      },
    }, pullCut: {
      ...currentState.pullCut, controlPoints: undefined, controlPointCount: currentState.pullCut.controlPoints?.length ?? 0,
      customPattern: currentState.pullCut.customPattern && {
        slitCount: currentState.pullCut.customPattern.slitCount, ringEstimate: currentState.pullCut.customPattern.ringEstimate,
      },
    } }, stability, request: userPrompt }) }];
    const data = await completion(settings, messages);
    if (typeof data.reply !== 'string' || !data.reply.trim() || !Array.isArray(data.craftAdvice)) throw new Error('format');
    const variants: DesignVariantProposal[] = [];
    for (const item of Array.isArray(data.variants) ? data.variants : []) {
      const card = record(item);
      const patch = safePatch(currentState, card.patch);
      if (patch.pullCut) delete patch.pullCut.controlPoints;
      if (typeof card.name === 'string' && card.name.trim() && typeof card.tagline === 'string' && card.tagline.trim() && Object.keys(patch).length)
        variants.push({ name: card.name, tagline: card.tagline, patch });
      if (variants.length === 3) break;
    }
    if (comparison.test(userPrompt) && variants.length !== 3) throw new Error('format');
    const patch = safePatch(currentState, data.patch);
    if (patch.pullCut) delete patch.pullCut.controlPoints;
    return {
      reply: data.reply.trim(), craftAdvice: data.craftAdvice.filter((v): v is string => typeof v === 'string' && !!v.trim()),
      engineSource: 'deepseek', ...(variants.length && { variants }),
      ...(Object.keys(patch).length && { patch, appliedSummary: typeof data.appliedSummary === 'string' ? data.appliedSummary : undefined }),
    };
  } catch (error) {
    const local = offline(userPrompt, currentState, stability);
    return { ...local, reply: `DeepSeek 暂不可用（${failure(error)}），已切换为离线助手。\n${local.reply}` };
  }
}
