import { BufferGeometry } from 'three';
import { groundParts } from './geometry';
import { surfaceGrid } from './origamiModular';
import { generateUnitModel } from './unitModel';
import { generateOrigami } from './origami';
import { generateInterlocking } from './interlocking';
import { generateRibbonArch } from './ribbonArch';
import { generatePullCut } from './pullCut';
import { generateKerfBend } from './kerfBend';
import { generateKirigami } from './kirigami';
import { nestLaserParts } from './nesting';
import { generateSelfLock } from './selfLock';
import { evaluateStability } from './stability';
import { buildBaseSurfaceGeometry, createSurfaceEvaluator } from './surfaces';
import { generateWeaving } from './weaving';
import { KERF_PATTERN_PRESETS, SELFLOCK_PATTERN_PRESETS } from '../data/presets';
import { isOrigamiPattern, resolveOrigamiHingeMode, resolveSelfLockJoinMode } from '../types/design';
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

function buildAssemblySteps(state: DesignState, parts3D: Part3DMeshData[], kerf?: PipelineOutput["kerfAssembly"],
  model?: PipelineOutput['unitModelAssembly']): AssemblyStepInfo[] {
  if (state.module === 'ribbonArch') {
    const c = state.ribbonArch;
    const fasten = { staple: '压合订书钉并收脚', rivet: '穿入铆钉并压紧双帽', cord: '穿过双孔并收紧打结' }[c.fastenerMode];
    const start = c.pattern === 'archedCanopy' ? '将两脚平放在台面上，立起基准拱' :
      c.pattern === 'spiralRibbon' ? '由内向外弯出首圈，留出接续端' : '弯出基准环并对齐首尾闭合线';
    return Array.from({length:c.layerCount}, (_,i) => {
      const step = i+1;
      const partIds = parts3D.filter(p => p.stepIndex === step).map(p => p.id);
      return { step, partIds, title: '第 '+step+' 层 · '+(i ? '对齐波峰与波谷' : '切割与成形'),
        description: '按 RA-L'+step+' 的字母顺序切出条片，遇蓝色通宽线按端部标记搭接。'+
          (i ? '按刻线将本层波峰与上层波谷或本层波谷与上层波峰贴合，在重叠区中央' : start+'。接缝处')+fasten+'。' };
    });
  }
  if (model) {
    const steps = new Map<number,string[]>();
    for (const {stepIndex,id} of parts3D) {
      const ids = steps.get(stepIndex) ?? [];
      ids.push(id);
      steps.set(stepIndex,ids);
    }
    return Array.from(steps,([step,partIds]) => {
      const id = partIds[0];
      if (model.mode === 'surface') return {step,partIds,title:'曲面单元 · 第 '+step+' 排',
        description:'从 '+id+' 开始按编号定位本排 '+partIds.length+' 件，核对方向、相邻端口间隙和曲面接缝。'};
      const links = model.joints.filter(j => j.unitB === id && j.unitB !== model.rootId);
      if (step === model.unitCount && model.connectLayout === 'ring') links.push(...model.joints.filter(j => j.unitB === model.rootId));
      if (state.module === 'pullCut') {
        if (model.connectLayout === 'rimPair') {
          const holes=model.rimLace?.count;
          if (holes) return step === 1
            ? {step,partIds,title:'上片 PC1 · 向上拉展',description:`每片沿外圈切出 ${holes} 个 Ø${state.pullCut.rimHoleMm} mm 小孔。保留切缝间的桥，平放 PC1 的外圈，向上提起中心。`}
            : {step,partIds,title:'下片 PC2 · 对孔穿线',description:`两片同向叠齐，向下拉展 PC2。沿外圈的 ${holes} 组孔逐对穿线。每针从上片穿到下片，绕过外缘回到上片，再穿下一组孔。均匀收线后打结。`};
          return step === 1
            ? {step,partIds,title:'上片 PC1 · 向上拉展',description:'按图切两片，保留切缝之间的桥。平放 PC1 的外圈，向上提起中心，逐条调整纸带。'}
            : {step,partIds,title:'下片 PC2 · 外圈对接',description:'保持两张切割图方向一致，向下拉展 PC2。两片开口相向，先对齐外圈上相对的两处，再沿整圈贴合。试合后在外圈固定，避开活动切缝。'};
        }
        return {step,partIds,title:step === 1 ? '切割、拉展与定位 '+id : '连接拉花片 '+id,
          description:step === 1 ? '按图切出 '+model.unitCount+' 片拉花，保留连接桥。逐片拉展并定位 '+id+'，核对连接位置。' :
            '对齐 '+links.map(j => j.unitA+' '+j.portA+' ↔ '+j.unitB+' '+j.portB).join('、')+
            '，检查片材干涉与连接桥受力后再固定。'};
      }
      return {step,partIds,title:step === 1 ? '定位单元 M1' : '连接单元 '+id,
        description:step === 1 ? '按三维模型制作「'+model.sourceLabel+'」，确认底面方向和连接位置。二维图仅作定位参考。' :
          '对齐 '+links.map(j => j.unitA+' '+j.portA+' ↔ '+j.unitB+' '+j.portB).join('、')+
          (model.connectorKind === 'point' ? '，试装销轴并检查转动余量。' : '，核对接合面方向与转角。')};
    });
  }
  const formUnit = state.origami.hingeMode === 'edgeLace' ? '对齐折板边孔，逐对穿线固定。'
    : state.origami.hingeMode === 'metalFold' ? '保留孔缝间的连接桥，沿点划线折叠。' : '';
  if (state.module === 'origami' && state.origami.assemblyMode === 'surface') {
    const {cols,rows} = surfaceGrid(state.origami);
    return Array.from({length:rows},(_,j) => ({
      step:j+1, title:`第 ${j+1} 排折纸单元`,
      description:`${formUnit}按编号从 S${String(j*cols+1).padStart(2,'0')} 开始沿曲面依次定位 ${cols} 个单元，对齐标记的连接${state.origami.connectorKind === 'point' ? '点' : '面'}。`,
      partIds:parts3D.filter(p => Math.floor((p.stepIndex-1)/cols) === j).map(p => p.id),
    }));
  }
  if (state.module === 'origami' && state.origami.assemblyMode === 'snap') {
    const steps = new Map<number, string[]>();
    for (const p of parts3D) {
      const list = steps.get(p.stepIndex) ?? [];
      list.push(p.id);
      steps.set(p.stepIndex,list);
    }
    const units = state.origami.snappedUnits ?? [];
    return Array.from(steps,([step,partIds]) => {
      const id = partIds[0].replace(/-(?:O-SHEET|F\d+)$/,'');
      const u = units.find(u => u.id === id);
      return {step,partIds,title:step === 1 ? '定位根单元 U1' : '吸附单元 '+id,
        description:step === 1 || !u ? (formUnit || '沿折痕成形，')+'将 U1 放置在基准位置。' :
          `将 ${id} 对准 ${u.parentId} 的 ${u.parentPortId}，按预览角度接合。`};
    });
  }
  if (state.module === 'origami' && parts3D[0]?.id === 'O-SHEET') {
    if (state.origami.hingeMode === 'metalFold') return [
      { step:1, partIds:['O-SHEET'], title:'试切点划折痕', description:'用同厚试片核对 CUT 圆孔、短缝和未切断的连接桥。试折后检查开裂与回弹，再加工整板。' },
      { step:2, partIds:['O-SHEET'], title:'沿点划线折叠', description:'参照三维图的橙色山折和青色谷折，依次折出相邻面。检查连接桥是否完整。' },
    ];
    return [
      { step: 1, partIds: ['O-SHEET'], title: '切割与刻痕', description: '激光切割外框与山/谷折痕。先在边料上试刻，再按 SCORE 折痕线加工。' },
      { step: 2, partIds: ['O-SHEET'], title: '预压与折展', description: '沿山谷折痕预压并逐步折展成型，依次调整相邻折面。' },
    ];
  }
  if (state.module === 'pullCut') {
    const partIds = parts3D.map(part => part.id);
    return [
      { step: 1, partIds, title: '整板切割', description: '先试切连接桥，再依次切开内部单线、孔洞和外轮廓。保留每处未切断的桥。' },
      { step: 2, partIds, title: '提拉成形', description: '均匀托住外缘，从提拉点逐步拉展。检查桥端是否撕裂，再固定到所需高度。' },
    ];
  }
  if (state.module === 'kerfBend') {
    const kName = KERF_PATTERN_PRESETS.find((p) => p.id === state.kerfBend.pattern)?.nameZh ?? state.kerfBend.pattern;
    const zoneCount = Math.max(1, state.kerfBend.zones.length);
    if (kerf?.mode === 'hinge') {
      const sheets = parts3D.filter(p=>p.group !== 'RIVET');
      return sheets.map(({id},i)=>{
        const connections = kerf.pins.filter(p=>p.unitB===id && p.unitA!==sheets[sheets.length-1].id);
        if (i && i===sheets.length-1 && kerf.layout==='ring') connections.push(kerf.pins[kerf.pins.length-1]);
        return {
          step:i+1,partIds:[id,...(i && i===sheets.length-1 ? ['KB-RIVETS'] : [])],
          title:i ? '挂接 '+id : '激光切板与切缝预弯',
          description:i ? '对齐 '+connections.map(p=>p.unitA+' '+p.pointA+' ↔ '+p.unitB+' '+p.pointB).join('、')+
            '，穿入活动铆钉或子母钉，留 0.2 mm 转动间隙。' :
            '按编号切出 '+sheets.length+' 片板、连接孔和切缝，清理毛刺后沿切缝区逐片预弯。',
        };
      });
    }
    const id = parts3D[0]?.id ?? 'KB1';
    return [
      {
        step: 1,
        partIds: [id],
        title: `整板激光切缝 · ${kName}`,
        description: `整块板放入激光机，一次切出外轮廓与 ${zoneCount} 处「${kName}」切缝区；切后清理缝内灰尘并轻轻试弯。`,
      },
      {
        step: 2,
        partIds: [id],
        title: '按切缝方向弯折成型',
        description: zoneCount > 1
          ? `依次沿 ${zoneCount} 处切缝区均匀弯到设定角度，弯好后可用底座、背条或点胶定型。`
          : '沿切缝方向均匀用力弯到目标角度，放置平稳或配合底座/卡槽固定弯度。',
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
      if (state.origami.hingeMode === 'edgeLace') {
        const plates = groupParts.filter(p => p.group === 'PANEL');
        const range = plates.length>1 ? plates[0].id+'–'+plates[plates.length-1].id : plates[0].id;
        return {step,partIds,title:`穿线折板 · ${range}`, description:
          (index === 0 ? '先试切成对边孔，按编号找到对应的相邻折板。' : '') +
          (sortedSteps.length-1 === index ? '穿过剩余的配对孔，核对折角后收紧打结。' : '按蓝线示意逐对穿孔，留出调整折角的余量。')};
      }
      const instructions = ['从第一对相邻折板开始，检查凸齿与凹槽的配合。', '沿已有接缝继续干装，保留调整余量。',
        '依次接入下一组折板，核对各接缝角度。', '补齐最后一组，复核整体角度后少量点胶固定。'];
      return { step, partIds, title: `拼插折板 · 第 ${step} 组`,
        description: `${partIds[0]}–${partIds[partIds.length - 1]}：${instructions[index]}` };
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
        const isRivet = groupParts.every((p) => p.group === 'RIVET');
        return {
          step: index + 1, partIds,
          title: isRivet
            ? '鱼鳞铆接 · 同心孔铆钉 / 穿线锁紧（SC-RIVETS）'
            : isA
              ? `鱼鳞铆接 · 奇数排鳞片定位（SC 奇数排，${partIds.length} 片）`
              : `鱼鳞铆接 · 偶数排错缝叠压（SC 偶数排，${partIds.length} 片）`,
          description: isRivet
            ? '将上下排鳞片同心圆孔（Ø2.6–3.0 mm）一一对齐，穿入 M3 子母螺钉、Ø3 mm 尼龙按扣铆钉、铜铆钉或穿线拉紧；零斜面打磨即可自稳锁固。'
            : isA
              ? '按 SC 排-列编号摆出奇数排整片鱼鳞，每片保留完整轮廓与精确对位圆孔，蓝色短线标注相邻叠片边界。'
              : '将偶数排鱼鳞片按错半格叠瓦方式压在奇数排外侧，使蓝色短线对齐且两片圆孔同心重合，准备锁紧铆钉。',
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
  const standalone = state.module === 'ribbonArch' || state.module === 'pullCut' || state.module === 'kerfBend' ||
    (state.module === 'origami' && state.origami.assemblyMode !== 'surface') ||
    (state.module === 'unitModel' && state.unitModel.assemblyMode !== 'surface');
  const evaluator = standalone ? undefined : createSurfaceEvaluator(state.surface);
  const baseSurfaceGeometry = evaluator ? buildBaseSurfaceGeometry(state.surface, 72, 40, evaluator) : new BufferGeometry();

  let moduleTiers: PipelineOutput['moduleTiers'];
  let selfLockJointFit: PipelineOutput['selfLockJointFit'];
  let generated: Pick<PipelineOutput, 'parts2D' | 'parts3D' | 'ribbonArchMetrics' | 'unitModelAssembly' | 'pullCutAssembly' | 'origamiAssembly' | 'origamiSheetWidth' | 'origamiCreases3D' | 'kerfCuts3D' | 'kerfAssembly' | 'kerfPhysics' | 'interlockingGrid'> & Partial<Pick<PipelineOutput,'controlHandles'>>;

  if (state.module === 'kirigami') {
    generated = generateKirigami(state, evaluator);
  } else if (state.module === 'unitModel') {
    generated = generateUnitModel(state,evaluator);
  } else if (state.module === 'origami') {
    generated = generateOrigami(state,evaluator);
  } else if (state.module === 'kerfBend') {
    generated = generateKerfBend(state);
  } else if (state.module === 'ribbonArch') {
    generated = generateRibbonArch(state);
  } else if (state.module === 'pullCut') {
    generated = generatePullCut(state);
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
  const kerf = generated.kerfAssembly;
  if (floorShift && kerf) {
    for (const p of [...kerf.anchors,...kerf.pins]) p.position[1] -= floorShift;
    for (const part of generated.parts3D) {
      if (part.kerfPose) part.kerfPose.matrix.elements[13] -= floorShift;
    }
  }

  const nestedLayout = nestLaserParts(
    generated.parts2D,
    state.material.bedWidth,
    state.material.bedHeight,
    6,
  );
  const assembly = generated.origamiAssembly;
  const compactSheets = assembly?.mode === 'surface' && generated.parts2D.length === assembly.unitCount &&
    generated.parts2D[0]?.scoreLines.length > 0 && resolveOrigamiHingeMode(state.origami.hingeMode,state.material.thickness) === 'fingerJoint';
  const fabricationState: DesignState = compactSheets ? {...state,origami:{...state.origami,hingeMode:'scoreCrease'}} : state;
  const stability = evaluateStability(generated.parts3D, fabricationState, selfLockJointFit, generated.kerfPhysics, generated.ribbonArchMetrics);
  if (assembly?.fabricationWarning) stability.craftWarnings.unshift(assembly.fabricationWarning);
  if (kerf?.warning) stability.craftWarnings.unshift(kerf.warning);
  if (compactSheets) stability.craftWarnings.unshift('此阵列的齿榫折板超过 240 件，已按每个单元一张压痕展开图排版。请先用适合刻痕折叠的材料试切一个单元。');
  const model = generated.unitModelAssembly ?? generated.pullCutAssembly;
  if (model?.warning) stability.craftWarnings.unshift(model.warning);
  const assemblySteps = buildAssemblySteps(state, generated.parts3D, kerf,
    generated.pullCutAssembly?.mode === 'single' ? undefined : model);
  const pattern = state.module === 'origami' && state.origami.sourceMode === 'custom' && state.origami.customPattern;
  if (pattern) {
    for (const step of assemblySteps) {
      step.title = pattern.name + ' · ' + step.title;
      step.description += ` 山折 ${pattern.mountainCount} · 谷折 ${pattern.valleyCount} · 折叠进度 ${Math.round(state.origami.foldProgress*100)}%`;
    }
  }
  const modular = assembly ?? model;
  if (floorShift && modular) {
    for (const anchor of [...modular.candidates,...modular.ports]) {
      // Single-unit effective ports may share position and outline arrays with their candidate.
      anchor.position = [anchor.position[0],anchor.position[1]-floorShift,anchor.position[2]];
      if (anchor.faceOutline) anchor.faceOutline = anchor.faceOutline.map(([x,y,z]) => [x,y-floorShift,z]);
    }
    for (const {from,to} of modular.joints) { from[1] -= floorShift; to[1] -= floorShift; }
  }
  if (pattern || (floorShift && assembly && assembly.mode !== 'single')) {
    for (const crease of generated.origamiCreases3D ?? []) {
      crease.p1[1] -= floorShift;
      crease.p2[1] -= floorShift;
    }
  }
  const controlHandles = generated.controlHandles ?? evaluator?.controlHandles() ?? [];
  if (floorShift && generated.controlHandles) {
    for (const h of controlHandles) {
      h.position[1] -= floorShift;
      h.basePosition[1] -= floorShift;
    }
  }

  return {
    baseSurfaceGeometry,
    ...(assembly && {origamiAssembly:assembly}),
    ...(generated.unitModelAssembly && {unitModelAssembly:generated.unitModelAssembly}),
    ...(generated.pullCutAssembly && {pullCutAssembly:generated.pullCutAssembly}),
    ...(generated.origamiSheetWidth !== undefined && { origamiSheetWidth:generated.origamiSheetWidth }),
    ...(generated.origamiCreases3D && { origamiCreases3D: generated.origamiCreases3D }),
    ...(kerf && {kerfAssembly:kerf}),
    ...(generated.kerfCuts3D && { kerfCuts3D: generated.kerfCuts3D }),
    ...(generated.kerfPhysics && { kerfPhysics: generated.kerfPhysics }),
    ...(generated.ribbonArchMetrics && { ribbonArchMetrics: generated.ribbonArchMetrics }),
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
