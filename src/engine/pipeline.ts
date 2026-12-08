import { BufferGeometry } from 'three';
import { groundParts } from './geometry';
import { generateOrigami } from './origami';
import { generateInterlocking } from './interlocking';
import { generateKerfBend } from './kerfBend';
import { generateKirigami } from './kirigami';
import { nestLaserParts } from './nesting';
import { generateSelfLock } from './selfLock';
import { evaluateStability } from './stability';
import { buildBaseSurfaceGeometry, createSurfaceEvaluator } from './surfaces';
import { generateWeaving } from './weaving';
import { KERF_PATTERN_PRESETS, SELFLOCK_PATTERN_PRESETS } from '../data/presets';
import { isOrigamiPattern, resolveSelfLockJoinMode } from '../types/design';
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
      ...(rep.cutPaths && { previewCutPaths: rep.cutPaths }),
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
  if (state.module === 'origami' && parts3D[0]?.id === 'O-SHEET') {
    return [
      { step: 1, partIds: ['O-SHEET'], title: '切割与刻痕', description: '激光切割外框与山/谷折痕。先在边料上试刻，再按 SCORE 折痕线加工。' },
      { step: 2, partIds: ['O-SHEET'], title: '预压与折展', description: '沿山谷折痕预压并逐步折展成型，依次调整相邻折面。' },
    ];
  }
  if (state.module === 'kerfBend' && parts3D.length === 1) {
    const kName = KERF_PATTERN_PRESETS.find((p) => p.id === state.kerfBend.pattern)?.nameZh ?? state.kerfBend.pattern;
    const closeTip = state.surface.type === 'saddle'
      ? '轻压两端实心边区并置于底座或槽托上锁固整板曲率。'
      : state.kerfBend.seamHoles
        ? '对齐闭合边上的定位孔，用黄铜铆钉、螺钉或蜡绳将整板两端锁合成闭环曲面。'
        : '将整板弯曲至目标曲率并在合缝处点胶或用背衬条固定。';
    return [
      {
        step: 1,
        partIds: [parts3D[0].id],
        title: `整板激光切缝 · ${kName}（1 块）`,
        description: `将整块木板顺木纹方向放入激光机，一次切出外轮廓与内部 ${kName} 晶格切缝，清理粉尘后从平缓区开始轻柔试弯。`,
      },
      {
        step: 2,
        partIds: [parts3D[0].id],
        title: '整板弯折成型与合缝定型',
        description: `沿切缝方向均匀施力弯曲整板，利用晶格弹簧桥的弹性扭转自然贴合 3D 曲面。${closeTip}`,
      },
    ];
  }
  const byStep = new Map<number, Part3DMeshData[]>();
  for (const part of parts3D) {
    const list = byStep.get(part.stepIndex) ?? [];
    list.push(part);
    byStep.set(part.stepIndex, list);
  }
  const sortedSteps = Array.from(byStep.keys()).sort((a, b) => a - b);

  const hardwareSteps = {
    pinch: '对齐两侧折边的配对孔，安装金属夹扣。',
    cord: '沿接缝依次交叉穿绳绑扎，均匀收紧后打结。',
    rivet: '对齐搭接孔并穿入铆钉，托住底帽，将铆钉锁紧。',
  };
  return sortedSteps.map((step, index) => {
    const groupParts = byStep.get(step) ?? [];
    const partIds = groupParts.map((p) => p.id);

    if (state.module === 'origami') {
      const instructions = ['从第一对相邻折板开始，检查凸齿与凹槽的配合。', '沿已有接缝继续干装，保留调整余量。',
        '依次接入下一组折板，核对各接缝二面角。', '补齐最后一组，复核整体折角后少量点胶固定。'];
      return { step, partIds, title: `齿榫折板 · 第 ${step} 组`,
        description: `${partIds[0]}–${partIds[partIds.length - 1]}：${instructions[index]}` };
    }
    if (state.module === 'kerfBend') {
      const kName = KERF_PATTERN_PRESETS.find((p) => p.id === state.kerfBend.pattern)?.nameZh ?? state.kerfBend.pattern;
      const seamTip = state.kerfBend.seamHoles && parts3D.length > 1
        ? '对齐边部定位孔，用黄铜铆钉、螺钉或蜡绳逐段固定接缝。'
        : '沿两端实心边区轻压定型，可用隐藏底托或端面胶接锁固曲率。';
      return {
        step: index + 1,
        partIds,
        title: `切缝弯木 ${partIds.join(' / ')} · ${kName}`,
        description:
          (index === 0
            ? `激光全切展开片材与内部 ${kName} 晶格切缝，清理切缝粉尘后，顺着曲率密集区由缓到急轻柔试弯。`
            : '按绿色编号顺次弯曲当前片材，贴合前序已弯曲条带的边缘曲率。') + seamTip,
      };
    }
    if (state.module === 'selfLock') {
      const { pattern, invertFold, viewMode } = state.selfLock;
      const join = resolveSelfLockJoinMode(pattern, state.selfLock.joinMode);
      const connectionStep = join === 'slot'
        ? '将臂端穿入邻片弧形翻边的中央门洞，使两侧壁锁槽与门洞两侧的阶梯槽口咬合。' : hardwareSteps[join];
      if (isOrigamiPattern(pattern)) {
        const name = SELFLOCK_PATTERN_PRESETS.find(p => p.id === pattern)!.nameZh;
        const fold = pattern === 'origamiStar'
          ? (invertFold ? '将中心至四角的对角线及外半轴压成谷折，内半轴和八条星射线作山折。'
            : '将中心至四角的对角线及外半轴压成山折，内半轴和八条星射线作谷折，让四角落脚、边中点起拱。')
          : '沿四条正交轴、分段对角线及四角方格的两条内边压痕，保持中心八个四边形平整。' +
            (invertFold ? '抬起四条轴脊，沿角方格的对角线折出另外四个角尖。' : '将四个角方格沿对角线向下折拢，形成四翼穹顶。');
        return {
          step: index + 1, partIds,
          title: viewMode === 'unit' ? `${name} · 单元试折` : `${name} · 第 ${index + 1} 排组装（${partIds.length} 件）`,
          description: fold + (viewMode === 'unit' ? '取两片同尺寸样件试装。' : '按编号对齐四邻格的相对边。') +
            connectionStep,
        };
      }
      const patternLabel =
        state.selfLock.pattern === 'crossLattice' ? '十字星环自锁单元' : '三爪弧拱自锁单元';
      const folds = state.selfLock.pattern === 'crossLattice' ? '四' : '三';
      const unit = state.selfLock.viewMode === 'unit';
      return {
        step: index + 1,
        title: unit ? `${patternLabel} · 单模块造型打样` : `${patternLabel} · 第 ${index + 1} 批装配（${partIds.length} 件）`,
        description: `沿${folds}条蓝色曲线折痕向下折翻边，保持中央拱面朝外、臂端呈倒 U 形。` +
          (unit ? '用两片试切件核对配合。' : '按编号逐排装配。') +
          connectionStep,
        partIds,
      };
    }

    if (state.module === 'kirigami') {
      const join = state.kirigami.joinMode ?? (state.kirigami.addTabs ? 'glueTab' : 'cord');
      const instruction = join === 'glueTab' ? '沿压痕翻折搭接耳，薄涂胶后压合相邻折带。'
        : join === 'tabSlot' ? '将插舌穿槽锁定，检查舌肩已扣住邻片背面。' : hardwareSteps[join];
      return {
        step: index + 1,
        title: `折带 ${groupParts.filter(p => p.group === 'PANEL').map(p => p.id).join(' / ')} 折叠成形`,
        description:
          (index === 0
            ? '先沿蓝色折痕线压折第一组基础折带并定位着地基面，确认折角方向与镂空开窗状态。'
            : '按编号折叠当前折带，对齐相邻接缝。') + instruction,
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
  const evaluator = state.module === 'origami' ? undefined : createSurfaceEvaluator(state.surface);
  const baseSurfaceGeometry = evaluator ? buildBaseSurfaceGeometry(state.surface, 72, 40, evaluator) : new BufferGeometry();

  let moduleTiers: PipelineOutput['moduleTiers'];
  let selfLockJointFit: PipelineOutput['selfLockJointFit'];
  let generated: Pick<PipelineOutput, 'parts2D' | 'parts3D' | 'origamiCreases3D' | 'kerfCuts3D' | 'kerfPhysics' | 'interlockingGrid'>;

  if (state.module === 'kirigami') {
    generated = generateKirigami(state, evaluator);
  } else if (state.module === 'origami') {
    generated = generateOrigami(state);
  } else if (state.module === 'kerfBend') {
    generated = generateKerfBend(state, evaluator);
  } else if (state.module === 'interlocking') {
    generated = generateInterlocking(state, evaluator);
  } else if (state.module === 'selfLock') {
    const res = generateSelfLock(state, evaluator);
    generated = res;
    moduleTiers = res.moduleTiers;
    selfLockJointFit = res.jointFit;
  } else {
    generated = generateWeaving(state, evaluator);
  }

  if (!moduleTiers) {
    moduleTiers = buildGenericSizeTiers(generated.parts2D, generated.parts3D);
  }

  // Guarantee grounded minY === 0 across all 3D parts (especially after thickness/pleats)
  const floorShift = groundParts(generated.parts3D);
  if (floorShift !== 0 && generated.kerfCuts3D) {
    for (const segs of Object.values(generated.kerfCuts3D)) {
      for (const seg of segs) {
        seg.p1[1] -= floorShift;
        seg.p2[1] -= floorShift;
      }
    }
  }

  const nestedLayout = nestLaserParts(
    generated.parts2D,
    state.material.bedWidth,
    state.material.bedHeight,
    6,
  );
  const stability = evaluateStability(generated.parts3D, state, selfLockJointFit, generated.kerfPhysics);
  const assemblySteps = buildAssemblySteps(state, generated.parts3D);
  const controlHandles = evaluator?.controlHandles() ?? [];

  return {
    baseSurfaceGeometry,
    ...(generated.origamiCreases3D && { origamiCreases3D: generated.origamiCreases3D }),
    ...(generated.kerfCuts3D && { kerfCuts3D: generated.kerfCuts3D }),
    ...(generated.kerfPhysics && { kerfPhysics: generated.kerfPhysics }),
    ...(generated.interlockingGrid && { interlockingGrid: generated.interlockingGrid }),
    ...(selfLockJointFit && { selfLockJointFit }),
    parts3D: generated.parts3D,
    parts2D: generated.parts2D,
    nestedLayout,
    stability,
    assemblySteps,
    controlHandles,
    moduleTiers,
  };
}
