import { groundParts } from './geometry';
import { generateInterlocking } from './interlocking';
import { generateKirigami } from './kirigami';
import { nestLaserParts } from './nesting';
import { evaluateStability } from './stability';
import { buildBaseSurfaceGeometry, createSurfaceEvaluator } from './surfaces';
import { generateWeaving } from './weaving';
import type { AssemblyStepInfo, DesignState, Part3DMeshData, PipelineOutput } from '../types/design';

function buildAssemblySteps(state: DesignState, parts3D: Part3DMeshData[]): AssemblyStepInfo[] {
  const byStep = new Map<number, Part3DMeshData[]>();
  for (const part of parts3D) {
    const list = byStep.get(part.stepIndex) ?? [];
    list.push(part);
    byStep.set(part.stepIndex, list);
  }
  const sortedSteps = Array.from(byStep.keys()).sort((a, b) => a - b);

  return sortedSteps.map((step, index) => {
    const groupParts = byStep.get(step) ?? [];
    const partIds = groupParts.map((p) => p.id);

    if (state.module === 'kirigami') {
      return {
        step: index + 1,
        title: `折带 ${partIds.join(' / ')} 折叠成形`,
        description:
          index === 0
            ? '先沿蓝色折痕线压折第一组基础折带并定位着地基面，确认折角方向。'
            : '依次按编号对齐搭接耳/接缝边，将当前折带与前序单元锁合形成连续曲面。',
        partIds,
      };
    }

    if (state.module === 'interlocking') {
      const isA = groupParts.every((p) => p.group === 'A');
      return {
        step: index + 1,
        title: isA ? `主肋片组 A（${partIds.length} 片）排布` : `交叉肋片组 B（${partIds.length} 片）对插锁合`,
        description: isA
          ? '按 A1 → An 顺序平行立起 X 向平面肋片，注意槽口朝向与标尺间距。'
          : '将 B1 → Bm 肋片沿半搭接槽口垂直插接至 A 组主肋，轻压贴合后整体自锁承重。',
        partIds,
      };
    }

    const isRivet = groupParts.every((p) => p.group === 'RIVET');
    if (isRivet) {
      return {
        step: index + 1,
        title: `铆接定位销锁紧（${partIds.length} 处）`,
        description: '在所有编织交叉孔位装入铆钉、螺丝或铜丝绑扎固定，完成弯曲张拉形态定型。',
        partIds,
      };
    }

    const isFirstWeave = index === 0;
    return {
      step: index + 1,
      title: isFirstWeave ? `经向基准条带铺设（${partIds.length} 条）` : `纬向穿插编织（${partIds.length} 条）`,
      description: isFirstWeave
        ? '按编号摊开第一组展直条带并对齐蓝色交叉刻线，建立曲面张拉骨架。'
        : '按「一压一挑」或斜纹节奏上下穿插第二组条带，逐孔对齐形成双曲承重壳体。',
      partIds,
    };
  });
}

export function runDesignPipeline(state: DesignState): PipelineOutput {
  const evaluator = createSurfaceEvaluator(state.surface);
  const baseSurfaceGeometry = buildBaseSurfaceGeometry(state.surface, 72, 40, evaluator);

  const generated =
    state.module === 'kirigami'
      ? generateKirigami(state, evaluator)
      : state.module === 'interlocking'
        ? generateInterlocking(state, evaluator)
        : generateWeaving(state, evaluator);

  // Guarantee grounded minY === 0 across all 3D parts (especially after thickness/pleats)
  groundParts(generated.parts3D);

  const nestedLayout = nestLaserParts(
    generated.parts2D,
    state.material.bedWidth,
    state.material.bedHeight,
    6,
  );
  const stability = evaluateStability(generated.parts3D, state);
  const assemblySteps = buildAssemblySteps(state, generated.parts3D);

  return {
    baseSurfaceGeometry,
    parts3D: generated.parts3D,
    parts2D: generated.parts2D,
    nestedLayout,
    stability,
    assemblySteps,
  };
}
