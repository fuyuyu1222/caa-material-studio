import { isOrigamiPattern, resolveSelfLockJoinMode } from '../types/design';
import type {
  DesignState, OrigamiConfig, OrigamiPattern,
  InterlockingPattern,
  KerfBendConfig,
  KerfPattern,
  KirigamiCutoutPattern,
  MaterialId,
  MaterialPreset,
  ModuleType,
  SelfLockPattern,
  SelfLockJoinMode,
  KirigamiJoinMode,
  SurfaceConfig,
  SurfaceControlPoint,
  SurfaceType,
} from '../types/design';

// Representative workshop stock. Bend radii are starting values for coupons at the preset thickness.
export const MATERIAL_PRESETS: Record<MaterialId, MaterialPreset> = {
  aluminum: {
    id: 'aluminum', nameZh: '拉丝铝板', nameEn: 'Brushed aluminum', category: 'metal',
    densityKgM3: 2700, defaultThickness: 1, minBendRadiusMm: 2,
    color: '#BEC7CE', secondaryColor: '#81919D', metalness: 0.92, roughness: 0.34,
    laserNotes: '使用适配铝板的金属激光机。先在同批边料上试折，沿拉丝方向排版，切后倒钝边缘。',
  },
  brass: {
    id: 'brass', nameZh: '黄铜薄板', nameEn: 'Sheet brass', category: 'metal',
    densityKgM3: 8500, defaultThickness: 0.8, minBendRadiusMm: 1.6,
    color: '#C7A05E', secondaryColor: '#8C683C', metalness: 0.91, roughness: 0.33,
    laserNotes: '选用适配高反射黄铜的金属激光机。小样确认孔径和折弯回弹，保留单向打磨纹理。',
  },
  stainless: {
    id: 'stainless', nameZh: '拉丝不锈钢', nameEn: 'Brushed stainless steel', category: 'metal',
    densityKgM3: 7930, defaultThickness: 0.8, minBendRadiusMm: 1.6,
    color: '#ACB4BA', secondaryColor: '#737F87', metalness: 0.96, roughness: 0.29,
    laserNotes: '金属激光切割后清理挂渣与锐边。先用短试条测回弹，再确定折弯机行程。',
  },
  birch: {
    id: 'birch', nameZh: '桦木胶合板', nameEn: 'Birch plywood', category: 'wood',
    densityKgM3: 680, defaultThickness: 3, minBendRadiusMm: 180,
    color: '#DBC398', secondaryColor: '#AC885D', metalness: 0, roughness: 0.68,
    laserNotes: '选激光用胶合板，排版时标记面层纹向。先切槽宽梯尺，用实测板厚确定配合。',
  },
  walnut: {
    id: 'walnut', nameZh: '黑胡桃木皮', nameEn: 'Walnut veneer', category: 'wood',
    densityKgM3: 610, defaultThickness: 0.8, minBendRadiusMm: 45,
    color: '#80563D', secondaryColor: '#513629', metalness: 0, roughness: 0.61,
    laserNotes: '条带长向顺纹排版，孔边避开节疤。夹平木皮后试切，先以同纹向试条测试弯曲半径。',
  },
  cardboard: {
    id: 'cardboard', nameZh: '牛皮卡纸', nameEn: 'Kraft card', category: 'wood',
    densityKgM3: 750, defaultThickness: 0.7, minBendRadiusMm: 1,
    color: '#BF9568', secondaryColor: '#96704F', metalness: 0, roughness: 0.9,
    laserNotes: '浅刻压痕先试折，折线两侧留纸桥。先走刻线再切轮廓，开排烟并全程看护。',
  },
  acrylic: {
    id: 'acrylic', nameZh: '冰透浇铸亚克力', nameEn: 'Cast acrylic', category: 'polymer',
    densityKgM3: 1190, defaultThickness: 3, minBendRadiusMm: 300,
    color: '#A9D9D8', secondaryColor: '#6FADAE', metalness: 0.02, roughness: 0.18, opacity: 0.72,
    laserNotes: '确认板材为 PMMA，使用排烟和适配的 CO₂ 设备。槽配合留量，急弯用热弯试片定型。',
  },
};

export function createDefaultControlPoints(type: SurfaceType): SurfaceControlPoint[] {
  if (type === 'mobius') {
    return [
      { id: 'P1', label: '环脊 1', u: 0.08, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.22 },
      { id: 'P2', label: '外缘 2', u: 0.25, v: 0.78, dx: 0, dy: 0, dz: 0, radius: 0.22 },
      { id: 'P3', label: '环脊 3', u: 0.42, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.22 },
      { id: 'P4', label: '内缘 4', u: 0.58, v: 0.22, dx: 0, dy: 0, dz: 0, radius: 0.22 },
      { id: 'P5', label: '环脊 5', u: 0.75, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.22 },
      { id: 'P6', label: '外缘 6', u: 0.92, v: 0.78, dx: 0, dy: 0, dz: 0, radius: 0.22 },
    ];
  }
  if (type === 'torus') {
    return [
      { id: 'P1', label: '左拱脚', u: 0.1, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.24 },
      { id: 'P2', label: '左肩弧', u: 0.28, v: 0.25, dx: 0, dy: 0, dz: 0, radius: 0.24 },
      { id: 'P3', label: '拱顶前', u: 0.5, v: 0.2, dx: 0, dy: 0, dz: 0, radius: 0.24 },
      { id: 'P4', label: '拱顶后', u: 0.5, v: 0.75, dx: 0, dy: 0, dz: 0, radius: 0.24 },
      { id: 'P5', label: '右肩弧', u: 0.72, v: 0.25, dx: 0, dy: 0, dz: 0, radius: 0.24 },
      { id: 'P6', label: '右拱脚', u: 0.9, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.24 },
    ];
  }
  return [
    { id: 'P1', label: '左翼端', u: 0.12, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.28 },
    { id: 'P2', label: '前翘角', u: 0.5, v: 0.12, dx: 0, dy: 0, dz: 0, radius: 0.28 },
    { id: 'P3', label: '鞍脊左', u: 0.34, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.26 },
    { id: 'P4', label: '鞍脊右', u: 0.66, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.26 },
    { id: 'P5', label: '后翘角', u: 0.5, v: 0.88, dx: 0, dy: 0, dz: 0, radius: 0.28 },
    { id: 'P6', label: '右翼端', u: 0.88, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.28 },
  ];
}

export interface SurfacePreset {
  type: SurfaceType;
  nameZh: string;
  nameEn: string;
  description: string;
  config: SurfaceConfig;
}

export const SURFACE_PRESETS: SurfacePreset[] = [
  {
    type: 'mobius',
    nameZh: '莫比乌斯环',
    nameEn: 'Möbius Ribbon',
    description: '单侧闭合拓扑银带翻过自身，三处低垂的弧线轻触台面。',
    config: {
      type: 'mobius', scale: 240, widthRatio: 0.84, heightScale: 1.08,
      twist: 1, arcSpan: 1, waveAmp: 0.42, waveFreq: 3, baseFlare: 1.16, tiltX: 0,
      controlPoints: createDefaultControlPoints('mobius'),
    },
  },
  {
    type: 'torus',
    nameZh: '环面拱门',
    nameEn: 'Torus Arch',
    description: '剖开圆环形成的双曲管状拱门，两束敞开的拱脚把光框在中央。',
    config: {
      type: 'torus', scale: 260, widthRatio: 0.82, heightScale: 1.12,
      twist: 0.12, arcSpan: 0.52, waveAmp: 0.18, waveFreq: 3, baseFlare: 1.18, tiltX: 0,
      controlPoints: createDefaultControlPoints('torus'),
    },
  },
  {
    type: 'saddle',
    nameZh: '双曲面',
    nameEn: 'Hyperbolic Saddle',
    description: '负高斯曲率双曲抛物鞍面，一向拱起承重、另一向舒展采光。',
    config: {
      type: 'saddle', scale: 245, widthRatio: 0.96, heightScale: 0.9,
      twist: 0.12, arcSpan: 0.55, waveAmp: 0.12, waveFreq: 2, baseFlare: 1.1, tiltX: 0,
      controlPoints: createDefaultControlPoints('saddle'),
    },
  },
];

export const KIRIGAMI_CUTOUT_PRESETS: Array<{ id: KirigamiCutoutPattern; nameZh: string; nameEn: string }> = [
  { id: 'diamond', nameZh: '菱形窗格', nameEn: 'Diamond' },
  { id: 'slitLattice', nameZh: '拉花切缝', nameEn: 'Auxetic Slit' },
  { id: 'hexCell', nameZh: '六角蜂巢', nameEn: 'Hex Cell' },
  { id: 'chevron', nameZh: '折翼百叶', nameEn: 'Louver' },
];

export const INTERLOCKING_PATTERN_PRESETS: Array<{ id: InterlockingPattern; nameZh: string; nameEn: string }> = [
  { id: 'waffle', nameZh: '正交华夫格', nameEn: 'Orthogonal Waffle' },
  { id: 'diagrid', nameZh: '斜交华夫格', nameEn: 'Diagrid Waffle' },
  { id: 'staggeredBaffle', nameZh: '鳞片斜插', nameEn: 'Shingle Scales' },
  { id: 'waveTenon', nameZh: '波浪编织穿榫', nameEn: 'Wave Weave Tenon' },
];

export const SELFLOCK_JOIN_PRESETS: Array<{ id: SelfLockJoinMode; nameZh: string; nameEn: string }> = [
  { id: 'slot', nameZh: '开槽自锁', nameEn: 'Slot Lock' },
  { id: 'pinch', nameZh: '金属夹扣', nameEn: 'Metal Pinch' },
  { id: 'cord', nameZh: '绳索绑扎', nameEn: 'Cord Lace' },
  { id: 'rivet', nameZh: '铆钉/鸡眼', nameEn: 'Brass Rivet' },
];

export const KIRIGAMI_JOIN_PRESETS: Array<{ id: KirigamiJoinMode; nameZh: string; nameEn: string }> = [
  { id: 'tabSlot', nameZh: '插舌卡槽', nameEn: 'Tab & Slot' },
  { id: 'pinch', nameZh: '金属夹扣', nameEn: 'Metal Pinch' },
  { id: 'rivet', nameZh: '铆钉搭接', nameEn: 'Rivet Lap' },
  { id: 'cord', nameZh: '绳索缝合', nameEn: 'Cord Stitch' },
  { id: 'glueTab', nameZh: '胶粘折耳', nameEn: 'Glue Tab' },
];

export const SELFLOCK_PATTERN_PRESETS: Array<{ id: SelfLockPattern; nameZh: string; nameEn: string }> = [
  { id: 'tripodShell', nameZh: '三爪弧拱自锁', nameEn: 'Tripod Shell' },
  { id: 'crossLattice', nameZh: '十字星环自锁', nameEn: 'Cross Lock' },
  { id: 'origamiStar', nameZh: '星穹折拱自锁', nameEn: 'Star Origami' },
  { id: 'origamiCrown', nameZh: '折角星冠自锁', nameEn: 'Crown Origami' },
];

export const ORIGAMI_PATTERN_PRESETS: { id: OrigamiPattern; nameZh: string; nameEn: string; code: string; defaults: Partial<OrigamiConfig> }[] = [
  { id: 'vFoldSpan', nameZh: 'V 折拱跨', nameEn: 'V-Fold Span', code: '5.2',
    defaults: { cols: 10, rows: 2, pleatAngle: 90, sheetWidth: 260, sheetHeight: 220, foldProgress: 0.78, curvature: 0.5 } },
  { id: 'xFormSpan', nameZh: 'X 折穹拱', nameEn: 'X-Form Span', code: '5.1',
    defaults: { cols: 8, rows: 6, pleatAngle: 90, sheetWidth: 260, sheetHeight: 260, foldProgress: 0.78, curvature: 0.5 } },
  { id: 'cylindricalV', nameZh: '环形 V 折筒', nameEn: 'Cylindrical V', code: '4.6',
    defaults: { cols: 24, rows: 2, pleatAngle: 78, sheetWidth: 420, sheetHeight: 150, foldProgress: 0.85, curvature: 0.8 } },
  { id: 'knifePleat', nameZh: '收束刀折翼', nameEn: 'Knife Pleats', code: '3.2.2',
    defaults: { cols: 12, rows: 1, pleatAngle: 75, sheetWidth: 280, sheetHeight: 140, foldProgress: 0.82, curvature: 0.75, knifeVariant: 'centerFan' } },
  { id: 'gatheredAccordion', nameZh: '双端风琴荚', nameEn: 'Gathered Pod', code: '3.2.1',
    defaults: { cols: 16, rows: 1, pleatAngle: 80, sheetWidth: 260, sheetHeight: 220, foldProgress: 0.85, curvature: 0.85 } },
  { id: 'spiralPleat', nameZh: '螺旋斜折带', nameEn: 'Spiral Pleat', code: '3.1.1',
    defaults: { cols: 18, rows: 1, pleatAngle: 68, sheetWidth: 340, sheetHeight: 90, foldProgress: 0.78, curvature: 0.5 } },
  { id: 'glideChevron', nameZh: '滑移波纹折', nameEn: 'Glide Chevron', code: '1.2.4_2',
    defaults: { cols: 8, rows: 6, pleatAngle: 62, sheetWidth: 260, sheetHeight: 240, foldProgress: 0.75, curvature: 0.45 } },
  { id: 'waterbomb', nameZh: '水雷柔性折', nameEn: 'Waterbomb', code: '1.2.4_1',
    defaults: { cols: 8, rows: 5, pleatAngle: 90, sheetWidth: 280, sheetHeight: 210, foldProgress: 0.78, curvature: 0.75 } },
];

export const ORIGAMI_KNIFE_VARIANTS = [
  { id: 'centerFan', code: '3.2.2_1', nameZh: '中心收束扇', nameEn: 'Center Fan' },
  { id: 'edgeSpiral', code: '3.2.2_2', nameZh: '边缘螺旋梯', nameEn: 'Edge Spiral' },
  { id: 'bowtie', code: '3.2.2_3', nameZh: '镜像蝶翼', nameEn: 'Mirrored Bowtie' },
  { id: 'edgeWave', code: '3.2.2_4', nameZh: '镜像浪拱', nameEn: 'Mirrored Wave' },
] as const;

export const ORIGAMI_HINGE_PRESETS = [
  { id: 'auto', nameZh: '自动匹配', nameEn: 'Auto ≤1.5mm' },
  { id: 'scoreCrease', nameZh: '激光折痕', nameEn: 'Score Crease' },
  { id: 'fingerJoint', nameZh: '齿状榫卯', nameEn: 'Finger Joint' },
] as const;

export const KERF_PATTERN_PRESETS: Array<{
  id: KerfPattern;
  nameZh: string;
  nameEn: string;
  flexLabel: string;
  noteZh: string;
  defaults?: Partial<KerfBendConfig>;
}> = [
  {
    id: 'straight', nameZh: '直线晶格', nameEn: 'Straight Lattice', flexLabel: '经典可靠',
    noteZh: '最经典稳定的扭转晶格铰链，弯折半径取决于切缝长度、间距与板厚。',
    defaults: { kerfRows: 28, kerfCols: 4, slitRatio: 0.74 },
  },
  {
    id: 'wave', nameZh: '波浪晶格', nameEn: 'Wave Lattice', flexLabel: '柔韧单向',
    noteZh: '错位 S 形圆角波纹切缝，短弹簧臂仍具备出人意料的单向弯曲柔韧度。',
    defaults: { kerfRows: 26, kerfCols: 4, slitRatio: 0.74 },
  },
  {
    id: 'cross', nameZh: '十字晶格', nameEn: 'Cross Lattice', flexLabel: '柔度最高',
    noteZh: '实验中最柔韧的纹样，阶梯斜切可分散扭转并在薄板下微幅斜向弯曲。',
    defaults: { kerfRows: 28, kerfCols: 4, slitRatio: 0.78 },
  },
  {
    id: 'fillet', nameZh: '圆角晶格', nameEn: 'Fillet Lattice', flexLabel: '分散应力',
    noteZh: '将切缝尖角改为圆弧水滴孔，避免木板/亚克力在尖角处集中开裂。',
    defaults: { kerfRows: 24, kerfCols: 4, slitRatio: 0.72 },
  },
  {
    id: 'beehive', nameZh: '蜂巢晶格', nameEn: 'Beehive Lattice', flexLabel: '微弯透光',
    noteZh: '六角镂空加环绕断缝，弹簧臂极短故柔度较低，适合缓弯透光灯罩。',
    defaults: { kerfRows: 22, kerfCols: 3, slitRatio: 0.70 },
  },
  {
    id: 'bastian', nameZh: '巴斯蒂安三角', nameEn: 'Bastian Lattice', flexLabel: '超材料肌理',
    noteZh: '受 Andreas Bastian 介观超材料启发，同心嵌套断口三角构成定向弹性肌理。',
    defaults: { kerfRows: 22, kerfCols: 3, slitRatio: 0.72 },
  },
];

export const LASER_BED_PRESETS = [
  { nameZh: '良渚桌面机', width: 600, height: 400 },
  { nameZh: '标准工业机', width: 900, height: 600 },
  { nameZh: '大幅面机', width: 1200, height: 900 },
];

function recipe(
  title: string,
  type: SurfaceType,
  module: ModuleType,
  id: MaterialId,
  overrides?: {
    origamiPattern?: OrigamiPattern;
    kerfPattern?: KerfPattern;
    kerfStrips?: number;
    kerfAdaptive?: number;
    kirigamiJoin?: KirigamiJoinMode;
    kirigamiPattern?: KirigamiCutoutPattern;
    interlockingPattern?: InterlockingPattern;
    lighteningHoles?: boolean;
    selfLockJoin?: SelfLockJoinMode;
    selfLockPattern?: SelfLockPattern;
    selfLockViewMode?: 'unit' | 'surface';
    selfLockU?: number;
    selfLockV?: number;
  },
): DesignState {
  const preset = SURFACE_PRESETS.find((p) => p.type === type)!;
  return {
    title,
    surface: {
      ...preset.config,
      controlPoints: preset.config.controlPoints.map((cp) => ({ ...cp })),
    },
    module,
    origami: {
      pattern: overrides?.origamiPattern ?? 'vFoldSpan', hingeMode: 'auto', knifeVariant: 'centerFan',
      fingerTeeth: 5, kerfTolerance: 0.12, cols: 10, rows: 2, pleatAngle: 90,
      sheetWidth: 260, sheetHeight: 220, foldProgress: 0.78, curvature: 0.5,
      ...ORIGAMI_PATTERN_PRESETS.find(p => p.id === overrides?.origamiPattern)?.defaults,
    },
    kirigami: {
      uCount: 18, vCount: 6, foldDepth: 5, cutoutRatio: 0.34,
      cutoutPattern: overrides?.kirigamiPattern ?? 'diamond',
      joinMode: overrides?.kirigamiJoin ?? 'tabSlot',
      foldProgress: 1, addTabs: true,
    },
    interlocking: {
      pattern: overrides?.interlockingPattern ?? 'waffle',
      xSlices: 10, zSlices: 7, ribDepth: 24, kerfTolerance: 0.15, lighteningHoles: overrides?.lighteningHoles ?? true,
    },
    weaving: {
      uStrips: 9, vStrips: 11, stripWidth: 12, weaveAmp: 3, pattern: 'bias', rivetDiameter: 2.4,
    },
    selfLock: {
      pattern: overrides?.selfLockPattern ?? 'tripodShell',
      joinMode: resolveSelfLockJoinMode(overrides?.selfLockPattern ?? 'tripodShell', overrides?.selfLockJoin),
      invertFold: false,
      viewMode: overrides?.selfLockViewMode ?? 'surface',
      armWidth: 0.28,
      waistCurve: overrides?.selfLockPattern && isOrigamiPattern(overrides.selfLockPattern) ? 0.50 : 0.46,
      slitDepth: 0.26,
      uCount: overrides?.selfLockU ?? 6,
      vCount: overrides?.selfLockV ?? 4,
      sizeClasses: 4,
      unitScale: 1.16,
      archLift: 15,
      kerfTolerance: 0.12,
      apertureRatio: 0,
    },
    kerfBend: {
      pattern: overrides?.kerfPattern ?? 'straight',
      stripCount: overrides?.kerfStrips ?? 4,
      kerfRows: 28,
      kerfCols: 4,
      slitRatio: 0.74,
      curvatureAdaptive: overrides?.kerfAdaptive ?? 0.6,
      bendProgress: 1,
      borderMargin: 0.08,
      seamHoles: true,
      ...KERF_PATTERN_PRESETS.find(p => p.id === overrides?.kerfPattern)?.defaults,
    },
    material: {
      id,
      thickness: MATERIAL_PRESETS[id].defaultThickness,
      bedWidth: 600,
      bedHeight: 400,
    },
  };
}

export const WORKSHOP_RECIPES: DesignState[] = [
  recipe('三爪弧拱 · 自锁模块原型', 'torus', 'selfLock', 'birch', { selfLockPattern: 'tripodShell', selfLockViewMode: 'unit', selfLockU: 6, selfLockV: 4 }),
  recipe('切缝弯木 · 桦木花瓣拱壳', 'torus', 'kerfBend', 'birch', { kerfPattern: 'cross', kerfStrips: 5, kerfAdaptive: 0.65 }),
  recipe('圆角晶格 · 黑胡桃弯木鞍穹', 'saddle', 'kerfBend', 'walnut', { kerfPattern: 'fillet', kerfStrips: 3, kerfAdaptive: 0.55 }),
  recipe('鳞片斜插 · 桦木光影拱门', 'torus', 'interlocking', 'birch', { interlockingPattern: 'staggeredBaffle', lighteningHoles: false }),
  recipe('波浪编织穿榫 · 亚克力双曲屏风', 'saddle', 'interlocking', 'acrylic', { interlockingPattern: 'waveTenon', lighteningHoles: false }),
  recipe('银带回环 · 莫比乌斯蜂巢切折', 'mobius', 'kirigami', 'aluminum', { kirigamiPattern: 'hexCell', kirigamiJoin: 'rivet' }),
  recipe('交织鞍脊 · 胡桃木斜编曲面', 'saddle', 'weaving', 'walnut'),
  recipe('十字星环 · 莫比乌斯自锁壳体', 'mobius', 'selfLock', 'brass', { selfLockPattern: 'crossLattice', selfLockViewMode: 'surface', selfLockU: 10, selfLockV: 3 }),
  recipe('星穹折拱 · 卡纸单元', 'saddle', 'selfLock', 'cardboard', { selfLockPattern: 'origamiStar', selfLockViewMode: 'unit' }),
  recipe('折角星冠 · 卡纸单元', 'torus', 'selfLock', 'cardboard', { selfLockPattern: 'origamiCrown', selfLockViewMode: 'unit' }),
  recipe('折纸拱穹 · 卡纸 X 折跨', 'torus', 'origami', 'cardboard', { origamiPattern: 'xFormSpan' }),
  recipe('环形 V 折灯筒 · 桦木齿榫', 'torus', 'origami', 'birch', { origamiPattern: 'cylindricalV' }),
];

export const DEFAULT_DESIGN_STATE = WORKSHOP_RECIPES[0];
