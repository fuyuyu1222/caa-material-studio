import { useEffect, useMemo, useRef, useState } from 'react';
import { Maximize, Minus, Plus, TriangleAlert, X } from 'lucide-react';
import { netCutArea, placedLaserGeometry } from '../engine/nesting';
import type { BlueprintModalProps } from '../types/ui';

const colors = { CUT: '#DC2626', SCORE: '#2563EB', ENGRAVE: '#15803D' };
const layers = ['CUT', 'SCORE', 'ENGRAVE'] as const;
const button = 'rounded border border-swiss-line bg-white px-3 py-1.5 hover:border-swiss-cobalt hover:text-swiss-cobalt disabled:opacity-40';
const iconButton = button + ' grid h-8 w-8 place-items-center !p-0';

function Inspector({ feedback, exportAllDXF, exportAllSVG, exportAllAI, output, state, onPatchState, onClose, onExportDXF, onExportSVG, onExportAI }: BlueprintModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [selectedSheet, setSheet] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [selectedPart, setPart] = useState('');
  const [visible, setVisible] = useState({ CUT: true, SCORE: true, ENGRAVE: true });
  const ribbon = state.module === 'ribbonArch';
  const origami = state.module === 'origami';
  const lace = origami && state.origami.hingeMode === 'edgeLace';
  const metal = origami && state.origami.hingeMode === 'metalFold';
  const pullCut = state.module === 'pullCut';
  const rimLace = output.pullCutAssembly?.rimLace;
  const sliderLabel = ribbon ? '单条限长' : pullCut ? '板材尺寸' : origami ? '板幅宽' : '整体尺寸';
  const sliderValue = ribbon ? state.ribbonArch.maxStripLength : pullCut ? state.pullCut.sheetDiameter : origami ? state.origami.sheetWidth : state.surface.scale;
  const [initialSize] = useState(sliderValue);
  function resize(value: number) {
    onPatchState?.(ribbon ? { ribbonArch: { maxStripLength: value } }
      : pullCut ? { pullCut: { sheetDiameter: value } }
      : origami ? { origami: { sheetWidth: value } } : { surface: { scale: value } });
  }
  const layout = output.nestedLayout;
  const { bedWidth, bedHeight, sheetCount, overflowParts } = layout;
  const [bbW, bbH, bbD] = output.stability.boundingBoxMm.map(n => Math.round(n));
  const sheet = Math.min(selectedSheet, Math.max(0, sheetCount - 1));
  const placements = useMemo(() => layout.placements.filter(p => p.sheetIndex === sheet)
    .map(p => ({ part: p.part, drawing: placedLaserGeometry(p) })), [layout.placements, sheet]);
  const area = useMemo(() => placements.reduce((sum, { part }) => sum+netCutArea(part),0), [placements]);
  const inspected = placements.find(({ part }) => part.id === selectedPart)?.part;
  const holes = placements.reduce((n,p) => n+p.drawing.circles.length,0);
  const slits = placements.reduce((n,p) => n+p.drawing.cutPaths.length,0);
  const validBed = bedWidth > 0 && bedHeight > 0;
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  function fit() {
    setZoom(1);
    scroll.current?.scrollTo(0, 0);
  }
  return <dialog ref={dialog} aria-labelledby="blueprint-heading" onCancel={e => { e.preventDefault(); onClose(); }}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Escape') onClose();
      else if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const next = sheet + (e.key === 'ArrowLeft' ? -1 : 1);
        if (next >= 0 && next < sheetCount) {
          setSheet(next);
          setPart('');
          fit();
          dialog.current?.querySelectorAll<HTMLButtonElement>('[aria-label="板材选择"] button')[next]?.focus();
        }
      } else if (e.key === '+' || e.key === '=') setZoom(z => Math.min(8, z * 1.5));
      else if (e.key === '-') setZoom(z => Math.max(0.5, z / 1.5));
      else if (e.key === '0') fit();
      else return;
      e.preventDefault();
      e.stopPropagation();
    }}
    onClick={e => { if (e.target === dialog.current) onClose(); }}
    className="m-auto h-[92dvh] max-h-[96dvh] w-[96vw] max-w-[1440px] overflow-hidden rounded-md border border-swiss-line bg-white p-0 text-swiss-ink backdrop:bg-black/25">
    <div className="flex h-full flex-col font-sans text-xs">
      {feedback && <div role="status" className="absolute left-1/2 top-2 z-10 max-w-[85%] -translate-x-1/2 break-all rounded bg-swiss-ink px-4 py-2 text-white shadow">{feedback.text}</div>}
      <header className="flex items-center justify-between gap-4 border-b border-swiss-line px-5 py-4">
        <div>
          <h2 id="blueprint-heading" className="text-xl font-semibold tracking-tight">激光展开图 / Blueprint</h2>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-swiss-muted">
            <span>{state.title}</span>
            <span>·</span>
            <span className="font-mono font-semibold text-swiss-ink">整体尺寸 {bbW} × {bbH} × {bbD} mm</span>
            <span>·</span>
            <span className="font-mono">板幅 {bedWidth} × {bedHeight} mm</span>
          </p>
        </div>
        <button className={iconButton} aria-label="关闭蓝图" onClick={onClose}><X size={16} /></button>
      </header>
      {overflowParts.length > 0 && <div role="alert" className="flex max-h-20 gap-2 overflow-auto border-b border-amber-200 bg-amber-50 px-5 py-2 text-amber-900">
        <TriangleAlert size={15} className="shrink-0" /><span>有 {overflowParts.length} 个零件超出板幅，未排入图纸。{overflowParts.join('、')}</span>
      </div>}
      {output.origamiAssembly?.fabricationWarning && <p role="alert" className="bg-amber-50 px-5 py-2 text-amber-900">
        {output.origamiAssembly.fabricationWarning}
      </p>}
      {rimLace?.warning && <p role="alert" className="bg-amber-50 px-5 py-2 text-amber-900">{rimLace.warning}</p>}
      {ribbon ? (
        <div className="flex flex-wrap gap-x-3 gap-y-1 border-b border-swiss-line bg-swiss-paper px-5 py-2 text-[11px]">
          <strong>弯带叠拱 · 本板 {placements.length} 条</strong>
          <span className="text-swiss-cut">红线切割矩形条带{holes ? '与 '+holes+' 个圆孔' : ''}</span>
          <span className="text-swiss-cobalt">蓝色短线标记接点，通宽刻线对齐拼接端</span>
          <span className="text-green-800">绿字标注编号、尺寸与接点数。按层号和字母顺序搭接。</span>
        </div>
      ) : rimLace ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-swiss-line bg-swiss-paper px-5 py-2 text-[11px]">
          <strong>外圈穿线孔　<span className="font-mono text-swiss-cut">CUT · 本板 {holes} 孔</span>
            {rimLace.count > 0 && <>　每片 {rimLace.count} 孔 · Ø{state.pullCut.rimHoleMm} mm · {rimLace.skipped ? '基础' : '实际'}孔距 {rimLace.pitchMm.toFixed(2)} mm</>}
          </strong>
          <span>{rimLace.count > 0 ? '红色小圆为切穿孔。将 PC1 和 PC2 同向叠合，对齐孔位后穿线。' : '本次图纸未生成穿线孔。请返回调整参数。'}</span>
        </div>
      ) : lace || metal ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-swiss-line bg-swiss-paper px-5 py-2 text-[11px]">
          <strong>{lace ? '打孔穿线' : '金属折叠 · 点划折痕'}　<span className="font-mono text-swiss-cut">
            CUT · 本板 {holes} 孔{metal && ` · ${slits} 条短缝`}</span></strong>
          <span>{lace ? '按绿色编号配对折板。红圈为穿线孔，蓝色绑线仅在三维预览中显示。'
            : '红圈和短缝均切穿，空白处留桥。请勿把点划线连成整条切割线。'}</span>
        </div>
      ) : output.moduleTiers && output.moduleTiers.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-swiss-line bg-swiss-paper px-5 py-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold text-swiss-ink">标准模块分级（{output.moduleTiers.length} 种尺寸）：</span>
            {output.moduleTiers.map(t => (
              <span key={t.tier} className="inline-flex items-center gap-1 rounded border border-swiss-line bg-white px-2 py-0.5 font-mono text-[10px]">
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: t.color }} />
                <strong>{t.tier}</strong>
                <span className="text-swiss-muted">Ø{t.diameterMm} mm</span>
                <span>× {t.count} 件</span>
              </span>
            ))}
          </div>
          <span className="text-[10px] text-[#15803D]">
            {pullCut ? '红色 CUT 包含外框、内孔与单次切缝。' : '绿色 ENGRAVE 图层包含随图纸导出的零件编号（如 M1-01）。'}
          </span>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-swiss-line px-4 py-2">
        <div className="flex max-w-full gap-1 overflow-x-auto" aria-label="板材选择" role="group">
          {Array.from({ length: sheetCount }, (_, i) => <button key={i} aria-pressed={i === sheet}
            className={'shrink-0 rounded border px-3 py-1.5 font-mono ' + (i === sheet ? 'border-swiss-cobalt bg-swiss-cobalt text-white' : 'border-swiss-line')}
            onClick={() => { setSheet(i); setPart(''); fit(); }}>Sheet {i + 1}</button>)}
        </div>
        {onPatchState && (
          <div className="flex flex-wrap items-center gap-1">
          <label className="flex items-center gap-2 rounded border border-swiss-line bg-swiss-paper px-2.5 py-1 text-[11px]">
            <span className="shrink-0 font-semibold text-swiss-ink">{sliderLabel}</span>
            <input
              type="range"
              aria-label={sliderLabel}
              className="swiss-slider w-28"
              min={ribbon ? 240 : pullCut ? 100 : origami ? 120 : 180}
              max={ribbon ? 600 : origami ? 560 : 450}
              step={pullCut ? .1 : origami ? 10 : 1}
              value={sliderValue}
              onChange={e => resize(e.currentTarget.valueAsNumber)}
            />
            <span className="min-w-[4.2rem] shrink-0 whitespace-nowrap text-right font-mono text-[11px] font-semibold tabular-nums text-swiss-cobalt">
              {pullCut ? Number(sliderValue.toFixed(1)) : Math.round(sliderValue)} mm
            </span>
          </label>
          {sliderValue !== initialSize && <button className={button} onClick={() => resize(initialSize)}>恢复打开前尺寸</button>}
          </div>
        )}
        <div className="flex gap-1" role="group" aria-label="预览图层">
          <span className="self-center text-swiss-muted">仅预览</span>
          {layers.map(layer => <button key={layer} aria-pressed={visible[layer]} onClick={() => setVisible(v => ({ ...v, [layer]: !v[layer] }))}
            className={button + ' flex items-center gap-1.5 font-mono'} style={{ opacity: visible[layer] ? 1 : 0.5 }}>
            <span className="h-0.5 w-3" style={{ backgroundColor: colors[layer] }} />{layer}</button>)}
        </div>
      </div>
      <div ref={scroll} className="swiss-grid-bg min-h-0 flex-1 overflow-auto" style={{ containerType: 'size' }} tabIndex={0} aria-label="蓝图滚动区域">
        {validBed && sheetCount > 0 ? <div className="grid min-h-full min-w-full place-items-center p-4" style={{ width: 'max-content', height: 'max-content' }}>
          <svg role="img" aria-label={`第 ${sheet + 1} 张激光展开图`} width={bedWidth + 'mm'} height={bedHeight + 'mm'}
            viewBox={`0 0 ${bedWidth} ${bedHeight}`} className="block max-w-none bg-white outline outline-1 outline-swiss-line"
            style={{ width: `calc(min(100cqw - 2rem, (100cqh - 2rem) * ${bedWidth / bedHeight}) * ${zoom})`, height: 'auto', aspectRatio: `${bedWidth}/${bedHeight}` }}>
            <g transform={`translate(0 ${bedHeight}) scale(1 -1)`}>
              {placements.map(({ part, drawing }) => <g key={part.id} onClick={() => setPart(part.id)} className="cursor-pointer">
                <title>{part.label}</title>
                {visible.CUT && <g stroke={colors.CUT} fill="none" strokeWidth={0.35}>
                  {drawing.contours.map((loop, i) => <polygon key={i} points={loop.map(p => p.x + ',' + p.y).join(' ')}
                    fill={part.id === selectedPart ? '#2546F010' : 'transparent'} />)}
                  {drawing.cutPaths.map((path, i) => <polyline key={'p' + i} points={path.map(p => p.x + ',' + p.y).join(' ')} />)}
                  {drawing.circles.map((c, i) => <circle key={i} cx={c.x} cy={c.y} r={c.r} />)}
                </g>}
                {visible.SCORE && <g stroke={colors.SCORE} strokeWidth={0.35}>
                  {drawing.scores.map(({ start, end }, i) => <line key={i} x1={start.x} y1={start.y} x2={end.x} y2={end.y} />)}
                </g>}
                {visible.ENGRAVE && <g fill={colors.ENGRAVE}>
                  {drawing.labels.map((t, i) => <text key={i} fontSize={t.size} fontFamily="monospace" fontWeight="600"
                    transform={`translate(${t.x} ${t.y}) rotate(${t.angle}) scale(1 -1)`}>{t.text}</text>)}
                </g>}
              </g>)}
            </g>
          </svg>
        </div> : <div className="grid h-full place-items-center text-swiss-muted">暂无可排版零件</div>}
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-swiss-line px-4 py-3">
        <div><p className="font-mono">本板 {placements.length} 件 · 利用率 {validBed ? (100 * area / (bedWidth * bedHeight)).toFixed(1) : 0}%</p>
          {!!placements.length && <label className="mt-1 flex flex-wrap items-center gap-1 text-swiss-muted">检查零件
            <select value={inspected?.id ?? ''} onChange={e => setPart(e.target.value)} className="bg-transparent">
              <option value="">选择编号</option>{placements.map(({ part }) => <option key={part.id} value={part.id}>{part.label}</option>)}
            </select>{inspected && <span>{inspected.width.toFixed(1)} × {inspected.height.toFixed(1)} mm
              {(rimLace || lace || metal) && inspected.cutCircles.length > 0 && ` · ${inspected.cutCircles.length} 孔 Ø${+(2*inspected.cutCircles[0].r).toFixed(2)} mm`}
            </span>}
          </label>}
        </div>
        <div className="flex items-center gap-1 font-mono">
          <button className={iconButton} aria-label="缩小" disabled={zoom <= 0.5} onClick={() => setZoom(z => Math.max(0.5, z / 1.5))}><Minus size={14} /></button>
          <span className="w-20 text-center">视图 {Math.round(zoom * 100)}%</span>
          <button className={iconButton} aria-label="放大" disabled={zoom >= 8} onClick={() => setZoom(z => Math.min(8, z * 1.5))}><Plus size={14} /></button>
          <button className={iconButton} aria-label="适合窗口" onClick={fit}><Maximize size={14} /></button>
        </div>
        <div className="grid gap-1">
          <div className="flex flex-wrap items-center justify-end gap-1">
            <span>导出 1:1 mm · {sheetCount ? `当前第 ${sheet + 1}/${sheetCount} 板` : '暂无图纸'}</span>
            <button className={button} disabled={!placements.length} onClick={() => onExportDXF(sheet)}>DXF</button>
            <button className={button} disabled={!placements.length} onClick={() => onExportSVG(sheet)}>SVG</button>
            <button className={button} disabled={!placements.length} onClick={() => onExportAI(sheet)}>.AI</button>
          </div>
          {sheetCount > 1 && <div className="flex flex-wrap items-center justify-end gap-1 text-swiss-cobalt">
            <strong>全部 {sheetCount} 板 (ZIP)</strong>
            <button className={button} onClick={exportAllDXF}>DXF</button>
            <button className={button} onClick={exportAllSVG}>SVG</button>
            <button className={button} onClick={exportAllAI}>.AI</button>
          </div>}
        </div>
      </footer>
    </div>
  </dialog>;
}

export function BlueprintModal(props: BlueprintModalProps) {
  return props.open ? <Inspector {...props} /> : null;
}
