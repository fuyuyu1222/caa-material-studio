import { isOrigamiPattern, resolveSelfLockJoinMode } from '../types/design';
import type {
  UnitModelConfig, UnitModelPreset, UnitModelConnectLayout,
  DesignState, OrigamiConfig, OrigamiPattern,
  InterlockingPattern,
  RibbonArchConfig, RibbonArchPattern, RibbonArchFastener, RibbonArchTint, Part3DMeshData,
  PullCutConfig, PullCutPattern, PullCutProfile,
  KerfBendConfig,
  KerfHingeLayout,
  KerfBendZone,
  KerfPattern,
  KerfSheetShape,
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
    laserNotes: '使用金属激光机切割。先用边料试折，顺拉丝方向排版，切后打磨毛边。',
  },
  brass: {
    id: 'brass', nameZh: '黄铜板', nameEn: 'Sheet brass', category: 'metal',
    densityKgM3: 8500, defaultThickness: 0.8, minBendRadiusMm: 1.6,
    color: '#C7A05E', secondaryColor: '#8C683C', metalness: 0.91, roughness: 0.33,
    laserNotes: '选用适配黄铜的金属激光机。先做小样确认孔径和回弹，保持单向纹理。',
  },
  stainless: {
    id: 'stainless', nameZh: '不锈钢', nameEn: 'Brushed stainless steel', category: 'metal',
    densityKgM3: 7930, defaultThickness: 0.8, minBendRadiusMm: 1.6,
    color: '#ACB4BA', secondaryColor: '#737F87', metalness: 0.96, roughness: 0.29,
    laserNotes: '金属激光切割后清理挂渣与利边。先用短试条测回弹再折弯。',
  },
  birch: {
    id: 'birch', nameZh: '桦木板', nameEn: 'Birch plywood', category: 'wood',
    densityKgM3: 680, defaultThickness: 3, minBendRadiusMm: 180,
    color: '#DBC398', secondaryColor: '#AC885D', metalness: 0, roughness: 0.68,
    laserNotes: '选用激光胶合板，排版时留意木纹方向。先试切槽宽再整版加工。',
  },
  basswood: {
    id: 'basswood', nameZh: '椴木板', nameEn: 'Basswood', category: 'wood',
    densityKgM3: 420, defaultThickness: 3, minBendRadiusMm: 180,
    color: '#E3CA9E', secondaryColor: '#C2A47D', metalness: 0, roughness: 0.72,
    laserNotes: '测量实际板厚，在边料上试切一对拼齿，确认配合后再切整板。',
  },
  polypropylene: {
    id: 'polypropylene', nameZh: '聚丙烯薄片', nameEn: 'Polypropylene', category: 'polymer',
    densityKgM3: 910, defaultThickness: 0.8, minBendRadiusMm: 2,
    color: '#D6DCDD', secondaryColor: '#A8B5B8', metalness: 0, roughness: 0.53,
    laserNotes: '先在同厚边料上试压痕，反复折展，确认折线连续。',
  },
  walnut: {
    id: 'walnut', nameZh: '胡桃木', nameEn: 'Walnut veneer', category: 'wood',
    densityKgM3: 610, defaultThickness: 0.8, minBendRadiusMm: 45,
    color: '#80563D', secondaryColor: '#513629', metalness: 0, roughness: 0.61,
    laserNotes: '木片顺纹排版，开孔避开木结。压平木皮后先切试条测试弯曲半径。',
  },
  cardboard: {
    id: 'cardboard', nameZh: '牛皮卡纸', nameEn: 'Kraft card', category: 'wood',
    densityKgM3: 750, defaultThickness: 0.7, minBendRadiusMm: 1,
    color: '#BF9568', secondaryColor: '#96704F', metalness: 0, roughness: 0.9,
    laserNotes: '先用边料测试折痕深浅，先走折痕再切外框，开启排烟。',
  },
  acrylic: {
    id: 'acrylic', nameZh: '亚克力', nameEn: 'Cast acrylic', category: 'polymer',
    densityKgM3: 1190, defaultThickness: 3, minBendRadiusMm: 300,
    color: '#A9D9D8', secondaryColor: '#6FADAE', metalness: 0.02, roughness: 0.18, opacity: 0.72,
    laserNotes: '确认板材为 PMMA 并开启排烟。卡槽适当留余量，急弯建议热弯定型。',
  },
};

export function createDefaultControlPoints(type: SurfaceType): SurfaceControlPoint[] {
  if (type === 'mobius') {
    return [
      { id: 'P1', label: '上弧 1', u: 0.08, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.22 },
      { id: 'P2', label: '外边 2', u: 0.25, v: 0.78, dx: 0, dy: 0, dz: 0, radius: 0.22 },
      { id: 'P3', label: '上弧 3', u: 0.42, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.22 },
      { id: 'P4', label: '内边 4', u: 0.58, v: 0.22, dx: 0, dy: 0, dz: 0, radius: 0.22 },
      { id: 'P5', label: '上弧 5', u: 0.75, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.22 },
      { id: 'P6', label: '外边 6', u: 0.92, v: 0.78, dx: 0, dy: 0, dz: 0, radius: 0.22 },
    ];
  }
  if (type === 'torus') {
    return [
      { id: 'P1', label: '左脚', u: 0.1, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.24 },
      { id: 'P2', label: '左肩', u: 0.28, v: 0.25, dx: 0, dy: 0, dz: 0, radius: 0.24 },
      { id: 'P3', label: '顶前', u: 0.5, v: 0.2, dx: 0, dy: 0, dz: 0, radius: 0.24 },
      { id: 'P4', label: '顶后', u: 0.5, v: 0.75, dx: 0, dy: 0, dz: 0, radius: 0.24 },
      { id: 'P5', label: '右肩', u: 0.72, v: 0.25, dx: 0, dy: 0, dz: 0, radius: 0.24 },
      { id: 'P6', label: '右脚', u: 0.9, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.24 },
    ];
  }
  return [
    { id: 'P1', label: '左端', u: 0.12, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.28 },
    { id: 'P2', label: '前角', u: 0.5, v: 0.12, dx: 0, dy: 0, dz: 0, radius: 0.28 },
    { id: 'P3', label: '中左', u: 0.34, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.26 },
    { id: 'P4', label: '中右', u: 0.66, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.26 },
    { id: 'P5', label: '后角', u: 0.5, v: 0.88, dx: 0, dy: 0, dz: 0, radius: 0.28 },
    { id: 'P6', label: '右端', u: 0.88, v: 0.5, dx: 0, dy: 0, dz: 0, radius: 0.28 },
  ];
}

export interface SurfacePreset {
  type: SurfaceType;
  nameZh: string;
  nameEn: string;
  description: string;
  config: SurfaceConfig;
}

export const ORIGAMI_SURFACE_NAMES: Record<SurfaceType, string> = {
  mobius: '莫比乌斯环', torus: '拱门环面', saddle: '双曲马鞍面',
};

export const SURFACE_PRESETS: SurfacePreset[] = [
  {
    type: 'mobius',
    nameZh: '莫比乌斯环',
    nameEn: 'Möbius Ribbon',
    description: '扭转一圈后首尾相连的立体环带，自然落点支撑。',
    config: {
      type: 'mobius', scale: 240, widthRatio: 0.84, heightScale: 1.08,
      twist: 1, arcSpan: 1, waveAmp: 0.42, waveFreq: 3, baseFlare: 1.16, tiltX: 0,
      controlPoints: createDefaultControlPoints('mobius'),
    },
  },
  {
    type: 'torus',
    nameZh: '圆环拱门',
    nameEn: 'Torus Arch',
    description: '像彩虹拱门一样的立体拱壳，中间敞开透光。',
    config: {
      type: 'torus', scale: 260, widthRatio: 0.82, heightScale: 1.12,
      twist: 0.12, arcSpan: 0.52, waveAmp: 0.18, waveFreq: 3, baseFlare: 1.18, tiltX: 0,
      controlPoints: createDefaultControlPoints('torus'),
    },
  },
  {
    type: 'saddle',
    nameZh: '马鞍曲面',
    nameEn: 'Hyperbolic Saddle',
    description: '像马鞍一样的弧面，一边拱起承重、一边向外舒展。',
    config: {
      type: 'saddle', scale: 245, widthRatio: 0.96, heightScale: 0.9,
      twist: 0.12, arcSpan: 0.55, waveAmp: 0.12, waveFreq: 2, baseFlare: 1.1, tiltX: 0,
      controlPoints: createDefaultControlPoints('saddle'),
    },
  },
];

export const KIRIGAMI_CUTOUT_PRESETS: Array<{ id: KirigamiCutoutPattern; nameZh: string; nameEn: string }> = [
  { id: 'diamond', nameZh: '菱形开孔', nameEn: 'Diamond' },
  { id: 'slitLattice', nameZh: '拉花切缝', nameEn: 'Auxetic Slit' },
  { id: 'hexCell', nameZh: '六角蜂巢', nameEn: 'Hex Cell' },
  { id: 'chevron', nameZh: '百叶开窗', nameEn: 'Louver' },
];

export const INTERLOCKING_PATTERN_PRESETS: Array<{ id: InterlockingPattern; nameZh: string; nameEn: string }> = [
  { id: 'waffle', nameZh: '十字格栅', nameEn: 'Orthogonal Waffle' },
  { id: 'diagrid', nameZh: '斜交菱格', nameEn: 'Diagrid Waffle' },
  { id: 'staggeredBaffle', nameZh: '鱼鳞斜插', nameEn: 'Shingle Scales' },
  { id: 'waveTenon', nameZh: '波浪穿插', nameEn: 'Wave Weave Tenon' },
];

export const SELFLOCK_JOIN_PRESETS: Array<{ id: SelfLockJoinMode; nameZh: string; nameEn: string }> = [
  { id: 'slot', nameZh: '卡槽互锁', nameEn: 'Slot Lock' },
  { id: 'pinch', nameZh: '金属夹扣', nameEn: 'Metal Pinch' },
  { id: 'cord', nameZh: '绳索绑扎', nameEn: 'Cord Lace' },
  { id: 'rivet', nameZh: '铆钉固定', nameEn: 'Brass Rivet' },
];

export const KIRIGAMI_JOIN_PRESETS: Array<{ id: KirigamiJoinMode; nameZh: string; nameEn: string }> = [
  { id: 'tabSlot', nameZh: '插舌卡槽', nameEn: 'Tab & Slot' },
  { id: 'pinch', nameZh: '金属夹扣', nameEn: 'Metal Pinch' },
  { id: 'rivet', nameZh: '铆钉固定', nameEn: 'Rivet Lap' },
  { id: 'cord', nameZh: '穿绳绑扎', nameEn: 'Cord Stitch' },
  { id: 'glueTab', nameZh: '胶水粘边', nameEn: 'Glue Tab' },
];

export const SELFLOCK_PATTERN_PRESETS: Array<{ id: SelfLockPattern; nameZh: string; nameEn: string }> = [
  { id: 'tripodShell', nameZh: '三爪拱片', nameEn: 'Tripod Shell' },
  { id: 'crossLattice', nameZh: '十字星片', nameEn: 'Cross Lock' },
  { id: 'origamiStar', nameZh: '星形折拱', nameEn: 'Star Origami' },
  { id: 'origamiCrown', nameZh: '折角星冠', nameEn: 'Crown Origami' },
];

export const ORIGAMI_PATTERN_PRESETS: { id: OrigamiPattern; nameZh: string; nameEn: string; code: string; defaults: Partial<OrigamiConfig> }[] = [
  { id: 'vFoldSpan', nameZh: 'V 折拱形', nameEn: 'V-Fold Span', code: '5.2',
    defaults: { cols: 10, rows: 2, pleatAngle: 90, sheetWidth: 260, sheetHeight: 220, foldProgress: 0.78, curvature: 0.5 } },
  { id: 'xFormSpan', nameZh: 'X 折圆拱', nameEn: 'X-Form Span', code: '5.1',
    defaults: { cols: 8, rows: 6, pleatAngle: 90, sheetWidth: 260, sheetHeight: 260, foldProgress: 0.78, curvature: 0.5 } },
  { id: 'cylindricalV', nameZh: '环形折筒', nameEn: 'Cylindrical V', code: '4.6',
    defaults: { cols: 24, rows: 2, pleatAngle: 78, sheetWidth: 420, sheetHeight: 150, foldProgress: 0.85, curvature: 0.8 } },
  { id: 'knifePleat', nameZh: '折叠扇翼', nameEn: 'Knife Pleats', code: '3.2.2',
    defaults: { cols: 12, rows: 1, pleatAngle: 75, sheetWidth: 280, sheetHeight: 140, foldProgress: 0.82, curvature: 0.75, knifeVariant: 'centerFan' } },
  { id: 'gatheredAccordion', nameZh: '风琴折囊', nameEn: 'Gathered Pod', code: '3.2.1',
    defaults: { cols: 16, rows: 1, pleatAngle: 80, sheetWidth: 260, sheetHeight: 220, foldProgress: 0.85, curvature: 0.85 } },
  { id: 'spiralPleat', nameZh: '螺旋折带', nameEn: 'Spiral Pleat', code: '3.1.1',
    defaults: { cols: 18, rows: 1, pleatAngle: 68, sheetWidth: 340, sheetHeight: 90, foldProgress: 0.78, curvature: 0.5 } },
  { id: 'glideChevron', nameZh: '波纹折面', nameEn: 'Glide Chevron', code: '1.2.4_2',
    defaults: { cols: 8, rows: 6, pleatAngle: 62, sheetWidth: 260, sheetHeight: 240, foldProgress: 0.75, curvature: 0.45 } },
  { id: 'waterbomb', nameZh: '水雷折纸', nameEn: 'Waterbomb', code: '1.2.4_1',
    defaults: { cols: 8, rows: 5, pleatAngle: 90, sheetWidth: 280, sheetHeight: 210, foldProgress: 0.78, curvature: 0.75 } },
];

export const ORIGAMI_KNIFE_VARIANTS = [
  { id: 'centerFan', code: '3.2.2_1', nameZh: '扇形收口', nameEn: 'Center Fan' },
  { id: 'edgeSpiral', code: '3.2.2_2', nameZh: '螺旋阶梯', nameEn: 'Edge Spiral' },
  { id: 'bowtie', code: '3.2.2_3', nameZh: '对称蝶翼', nameEn: 'Mirrored Bowtie' },
  { id: 'edgeWave', code: '3.2.2_4', nameZh: '对称波浪', nameEn: 'Mirrored Wave' },
] as const;

export const ORIGAMI_HINGE_PRESETS = [
  { id: 'auto', nameZh: '自动选择', nameEn: 'Auto ≤1.5mm' },
  { id: 'scoreCrease', nameZh: '激光折痕', nameEn: 'Score Crease' },
  { id: 'fingerJoint', nameZh: '齿形拼插', nameEn: 'Finger Joint' },
  { id: 'edgeLace', nameZh: '打孔穿线', nameEn: 'Edge Lacing' },
  { id: 'metalFold', nameZh: '金属折叠', nameEn: 'Dot-Dash Fold' },
] as const;

export const KERF_HINGE_LAYOUT_PRESETS: {id:KerfHingeLayout; nameZh:string; noteZh:string}[] = [
  {id:'staggeredGrid',nameZh:'交错铰接网',noteZh:'视频同款 · 四角动网'},
  {id:'chain',nameZh:'铰接折扇链',noteZh:'首尾连动'},
  {id:'ring',nameZh:'星形辐射环',noteZh:'环形开合'},
  {id:'customSnap',nameZh:'逐个点选铰接',noteZh:'点选 3D 端口自由搭'},
];

export const KERF_SHEET_SHAPE_PRESETS: Array<{ id: Exclude<KerfSheetShape, 'custom'>; nameZh: string; nameEn: string }> = [
  { id: 'rect', nameZh: '矩形板', nameEn: 'Rectangle' },
  { id: 'rounded', nameZh: '圆角板', nameEn: 'Rounded' },
  { id: 'arch', nameZh: '拱形板', nameEn: 'Arch' },
];

export const KERF_PATTERN_PRESETS: Array<{
  id: KerfPattern;
  nameZh: string;
  nameEn: string;
  flexLabel: string;
  noteZh: string;
  defaults?: Partial<KerfBendConfig>;
}> = [
  {
    id: 'straight', nameZh: '直线切缝', nameEn: 'Straight', flexLabel: '经典好弯',
    noteZh: '最常用的交错直线切缝，好切、不易断，适合大多数弧面。',
    defaults: { kerfRows: 22, kerfCols: 5, slitRatio: 0.74 },
  },
  {
    id: 'wave', nameZh: '波浪切缝', nameEn: 'Wave', flexLabel: '柔韧顺滑',
    noteZh: '错位 S 形波浪切口，单向弯曲很柔软，侧面光影柔和。',
    defaults: { kerfRows: 20, kerfCols: 5, slitRatio: 0.74 },
  },
  {
    id: 'cross', nameZh: '十字切缝', nameEn: 'Cross', flexLabel: '最柔软',
    noteZh: '6 种纹样中最柔软的一种，急弯不易断，薄板还能微幅斜弯。',
    defaults: { kerfRows: 22, kerfCols: 5, slitRatio: 0.78 },
  },
  {
    id: 'fillet', nameZh: '圆角水滴', nameEn: 'Fillet', flexLabel: '防开裂',
    noteZh: '把尖角改成圆弧水滴孔，减少裂口，适合脆木板和亚克力。',
    defaults: { kerfRows: 20, kerfCols: 5, slitRatio: 0.72 },
  },
  {
    id: 'beehive', nameZh: '六角蜂巢', nameEn: 'Beehive', flexLabel: '缓弯透光',
    noteZh: '六角开孔加外圈断缝，弯曲幅度较小，适合缓弯透光灯罩。',
    defaults: { kerfRows: 18, kerfCols: 4, slitRatio: 0.70 },
  },
  {
    id: 'bastian', nameZh: '三角切缝', nameEn: 'Bastian', flexLabel: '几何肌理',
    noteZh: '嵌套三角断口纹样，弯折时呈现独特的几何弹性肌理。',
    defaults: { kerfRows: 18, kerfCols: 4, slitRatio: 0.72 },
  },
];

export const LASER_BED_PRESETS = [
  { nameZh: '桌面机', width: 600, height: 400 },
  { nameZh: '标准机', width: 900, height: 600 },
  { nameZh: '大幅面', width: 1200, height: 900 },
];

export const RIM_THREAD_COLORS = {红:'#C43D24',蓝:'#2546F0',绿:'#0D8060',黄:'#E5A11D',黑:'#202124',白:'#FFFFFF'} as const;
export const maxRimThreadMm=(hole:number)=>Math.min(4,(Math.floor(hole*10)-2)/10);

export const PULLCUT_PATTERN_PRESETS: {
  id: PullCutPattern; nameZh: string; nameEn: string; tagZh: string; noteZh: string; defaults: Partial<PullCutConfig>;
}[] = [
  { id: 'concentricCircle', nameZh: '同心圆拉花', nameEn: 'Concentric', tagZh: '环带', noteZh: '相邻圆环错开半格，提起中心形成透光穹顶。', defaults: { ringCount: 10, bridgesPerRing: 8, profileShape: 'dome' } },
  { id: 'polygonRing', nameZh: '多边环拉花', nameEn: 'Polygon', tagZh: '折角', noteZh: '沿多边形逐圈切开，保留清晰的转角。', defaults: { polygonSides: 6, bridgesPerRing: 6 } },
  { id: 'spiralCut', nameZh: '螺旋拉花', nameEn: 'Spiral', tagZh: '单线', noteZh: '一条连续螺线连接中心和外圈，形成弹簧状灯罩。', defaults: { ringCount: 10, profileShape: 'lantern' } },
  { id: 'petalWave', nameZh: '花瓣波浪拉花', nameEn: 'Petal wave', tagZh: '花缘', noteZh: '花瓣边缘随环带逐层起伏。', defaults: { bridgesPerRing: 8, profileShape: 'dome' } },
  { id: 'linearGrid', nameZh: '菱格拉花', nameEn: 'Linear grid', tagZh: '矩形', noteZh: '平行切缝交错排列，固定两端后提起中排。', defaults: { ringCount: 11, bridgesPerRing: 6, profileShape: 'dome' } },
];

export const PULLCUT_PROFILE_PRESETS: { id: PullCutProfile; nameZh: string }[] = [
  { id: 'dome', nameZh: '穹顶' }, { id: 'cone', nameZh: '尖塔' }, { id: 'lantern', nameZh: '灯笼' },
  { id: 'funnel', nameZh: '漏斗' }, { id: 'wave', nameZh: '波浪' },
];

export function pullCutName(c: PullCutConfig) {
  return c.sourceMode === 'custom' ? c.customPattern?.name ?? '待导入拉花图纸'
    : PULLCUT_PATTERN_PRESETS.find(p => p.id === c.pattern)!.nameZh;
}

const tunnelDefaults = {
  layerCount: 7, waveCount: 5, waveAmp: 13, innerRadius: 44, layerSpacing: 12,
  axialStep: 12, layerShiftY: 1, layerTwistDeg: 9, profileSwell: -.38,
};

export const RIBBON_ARCH_PATTERN_PRESETS: {
  id: RibbonArchPattern; nameZh: string; nameEn: string; defaults: Partial<RibbonArchConfig>;
}[] = [
  { id: 'helicalTunnel', nameZh: '错位螺旋拱筒', nameEn: 'Helical tunnel', defaults: tunnelDefaults },
  { id: 'concentricRosette', nameZh: '平面波浪花环', nameEn: 'Concentric rosette',
    defaults: { layerCount: 5, waveCount: 7, waveAmp: 21, innerRadius: 38, layerSpacing: 19,
      axialStep: 0, layerShiftY: 0, layerTwistDeg: 0, profileSwell: .2 } },
  { id: 'archedCanopy', nameZh: '层叠波浪拱壳', nameEn: 'Arched canopy',
    defaults: { layerCount: 6, waveCount: 5, waveAmp: 15, innerRadius: 69, layerSpacing: 14,
      axialStep: 10, layerShiftY: 2, layerTwistDeg: 5, profileSwell: .16, archSpanDeg: 185 } },
  { id: 'spiralRibbon', nameZh: '连续螺旋波带', nameEn: 'Spiral ribbon',
    defaults: { layerCount: 4, waveCount: 6, waveAmp: 18, innerRadius: 40, layerSpacing: 18,
      axialStep: 0, layerShiftY: 0, layerTwistDeg: 0, profileSwell: .12 } },
];

export const RIBBON_ARCH_FASTENER_PRESETS: {
  id: RibbonArchFastener; nameZh: string; nameEn: string; size: number;
}[] = [
  { id: 'staple', nameZh: '订书钉', nameEn: 'Staple', size: 9 },
  { id: 'rivet', nameZh: '铆钉', nameEn: 'Rivet', size: 2.4 },
  { id: 'cord', nameZh: '穿线', nameEn: 'Cord', size: 2 },
];

export const RIBBON_FILM_FINISH = { metalness: .04, roughness: .22, opacity: .50 };

export function isRibbonFilm(part: Pick<Part3DMeshData, 'group' | 'accentTint' | 'geometry'>) {
  return part.group === 'STRIP' && !!part.accentTint && !!part.geometry.userData.ribbonRadius;
}

export const RIBBON_ARCH_TINT_PRESETS: {
  id: RibbonArchTint; nameZh: string; nameEn: string; color?: string;
}[] = [
  { id: 'neonLime', nameZh: '荧光绿', nameEn: 'Neon lime', color: '#86E610' },
  { id: 'material', nameZh: '跟随材料', nameEn: 'Material' },
  { id: 'cyanGlass', nameZh: '冰蓝', nameEn: 'Cyan glass', color: '#32C9E3' },
  { id: 'amberFilm', nameZh: '琥珀', nameEn: 'Amber', color: '#FFAA26' },
  { id: 'magentaFilm', nameZh: '玫红', nameEn: 'Magenta', color: '#F14293' },
];

export function ribbonArchName(c: RibbonArchConfig) {
  return RIBBON_ARCH_PATTERN_PRESETS.find(p => p.id === c.pattern)!.nameZh;
}

export const UNIT_MODEL_PRESETS: { id: UnitModelPreset; nameZh: string; nameEn: string }[] = [
  { id: 'archedShell', nameZh: '拱形瓦片', nameEn: 'Arched Shell' },
  { id: 'octaPod', nameZh: '切角八面体', nameEn: 'Truncated Octahedron' },
  { id: 'tetArch', nameZh: '四面折壳', nameEn: 'Folded Pavilion' },
  { id: 'starBlock', nameZh: '星形联块', nameEn: 'Star Block' },
];

export const UNIT_MODEL_CONNECT_LAYOUTS: {
  id: UnitModelConnectLayout; nameZh: string; nameEn: string; noteZh: string; noteEn: string;
}[] = [
  { id: 'staggeredGrid', nameZh: '交错动网', nameEn: 'Staggered Grid',
    noteZh: '四角以销轴相连，相邻单元交替转动。', noteEn: 'Neighboring units counter-rotate on four corner pivots.' },
  { id: 'chain', nameZh: '连动折链', nameEn: 'Kinetic Chain',
    noteZh: '首尾依次连接，关节交替转动。', noteEn: 'Link units end to end with alternating joint angles.' },
  { id: 'ring', nameZh: '星形辐射环', nameEn: 'Radial Ring',
    noteZh: '等长弦首尾闭合，调节开口或翻转角。', noteEn: 'Close equal chords into a ring and adjust aperture or roll.' },
  { id: 'hingeStrip', nameZh: '双点铰接延伸', nameEn: 'Two-Point Hinge',
    noteZh: '两点共轴成铰链，连续延伸并调节折角。', noteEn: 'Extend units along two-point hinges with adjustable fold angle.' },
  { id: 'snap', nameZh: '逐个点选搭接', nameEn: 'Snap Assembly',
    noteZh: '选择空闲端口逐件搭接，最多 48 件。', noteEn: 'Attach up to 48 units at available ports.' },
];

export const PULLCUT_CONNECT_LAYOUTS: typeof UNIT_MODEL_CONNECT_LAYOUTS = [
  { id: 'rimPair', nameZh: '双片外圈对接', nameEn: 'Rim to rim',
    noteZh: '两片开口相向，可沿外圈穿线。', noteEn: 'Align the two open rims and optionally lace them together.' },
  ...UNIT_MODEL_CONNECT_LAYOUTS,
];

function recipe(
  title: string,
  type: SurfaceType,
  module: ModuleType,
  id: MaterialId,
  overrides?: {
    unitModel?: Partial<UnitModelConfig>;
    pullCut?: Partial<PullCutConfig>;
    ribbonArch?: Partial<RibbonArchConfig>;
    thickness?: number;
    origamiPattern?: OrigamiPattern;
    origamiHinge?: OrigamiConfig['hingeMode'];
    kerf?: Partial<KerfBendConfig>;
    kerfPattern?: KerfPattern;
    kerfSheetShape?: Exclude<KerfSheetShape, 'custom'>;
    kerfWidth?: number;
    kerfHeight?: number;
    kerfZones?: KerfBendZone[];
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
  const defaultZones: KerfBendZone[] = [
    { id: 'Z1', centerX: 0.5, centerY: 0.5, angleDeg: 0, zoneWidth: 0.52, bendAngleDeg: 145 },
  ];
  return {
    title,
    surface: {
      ...preset.config,
      controlPoints: preset.config.controlPoints.map((cp) => ({ ...cp })),
    },
    module,
    origami: {
      pattern: overrides?.origamiPattern ?? 'vFoldSpan', hingeMode: overrides?.origamiHinge ?? 'auto', knifeVariant: 'centerFan',
      fingerTeeth: 5, kerfTolerance: 0.12, cols: 10, rows: 2, pleatAngle: 90,
      laceHoleMm: 2.4, lacePitchMm: 10, laceInsetMm: 3.5, showLacing: true,
      foldDotMm: 1, foldDashMm: 5, foldBridgeMm: 1.5,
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
    unitModel: {
      sourceMode: 'preset', preset: 'archedShell', targetSizeMm: 90, orientation: 'orig',
      unitRotateX: 0, unitRotateY: 0, unitRotateZ: 0,
      assemblyMode: 'single', connectLayout: 'staggeredGrid', connectorKind: 'face',
      hingeMode: 'curve', hingePairIndex: 0,
      hingeCols: 1, hingeColAngleDeg: 0, hingeColSide: 1,
      connectionPorts: [], surfaceCols: 8, surfaceRows: 3, surfaceUnitScale: 1,
      gridRows: 2, gridCols: 3, chainCount: 6, pivotMotionDeg: 22, snappedUnits: [], showPins: true,
      ...overrides?.unitModel,
    },
    ribbonArch: {
      pattern: 'helicalTunnel', ...tunnelDefaults, stripWidth: 20, maxStripLength: 420, archSpanDeg: 185,
      spliceOverlapMm: 18, fastenerMode: 'staple', fastenerSizeMm: 9, tint: 'neonLime', showFasteners: true,
      ...RIBBON_ARCH_PATTERN_PRESETS.find(p => p.id === overrides?.ribbonArch?.pattern)?.defaults,
      ...overrides?.ribbonArch,
    },
    pullCut: {
      assemblyMode: 'single', connectLayout: 'staggeredGrid', connectorKind: 'point',
      hingeMode: 'curve', hingePairIndex: 0, hingeCols: 1, hingeColAngleDeg: 0, hingeColSide: 1,
      connectionPorts: [], gridRows: 2, gridCols: 3, chainCount: 6, pivotMotionDeg: 45,
      snappedUnits: [], showPins: false,
      sourceMode: 'preset', pattern: 'concentricCircle', polygonSides: 6, sheetDiameter: 200,
      ringCount: 10, bridgesPerRing: 8, bridgeRatio: .08, innerHoleRatio: .1,
      pullProgress: .78, pullHeight: 130, profileShape: 'dome', twistDeg: 0,
      pullMode: 'liftCenter', pullOffsetX: 0, pullOffsetY: 0, controlPoints: [],
      rimLacing: true, rimHoleMm: 1.6, rimPitchMm: 15, rimInsetMm: 3,
      showRimThread: true, rimThreadMm: 1, rimThreadColor: RIM_THREAD_COLORS.红,
      ...overrides?.pullCut,
    },
    kerfBend: {
      pattern: overrides?.kerfPattern ?? 'straight',
      sheetShape: overrides?.kerfSheetShape ?? 'rect',
      sheetWidth: overrides?.kerfWidth ?? 300,
      sheetHeight: overrides?.kerfHeight ?? 160,
      zones: (overrides?.kerfZones ?? defaultZones).map((z) => ({ ...z })),
      kerfRows: 22,
      kerfCols: 5,
      slitRatio: 0.74,
      bendProgress: 1,
      edgeMarginMm: 4,
      ...KERF_PATTERN_PRESETS.find(p => p.id === overrides?.kerfPattern)?.defaults,
      ...overrides?.kerf,
    },
    material: {
      id,
      thickness: overrides?.thickness ?? MATERIAL_PRESETS[id].defaultThickness,
      bedWidth: 600,
      bedHeight: 400,
    },
  };
}

export const PULLCUT_RIM_EXAMPLE = recipe('拉花组合 · 双片外圈对接', 'torus', 'pullCut', 'cardboard', {
  thickness: .5, pullCut: { assemblyMode: 'connect', connectLayout: 'rimPair', ringCount: 13,
    bridgesPerRing: 6, pullHeight: 132, pullProgress: .9, pivotMotionDeg: 0 },
});

export const RIBBON_ARCH_TUNNEL_EXAMPLE = recipe('弯带叠拱 · 荧光螺旋拱筒', 'torus', 'ribbonArch', 'acrylic', {
  thickness: .5, ribbonArch: { pattern: 'helicalTunnel' },
});
export const RIBBON_ARCH_ROSETTE_EXAMPLE = recipe('弯带叠拱 · 平面波浪花环', 'torus', 'ribbonArch', 'acrylic', {
  thickness: .5, ribbonArch: { pattern: 'concentricRosette' },
});
export const RIBBON_ARCH_CANOPY_EXAMPLE = recipe('弯带叠拱 · 条带层叠拱壳', 'torus', 'ribbonArch', 'polypropylene', {
  thickness: .6, ribbonArch: { pattern: 'archedCanopy', fastenerMode: 'rivet', fastenerSizeMm: 2.4, tint: 'material' },
});

export const WORKSHOP_RECIPES: DesignState[] = [
  recipe('三爪拼片 · 桦木单件', 'torus', 'selfLock', 'birch', { selfLockPattern: 'tripodShell', selfLockViewMode: 'unit', selfLockU: 6, selfLockV: 4 }),
  RIBBON_ARCH_TUNNEL_EXAMPLE, RIBBON_ARCH_ROSETTE_EXAMPLE, RIBBON_ARCH_CANOPY_EXAMPLE,
  recipe('单元构成 · 莫比乌斯拱壳', 'mobius', 'unitModel', 'aluminum', {
    unitModel: { preset: 'archedShell', assemblyMode: 'surface', connectorKind: 'face', surfaceCols: 8, surfaceRows: 3 },
  }),
  recipe('单元构成 · 可动星环', 'torus', 'unitModel', 'brass', {
    unitModel: { preset: 'octaPod', assemblyMode: 'connect', connectLayout: 'staggeredGrid', connectorKind: 'point',
      gridRows: 2, gridCols: 3, pivotMotionDeg: 22 },
  }),
  recipe('同心圆拉花 · 牛皮卡纸', 'torus', 'pullCut', 'cardboard', { thickness: .7 }),
  recipe('螺旋拉花 · 聚丙烯灯罩', 'torus', 'pullCut', 'polypropylene', {
    thickness: .8, pullCut: { pattern: 'spiralCut', sheetDiameter: 220, pullHeight: 150, profileShape: 'lantern' },
  }),
  recipe('拉花组合 · 六片辐射环', 'torus', 'pullCut', 'cardboard', {
    thickness: .7, pullCut: { assemblyMode: 'connect', connectLayout: 'ring', chainCount: 6, pivotMotionDeg: 0 },
  }),
  PULLCUT_RIM_EXAMPLE,
  recipe('铰接弯板 · 可动金属壳', 'torus', 'kerfBend', 'aluminum', {
    thickness: 1, kerfPattern:'cross', kerfSheetShape:'rounded', kerfWidth:160, kerfHeight:110,
    kerfZones:[{id:'Z1',centerX:.5,centerY:.5,angleDeg:0,zoneWidth:.56,bendAngleDeg:135}],
    kerf:{assemblyMode:'hinge',hingeLayout:'staggeredGrid',gridRows:2,gridCols:3,pivotMotionDeg:24,rivetHoleMm:3.2,
      connectionPoints:[{id:'J1',x:.09,y:.09},{id:'J2',x:.91,y:.09},{id:'J3',x:.91,y:.91},{id:'J4',x:.09,y:.91}]},
  }),
  recipe('切缝弯板 · 整板桦木拱', 'torus', 'kerfBend', 'birch', {
    kerfPattern: 'cross',
    kerfSheetShape: 'rect',
    kerfWidth: 300,
    kerfHeight: 160,
    kerfZones: [{ id: 'Z1', centerX: 0.5, centerY: 0.5, angleDeg: 0, zoneWidth: 0.52, bendAngleDeg: 145 }],
  }),
  recipe('圆角切缝 · 胡桃木双弯座', 'saddle', 'kerfBend', 'walnut', {
    kerfPattern: 'fillet',
    kerfSheetShape: 'rounded',
    kerfWidth: 320,
    kerfHeight: 160,
    kerfZones: [
      { id: 'Z1', centerX: 0.3, centerY: 0.5, angleDeg: 0, zoneWidth: 0.25, bendAngleDeg: 95 },
      { id: 'Z2', centerX: 0.7, centerY: 0.5, angleDeg: 0, zoneWidth: 0.25, bendAngleDeg: 95 },
    ],
  }),
  recipe('鱼鳞斜插 · 桦木拱门', 'torus', 'interlocking', 'birch', { interlockingPattern: 'staggeredBaffle', lighteningHoles: false }),
  recipe('波浪穿插 · 亚克力马鞍', 'saddle', 'interlocking', 'acrylic', { interlockingPattern: 'waveTenon', lighteningHoles: false }),
  recipe('蜂巢切折 · 铝板莫比乌斯环', 'mobius', 'kirigami', 'aluminum', { kirigamiPattern: 'hexCell', kirigamiJoin: 'rivet' }),
  recipe('斜向编织 · 胡桃木马鞍', 'saddle', 'weaving', 'walnut'),
  recipe('十字星片 · 黄铜莫比乌斯环', 'mobius', 'selfLock', 'brass', { selfLockPattern: 'crossLattice', selfLockViewMode: 'surface', selfLockU: 10, selfLockV: 3 }),
  recipe('星形折拱 · 卡纸单件', 'saddle', 'selfLock', 'cardboard', { selfLockPattern: 'origamiStar', selfLockViewMode: 'unit' }),
  recipe('折角星冠 · 卡纸单件', 'torus', 'selfLock', 'cardboard', { selfLockPattern: 'origamiCrown', selfLockViewMode: 'unit' }),
  recipe('X 折圆拱 · 卡纸折纸', 'torus', 'origami', 'cardboard', { origamiPattern: 'xFormSpan' }),
  recipe('环形折筒 · 桦木拼插', 'torus', 'origami', 'birch', { origamiPattern: 'cylindricalV' }),
  recipe('V 折拱形 · 桦木打孔穿线', 'torus', 'origami', 'birch', { origamiPattern: 'vFoldSpan', origamiHinge: 'edgeLace' }),
  recipe('V 折拱形 · 铝板点划折痕', 'torus', 'origami', 'aluminum', { origamiPattern: 'vFoldSpan', origamiHinge: 'metalFold' }),
];

export const QUICK_RECIPES = WORKSHOP_RECIPES;
export const DEFAULT_DESIGN_STATE = WORKSHOP_RECIPES[0];
