import { BufferGeometry, Float32BufferAttribute } from 'three';
import type {
  AgentMessage, ImportCheckReport, ImportCheckSeverity, ImportedOrigami2D, ImportedPullCut2D,
  ImportedUnitMesh3D, ImportedVector2D, UnitModelPortAnchor3D,
} from '../types/design';
import { hasOrigamiBorder, readDxfDrawing, readSvgDrawing } from './origamiImport';
import { extractUnitModelCandidates } from './unitModelPorts';
import { inspectDxfRaw, inspectMeshTopology, inspectPdfRaw, inspectSvgRaw } from './importInspectors';

export { inspectDxfRaw, inspectMeshTopology, inspectPdfRaw, inspectSvgRaw };

type Listener = (messages: AgentMessage[]) => void;
const listeners = new Set<Listener>();
let messages: AgentMessage[] = [];

export function getImportMessages(): AgentMessage[] {
  return messages.slice();
}

export function getLatestImportReport(): ImportCheckReport | undefined {
  return messages[messages.length - 1]?.importReport;
}

export function subscribeImportMessages(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(next: AgentMessage[]): void {
  messages = next;
  listeners.forEach(listener => listener(getImportMessages()));
}

export function clearImportMessages(): void {
  publish([]);
}

export function emitImportReport(report: ImportCheckReport): AgentMessage {
  const message: AgentMessage = {
    id: report.id, timestamp: report.timestamp, role: 'assistant', engineSource: 'local',
    content: report.headline + '\n' + report.summary, craftAdvice: report.suggestions, importReport: report,
  };
  publish([...messages.slice(-29), message]);
  return message;
}

type Module = ImportCheckReport['module'];
type Drawing = ReturnType<typeof inspectDxfRaw> | ReturnType<typeof inspectSvgRaw>;
const labels: Record<Module, string> = {
  origami: '折纸成型 · 2D 折痕图', pullCut: '拉花成型 · 2D 拉花图',
  kerfBend: '切缝弯板 · 2D 轮廓图', unitModel: '单元构成 · 3D 模型',
};
let sequence = 0;

function start(module: Module, fileName: string, format: string): ImportCheckReport {
  const timestamp = Date.now();
  return {
    id: 'import-' + timestamp + '-' + ++sequence, timestamp, module, moduleLabel: labels[module],
    fileKind: module === 'unitModel' ? '3d' : '2d', fileName, format, status: 'pass',
    headline: '', summary: '', checks: [], layers: [], suggestions: [],
  };
}

function check(report: ImportCheckReport, label: string, status: ImportCheckSeverity, detail: string, fix?: string): void {
  report.checks.push({ label, status, detail });
  if (status === 'error' || report.status === 'pass') report.status = status;
  if (fix && status !== 'pass') report.suggestions.push(fix);
}

function finish(report: ImportCheckReport, summary: string, tip: string): ImportCheckReport {
  const subject = report.moduleLabel.split(' · ')[0];
  report.headline = subject + { pass: '文件检查通过', warn: '文件有需要核对的项目', error: '文件需要修改' }[report.status];
  report.summary = summary;
  if (report.status === 'pass') report.suggestions.unshift(tip);
  return report;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : '未能解析文件。';
}

function drawingFormat(name: string, content: string): string {
  if (/\.svg$/i.test(name)) return 'SVG';
  if (/\.dxf$/i.test(name)) return 'DXF';
  if (/<svg\b/i.test(content)) return 'SVG';
  if (/^\s*0\s+SECTION\b/im.test(content)) return 'DXF';
  return '未知';
}

function inspectDrawing(format: string, content: string): Drawing | undefined {
  if (format === 'DXF') return inspectDxfRaw(content);
  if (format === 'SVG') return inspectSvgRaw(content);
}

const creaseColors = '将山折线设为红色 #FF0000（ACI 1），谷折线设为蓝色 #0000FF（ACI 5）。使用 ByLayer 时请修改图层颜色。';
const vectorExport = '在 Illustrator 中保留矢量路径，关闭栅格化后导出矢量 PDF、SVG 或 DXF。扫描图需先描摹并扩展为路径。';

function checkLayers(report: ImportCheckReport, drawing: Drawing): void {
  const { module, suggestions, layers } = report;
  const origami = module === 'origami', pull = module === 'pullCut';
  const issues: string[] = [];
  let unknown = 0, skipped = 0, total = 0, unsupported = 0;
  const roles = { M: '山折 (M)', V: '谷折 (V)', B: '外框 BORDER', ignore: '未识别颜色' };
  const otherRoles = { block: '未炸开 INSERT', annotation: '文字或标注', image: '位图', unsupported: '不支持的实体' };
  for (const layer of drawing.layers) {
    for (const { count, color, hidden, auxiliary, skipCut, role, kind } of layer.groups) {
      total += count;
      const ignored = module !== 'kerfBend' && (hidden || (pull ? skipCut : auxiliary));
      const other = kind === 'path' || kind === 'curve' ? undefined : otherRoles[kind];
      const unrecognized = origami && !ignored && kind === 'path' && role === 'ignore';
      if (unrecognized) unknown += count;
      if (ignored) skipped += count;
      if (kind === 'unsupported') unsupported += count;
      const curve = origami && kind === 'curve';
      const geometry = origami ? roles[role] : pull ? '切割图元' : '轮廓图元';
      layers.push({ name: layer.name, count, color,
        role: ignored ? '忽略/辅助' : curve ? '不支持的曲线' : other ?? geometry,
        status: !ignored && (unrecognized || other || curve || hidden || layer.nonPlanarCount) ? 'warn' : 'pass' });
    }
    if (module === 'kerfBend' && 'unitLabel' in drawing) {
      unsupported += layer.types.ELLIPSE ?? 0;
    }
  }
  if (drawing.insertCount) {
    issues.push(drawing.insertCount + ' 个未炸开的 INSERT 块');
    suggestions.push('在 Rhino 或 AutoCAD 中选中 INSERT 块，执行 Explode 炸开嵌套块，再导出图元。');
  }
  if (drawing.textCount) {
    issues.push(drawing.textCount + ' 个文字或标注（TEXT / DIMENSION）');
    suggestions.push('将文字和标注移出加工图层。需要切割的文字请在 Illustrator 中创建轮廓。');
  }
  if (drawing.rasterCount && !pull) {
    issues.push(drawing.rasterCount + ' 张位图，无法读取路径');
    suggestions.push('在 Illustrator 中对位图执行「图像描摹」和「扩展」，只导出矢量路径。');
  }
  if (drawing.nonPlanarCount) {
    issues.push(drawing.nonPlanarCount + ' 个图元的 Z 坐标偏离平面');
    suggestions.push('在 Rhino 顶视图中用 SetPt 只勾选 Z 并设为 0，或在 AutoCAD 中执行 FLATTEN。');
  }
  if (origami && drawing.curveCount) {
    issues.push(drawing.curveCount + ' 条不支持的曲线（ARC / CIRCLE / ELLIPSE / SPLINE）');
    suggestions.push('用 Rhino 的 Convert 将曲线转成直线段或多段线，重新指定折痕颜色。');
  }
  if (unsupported) {
    issues.push(unsupported + ' 个不支持的实体');
    suggestions.push(origami ? '在 AutoCAD 将折线转为 LINE 或 LWPOLYLINE，再按折痕类型分层。' :
      '在 AutoCAD 中提取边界并转换为多段线，再单独导出。');
  }
  if (origami && drawing.fillOnlyCount) {
    issues.push(drawing.fillOnlyCount + ' 个仅填充的图形');
    suggestions.push('在 Illustrator 中关闭填充，给折痕和外框设置可见描边。');
  }
  if (unknown) {
    issues.push(unknown + ' 个图元的描边颜色未识别');
    if (!suggestions.includes(creaseColors)) suggestions.push(creaseColors);
  }
  if (drawing.hiddenCount && !skipped) {
    issues.push(drawing.hiddenCount + ' 个隐藏图元');
    suggestions.push('导出前移除隐藏图元，只保留加工轮廓。');
  }
  const label = origami ? '图层与图元规范' : pull ? '图层与图元' : '图层与实体';
  const ignoredNote = skipped ? '，已忽略 ' + skipped + ' 个隐藏或辅助图元' + (pull ? '（含 SCORE / ENGRAVE 类）' : '') : '';
  check(report, label, issues.length ? 'warn' : 'pass',
    drawing.layers.length + ' 个图层或颜色组，' + total + ' 个图元' + ignoredNote + '。' + issues.join('、'));
}

function dimensions(...values: number[]): string {
  return values.map(value => Number(value.toFixed(3))).join(' × ') + ' mm';
}

function checkSize(report: ImportCheckReport, drawing: Drawing | undefined,
  parsed?: Pick<ImportedVector2D, 'origWidth' | 'origHeight' | 'sourceGeometry'>): void {
  const origami = report.module === 'origami', kerf = report.module === 'kerfBend';
  const min = origami ? 20 : 30, max = origami ? 1200 : kerf ? 1500 : 1000;
  const label = origami ? '单位与尺寸' : kerf ? '尺寸与长宽比' : '尺寸与单位';
  const notes: string[] = [];
  let warn = false;
  if (drawing && 'unitLabel' in drawing) {
    notes.push('DXF $INSUNITS ' + drawing.unitLabel);
    if (drawing.insUnits !== 4) {
      warn = true;
      report.suggestions.push('在 AutoCAD 用 -DWGUNITS 核对并换算为毫米，设置 INSUNITS = 4，按 1:1 导出。');
    }
  } else if (drawing && !drawing.millimeters && (origami || kerf)) {
    warn = true;
    notes.push(drawing.physicalUnits ? 'SVG 使用非毫米单位' : 'SVG 未声明完整的物理尺寸');
    report.suggestions.push('在 Illustrator 将画板单位设为毫米，导出时保留带 mm 的 width、height 及对应 viewBox。');
  }
  if (parsed) {
    const { origWidth, origHeight, sourceGeometry } = parsed;
    const width = sourceGeometry?.width ?? origWidth, height = sourceGeometry?.height ?? origHeight;
    report.dimensionsMm = dimensions(origWidth, origHeight);
    notes.unshift(report.dimensionsMm);
    if (Math.abs(width - origWidth) > .01 || Math.abs(height - origHeight) > .01) {
      notes.push('自动缩放前为 ' + dimensions(width, height));
    }
    if (Math.min(width, height) < min || Math.max(width, height) > max) {
      warn = true;
      notes.push('边长超出建议范围 ' + min + '–' + max + ' mm');
      report.suggestions.push('在 Rhino 用 Distance 量取已知边长，确认单位后按实际材料尺寸缩放。');
    }
    const ratio = Math.max(width, height) / Math.min(width, height);
    if (kerf && ratio > 8) {
      warn = true;
      notes.push('长宽比 ' + ratio.toFixed(1) + ':1，板材过窄');
      report.suggestions.push('加宽短边或分段弯折，将单板长宽比控制在 8:1 以内。');
    }
  } else notes.push('未取得有效尺寸');
  check(report, label, warn || !parsed ? 'warn' : 'pass', notes.join('，') + '。');
}

export function checkOrigamiImport(fileName: string, content: string, parsed?: ImportedOrigami2D, error?: unknown): ImportCheckReport {
  const format = drawingFormat(fileName, content), drawing = inspectDrawing(format, content);
  const report = start('origami', fileName, format);
  const failed = !parsed || !drawing || !!error;
  check(report, '文件与格式', failed ? 'error' : 'pass', failed ? reason(error) : format + ' 已解析。',
    '只导出折痕和外框，另存为 SVG 或 ASCII DXF 后重新导入。');
  const m = parsed?.mountainCount ?? 0, v = parsed?.valleyCount ?? 0;
  const summary = '识别到 ' + m + ' 条山折、' + v + ' 条谷折。';
  const groups = drawing?.layers.flatMap(l => l.groups).filter(g => g.kind === 'path' && !g.hidden && !g.auxiliary) ?? [];
  const causes: string[] = [];
  if (!m && !v) {
    if (groups.length && groups.every(g => g.role === 'B')) causes.push('可用线条均识别为外框，请核对黑色描边或 ByLayer ACI 7');
    if (groups.some(g => g.role === 'ignore')) causes.push('存在未识别的描边，请核对黄、绿、品红等颜色');
    if (drawing?.insertCount) causes.push('INSERT 块未炸开');
    if (drawing?.curveCount) causes.push('曲线不能直接作为折痕');
    if (!groups.length) causes.push('未找到可见折痕图元');
  }
  const missing = failed || (!m && !v);
  const detail = missing ? '缺少有效的红色山折或蓝色谷折。' + causes.join('、') :
    !m || !v ? '只有' + (m ? '山折，缺少蓝色谷折' : '谷折，缺少红色山折') + '。折纸通常需要交替设置山折和谷折。' : '';
  check(report, '折痕识别（山折 / 谷折）', missing ? 'error' : !m || !v ? 'warn' : 'pass', summary + detail, creaseColors);
  const closed = parsed?.inferredOutline !== undefined ? !parsed.inferredOutline :
    !!drawing && hasOrigamiBorder(format === 'SVG' ? readSvgDrawing(content) : readDxfDrawing(content));
  check(report, '闭合外框', closed ? 'pass' : 'warn', closed ? '已识别闭合的外框。' :
    '外框缺失或未闭合。' + (parsed ? '预览已根据折痕范围推算矩形。' : ''),
    '在 BORDER 图层画黑色 #000000（ACI 7）外框，用 Rhino Join 连接端点并确认闭合。');
  if (drawing) checkLayers(report, drawing);
  checkSize(report, drawing, parsed);
  return finish(report, closed ? summary + '外框已闭合。' : summary, '拖动「折叠进度」，核对山折和谷折方向后再试折。');
}

export function checkPullCutImport(fileName: string, input: string | ArrayBuffer | Uint8Array,
  parsed?: ImportedPullCut2D, error?: unknown): ImportCheckReport {
  const pdf = /\.pdf$/i.test(fileName) ? inspectPdfRaw(typeof input === 'string'
    ? Uint8Array.from(input, c => c.charCodeAt(0)) : new Uint8Array(input)) : undefined;
  const content = pdf ? '' : typeof input === 'string' ? input : new TextDecoder().decode(input);
  const format = pdf ? 'PDF' : drawingFormat(fileName, content), drawing = inspectDrawing(format, content);
  const report = start('pullCut', fileName, format);
  const images = pdf?.imageCount ?? drawing?.rasterCount ?? 0;
  // A successfully decoded Flate stream is stronger evidence than the raw byte scan.
  const rasterOnly = images > 0 && !parsed && !pdf?.hasVectorPaths;
  const invalid = !parsed || (!drawing && !pdf) || (pdf && !pdf.validHeader);
  const vectorDetail = pdf && !pdf.validHeader ? '缺少 %PDF- 文件头。' :
    rasterOnly ? '检测到位图，未识别到可用的矢量路径。' :
    !parsed ? reason(error) : '已识别矢量切线。' + (images ? '另含 ' + images + ' 张位图，无法作为切线。' : '');
  check(report, '矢量有效性', invalid ? 'error' : images ? 'warn' : 'pass', vectorDetail, vectorExport);
  check(report, '闭合外轮廓', parsed && !parsed.inferredOutline ? 'pass' : 'warn',
    !parsed ? '无法确认外轮廓。' : parsed.inferredOutline ? '缺少闭合外框，已自动生成圆形轮廓。' : '已识别闭合外轮廓。',
    '在 Rhino 中只选最外圈，用 Join 闭合外轮廓，内部切缝保留断口。');
  const slits = parsed?.slitCount ?? 0;
  const summary = '识别到 ' + slits + ' 条开放切缝' + (parsed?.ringEstimate ? '，估计 ' + parsed.ringEstimate + ' 圈' : '') + '。';
  const ringsOnly = !slits && !!parsed?.holes.length;
  const issue = ringsOnly ? '检测到闭合内圈但无开放切缝：拉花每一圈必须断开留出连接桥，不能画成完整闭合圆/多边形。' :
    error && parsed ? reason(error) : !slits ? '没有可拉展的开放切缝。' : slits < 6 ? '切缝少于 6 条，可能难以平滑拉展。' : '';
  check(report, '内部切缝数量', error || !slits ? 'error' : slits < 6 ? 'warn' : 'pass', summary + issue,
    error && slits ? '清除重合切线，加大过窄的间隙，检查切缝是否相交。' :
      '用 Rhino Split 或 Illustrator 剪刀工具断开每个内圈，删除短弧留出连接桥，相邻圈错开桥位，至少保留 6 条开放切缝。');
  if (drawing) checkLayers(report, drawing);
  if (pdf) {
    check(report, '图层与图元', pdf.unsupportedCount ? 'warn' : 'pass',
      'PDF 含 ' + images + ' 张图像、' + pdf.flateCount + ' 个 Flate 压缩流、' + pdf.unsupportedCount + ' 个不支持的图像压缩流。',
      '在 Illustrator 移除嵌入的压缩图片，只保留切割路径。');
  }
  checkSize(report, drawing, parsed);
  return finish(report, ringsOnly ? '检测到 ' + parsed?.holes.length + ' 个闭合内圈，未留出连接桥。' : summary,
    '从较小的拉展高度开始，观察各圈连接桥是否均匀受力。');
}

export function checkKerfVectorImport(fileName: string, content: string, parsed?: ImportedVector2D, error?: unknown): ImportCheckReport {
  const format = drawingFormat(fileName, content), drawing = inspectDrawing(format, content);
  const report = start('kerfBend', fileName, format);
  const { openChains = 0, disconnected = 0 } = parsed?.sourceGeometry ?? {};
  const failed = !parsed || !drawing || !!error;
  const summary = failed ? '未取得有效的闭合板材轮廓。' : '保留最大外轮廓及 ' + parsed.holes.length + ' 个内孔。';
  const notes: string[] = [];
  if (failed) notes.push(reason(error), '请检查端点间隙、未闭合路径或不支持的实体。');
  if (openChains) notes.push('另有 ' + openChains + ' 条未闭合路径。');
  if (disconnected) notes.push('另有 ' + disconnected + ' 个分离的外轮廓。');
  check(report, '闭合外轮廓', failed ? 'error' : notes.length ? 'warn' : 'pass', summary + notes.join(''),
    '用 Rhino ShowEnds 找到断点，修补间隙后 Join 闭合，或在 AutoCAD 用 PEDIT 合并并闭合。分离的板件请分别导出。');
  if (drawing) checkLayers(report, drawing);
  else report.suggestions.push('请导出带闭合轮廓的 SVG 或 DXF。');
  checkSize(report, drawing, parsed);
  return finish(report, summary, '先调整切缝方向和弯折区宽度，再用同厚度边角料试切。');
}

type Candidates = ReadonlyArray<Pick<UnitModelPortAnchor3D, 'kind'>>;

function modelGroups(mesh: ImportedUnitMesh3D): { candidates: Candidates; groups: number } {
  const geometry = new BufferGeometry();
  try {
    geometry.setAttribute('position', new Float32BufferAttribute(mesh.positions, 3));
    if (mesh.indices) geometry.setIndex(mesh.indices);
    const scale = 100 / Math.max(...mesh.origSizeMm);
    geometry.translate(0, mesh.origSizeMm[1] / 2, 0).scale(scale, scale, scale);
    let groups = 0;
    const candidates = extractUnitModelCandidates(geometry, mesh.brepFaces, count => { groups = count; });
    return { candidates, groups };
  } finally {
    geometry.dispose();
  }
}

function stlEncoding(buffer: ArrayBuffer): string {
  if (buffer.byteLength >= 84 && new DataView(buffer).getUint32(80, true) * 50 + 84 === buffer.byteLength) return '二进制 Binary';
  return /^\s*solid\b/i.test(new TextDecoder().decode(buffer.slice(0, 84))) ? 'ASCII' : '编码未知';
}

export function checkUnitModelImport(fileName: string, buffer: ArrayBuffer, parsed?: ImportedUnitMesh3D,
  candidates?: Candidates, error?: unknown): ImportCheckReport {
  const format = /\.stl$/i.test(fileName) ? 'STL' : /\.st(?:ep|p)$/i.test(fileName) ? 'STEP' : '未知';
  const report = start('unitModel', fileName, format);
  const description = format === 'STL' ? 'STL（' + stlEncoding(buffer) + '）' : format;
  if (!parsed || error || format === '未知') {
    check(report, '格式与解析', 'error', description + '。' + reason(error),
      '在 Rhino 或 Blender 中以毫米导出二进制或 ASCII .stl，确保三角面少于 250,000 个。');
    report.suggestions.push('在 SolidWorks 中选择实体，另存为 .step / .stp，使用 AP203、AP214 或 AP242，避免只导出线框。');
    return finish(report, '未能读取三维实体，请核对导出格式。', '');
  }
  check(report, '格式与解析', 'pass', description + ' 已解析。');
  const { triangleCount, origSizeMm } = parsed;
  check(report, '三角面密度', triangleCount > 30000 ? 'warn' : 'pass',
    triangleCount.toLocaleString('en-US') + ' 个三角面。' + (triangleCount > 30000 ? '实时装配可能卡顿。' : ''),
    '用 Rhino ReduceMesh 或 Blender Decimate 将面数降至 30,000 以下，优先保留连接面。');
  const [x, y, z] = origSizeMm, max = Math.max(x, y, z), min = Math.min(x, y, z);
  report.dimensionsMm = dimensions(x, y, z);
  const sizeIssues: string[] = [];
  if (max < 5 || max > 2000) {
    sizeIssues.push(max < 5 ? '最大边小于 5 mm，可能按米或厘米导出。' : '最大边超过 2000 mm，请核对比例。');
    report.suggestions.push('在 Rhino 或 SolidWorks 测量一条已知边长，将模型单位换算为毫米后按 1:1 重新导出。');
  }
  if (min < .5 || max > min * 30) {
    sizeIssues.push('最短边小于 0.5 mm 或长短边比超过 30，可能是薄壳。');
    report.suggestions.push('在 Rhino 检查壁厚，必要时用 OffsetSrf 加厚并封闭侧壁。');
  }
  check(report, '原始尺寸与单位', sizeIssues.length ? 'warn' : 'pass', report.dimensionsMm + '。' + sizeIssues.join(''));
  const { boundaryEdges, nonManifoldEdges, degenerateTris } = inspectMeshTopology(parsed);
  const issues: string[] = [];
  if (boundaryEdges) {
    issues.push('发现 ' + boundaryEdges + ' 条开放边，网格未完全封闭。');
    report.suggestions.push('打印前用 Rhino ShowEdges 定位开放边，对平面孔洞执行 Cap，或在 Blender 中封口。');
  }
  if (nonManifoldEdges) {
    issues.push('发现 ' + nonManifoldEdges + ' 条非流形边，可能有重叠面或内部面。');
    report.suggestions.push('在 Blender 选择非流形元素，删除内部面和重叠面，合并重复顶点后再检查。');
  }
  if (degenerateTris) {
    issues.push('检测到 ' + degenerateTris + ' 个零面积三角面。');
    report.suggestions.push('在 Blender 编辑模式中执行「清理 → 融并退化几何」，再导出网格。');
  }
  check(report, '网格封闭性与流形检查', issues.length ? 'warn' : 'pass', issues.join('') || '封闭实体网格，适合 3D 打印。');
  const model = candidates ? { candidates, groups: parsed.brepFaces?.length } : modelGroups(parsed);
  const faces = model.candidates.filter(p => p.kind === 'face').length, points = model.candidates.length - faces;
  const summary = '识别到 ' + faces + ' 个候选连接面、' + points + ' 个候选连接点。';
  report.layers = [
    { name: format === 'STEP' ? 'B-Rep 实体面' : '共面聚类面', role: '面分组', count: model.groups ?? faces, status: 'pass' },
    { name: '候选连接面', role: '面连接', count: faces, status: faces < 2 ? 'warn' : 'pass' },
    { name: '候选连接点', role: '点连接', count: points, status: points < 2 ? 'warn' : 'pass' },
  ];
  check(report, '面分组与连接位识别', faces < 2 || points < 2 ? 'warn' : 'pass', summary,
    '连接位不足两个。请用「点击表面自选」补充连接位，或在 CAD 中简化曲面并预留平面。');
  if (z > Math.max(x, y) || z < Math.min(x, y) || x < Math.min(y, z)) {
    report.suggestions.push('若 CAD 导入后方向不符，请尝试「朝向修正（Z→Y 躺平 / X→Y 翻正）」。');
  }
  return finish(report, summary, '先选择一对连接位试搭，再增加单元数量。');
}
