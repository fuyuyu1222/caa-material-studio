import { groundParts } from './geometry';
import { generateInterlocking } from './interlocking';
import { generateKirigami } from './kirigami';
import { nestLaserParts } from './nesting';
import { generateSelfLock } from './selfLock';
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

    if (state.module === 'selfLock') {
      const patternLabel =
        state.selfLock.pattern === 'tripodShell'
          ? '三爪弧拱自锁单元'
          : state.selfLock.pattern === 'crossLattice'
            ? '十字星环自锁单元'
            : '六瓣互承旋锁单元';
      return {
        step: index + 1,
        title: `${patternLabel} · 第 ${index + 1} 批（${partIds.length} 件）`,
        description:
          index === 0
            ? '先沿蓝色折痕压弯端脚，将底层自锁单元通过侧边卡槽两两互插，建立稳定着地拱脚。'
            : '顺编号将当前批次单元的卡槽依次咬合至前序单元臂端，无需胶水或铆钉即可自承成形。',
        partIds,
      };
    }

    if (state.module === 'kirigami') {
      return {
        step: index + 1,
        title: `折带 ${partIds.join(' / ')} 折叠成形`,
        description:
          index === 0
            ? '先沿蓝色折痕线压折第一组基础折带并定位着地基面，确认折角方向与镂空开窗状态。'
            : '依次按编号对齐搭接耳/接缝边，将当前折带与前序单元锁合形成连续曲面。',
        partIds,
      };
    }

    if (state.module === 'interlocking') {
      const isA = groupParts.every((p) => p.group === 'A');
      const pattern = state.interlocking.pattern;
      if (pattern === 'waveMortise') {
        return {
          step: index + 1,
          title: isA ? `竖向龙骨榫舌组 S（${partIds.length} 片）立架` : `波浪穿榫横片组 W（${partIds.length} 片）嵌套`,
          description: isA
            ? '按 S1 → Sn 平行立起竖向龙骨肋片，确认上下阶梯肩槽与中间榫舌方向一致。'
            : '将波浪片 W1 → Wm 中央腰圆形榫眼套入龙骨榫舌并落位锁紧，形成起伏光影格栅。',
          partIds,
        };
      }
      if (pattern === 'diagrid') {
        return {
          step: index + 1,
          title: isA ? `45° 右斜向肋组 DA（${partIds.length} 片）排布` : `45° 左斜向肋组 DB（${partIds.length} 片）对插`,
          description: isA
            ? '按编号斜向排布第一组 45° 菱格主肋片，形成交叉承重骨架基准。'
            : '将第二组 45° 斜向肋片沿半搭接槽口斜插锁合，形成稳定菱形镂空网格。',
          partIds,
        };
      }
      if (pattern === 'radial') {
        return {
          step: index + 1,
          title: isA ? `放射立肋组 R（${partIds.length} 片）定位` : `水平环肋组 C（${partIds.length} 层）锁环`,
          description: isA
            ? '围绕中心轴按角度排布放射立肋片，对齐水平槽口高度。'
            : '由下至上将水平环肋片嵌入放射立肋卡槽，逐层锁死空间轮廓。',
          partIds,
        };
      }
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
        : state.module === 'selfLock'
          ? generateSelfLock(state, evaluator)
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
  const controlHandles = evaluator.controlHandles();

  return {
    baseSurfaceGeometry,
    parts3D: generated.parts3D,
    parts2D: generated.parts2D,
    nestedLayout,
    stability,
    assemblySteps,
    controlHandles,
  };
}
