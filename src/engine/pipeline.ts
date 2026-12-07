import { groundParts } from './geometry';
import { generateInterlocking } from './interlocking';
import { generateKirigami } from './kirigami';
import { nestLaserParts } from './nesting';
import { generateSelfLock } from './selfLock';
import { evaluateStability } from './stability';
import { buildBaseSurfaceGeometry, createSurfaceEvaluator } from './surfaces';
import { generateWeaving } from './weaving';
import type {
  AssemblyStepInfo,
  DesignState,
  LaserPart2D,
  ModuleTierSummary,
  Part3DMeshData,
  PipelineOutput,
} from '../types/design';

const TIER_PALETTE = ['#2546F0', '#0D9488', '#D97706', '#7C3AED', '#DC2626'];

function buildGenericSizeTiers(parts2D: LaserPart2D[], parts3D: Part3DMeshData[]): ModuleTierSummary[] {
  if (!parts2D.length) return [];
  // Group parts by quantized 2D bounding size (5mm bins) and collapse into up to 5 size tiers
  const sorted = [...parts2D].sort((a, b) => Math.hypot(a.width, a.height) - Math.hypot(b.width, b.height));
  const rawGroups: LaserPart2D[][] = [];
  for (const p of sorted) {
    const prev = rawGroups[rawGroups.length - 1];
    if (
      prev &&
      Math.abs(prev[0].width - p.width) <= 4 &&
      Math.abs(prev[0].height - p.height) <= 4
    ) {
      prev.push(p);
    } else {
      rawGroups.push([p]);
    }
  }

  // Merge into at most 5 evenly distributed tiers so color-coding stays legible
  const maxTiers = Math.min(5, rawGroups.length);
  const buckets: LaserPart2D[][] = Array.from({ length: maxTiers }, () => []);
  rawGroups.forEach((grp, idx) => {
    const bIdx = Math.min(maxTiers - 1, Math.floor((idx * maxTiers) / rawGroups.length));
    buckets[bIdx].push(...grp);
  });

  const idToTier = new Map<string, { tier: string; color: string }>();
  const summaries: ModuleTierSummary[] = [];

  buckets.forEach((members) => {
    if (!members.length) return;
    const tier = `S${summaries.length + 1}`;
    const color = TIER_PALETTE[summaries.length % TIER_PALETTE.length];
    const rep = members[Math.floor(members.length / 2)];
    for (const m of members) idToTier.set(m.id, { tier, color });
    summaries.push({
      tier,
      diameterMm: Math.round(Math.max(rep.width, rep.height)),
      widthMm: Number(rep.width.toFixed(1)),
      heightMm: Number(rep.height.toFixed(1)),
      count: members.length,
      color,
      previewContours: rep.cutPolygons,
      previewHoles: rep.cutHoles,
      previewCircles: rep.cutCircles,
      previewScores: rep.scoreLines,
    });
  });

  for (const p3 of parts3D) {
    const info = idToTier.get(p3.id);
    if (info) {
      p3.sizeTier = info.tier;
      p3.tierColor = info.color;
    }
  }
  return summaries;
}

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
        state.selfLock.pattern === 'crossLattice' ? '十字星环自锁单元' : '三爪弧拱自锁单元';
      if (state.selfLock.pattern === 'tripodShell') {
        const unit = state.selfLock.viewMode === 'unit';
        return {
          step: index + 1,
          title: unit ? `${patternLabel} · 单模块造型打样` : `${patternLabel} · 第 ${index + 1} 批互锁（${partIds.length} 件）`,
          description: '沿三条蓝色内凹弧形折痕逐步向下折翻边，使中央三叶壳面自然拱起。' +
            (unit ? '试切多片，将三只拱脚按同一旋向搭入邻片翻边的卡槽，检查槽宽与板厚的配合。'
              : '按绿色编号取件，保持相同旋向，将三只拱脚依次搭入邻片翻边的卡槽，并由本片翻边承接另三侧邻片，形成三向旋风互承咬合。'),
          partIds,
        };
      }
      if (state.selfLock.viewMode === 'unit') {
        return {
          step: 1,
          title: `${patternLabel} · 单模块造型打样`,
          description:
            '当前处于「单模块造型」阶段：请先调整臂宽、收弧、弧拱起翘、卡槽深度与板厚公差；激光试切 2–3 片验证互锁手感后，点击「曲面构成」即可自动生成互锁曲面。',
          partIds,
        };
      }
      return {
        step: index + 1,
        title: `${patternLabel} · 第 ${index + 1} 批互锁（${partIds.length} 件）`,
        description:
          index === 0
            ? '按激光板材绿色雕刻编号（M1/M2/M3…）分档取件，沿蓝色折痕压出弧拱预应力，将底层单元通过侧边卡槽两两互插，建立稳定着地拱脚。'
            : '对照编号将当前批次单元的卡槽依次与相邻单元臂端交叉锁合，依靠曲面弧度与卡槽自锁承重，无需胶水或铆钉。',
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
      if (pattern === 'staggeredBaffle') {
        return {
          step: index + 1, partIds,
          title: isA ? '鳞片斜插 · 排布奇数排贴面鳞片（A 组）' : '鳞片斜插 · 小角度斜插偶排鳞片（B 组）',
          description: isA
            ? '按 SC 编号依次排布奇数排菱形鳞片，让宽面贴合局部曲面。各片沿同一叠瓦方向略微倾斜，保持一致的小倾角。'
            : '对准相邻两排的斜槽与蓝色对位刻线，沿两片在空间中的交线小角度斜插互锁。让上层鳞片的尖角穿出斜槽露头，四角留出细微透光缝隙。',
        };
      }
      if (pattern === 'waveTenon') {
        return {
          step: index + 1, partIds,
          title: isA ? '波浪编织穿榫 · 立起竖向固定龙骨（S 组）' : '波浪编织穿榫 · 编织穿榫波浪片材（W 组）',
          description: isA
            ? '按 S 编号排布平面固定龙骨，使板深沿曲面局部法向立起。辨认沿龙骨交替布置的圆角凸榫（穿榫位）与内凹承托鞍槽（穿编位）。'
            : '按 W 编号将贴面波浪片一上一下错层编织。把宽腹中央的腰圆孔套入龙骨圆角凸榫，使榫头露出片材正面 2.5–4 mm；将细腰两端编入相邻龙骨的承托鞍槽，核对接缝小圆孔与外缘半圆弧耳的位置。',
        };
      }
      if (pattern === 'diagrid') {
        return {
          step: index + 1,
          title: isA ? `斜交华夫格 · 45° 右斜肋组 DA（${partIds.length} 片）排布` : `斜交华夫格 · 45° 左斜肋组 DB（${partIds.length} 片）对插`,
          description: isA
            ? '按编号斜向排布第一组 45° 斜交华夫格主肋片，形成交叉承重骨架基准。'
            : '将第二组 45° 斜交华夫格肋片沿半搭接槽口斜插锁合，形成稳定菱形镂空网格。',
          partIds,
        };
      }
      return {
        step: index + 1,
        title: isA ? `正交华夫格 · 主肋组 A（${partIds.length} 片）排布` : `正交华夫格 · 交叉肋组 B（${partIds.length} 片）对插锁合`,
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

  let moduleTiers: PipelineOutput['moduleTiers'];
  let generated: Pick<PipelineOutput, 'parts2D' | 'parts3D' | 'interlockingGrid'>;

  if (state.module === 'kirigami') {
    generated = generateKirigami(state, evaluator);
  } else if (state.module === 'interlocking') {
    generated = generateInterlocking(state, evaluator);
  } else if (state.module === 'selfLock') {
    const res = generateSelfLock(state, evaluator);
    generated = res;
    moduleTiers = res.moduleTiers;
  } else {
    generated = generateWeaving(state, evaluator);
  }

  if (!moduleTiers) {
    moduleTiers = buildGenericSizeTiers(generated.parts2D, generated.parts3D);
  }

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
    ...(generated.interlockingGrid && { interlockingGrid: generated.interlockingGrid }),
    parts3D: generated.parts3D,
    parts2D: generated.parts2D,
    nestedLayout,
    stability,
    assemblySteps,
    controlHandles,
    moduleTiers,
  };
}
