import { MathUtils } from 'three';
import { DEFAULT_DESIGN_STATE, SURFACE_PRESETS } from '../data/presets';
import type { DeepPartial, DesignState, ModuleType, SurfaceType } from '../types/design';
import type { XRAnchorTransform } from './types';

export const toolModes = [
  { id: 'grab-part', label: '抓取零件' }, { id: 'sculpt', label: '曲面变形' },
  { id: 'move-model', label: '移动旋转' }, { id: 'frame-desk', label: '框定桌面' },
] as const;

export const modules = [
  ['selfLock', '自锁'], ['interlocking', '插接'], ['kirigami', '折切'],
  ['weaving', '编织'], ['origami', '折纸'], ['kerfBend', '切缝'],
  ['pullCut', '拉花'], ['unitModel', '单元'], ['ribbonArch', '叠拱'],
] as const;
export const surfaces = [['mobius', '莫比乌斯'], ['torus', '圆环拱'], ['saddle', '马鞍面']] as const;

export function activeSurface(state: DesignState): SurfaceType | null {
  switch (state.module) {
    case 'ribbonArch':
    case 'kerfBend':
    case 'pullCut': return null;
    case 'selfLock': return state.selfLock.viewMode === 'surface' ? state.surface.type : null;
    case 'origami':
    case 'unitModel': return state[state.module].assemblyMode === 'surface' ? state.surface.type : null;
    default: return state.surface.type;
  }
}

export function buildSurfaceSwitchPatch(state: DesignState, type: SurfaceType): DeepPartial<DesignState> {
  const { config } = SURFACE_PRESETS.find(preset => preset.type === type)!;
  const surface = { ...config, controlPoints: config.controlPoints.map(point => ({ ...point })) };
  return { ...buildEnableControlPointsPatch(state), surface };
}

// Keep the user's surface dimensions and offsets when enabling deformation.
export function buildEnableControlPointsPatch(state: DesignState): DeepPartial<DesignState> {
  switch (state.module) {
    case 'ribbonArch':
    case 'kerfBend':
    case 'pullCut': return { module: 'selfLock', selfLock: { viewMode: 'surface' } };
    case 'selfLock': return { selfLock: { viewMode: 'surface' } };
    case 'origami': return { origami: { assemblyMode: 'surface' } };
    case 'unitModel': return { unitModel: { assemblyMode: 'surface' } };
    default: return {};
  }
}

export function buildModuleSwitchPatch(state: DesignState, module: ModuleType): DeepPartial<DesignState> {
  if (module === 'origami') {
    const fold = state.origami?.foldProgress;
    if (!Number.isFinite(fold) || fold < 0 || fold > 1) {
      return { module, origami: { foldProgress: DEFAULT_DESIGN_STATE.origami.foldProgress } };
    }
  }
  return { module };
}

// The panel steps are relative to the live value. HTML sliders use finer increments
// so presets between steps and both ends of a non-divisible range remain accessible.
export const parameters = [
  { key: 'scale', label: '尺幅', min: 140, max: 420, step: 20, unit: ' mm' },
  { key: 'heightScale', label: '高度', min: 0.5, max: 1.8, step: 0.1, unit: '' },
  { key: 'widthRatio', label: '宽度', min: 0.45, max: 1.4, step: 0.08, unit: '' },
  { key: 'twist', label: '扭转', min: 0, max: 2, step: 0.15, unit: '' },
  { key: 'waveAmp', label: '起伏', min: 0, max: 1, step: 0.08, unit: '' },
  { key: 'thickness', label: '板厚', min: 0.4, max: 6, step: 0.2, unit: ' mm' },
] as const;
type Parameter = typeof parameters[number];

export function parameterValue(state: DesignState, key: Parameter['key']) {
  return key === 'thickness' ? state.material.thickness : state.surface[key];
}

export function parameterPatch({ key, min, max }: Parameter, value: number): DeepPartial<DesignState> {
  const next = MathUtils.clamp(+value.toFixed(3), min, max);
  return key === 'thickness' ? { material: { thickness: next } } : { surface: { [key]: next } };
}

export function wrapDegrees(angle: number) {
  return MathUtils.euclideanModulo(angle + 180, 360) - 180;
}

export function rotationPatch(anchor: XRAnchorTransform, action: string): Partial<XRAnchorTransform> {
  switch (action) {
    case 'yaw-': return { yawDeg: wrapDegrees(anchor.yawDeg - 45) };
    case 'yaw+': return { yawDeg: wrapDegrees(anchor.yawDeg + 45) };
    case 'free': return anchor.freeRotate
      ? { freeRotate: false, pitchDeg: 0, rollDeg: 0 } : { freeRotate: true };
    case 'level': return { pitchDeg: 0, rollDeg: 0 };
    default: return {};
  }
}
