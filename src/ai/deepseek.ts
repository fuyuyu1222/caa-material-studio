/// <reference types="vite/client" />
import { resolveOrigamiHingeMode, resolveSelfLockJoinMode, getAllowedSelfLockJoinModes, isOrigamiPattern } from '../types/design';
import { createDefaultControlPoints, DEFAULT_DESIGN_STATE, KERF_PATTERN_PRESETS, ORIGAMI_PATTERN_PRESETS, ORIGAMI_KNIFE_VARIANTS, ORIGAMI_HINGE_PRESETS, INTERLOCKING_PATTERN_PRESETS, MATERIAL_PRESETS, SELFLOCK_PATTERN_PRESETS, SURFACE_PRESETS } from '../data/presets';
import type {
  AgentMessage, DeepPartial, DeepSeekSettings, DesignState, DesignVariantProposal,
  InterlockingPattern, KerfPattern, KirigamiCutoutPattern, MaterialId, ModuleType, OrigamiPattern,
  SelfLockPattern, StabilityMetrics, SurfaceControlPoint, SurfaceType,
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
  '十字切缝整板弯木拱门', '三爪拼片圆环拱门', '鱼鳞斜插桦木拱门', '波浪穿插亚克力马鞍',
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
const modules = ['kirigami', 'interlocking', 'weaving', 'selfLock', 'origami', 'kerfBend'] as const;
const rules: Record<string, Rule> = {
  module: modules,
  'origami.pattern': ORIGAMI_PATTERN_PRESETS.map(p => p.id),
  'origami.knifeVariant': ORIGAMI_KNIFE_VARIANTS.map(p => p.id),
  'origami.hingeMode': ORIGAMI_HINGE_PRESETS.map(p => p.id),
  cols: [2, 48, true], rows: [1, 24, true], sheetWidth: [20, 3000], sheetHeight: [20, 3000],
  pleatAngle: [45, 135], curvature: [0, 1], fingerTeeth: [3, 7, true], 'origami.kerfTolerance': [-0.2, 0.5],
  'kerfBend.pattern': KERF_PATTERN_PRESETS.map(p => p.id),
  stripCount: [1, 8, true], kerfRows: [10, 56, true], kerfCols: [2, 10, true],
  slitRatio: [0.48, 0.88], curvatureAdaptive: [0, 1], bendProgress: [0, 1], borderMargin: [0.04, 0.2],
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

// Walk the preset's known fields only. Preserve sparse patches for variant cards and later edits.
function clean(input: unknown, shape: object, surfaceType: SurfaceType, section = ''): Record<string, unknown> {
  const data = record(input);
  const result: Record<string, unknown> = {};
  const mobius = surfaceType === 'mobius';
  for (const [key, example] of Object.entries(shape)) {
    const value = data[key];
    if (value == null) continue;
    if (key === 'controlPoints' && section === 'surface') {
      const cleanedPts = cleanControlPoints(value, surfaceType);
      if (cleanedPts) result[key] = cleanedPts;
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
      else if (Array.isArray(rule) && (rule as readonly string[]).includes(value)) result[key] = value;
    }
  }
  return result;
}

function safePatch(base: DesignState, input: unknown): Patch {
  const incomingType = record(record(input).surface).type;
  const resolvedType: SurfaceType = SURFACE_PRESETS.some(p => p.type === incomingType)
    ? (incomingType as SurfaceType)
    : base.surface.type;
  const patch: Patch = clean(input, DEFAULT_DESIGN_STATE, resolvedType);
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
    weaving: { ...a.weaving, ...b.weaving },
    origami: { ...a.origami, ...b.origami },
    selfLock: { ...a.selfLock, ...b.selfLock },
    kerfBend: { ...a.kerfBend, ...b.kerfBend },
  });
  const valid = merge(DEFAULT_DESIGN_STATE, safePatch(DEFAULT_DESIGN_STATE, base));
  const next = merge(valid, safePatch(valid, patch));
  next.origami.fingerTeeth |= 1;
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
  [/卡纸|纸板|cardboard|cardstock/i, 'cardboard'], [/亚克力|acrylic|pmma/i, 'acrylic'],
];
const baffleWords = /错位|叠鳞|人字插接|鳞片|鱼鳞|瓦片|斜插|shingle|scale|staggered|baffle/i;
const waveTenonWords = /波浪穿插|波浪编织|编织穿榫|龙骨穿榫|wave[\s-]*weave|波浪|穿榫|榫卯|腰圆|wave[\s-]*tenon|mortise/i;
const kerfModuleWords = /切缝弯板|切缝弯木|弯板|弯木|晶格铰链|活页铰链|活页木|kerf[\s-]*bend|lattice[\s-]*hinge|living[\s-]*hinge/i;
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
  [/切割折叠|切折|折面|蜂巢|拉花|百叶|镂空|kirigami/i, 'kirigami'],
];
const moduleNames: Record<ModuleType, string> = {
  kirigami: '切割折叠',
  interlocking: '开槽插接',
  weaving: '条带编织',
  origami: '折纸成型',
  selfLock: '自锁拼片',
  kerfBend: '切缝弯板',
};
const comparison = /对比|比较|方案|三个|三种|多种|灵感|compar|variant|inspir|alternatives/i;

function proposals(patch: Patch): DesignVariantProposal[] {
  return [
    {
      name: '十字切缝整板弯木',
      tagline: '一整块板激光切出柔韧十字切缝，弯处自动加密，平板直接弯成拱形。',
      patch: {
        ...patch,
        module: 'kerfBend',
        kerfBend: { pattern: 'cross', stripCount: 1, kerfRows: 30, kerfCols: 6, curvatureAdaptive: 0.55, ...patch.kerfBend },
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

function offline(prompt: string, state: DesignState, stability: StabilityMetrics): AgentResult {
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
    : /激光折痕|压痕/i.test(prompt) ? 'scoreCrease' : undefined;
  const module = fold ? 'origami'
    : origami ? 'selfLock'
      : hingeMode ? 'origami'
        : explicitKerfModule ? 'kerfBend'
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

  if (active === 'kerfBend') {
    const kerfPat = explicitKerfPattern
      ?? kerfContextualPatternWords.find(([re]) => re.test(structurePrompt))?.[1];
    if (kerfPat) {
      const kPreset = KERF_PATTERN_PRESETS.find(p => p.id === kerfPat);
      patch.kerfBend = { ...patch.kerfBend, pattern: kerfPat, ...(kPreset?.defaults ?? {}) };
      if (kPreset) edits.push(kPreset.nameZh);
    }
    if (/整板|一整块|一块板|单片|single[\s-]*sheet/i.test(prompt)) {
      patch.kerfBend = { ...patch.kerfBend, stripCount: 1 };
      edits.push('一整块板');
    } else if (/分片|分条|多片|多条|花瓣|strips/i.test(prompt)) {
      patch.kerfBend = { ...patch.kerfBend, stripCount: Math.max(2, state.kerfBend.stripCount === 1 ? 4 : state.kerfBend.stripCount) };
      edits.push('多片拼接');
    }
    if (/弯处加密|曲率自适应|自适应加密|curvature[\s-]*adaptive/i.test(prompt)) {
      patch.kerfBend = { ...patch.kerfBend, curvatureAdaptive: 0.75 };
      edits.push('开启弯处加密');
    }
    if (/展开|摊平|平铺|flatten|unroll/i.test(prompt)) {
      patch.kerfBend = { ...patch.kerfBend, bendProgress: 0 };
      edits.push('展开为平板');
    } else if (/弯折|合拢|弯曲成形|bend/i.test(prompt) && !/切缝弯板|切缝弯木|弯板|弯木|kerf[\s-]*bend/i.test(prompt)) {
      patch.kerfBend = { ...patch.kerfBend, bendProgress: 1 };
      edits.push('弯折成形');
    }
    if (/更柔|加密|更弯|flexible|denser/i.test(prompt)) {
      patch.kerfBend = { ...patch.kerfBend, kerfRows: Math.min(48, state.kerfBend.kerfRows + 8) };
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
  if (reinforce && active === 'kerfBend') patch.kerfBend = { ...patch.kerfBend, borderMargin: Math.min(0.18, state.kerfBend.borderMargin + 0.02) };
  if (/透光|镂空|aperture|perforat/i.test(prompt) && active === 'kirigami') {
    patch.kirigami = { ...patch.kirigami, cutoutRatio: state.kirigami.cutoutRatio + 0.1 };
    edits.push('放大折片间的透光孔');
  }
  const weavePattern = /斜纹|twill/i.test(prompt) ? 'twill' : /平纹|plain/i.test(prompt) ? 'plain'
    : /斜向编织|45°|斜编|bias/i.test(prompt) ? 'bias' : undefined;
  if (weavePattern && active !== 'kerfBend') patch.weaving = { ...patch.weaving, pattern: weavePattern };

  const id = materialWords.find(([re]) => re.test(prompt.replace(/金属夹扣/g, '')))?.[1];
  const material = MATERIAL_PRESETS[id ?? state.material.id];
  const gauge = prompt.match(/(-?(?:\d+(?:\.\d+)?|\.\d+))\s*(?:mm|毫米)/i);
  if (id || gauge) {
    patch.material = { ...(id && { id }), thickness: gauge ? Number(gauge[1]) : material.defaultThickness };
    const thickness = applyDesignPatch(state, patch).material.thickness;
    edits.push(`${thickness} mm ${material.nameZh}`);
  }

  const safe = safePatch(state, patch);
  const craftAdvice = [material.laserNotes];
  if (active === 'origami') {
    const mode = resolveOrigamiHingeMode(patch.origami?.hingeMode ?? state.origami.hingeMode, patch.material?.thickness ?? state.material.thickness);
    craftAdvice.push(mode === 'scoreCrease' ? '先用边角料试刻，再按橙色山折与绿色谷折预折。' : '先试切一对齿形拼插，确认松紧再组装。');
  } else if (active === 'kerfBend') {
    craftAdvice.push('切缝弯板时木纹尽量与切缝平行；弯得比较急的地方，可以调高「弯处加密」或改用「十字切缝」。');
  } else if (reinforce) craftAdvice.push('改动后再看看底部支撑是否稳定，也可以直接在 3D 画面里拖圆点调形。');
  else if (stability.craftWarnings[0]) craftAdvice.push(stability.craftWarnings[0]);
  if (comparison.test(prompt)) return {
    reply: '在同一形状下对比三种典型做法：十字切缝整板弯木、三爪自锁拼片、斜交菱格插接。点卡片即可直接切换。',
    craftAdvice, variants: proposals(safe), engineSource: 'local',
  };
  const summary = edits.join('、');
  return {
    reply: active === 'origami'
      ? `当前使用${summary || '折纸成型'}。可拖动「折叠进度」查看展开和折叠效果。`
      : active === 'kerfBend'
        ? `当前使用${summary || '切缝弯板'}。可拖动「弯曲程度」看平板怎么一步步弯成立体，或在 3D 里拖圆点调形。`
        : edits.length
          ? `已切换为${summary}。你也可以在 3D 画面里直接拖圆点微调形状。`
          : `当前使用${moduleNames[active]}。${stability.verdictZh} 想换一种结构，还是直接拖圆点调形？`,
    craftAdvice, engineSource: 'local', ...(Object.keys(safe).length && { patch: safe, appliedSummary: summary }),
  };
}

const SYSTEM_PROMPT = `你是中国美术学院材料探索工作坊的设计助手。用通俗自然的中文回答。仅输出 JSON 对象，字段为 reply（非空文字）、craftAdvice（具体制作建议字符串数组）、patch（只含需改变的 DesignState 字段）、appliedSummary（简述改动）、variants（对比时给三张不同结构的 {name,tagline,patch} 卡片）。无需修改时 patch 与 appliedSummary 用 null，无方案时 variants 用空数组。切缝弯板（kerfBend）提供 straight/wave/cross/fillet/beehive/bastian 六种切缝样式，支持一整块板弯曲与弯处加密。自锁拼片连接方式按结构限定：tripodShell/crossLattice 支持 ${getAllowedSelfLockJoinModes('tripodShell').join('|')}，origamiStar/origamiCrown 支持 ${getAllowedSelfLockJoinModes('origamiStar').join('|')}。参数范围及枚举：${JSON.stringify(rules)}`;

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
    const messages: Message[] = [{
      role: 'system', content: SYSTEM_PROMPT,
    }, ...history.slice(-10).map(({ role, content }) => ({ role, content })),
    { role: 'user', content: JSON.stringify({ currentState, stability, request: userPrompt }) }];
    const data = await completion(settings, messages);
    if (typeof data.reply !== 'string' || !data.reply.trim() || !Array.isArray(data.craftAdvice)) throw new Error('format');
    const variants: DesignVariantProposal[] = [];
    for (const item of Array.isArray(data.variants) ? data.variants : []) {
      const card = record(item);
      const patch = safePatch(currentState, card.patch);
      if (typeof card.name === 'string' && card.name.trim() && typeof card.tagline === 'string' && card.tagline.trim() && Object.keys(patch).length)
        variants.push({ name: card.name, tagline: card.tagline, patch });
      if (variants.length === 3) break;
    }
    if (comparison.test(userPrompt) && variants.length !== 3) throw new Error('format');
    const patch = safePatch(currentState, data.patch);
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
