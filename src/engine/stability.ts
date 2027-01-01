import { Box3, Vector3 } from 'three';
import { KERF_PATTERN_PRESETS, MATERIAL_PRESETS } from '../data/presets';
import {
  resolveOrigamiHingeMode,
  resolveSelfLockJoinMode,
  type DesignState,
  type KerfPhysicsMetrics,
  type Part3DMeshData,
  type Point2D,
  type RibbonArchMetrics,
  type SelfLockJointFit,
  type StabilityMetrics,
} from '../types/design';
import { sheetMoments, signedArea } from './geometry';

function cross(a: Point2D, b: Point2D, p: Point2D) {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

export function convexHull<T extends Point2D>(points: T[]): T[] {
  points.sort((a, b) => a.x - b.x || a.y - b.y);
  const unique = points.filter((p, i) => !i || p.x !== points[i - 1].x || p.y !== points[i - 1].y);
  if (unique.length <= 2) return unique;
  const lower: T[] = [], upper: T[] = [];
  function append(chain: T[], p: T) {
    while (chain.length >= 2 && cross(chain[chain.length - 2], chain[chain.length - 1], p) <= 0) {
      chain.pop();
    }
    chain.push(p);
  }
  for (let i = 0; i < unique.length; i++) {
    append(lower, unique[i]);
    append(upper, unique[unique.length - 1 - i]);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function signedMargin(hull: Point2D[], p: Point2D) {
  // An empty contact set has no measurable boundary. Its level is always unstable.
  if (!hull.length) return 0;
  let inside = hull.length >= 3, nearest = Infinity;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i], b = hull[(i + 1) % hull.length];
    const dx = b.x - a.x, dy = b.y - a.y, lengthSq = dx * dx + dy * dy;
    const t = lengthSq ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq)) : 0;
    nearest = Math.min(nearest, Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)));
    if (cross(a, b, p) < 0) inside = false;
  }
  return inside || nearest === 0 ? nearest : -nearest;
}

function craftWarnings(
  state: DesignState,
  level: StabilityMetrics['stabilityLevel'],
  hardwareCount: number,
  sheetCount: number,
  jointFit?: SelfLockJointFit,
  kerfPhysics?: KerfPhysicsMetrics,
  ribbon?: RibbonArchMetrics,
  bridgeMm?: number,
) {
  const { material, module, interlocking, weaving, selfLock } = state;
  const preset = MATERIAL_PRESETS[material.id];
  const warnings: string[] = [];
  if (module === 'ribbonArch' && ribbon) {
    warnings.push(`共 ${ribbon.stripCount} 条片，${ribbon.jointCount} 个层间接点，${ribbon.spliceCount} 处搭接。按 30 mm 弧长估算，最小弯曲半径 ${ribbon.minBendRadiusMm.toFixed(2)} mm，最窄轴向重叠 ${ribbon.overlapWidthMm.toFixed(1)} mm。`);
    if (Math.min(ribbon.minBendRadiusMm, ribbon.minLocalBendRadiusMm) < preset.minBendRadiusMm || material.thickness > 1.2)
      warnings.push(`当前板厚 ${material.thickness} mm，材料预设参考弯曲半径 ${preset.minBendRadiusMm} mm。按 5 mm 弧长复核，局部最小半径约 ${ribbon.minLocalBendRadiusMm.toFixed(2)} mm。留意回弹和孔边脆裂，先用同厚边料试弯。可减少波数或增大基准半径。`);
    if (level !== 'stable') warnings.push('支撑范围偏小。试增大轴向步距、减小偏心平移，或改用平面花环、双脚拱壳。');
    return warnings;
  }
  if (module === 'unitModel') {
    warnings.push('先用 3D 打印或 CNC 制作单元样件。二维轮廓仅供定位，重量按等厚壳体估算。');
    warnings.push(state.unitModel.connectorKind === 'face'
      ? '先检查连接面的贴合范围与间隙，再选胶接或磁吸。活动关节需另设转轴。'
      : '活动铆钉或销轴仅作示意。用试孔校准配合公差，检查全行程干涉后再批量加工。');
    warnings.push('可导出 GLB 核对空间关系，或用 XR 装配清单逐件定位。');
    if (level !== 'stable') warnings.push('支撑范围偏小，建议增设底座并用样件复核重心。');
    return warnings;
  }
  switch (material.id) {
    case 'basswood':
    case 'birch':
    case 'walnut':
      warnings.push(`${preset.nameZh}急折时面层容易沿木纹开裂。按实际纹向切两根试条，逐步收小弯曲半径，观察受拉面后再排版。`);
      break;
    case 'acrylic':
      warnings.push('亚克力冷弯时孔边和槽角容易脆裂。急弯先用同厚 PMMA 边料试热弯，装配前检查孔边有无白化。');
      break;
    case 'polypropylene':
      warnings.push(preset.laserNotes);
      break;
    case 'cardboard':
      warnings.push('卡纸先在同批边料上试压痕，沿纸纹和横纸纹各折一次，选折线清晰且纸桥保持完整的方向。');
      break;
    default:
      warnings.push(`${preset.nameZh}折弯后会回弹。用同厚试条测量卸载后的角度，再调整折弯行程，切后磨去锐边和毛刺。`);
  }
  const join = module === 'selfLock' ? resolveSelfLockJoinMode(selfLock.pattern, selfLock.joinMode)
    : module === 'kirigami' ? state.kirigami.joinMode ?? (state.kirigami.addTabs ? 'glueTab' : 'cord') : undefined;
  if (join === 'pinch' || join === 'cord' || join === 'rivet') {
    const advice = {
      pinch: `金属夹扣开口至少容纳两层板厚（≥ ${(2 * material.thickness).toFixed(2)} mm）。对齐折边配对孔后逐个夹紧。`,
      cord: '将蜡绳交叉穿过相邻边孔，逐段均匀收紧，保留折带转动余量，最后打结。',
      rivet: '按图中各处 CUT 圆孔直径选配铆钉杆径，按两层实测板厚选握持长度，托住底帽后轻压铆合。',
    };
    warnings.push(`当前预览含 ${hardwareCount} 件连接件。${advice[join]}`);
    if (jointFit && jointFit.maxRootGapMm > Math.max(.01, selfLock.kerfTolerance)) {
      warnings.push(`曲面预览中相邻连接点的最大偏差为 ${jointFit.maxRootGapMm.toFixed(2)} mm，超过当前装配余量。请核对相邻尺寸级的样件后再切整组。`);
    }
  } else if (module === 'selfLock') {
    const slit = (material.thickness + selfLock.kerfTolerance).toFixed(2);
    warnings.push(`自锁卡槽宽度 ${slit} mm。先切 3 片标准单元做手工咬合试装，测试拔插阻尼与拱曲回弹，再批量排版切割。`);
  } else if (module === 'origami') {
    const mode = resolveOrigamiHingeMode(state.origami.hingeMode, material.thickness);
    warnings.unshift({
      edgeLace: `共 ${sheetCount} 块折板。按编号对齐相邻边的两排孔，逐对穿线，调好折角再打结。蓝线仅示意穿线路径，未模拟线的张力。`,
      metalFold: '红色 CUT 图层包含点划折痕的圆孔与短缝。孔缝间保留连接桥。参数仅供试样，预览未计算折弯补偿、回弹或断裂。',
      fingerJoint: `共 ${sheetCount} 块折板（F01–F${String(sheetCount).padStart(2, '0')}）。按当前齿榫公差 ${state.origami.kerfTolerance.toFixed(2)} mm 试切并校正切缝补偿，按编号依次干装互补齿榫。核对二面角后，木板用木工胶、亚克力用适配胶少量点粘。`,
      scoreCrease: '先用同批边料测试激光功率。按 3D 橙色山折在正面浅刻，绿色谷折翻面定位后浅刻，也可用虚线减弱折线。',
    }[mode]);
  } else if (module === 'pullCut') {
    warnings.unshift('先用薄牛皮卡纸、PP 或薄木皮试样。预览不计算断裂与回弹，提拉后可能需要支架定形。');
    if (sheetCount>1) warnings.unshift(state.pullCut.connectLayout==='rimPair'
      ? '上下片同向叠合，向相反方向拉展。穿线预览未模拟张力，请先试切小样，检查孔径和孔边留料能否承受收线。'
      : '连接位与销钉仅作定位示意，图纸未增加安装孔。先试装两片，确认转动时不干涉，再确定固定方式。');
    if (bridgeMm !== undefined && bridgeMm < Math.max(.8,2*material.thickness)) {
      warnings.unshift(`最近的切缝端点相距约 ${bridgeMm.toFixed(2)} mm。建议先按两倍板厚留桥并考虑切缝损耗，试切后检查桥端。`);
    }
    if (material.thickness>1.5 && !['cardboard','polypropylene'].includes(material.id)) {
      warnings.unshift(`${preset.nameZh}厚度超过 1.5 mm，窄桥拉展时可能折断。建议换薄片或减小拉伸高度。`);
    }
  } else if (module === 'kerfBend') {
    if (state.kerfBend.assemblyMode === 'hinge' || state.kerfBend.connectionPoints?.length) {
      warnings.push('核对孔边距及切缝间距，用活动鸡眼铆钉或子母螺钉配尼龙薄垫片。先试装两片，检查孔轴、转动余量及板间干涉。');
    }
    const kPreset = KERF_PATTERN_PRESETS.find((p) => p.id === state.kerfBend.pattern);
    if (kerfPhysics) {
      warnings.unshift(
        `切缝弯板（${kPreset?.nameZh ?? state.kerfBend.pattern} · 桥长 ${kerfPhysics.avgSpringLengthMm} mm / 缝距 ${kerfPhysics.avgSpringWidthMm} mm）：${kerfPhysics.summaryZh}。`,
      );
    }
    if (preset.category === 'wood') warnings.push('切缝弯板靠细木桥扭转弯曲：切割时木纹尽量与切缝平行，先切一小条试弯，注意吹气防熏黑。');
  } else if (module === 'interlocking') {
    if (interlocking.pattern === 'staggeredBaffle') {
      warnings.push('鱼鳞铆接免斜槽零打磨：所有连接点均为同心 Ø2.6–3.0 mm 圆孔，可直接用 M3 子母螺钉（芝加哥螺丝）、Ø3 mm 尼龙按扣铆钉、空心铜铆钉或细绳穿孔拉结，角部已加双孔防旋转。');
    } else {
      const slot = (material.thickness + interlocking.kerfTolerance).toFixed(2);
      warnings.push(`当前槽宽 ${slot} mm。先切一对十字试槽，检查槽根到外缘及减重孔之间的窄颈，必要时加深肋板或取消邻近减重孔。`);
    }
  } else if (module === 'weaving') {
    warnings.push(`取一根 ${weaving.stripWidth} mm 宽的条带，按最急的交叉弧度试编。若孔边受拉或条带翘起，先降低编织起伏，再固定铆钉。`);
  } else {
    warnings.push('先切一段含两个折面的样条，标出山折和谷折，逐步折到标注角度。若开孔尖角撕裂，减小开孔比例并加宽纸桥或连接边。');
  }
  if (join === 'glueTab') warnings.push('先干配折带，再在搭接耳上薄涂适合片材的胶，压合至固化。');
  if (join === 'tabSlot') warnings.push('沿压痕折起插舌，穿过邻片接收槽，将舌肩扣在背面即可免胶锁定。');
  if (level !== 'stable') {
    warnings.push(
      module === 'origami'
        ? '接地支撑偏窄。调节折展进度，检查接地折边，并用小样复查站立状态。'
        : module === 'pullCut' ? '支撑不足。将提拉中心移回中间，降低高度或固定外缘。'
        : module === 'kerfBend'
          ? '接地支撑偏窄。可调大弯折角度（如 110°–150°）或调整切缝位置，使两端平稳落地。'
          : '接地支撑偏窄。加宽底座或拖动底部操控点扩大着地支撑面，再用实物小样复查。',
    );
  }
  return warnings;
}

export function evaluateStability(
  parts3D: Part3DMeshData[],
  state: DesignState,
  jointFit?: SelfLockJointFit,
  kerfPhysics?: KerfPhysicsMetrics,
  ribbon?: RibbonArchMetrics,
): StabilityMetrics {
  const sheets = parts3D.filter(part => part.group !== 'RIVET');
  const bounds = new Box3(), vertex = new Vector3(), moment = new Vector3();
  let sheetArea = 0;
  for (const { geometry, centroid } of sheets) {
    // Each panel keeps its own deformed centroid but consumes the flat stock area.
    const stock = geometry.userData.flatAreaMm2;
    if ((state.module === 'pullCut' || state.module === 'ribbonArch') && geometry.boundingBox && Number.isFinite(stock) && stock > 0) {
      bounds.union(geometry.boundingBox);
      sheetArea += stock;
      moment.addScaledVector(vertex.fromArray(centroid), stock);
      continue;
    }
    const pos = geometry.getAttribute('position');
    if (!pos) continue;
    for (let i = 0; i < pos.count; i++) {
      vertex.fromBufferAttribute(pos, i);
      if (Number.isFinite(vertex.x) && Number.isFinite(vertex.y) && Number.isFinite(vertex.z)) {
        bounds.expandByPoint(vertex);
      }
    }
    const integral = sheetMoments(geometry);
    if (integral.area > 0 && Number.isFinite(integral.area)) {
      sheetArea += integral.area;
      moment.add(integral.moment);
    }
  }
  const size = bounds.getSize(new Vector3());
  const center = sheetArea ? moment.divideScalar(sheetArea) : moment;
  if (state.module === 'origami' && sheets.every(p => Number.isFinite(p.geometry.userData.flatAreaMm2))) {
    sheetArea = sheets.reduce((total,p) => total+p.geometry.userData.flatAreaMm2,0);
  }
  // The thread can extend below a flat sheet. Use the sheet floor for the
  // sheet-only support estimate so the visibility switch cannot remove it.
  // Allow 2.5 mm of elastic seating for a flexible ribbon without moving the mesh.
  const threshold = state.module === 'ribbonArch' ? bounds.min.y + 2.5 : state.module === 'pullCut' ? bounds.min.y + .5 : Math.max(8, size.y * 0.05);
  const contacts: Point2D[] = [];
  for (const { geometry } of sheets) {
    const pos = geometry.getAttribute('position');
    if (!pos) continue;
    // Side walls duplicate the vertices of the two sheet skins.
    const skinVertices = (state.module === 'pullCut' || state.module === 'ribbonArch') && geometry.userData.sheetTopology?.skinVertices;
    const count = skinVertices ? 2 * skinVertices : pos.count;
    for (let i = 0; i < count; i++) {
      const y = pos.getY(i);
      if (!Number.isFinite(y) || y > threshold) continue;
      const x = pos.getX(i), z = pos.getZ(i);
      if (Number.isFinite(x) && Number.isFinite(z)) contacts.push({ x, y: z });
    }
  }
  const hull = convexHull(contacts);
  const margin = signedMargin(hull, { x: center.x, y: center.z });
  let level: StabilityMetrics['stabilityLevel'] = 'unstable';
  if (hull.length >= 3 && margin >= 8) level = 'stable';
  else if (hull.length >= 3 && margin >= -4) level = 'marginal';
  const distance = Math.abs(margin).toFixed(1);
  let verdictZh: string;
  if (hull.length < 3) verdictZh = '支撑不足，接地点尚未围成支撑面。';
  else if (level === 'stable') verdictZh = `站立稳定，重心投影距最近支撑边缘 ${distance} mm。`;
  else if (margin < 0) verdictZh = `${level === 'marginal' ? '临界站立' : '容易倾倒'}，重心投影超出支撑面 ${distance} mm。`;
  else verdictZh = `临界站立，重心投影距支撑边缘仅 ${distance} mm。`;

  return {
    boundingBoxMm: size.toArray(), centerOfMass: center.toArray(),
    groundHull2D: hull.map(p => [p.x, p.y]), supportAreaCm2: Math.abs(signedArea(hull)) / 100,
    estimatedWeightGrams: sheetArea * state.material.thickness * MATERIAL_PRESETS[state.material.id].densityKgM3 * 1e-6,
    partCount: sheets.length, isStandingStable: level === 'stable', stabilityLevel: level,
    stabilityMarginMm: margin, verdictZh, craftWarnings: craftWarnings(state, level, parts3D.length - sheets.length, sheets.length, jointFit, kerfPhysics, ribbon, sheets[0]?.geometry.userData.bridgeMm),
  };
}
