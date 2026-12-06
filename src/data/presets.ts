import type { DesignState, MaterialId, MaterialPreset, ModuleType, SurfaceConfig, SurfaceType } from '../types/design';

// Representative workshop stock. Bend radii are starting values for coupons at the preset thickness.
export const MATERIAL_PRESETS: Record<MaterialId, MaterialPreset> = {
  aluminum: {
    id: 'aluminum', nameZh: '拉丝铝板', nameEn: 'Brushed aluminum', category: 'metal',
    densityKgM3: 2700, defaultThickness: 1, minBendRadiusMm: 2,
    color: '#BEC7CE', secondaryColor: '#81919D', metalness: 0.92, roughness: 0.34,
    laserNotes: '使用适配铝板的金属激光机。先在同批边料上试折，沿拉丝方向排版，切后倒钝边缘。'
  },
  brass: {
    id: 'brass', nameZh: '黄铜薄板', nameEn: 'Sheet brass', category: 'metal',
    densityKgM3: 8500, defaultThickness: 0.8, minBendRadiusMm: 1.6,
    color: '#C7A05E', secondaryColor: '#8C683C', metalness: 0.91, roughness: 0.33,
    laserNotes: '选用适配高反射黄铜的金属激光机。小样确认孔径和折弯回弹，保留单向打磨纹理。'
  },
  stainless: {
    id: 'stainless', nameZh: '拉丝不锈钢', nameEn: 'Brushed stainless steel', category: 'metal',
    densityKgM3: 7930, defaultThickness: 0.8, minBendRadiusMm: 1.6,
    color: '#ACB4BA', secondaryColor: '#737F87', metalness: 0.96, roughness: 0.29,
    laserNotes: '金属激光切割后清理挂渣与锐边。先用短试条测回弹，再确定折弯机行程。'
  },
  birch: {
    id: 'birch', nameZh: '桦木胶合板', nameEn: 'Birch plywood', category: 'wood',
    densityKgM3: 680, defaultThickness: 3, minBendRadiusMm: 180,
    color: '#DBC398', secondaryColor: '#AC885D', metalness: 0, roughness: 0.68,
    laserNotes: '选激光用胶合板，排版时标记面层纹向。先切槽宽梯尺，用实测板厚确定配合。'
  },
  walnut: {
    id: 'walnut', nameZh: '黑胡桃木皮', nameEn: 'Walnut veneer', category: 'wood',
    densityKgM3: 610, defaultThickness: 0.8, minBendRadiusMm: 45,
    color: '#80563D', secondaryColor: '#513629', metalness: 0, roughness: 0.61,
    laserNotes: '条带长向顺纹排版，孔边避开节疤。夹平木皮后试切，先以同纹向试条测试弯曲半径。'
  },
  cardboard: {
    id: 'cardboard', nameZh: '牛皮卡纸', nameEn: 'Kraft card', category: 'wood',
    densityKgM3: 750, defaultThickness: 0.7, minBendRadiusMm: 1,
    color: '#BF9568', secondaryColor: '#96704F', metalness: 0, roughness: 0.9,
    laserNotes: '浅刻压痕先试折，折线两侧留纸桥。先走刻线再切轮廓，开排烟并全程看护。'
  },
  acrylic: {
    id: 'acrylic', nameZh: '冰透浇铸亚克力', nameEn: 'Cast acrylic', category: 'polymer',
    densityKgM3: 1190, defaultThickness: 3, minBendRadiusMm: 300,
    color: '#A9D9D8', secondaryColor: '#6FADAE', metalness: 0.02, roughness: 0.18, opacity: 0.67,
    laserNotes: '确认板材为 PMMA，使用排烟和适配的 CO₂ 设备。槽配合留量，急弯用热弯试片定型。'
  }
};

interface SurfacePreset {
  type: SurfaceType;
  nameZh: string;
  nameEn: string;
  description: string;
  config: SurfaceConfig;
}

export const SURFACE_PRESETS: SurfacePreset[] = [
  { type: 'mobius', nameZh: '莫比乌斯折带', nameEn: 'Möbius Ribbon', description: '一道银带翻过自身，三处低垂的弧线轻触台面。',
    config: { type: 'mobius', scale: 240, widthRatio: 0.84, heightScale: 1.08, twist: 1, arcSpan: 1, waveAmp: 0.48, waveFreq: 3, baseFlare: 1.16, tiltX: 0 } },
  { type: 'torus', nameZh: '环面拱门', nameEn: 'Torus Arch', description: '剖开圆环，两束敞开的拱脚把光框在中央。',
    config: { type: 'torus', scale: 260, widthRatio: 0.82, heightScale: 1.12, twist: 0.12, arcSpan: 0.5, waveAmp: 0.2, waveFreq: 3, baseFlare: 1.18, tiltX: 0 } },
  { type: 'saddle', nameZh: '双曲鞍壳', nameEn: 'Saddle Canopy', description: '沿一向拱起，向另一向舒展，木纹在鞍脊交汇。',
    config: { type: 'saddle', scale: 235, widthRatio: 0.96, heightScale: 0.87, twist: 0.12, arcSpan: 0.55, waveAmp: 0.12, waveFreq: 2, baseFlare: 1.08, tiltX: 0 } },
  { type: 'waveVault', nameZh: '潮汐波拱', nameEn: 'Wave Vault', description: '并排的拱肋沿潮线起伏，纸脊接住斜射的光。',
    config: { type: 'waveVault', scale: 240, widthRatio: 0.78, heightScale: 1.08, twist: 0.32, arcSpan: 0.58, waveAmp: 0.58, waveFreq: 2, baseFlare: 1.18, tiltX: 0 } },
  { type: 'aiShell', nameZh: '谐波螺亭', nameEn: 'Harmonic Shell', description: '壳缘随螺旋打开，起伏的薄壁围出一座小亭。',
    config: { type: 'aiShell', scale: 195, widthRatio: 1.02, heightScale: 0.94, twist: 0.56, arcSpan: 0.86, waveAmp: 0.56, waveFreq: 3, baseFlare: 1.32, tiltX: 0 } }
];

export const LASER_BED_PRESETS = [
  { nameZh: '良渚桌面机', width: 600, height: 400 },
  { nameZh: '标准工业机', width: 900, height: 600 },
  { nameZh: '大幅面机', width: 1200, height: 900 }
];

function recipe(title: string, type: SurfaceType, module: ModuleType, id: MaterialId): DesignState {
  return {
    title, surface: { ...SURFACE_PRESETS.find(p => p.type === type)!.config }, module,
    kirigami: { uCount: 18, vCount: 6, foldDepth: 5, cutoutRatio: 0.34, foldProgress: 1, addTabs: true },
    interlocking: { xSlices: 11, zSlices: 7, ribDepth: 24, kerfTolerance: 0.15, lighteningHoles: true },
    weaving: { uStrips: 9, vStrips: 11, stripWidth: 12, weaveAmp: 3, pattern: 'bias', rivetDiameter: 2.4 },
    material: { id, thickness: MATERIAL_PRESETS[id].defaultThickness, bedWidth: 600, bedHeight: 400 }
  };
}

export const WORKSHOP_RECIPES: DesignState[] = [
  recipe('银带回环 · 莫比乌斯切折', 'mobius', 'kirigami', 'aluminum'),
  recipe('层拱之间 · 桦木互锁拱门', 'torus', 'interlocking', 'birch'),
  recipe('交织的鞍脊 · 胡桃木斜编', 'saddle', 'weaving', 'walnut'),
  recipe('折潮 · 牛皮纸波拱', 'waveVault', 'kirigami', 'cardboard'),
  recipe('透光螺亭 · 谐波壳互锁', 'aiShell', 'interlocking', 'acrylic')
];

export const DEFAULT_DESIGN_STATE = recipe('银拱 · 拉丝铝互锁构成', 'torus', 'interlocking', 'aluminum');
