import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Move3d, Plus, RotateCcw, Trash2, Upload } from 'lucide-react';
import {
  ORIGAMI_SURFACE_NAMES, ORIGAMI_PATTERN_PRESETS, ORIGAMI_KNIFE_VARIANTS, ORIGAMI_HINGE_PRESETS,
  INTERLOCKING_PATTERN_PRESETS,
  RIBBON_ARCH_PATTERN_PRESETS, RIBBON_ARCH_FASTENER_PRESETS, RIBBON_ARCH_TINT_PRESETS,
  KERF_PATTERN_PRESETS, PULLCUT_CONNECT_LAYOUTS, PULLCUT_PATTERN_PRESETS, PULLCUT_PROFILE_PRESETS,
  RIM_THREAD_COLORS, maxRimThreadMm,
  KERF_SHEET_SHAPE_PRESETS, KERF_HINGE_LAYOUT_PRESETS,
  KIRIGAMI_CUTOUT_PRESETS,
  LASER_BED_PRESETS,
  MATERIAL_PRESETS,
  SELFLOCK_PATTERN_PRESETS,
  SELFLOCK_JOIN_PRESETS,
  KIRIGAMI_JOIN_PRESETS,
  SURFACE_PRESETS, UNIT_MODEL_CONNECT_LAYOUTS, UNIT_MODEL_PRESETS,
} from '../data/presets';
import { UnitModelStage, unitModeName, unitSurfaceNames } from './UnitModelStage';
import { Millimetres, PullCutSculptControls } from './PullCutSculptControls';
import { SNAP_UNIT_LIMIT } from '../engine/unitModel';
import { parseUnitModelFile, suggestDefaultUnitPorts } from '../engine/unitModelImport';
import type { RibbonArchConfig, UnitModelConfig } from '../types/design';
import { KerfStage } from './KerfStage';
import { defaultKerfConnectionPoints, pointInSheet, resolveKerfConnectionPoints2D } from '../engine/kerfHinge';
import { createDefaultKerfZone, resolveKerfSheetOutline, resolveKerfZones } from '../engine/kerfBend';
import { placedLaserGeometry } from '../engine/nesting';
import { generateOrigamiTemplateSVG, parseOrigamiFile } from '../engine/origamiImport';
import { triggerDownload } from '../exporters/xrExport';
import { checkKerfVectorImport, checkOrigamiImport, checkPullCutImport, checkUnitModelImport, emitImportReport } from '../engine/importCheck';
import type { ImportedPullCut2D, PullCutConfig, Point2D } from '../types/design';
import { preparePullCutImport } from '../engine/pullCut';
import { suggestPullCutPorts } from '../engine/pullCutPorts';
import { generatePullCutTemplateSVG, parsePullCutFile } from '../engine/pullCutImport';
import { parseVectorFile } from '../engine/vectorImport';
import { getAllowedSelfLockJoinModes, isOrigamiPattern, resolveOrigamiHingeMode, resolveSelfLockJoinMode, type KerfBendZone, type ModuleType, type SurfaceType } from '../types/design';
import { buildModuleSwitchPatch, buildSurfaceSwitchPatch } from '../xr/workbench';
import { OrigamiModeSwitch } from './OrigamiModeSwitch';
import { toggleOrigamiPort, portDefinition } from './origamiPorts';
import { findNextSnapAttachment, suggestDefaultOrigamiPorts } from '../engine/origamiModular';
import type { OrigamiConfig, OrigamiAssemblyInfo, OrigamiPortAnchor3D } from '../types/design';
import type { LeftControlRackProps, OrigamiSnapOptionsProps } from '../types/ui';

const modules = [
  ['selfLock', '自锁拼片', 'Self-Lock'],
  ['interlocking', '开槽插接', 'Interlock'],
  ['kirigami', '切割折叠', 'Kirigami'],
  ['weaving', '条带编织', 'Weaving'],
  ['origami', '折纸成型', 'Origami'],
  ['kerfBend', '切缝弯板', 'Kerf Bend'],
  ['pullCut', '拉花成型', 'Pull-Cut'],
  ['unitModel', '单元构成', 'STL · STEP'],
  ['ribbonArch', '弯带叠拱', 'Ribbon Arch'],
] as const;

const shortNames: Record<SurfaceType, string> = {
  mobius: 'Möbius',
  torus: 'Torus Arch',
  saddle: 'Hyperbolic',
};

const drawings: Record<SurfaceType | ModuleType, ReactNode> = {
  ribbonArch: <>
    {[2, 1, 0].map(i => <g key={i} transform={'translate('+(i*3)+' '+(-i*4)+')'}>
      <path fill="var(--card-bg)" d="M3 29C4 12 10 12 15 16S23 20 27 14 38 11 41 25L38 28C35 14 32 13 28 18S20 24 14 20 8 18 6 31Z"/>
      <path strokeWidth="2.1" d="m9 16 2-.2m10 3 2-1m9-6 1.8.6"/>
    </g>)}
  </>,
  unitModel: <>
    <path d="M7 10 21 3h9l13 7v13l-18 8-18-8ZM7 10l18 8 18-8M25 18v13M21 3l4 15 5-15"/>
    <g fill="currentColor"><circle cx="7" cy="10" r="1.8"/><circle cx="43" cy="10" r="1.8"/><circle cx="25" cy="18" r="2"/><circle cx="25" cy="31" r="1.8"/></g>
  </>,
  origami: <><path d="M3 17 25 3 47 17 25 31ZM3 17l22 5 22-5M25 3v19"/><path strokeDasharray="2 2" d="m3 17 22-5 22 5M25 22v9"/></>,
  pullCut: <>
    <ellipse cx="25" cy="24" rx="21" ry="6"/>
    <ellipse cx="25" cy="17" rx="17" ry="5"/>
    <ellipse cx="25" cy="11" rx="12" ry="4"/>
    <ellipse cx="25" cy="6" rx="6" ry="2"/>
    <path d="M4 24Q7 10 19 6M46 24Q43 10 31 6M10 28l6-7-2-8 8-5m18 20-6-7 2-8-8-5M25 30l-9-9 9-6 9 6z"/>
  </>,
  kerfBend: <>
    <path d="M4 25C10 8 20 5 28 7C37 9 43 16 46 25L36 28C33 20 29 15 24 14C19 13 15 17 12 28Z"/>
    <path d="M13 13l5 3M17 10l5 3M22 9l4 4M28 10l3 5M33 13l3 5M37 17l3 4"/>
    <path strokeDasharray="2 1.8" d="M10 18l5 3M25 11l3 5M35 20l4 3"/>
  </>,
  mobius: <>
    <path d="M5 19C7 9 24 3 39 8C49 12 46 23 36 27C25 32 17 21 11 17C8 15 6 17 5 19ZM5 19C3 24 9 28 16 27L24 24M14 16C24 9 37 10 42 16M20 20C29 28 39 24 44 18"/>
  </>,
  torus: <g transform="rotate(-14 25 17)">
    <ellipse cx="25" cy="17" rx="21" ry="11"/><ellipse cx="25" cy="16" rx="11" ry="5"/>
    <path d="M4 17Q21 36 46 17M8 11Q24 2 42 13M12 9Q10 13 15 16M35 16Q41 15 42 11M25 21V28"/>
  </g>,
  saddle: <><path d="M4 12Q14 20 24 5Q34 23 46 20Q37 21 26 30Q16 15 4 12ZM10 14Q21 17 29 12M17 20Q30 17 36 18M24 27Q33 20 42 20M11 15Q18 11 24 5M18 13Q25 21 32 25"/></>,
  selfLock: <>
    <path d="M25 5C25 13 18 18 10 22C17 21 22 22 25 29C28 22 33 21 40 22C32 18 25 13 25 5Z"/>
    <path d="M12 10C14 14 11 17 6 19M38 10C36 14 39 17 44 19M19 28C22 25 28 25 31 28"/>
  </>,
  kirigami: <><path d="M5 11L15 5L25 10L35 4L45 9V25L35 20L25 27L15 22L5 28Z"/><path strokeDasharray="2 2" d="M15 5V22M25 10V27M35 4V20"/></>,
  interlocking: <>{[0, 1, 2, 3].map(i => <g key={i}>
    <path d={`M${4+i*5} ${17-i*3}l23 12v-5l-23 -12z`}/>
    <path d={`M${6+i*7} ${22+i*2}l18 -12v-5l-18 12z`}/>
  </g>)}</>,
  weaving: <>{[0, 1, 2, 3].map(i => <g key={i}>
    <path d={`M5 ${5+i*6}h40v3H5z`}/>
    <path fill="currentColor" stroke="none" d={`M${9+i*9} 3h3v26h-3z`}/>
    <path stroke="var(--card-bg)" strokeDasharray="4 8" strokeDashoffset={i%2*6} strokeWidth="4" d={`M${10.5+i*9} 4v25`}/>
  </g>)}</>,
};

function Thumbnail({ kind }: { kind: keyof typeof drawings }) {
  return <svg aria-hidden="true" viewBox="0 0 50 34" className="mx-auto h-7 w-12" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinejoin="round" strokeLinecap="round">{drawings[kind]}</svg>;
}

function Section({ id, zh, en, children }: { id?: string; zh: string; en: string; children: ReactNode }) {
  return <section id={id} className="border-b border-swiss-line px-3 py-3">
    <h2 className="mb-2 flex flex-wrap items-baseline gap-x-1.5 text-sm font-bold">
        <span>{zh}</span>
      <span className="text-[9px] font-semibold tracking-wider text-swiss-muted">{en}</span>
    </h2>
    {children}
  </section>;
}

function Slider({ label, value, min, max, step, unit = '', change, action }: {
  action?: ReactNode;
  label: string; value: number; min: number; max: number; step: number; unit?: string; change: (value: number) => void;
}) {
  const readout = Number(value.toFixed(3)) + unit;
  const [draft, setDraft] = useState<string | null>(null);
  function commit(raw: string) {
    setDraft(null);
    const input = Number(raw);
    if (!raw.trim() || !Number.isFinite(input)) return;
    const clamp = (n: number) => Math.min(max, Math.max(min, n));
    const ticks = Math.round((clamp(input) - min) / step + 1e-9);
    const next = clamp(Number((min + ticks * step).toFixed(10)));
    if (next !== value) change(next);
  }
  return <div className="grid min-h-7 grid-cols-[6.6rem_1fr_3.2rem] items-center gap-2 text-[11px]">
    <span>{label}{action}</span>
    <input type="range" className="swiss-slider focus-visible:ring-2 focus-visible:ring-swiss-cobalt" min={min} max={max} step={step} value={value}
      aria-label={label} aria-valuetext={readout} onChange={e => change(e.currentTarget.valueAsNumber)} />
    {draft === null ? (
      <button type="button" title="点击输入精确数值" aria-label={label + '精确输入'}
        className="text-right font-mono text-[10px] tabular-nums underline decoration-dashed decoration-swiss-line underline-offset-2 hover:text-swiss-cobalt"
        onClick={() => setDraft(String(value))}>{readout}</button>
    ) : (
      <input autoFocus type="text" inputMode="decimal" aria-label={label + '数值'} value={draft}
        className="w-full rounded border border-swiss-cobalt px-1 text-right font-mono text-[11px]"
        onFocus={e => e.currentTarget.select()} onChange={e => setDraft(e.target.value)}
        onBlur={e => commit(e.currentTarget.value)}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || !['Enter', 'Escape'].includes(e.key)) return;
          e.preventDefault();
          e.stopPropagation();
          if (e.key === 'Escape') e.currentTarget.value = '';
          e.currentTarget.blur();
        }} />
    )}
  </div>;
}

function Toggle({ label, value, change }: { label: string; value: boolean; change: (value: boolean) => void }) {
  return <label className="flex min-h-7 items-center justify-between text-xs">{label}
    <input type="checkbox" checked={value} className="h-4 w-4 accent-swiss-cobalt" onChange={e => change(e.currentTarget.checked)}/>
  </label>;
}

function Blueprint({ output, onOpenBlueprint }: Pick<LeftControlRackProps, 'output' | 'onOpenBlueprint'>) {
  const layout = output.nestedLayout;
  return <>
    <button type="button" aria-label="放大查看图纸" onClick={onOpenBlueprint} className="group relative block w-full rounded border border-swiss-line bg-white p-2 hover:border-swiss-cobalt">
      <svg role="img" aria-label="第一张板材排版" viewBox={`0 0 ${layout.bedWidth || 1} ${layout.bedHeight || 1}`} className="block h-36 w-full" fill="none">
        <rect width={layout.bedWidth} height={layout.bedHeight} stroke="#E2E2DE" />
        <g transform={`translate(0 ${layout.bedHeight}) scale(1 -1)`}>
          {layout.placements.filter(p => p.sheetIndex === 0).map(p => {
            const { contours, cutPaths, circles, scores, labels } = placedLaserGeometry(p);
            return <g key={p.part.id}>
              {contours.map((loop, i) => <polygon key={i} points={loop.map(pt => pt.x + ',' + pt.y).join(' ')} stroke="#DC2626" vectorEffect="non-scaling-stroke" strokeWidth=".7"/>)}
              {cutPaths.map((path, i) => <polyline key={'p' + i} points={path.map(pt => pt.x + ',' + pt.y).join(' ')} stroke="#DC2626" vectorEffect="non-scaling-stroke" strokeWidth=".55"/>)}
              {circles.map((c, i) => <circle key={i} cx={c.x} cy={c.y} r={c.r} stroke="#DC2626" vectorEffect="non-scaling-stroke" strokeWidth=".65"/>)}
              {scores.map(({ start, end }, i) => <line key={i} x1={start.x} y1={start.y} x2={end.x} y2={end.y} stroke="#2563EB" vectorEffect="non-scaling-stroke" strokeWidth=".6"/>)}
              {labels.map((t, i) => <text key={i} transform={`translate(${t.x} ${t.y}) rotate(${t.angle}) scale(1 -1)`} fontSize={t.size} fontFamily="monospace" fontWeight="600" fill="#15803D">{t.text}</text>)}
            </g>;
          })}
        </g>
      </svg>
      {!layout.sheetCount && <span className="absolute inset-0 grid place-items-center text-xs text-swiss-muted">暂无已排版零件</span>}
      <span className="absolute bottom-2 right-2 rounded bg-swiss-cobalt px-2 py-1 text-xs text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">放大查看</span>
    </button>
    <div className="mt-2 flex flex-wrap gap-x-2 gap-y-0.5 font-mono text-[10px]">
      <span className="font-semibold text-swiss-ink">整体 {output.stability.boundingBoxMm.map(n => Math.round(n)).join('×')} mm</span>
      <span>{output.parts2D.length} 件</span><span>{layout.sheetCount} 张</span><span>利用率 {(layout.utilization * 100).toFixed(1)}%</span>
      {layout.overflowParts.length > 0 && <span className="rounded bg-red-50 px-1 font-bold text-swiss-cut">超幅 {layout.overflowParts.length} 件</span>}
    </div>
    {output.moduleTiers && output.moduleTiers.length > 0 && (
      <div className="mt-1.5 flex flex-wrap gap-1">
        {output.moduleTiers.map(t => (
          <span key={t.tier} className="inline-flex items-center gap-1 rounded border border-swiss-line bg-white px-1.5 py-0.5 font-mono text-[9px]">
            <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: t.color }} />
            <strong>{t.tier}</strong>
            <span className="text-swiss-muted">{output.ribbonArchMetrics ? t.widthMm+' mm' : 'Ø'+t.diameterMm}×{t.count}</span>
          </span>
        ))}
      </div>
    )}
  </>;
}

function slidersFor<T extends object>(config: T, patch: (update: Partial<T>) => void) {
  return (key: { [K in keyof T]-?: T[K] extends number ? K : never }[keyof T],
    label: string, min: number, max: number, step = 1, unit = '') => (
    <Slider label={label} value={Number(config[key])} min={min} max={max} step={step} unit={unit}
      change={value => patch({ ...config, [key]: value })}/>
  );
}

const card = 'rounded border px-1 py-1.5 text-center leading-tight transition-colors ';
const idle = 'border-swiss-line bg-white hover:border-swiss-cobalt';
const selected = 'border-swiss-cobalt bg-swiss-cobaltSoft text-swiss-cobalt';
const pill = 'rounded border px-2 py-1 text-[10px] font-medium transition-colors ';
const ribLabels = {
  waffle: ['横向板数', '纵向板数', '板条高度'],
  diagrid: ['横向板数', '纵向板数', '板条高度'],
  staggeredBaffle: ['鱼鳞列数', '鱼鳞排数', '叠片深度'],
  waveTenon: ['竖向龙骨数', '波浪排数', '龙骨高度'],
};

function PresetSelector<T extends string>({ label, presets, value, change }: {
  label: string; presets: readonly { id: T; nameZh: string; nameEn: string; code?: string }[]; value: T; change: (id: T) => void;
}) {
  return <fieldset className="mb-2">
    <legend className="mb-1 text-[11px] font-semibold text-swiss-muted">{label}</legend>
    <div className={presets.length === 3 ? "grid grid-cols-3 gap-1" : "grid grid-cols-2 gap-1.5"}>
      {presets.map(p => (
        <button type="button" key={p.id} aria-pressed={value === p.id}
          className={pill + (presets.length === 3 ? '!px-0.5 whitespace-nowrap ' : '') + 'text-center ' + (value === p.id ? selected : idle)}
          onClick={() => change(p.id)}>
          <span className="block font-semibold">{p.code && p.code + ' · '}{p.nameZh}</span>
          <span className="block font-mono text-[9px] opacity-75">{p.nameEn}</span>
        </button>
      ))}
    </div>
  </fieldset>;
}

function RibbonArchControls({ state, output, onPatchState }: LeftControlRackProps) {
  const c = state.ribbonArch, m = output.ribbonArchMetrics!;
  const patch = (ribbonArch: Partial<RibbonArchConfig>) => onPatchState({ ribbonArch });
  const slider = slidersFor(c, patch);
  const heading = (zh: string, en: string) => <h3 className="mb-1 mt-2 border-t border-swiss-line pt-2 text-xs font-semibold">
    {zh} <span className="ml-1 text-[9px] tracking-wider text-swiss-muted">{en}</span>
  </h3>;
  const radius = output.parts3D[0]?.geometry.userData.ribbonRadius;
  return <>
    <PresetSelector label="构型 / PATTERN" presets={RIBBON_ARCH_PATTERN_PRESETS} value={c.pattern}
      change={pattern => patch({ pattern, ...RIBBON_ARCH_PATTERN_PRESETS.find(p => p.id === pattern)?.defaults })}/>
    <div className="space-y-1 rounded border border-swiss-line bg-white px-2 py-1.5 font-mono text-[11px] tabular-nums">
      <div className="flex justify-between font-semibold text-swiss-cobalt">
        <span>{m.stripCount} 条 · {(m.totalLengthMm/1000).toFixed(2)} m</span>
        <span>{m.jointCount} 接点 · {m.spliceCount} 搭接</span>
      </div>
      <div className="flex justify-between"><span title="按 30 mm 弧长估算弯曲半径，工艺提醒另用 5 mm 弧长检查局部急弯">最小弯径 R{m.minBendRadiusMm.toFixed(1)} mm</span>
        <span>重叠 {m.overlapWidthMm.toFixed(1)} mm</span></div>
    </div>
    {heading('条片尺寸','STRIP SIZE')}
    {slider('stripWidth','条带宽',10,40,1,' mm')}
    {slider('maxStripLength','单条限长',240,600,5,' mm')}
    {slider('spliceOverlapMm','拼接搭接',10,32,1,' mm')}
    {heading('波拱与层叠','WAVES & LAYERS')}
    {slider('layerCount','叠层数量',2,14)}
    {slider('waveCount','每层波数',4,16)}
    {slider('waveAmp','波拱幅度',6,42,1,' mm')}
    {slider('layerSpacing','层间距离',8,36,1,' mm')}
    <Slider label="基准内径" min={44} max={220} step={2} unit=" mm" value={2*c.innerRadius}
      change={mm => patch({ innerRadius: mm/2 })}/>
    {radius > c.innerRadius && <p className="text-[10px] text-amber-800">为容纳搭接与钉位，实际基准内径已放大至 {(2*radius).toFixed(1)} mm。可减少波数或缩短搭接。</p>}
    {heading('空间雕塑','SPATIAL FORM')}
    {slider('axialStep','轴向错位步距',0,24,.5,' mm')}
    {c.axialStep > c.stripWidth-m.overlapWidthMm+.01 && <p className="text-[10px] text-swiss-muted">预留钉合宽度后，实际最大错位 {(c.stripWidth-m.overlapWidthMm).toFixed(1)} mm。</p>}
    {slider('layerShiftY','偏心平移',-24,24,1,' mm')}
    {slider('layerTwistDeg','逐层旋转角',-45,45,1,'°')}
    {slider('profileSwell','轮廓鼓腹 / 收口',-.45,.75,.01)}
    {c.pattern === 'archedCanopy' && slider('archSpanDeg','拱壳跨角',120,300,1,'°')}
    {heading('连接与外观','JOINTS & FINISH')}
    <PresetSelector label="连接方式" presets={RIBBON_ARCH_FASTENER_PRESETS} value={c.fastenerMode}
      change={fastenerMode => patch({ fastenerMode, fastenerSizeMm: RIBBON_ARCH_FASTENER_PRESETS.find(p => p.id === fastenerMode)!.size })}/>
    {c.fastenerMode === 'staple' ? slider('fastenerSizeMm','订书钉冠长',6,12,.5,' mm')
      : slider('fastenerSizeMm','连接孔径',1.6,4,.1,' mm')}
    <Toggle label="显示连接件" value={c.showFasteners} change={showFasteners => patch({ showFasteners })}/>
    <fieldset><legend className="mb-1 text-[11px] font-semibold text-swiss-muted">薄膜色调 / FILM TINT</legend>
      <div className="grid grid-cols-5 gap-1">{RIBBON_ARCH_TINT_PRESETS.map(({id,color,nameZh,nameEn}) =>
        <button type="button" key={id} title={nameEn} aria-pressed={c.tint === id}
          onClick={() => patch({tint:id})} className={card + (c.tint === id ? selected : idle)}>
          <span className="mb-1 block h-3 rounded-sm" style={{backgroundColor:color ?? MATERIAL_PRESETS[state.material.id].color}}/>
          <span className="block whitespace-nowrap text-[10px]">{nameZh}</span>
        </button>)}</div>
    </fieldset>
  </>;
}

function OrigamiHingeSelector({ value, change }: {
  value: OrigamiConfig['hingeMode']; change: (mode: OrigamiConfig['hingeMode']) => void;
}) {
  return <fieldset className="mb-2">
    <legend className="mb-1 text-[11px] font-semibold text-swiss-muted">折痕与连接方式</legend>
    <div className="grid grid-cols-6 gap-1">
      {ORIGAMI_HINGE_PRESETS.map(({id,nameZh,nameEn}) => {
        const lace = id === 'edgeLace', metal = id === 'metalFold';
        return <button key={id} type="button" aria-pressed={id === value} onClick={() => change(id)}
          className={pill + (lace || metal ? 'col-span-3 flex items-center justify-center gap-2 ' : 'col-span-2 !px-0.5 ') + (id === value ? selected : idle)}>
          {(lace || metal) && <svg viewBox="0 0 36 24" className="w-9 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
            {lace ? <>
              <path d="M16 1v22M20 1v22" opacity=".5"/>
              {[4,12,20].map(y => <g key={y}>
                <circle cx="10" cy={y} r="1.8"/><circle cx="26" cy={y} r="1.8"/>
                <path d={`M10 ${y} Q18 ${y-3} 26 ${y}`} strokeWidth="1.6"/>
              </g>)}
            </> : <>
              <path d="M1 7 18 2 35 7M1 17 18 22 35 17" opacity=".5"/>
              {[2,18,34].map(x => <circle key={x} cx={x} cy="12" r="1.6" fill="currentColor" stroke="none"/>)}
              <path d="M6 12h8m8 0h8" strokeWidth="1.8"/>
            </>}
          </svg>}
          <span className="block"><span className="block font-semibold">{nameZh}</span>
            <span className="block font-mono text-[9px] opacity-75">{nameEn}</span></span>
        </button>;
      })}
    </div>
  </fieldset>;
}

function OrigamiFileGuide({ custom }: { custom: boolean }) {
  const rows = [
    ['外框切割', '#000000', '黑色 · ACI 7', 'BORDER / CUT / OUTLINE / 外框', '闭合外轮廓；省略时自动取折痕外接矩形。'],
    ['山折 (M)', '#FF0000', '红色 · ACI 1', 'MOUNTAIN / M / 山折', '向上凸折，3D 预览为橙色折线。'],
    ['谷折 (V)', '#0000FF', '蓝色 · ACI 5', 'VALLEY / V / 谷折', '向下凹折，3D 预览为青色折线。'],
    ['忽略辅助层', '#888888', '绿 / 黄 / 灰', 'ENGRAVE / GUIDE / TEXT / 辅助', '标注与辅助线自动忽略，不参与折叠。'],
  ];
  const exportLayers = [
    ['CUT', '#DC2626', '红 #DC2626 · ACI 1', '切穿外框、指接齿、穿线孔或金属点划孔缝'],
    ['SCORE', '#2563EB', '蓝 #2563EB · ACI 5', '折痕半切或压痕线'],
    ['ENGRAVE', '#15803D', '绿 #15803D · ACI 3', '编号与标注刻字'],
    ['BED', '#6B7280', '灰 · ACI 8', 'SVG / DXF 板幅参考线。AI 文件以画板边缘标示板幅。'],
  ];
  return <details key={String(custom)} open={custom} className="mt-3 rounded border border-swiss-line bg-white p-2.5 text-[11px] leading-relaxed">
    <summary className="cursor-pointer font-semibold text-swiss-ink">文件图层颜色设置与导出说明</summary>
    <h4 className="mt-2.5 text-[11px] font-bold text-swiss-ink">A. 折纸图案颜色与图层规范</h4>
    <table className="mt-1.5 w-full border-collapse text-left text-[10.5px]">
      <thead>
        <tr className="text-[10px] text-swiss-muted">
          <th className="pb-1 font-medium">颜色 / DXF 色号</th>
          <th className="pb-1 font-medium">图层名称与用途</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([role, color, aci, layers, note]) => (
          <tr key={role} className="border-t border-swiss-line align-top">
            <td className="w-[104px] py-1.5 pr-1.5">
              <span aria-hidden="true" className="mr-1 inline-block w-3.5 align-middle" style={{ borderTop: '3px solid ' + color }}/>
              <span className="font-semibold text-swiss-ink">{role}</span>
              <small className="mt-0.5 block font-mono text-[9.5px] text-swiss-muted">{aci}{role !== '忽略辅助层' && ' · ' + color}</small>
            </td>
            <td className="py-1.5 text-swiss-muted">
              <code className="rounded bg-swiss-subtle px-1 py-0.5 text-[9.5px] text-swiss-ink">{layers}</code>
              <span className="mt-0.5 block">{note}</span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
    <p className="mt-1.5 text-[10.5px] text-swiss-muted">识别优先级：线条颜色 &gt; 图层/分组名称。SVG 中可用 <code className="rounded bg-swiss-subtle px-1 text-[9.5px] text-swiss-ink">stroke-opacity</code>（0.1–1.0）微调单条折痕折角比例。</p>

    <h4 className="mt-2.5 text-[11px] font-bold text-swiss-ink">B. 绘图软件导出要求</h4>
    <div className="mt-1 space-y-1 text-[10.5px] text-swiss-muted">
      <p><b className="text-swiss-ink">Illustrator / Inkscape (SVG)：</b>文档单位设为 <code className="rounded bg-swiss-subtle px-1 text-[9.5px]">mm</code>，纯描边无填充、实线；AI 导出时取消「响应式 (Responsive)」，保留内部 CSS 或演示属性。</p>
      <p><b className="text-swiss-ink">Rhino / AutoCAD (DXF)：</b>模型单位设为毫米，导出 <code className="rounded bg-swiss-subtle px-1 text-[9.5px]">R12 / 2000</code> ASCII DXF，样条转为直线或多段线，颜色设为 ByLayer 或 ACI 7 / 1 / 5。</p>
    </div>

    <h4 className="mt-2.5 text-[11px] font-bold text-swiss-ink">C. 本工作台激光图纸导出图层说明</h4>
    <p className="mt-1 text-[10.5px] text-swiss-muted">顶部可导出第一张板的 1:1 毫米图纸（DXF、SVG、AI）。多板排版可在「切割图纸」中选择当前板导出。</p>
    <ul className="mt-1 space-y-1 text-[10.5px] text-swiss-muted">
      {exportLayers.map(([layer, color, spec, usage]) => (
        <li key={layer} className="flex items-start gap-1.5">
          <span aria-hidden="true" className="mt-1.5 inline-block h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: color }}/>
          <span><b className="font-mono text-swiss-ink">{layer}</b>（{spec}）· {usage}</span>
        </li>
      ))}
    </ul>
  </details>;
}

function OrigamiImportControls({ state, onPatchState }: Pick<LeftControlRackProps, 'state' | 'onPatchState'>) {
  const input = useRef<HTMLInputElement>(null), request = useRef(0);
  const [error,setError] = useState('');
  const pattern = state.origami.customPattern, templateName = 'origami-miura-template.svg';
  async function load(name: string, content: string | Promise<string>, emitFeedback = true): Promise<void> {
    let source = '';
    const version = ++request.current;
    setError('');
    try {
      source = await content;
      if (!input.current || request.current !== version) return;
      const parsed = parseOrigamiFile(name, source);
      onPatchState({ origami: {
        sourceMode: 'custom',
        customPattern: parsed,
        sheetWidth: Math.round(Math.max(120, Math.min(480, parsed.origWidth))),
      } });
      if (emitFeedback) emitImportReport(checkOrigamiImport(name, source, parsed));
    } catch (cause) {
      if (!input.current || request.current !== version) return;
      setError('导入失败。' + (cause instanceof Error ? cause.message : '请检查图案文件。'));
      if (emitFeedback) emitImportReport(checkOrigamiImport(name, source, undefined, cause));
    }
  }
  return <div className="mb-2 space-y-2">
    <input ref={input} hidden type="file" accept=".svg,.dxf" onChange={e => {
      const file = e.currentTarget.files?.[0];
      e.currentTarget.value = '';
      if (file) void load(file.name,file.text());
    }}/>
    <button type="button" className="w-full rounded bg-swiss-cobalt p-2 text-xs font-bold text-white" onClick={() => input.current?.click()}>导入 SVG / DXF 图案</button>
    <div className="grid grid-cols-2 gap-1">
      <button type="button" className={pill+idle} onClick={() => triggerDownload(generateOrigamiTemplateSVG(),templateName,'image/svg+xml')}>下载标准模板 (.svg)</button>
      <button type="button" className={pill+idle} onClick={() => void load(templateName,generateOrigamiTemplateSVG())}>载入示例折纸</button>
    </div>
    {error && <p role="alert" className="rounded bg-red-50 p-2 text-xs text-red-800">{error}</p>}
    {pattern && <div className="rounded border border-swiss-line bg-white p-2 text-xs">
      <div className="flex justify-between gap-2"><strong className="break-all">{pattern.name}</strong>
        <button type="button" className="shrink-0 text-swiss-cobalt" onClick={() => {
          request.current++; setError(''); onPatchState({ origami:{ customPattern:undefined } });
        }}>清除</button></div>
      <p className="my-1">原始尺寸 {+pattern.origWidth.toFixed(2)} × {+pattern.origHeight.toFixed(2)} mm</p>
      <span className="mr-1 rounded bg-orange-50 px-1.5 text-orange-800">山折 {pattern.mountainCount}</span>
      <span className="rounded bg-teal-50 px-1.5 text-teal-800">谷折 {pattern.valleyCount}</span>
    </div>}
  </div>;
}

type OrigamiControlsProps = Pick<LeftControlRackProps, 'state' | 'output' | 'onPatchState' | 'origamiSnapOptions' | 'onChangeOrigamiSnapOptions'>;
const origamiCard = 'my-2 space-y-2 rounded-md border border-swiss-line bg-white p-2 text-[11px]';
const action = pill + idle + ' disabled:opacity-40';

function OrigamiConnectionControls({ config, assembly, patch }: {
  config: OrigamiConfig;
  assembly: OrigamiAssemblyInfo;
  patch: (update: Partial<OrigamiConfig>) => void;
}) {
  const kind = assembly.connectorKind;
  const unitId = assembly.candidates[0]?.unitId;
  const candidates = assembly.candidates.filter(c => c.unitId === unitId && c.kind === kind);
  const rootPorts = assembly.ports.filter(p => p.unitId === unitId);
  const active = rootPorts.filter(p => !config.connectionPorts || config.connectionPorts.some(c => c.id === p.portId && c.kind === kind));
  const selectedTargets = new Set(active.map(p => p.targetIndex));
  const available = candidates.filter(c => !selectedTargets.has(c.targetIndex));
  const [target, setTarget] = useState<number>();
  const choice = available.find(c => c.targetIndex === target) ?? available[0];
  const other = (config.connectionPorts ?? []).filter(p => p.kind !== kind);
  const toggle = (p: OrigamiPortAnchor3D) => patch({ connectorKind: kind, connectionPorts: toggleOrigamiPort(config, active, p) });

  return <section className={origamiCard}>
    <div className="flex items-center justify-between">
      <h3 className="text-xs font-semibold">连接设置</h3>
      <div className="flex gap-1">
        <button type="button" className={action} onClick={() => patch({ connectionPorts: [...other, ...suggestDefaultOrigamiPorts(candidates, kind)] })}>自动推荐</button>
        <button type="button" className={action} onClick={() => patch({ connectionPorts: other })}>清空连接位</button>
      </div>
    </div>
    <div className="grid grid-cols-2 gap-1">
      {(['face', 'point'] as const).map(k => <button type="button" key={k} aria-pressed={kind === k}
        className={pill + (kind === k ? selected : idle)} onClick={() => patch({ connectorKind: k })}>
        {k === 'face' ? '连接面' : '连接点'}
      </button>)}
    </div>
    {active.length > 0 && <ul className="flex max-h-20 flex-wrap gap-1 overflow-auto">
      {active.map((p, i) => <li key={p.portId} className="flex items-center gap-1 rounded bg-emerald-50 px-1.5 text-emerald-800">
        <span title={p.portId}>P{i + 1} · {kind === 'point' ? '点' : '面'}{p.targetIndex + 1}</span>
        <button type="button" aria-label={'移除' + p.label} className="px-1 py-0.5" onClick={() => toggle(p)}>×</button>
      </li>)}
    </ul>}
    <div className="flex gap-1">
      <select aria-label="待添加的连接端口" disabled={!choice} value={choice?.targetIndex ?? ''} onChange={e => setTarget(Number(e.target.value))}
        className="min-w-0 flex-1 rounded border border-swiss-line bg-white px-1.5">
        {!choice && <option value="">无可添加端口</option>}
        {available.map(c => <option key={c.targetIndex} value={c.targetIndex}>{c.label}</option>)}
      </select>
      <button type="button" className={action} disabled={!choice} onClick={() => choice && toggle(choice)}>+ 添加</button>
    </div>
    <p className="text-swiss-muted">点击右侧 3D 模型上的{kind === 'point' ? '顶点' : '面片'}可直接增删</p>
  </section>;
}

function OrigamiSnapControls({ config, assembly, patch, origamiSnapOptions, onChangeOrigamiSnapOptions }: {
  config: OrigamiConfig;
  assembly: OrigamiAssemblyInfo;
  patch: (update: Partial<OrigamiConfig>) => void;
} & OrigamiSnapOptionsProps) {
  const units = config.snappedUnits ?? [];
  const rootPorts = assembly.ports.filter(p => p.unitId === 'U1').map(portDefinition);
  const next = findNextSnapAttachment(assembly.ports, rootPorts, units);
  const { rollDeg, tiltDeg } = origamiSnapOptions;
  const signedRoll = rollDeg > 180 ? rollDeg - 360 : rollDeg;

  function removeBranch(id: string) {
    // Parents precede their children in the engine's assembly order.
    const removed = new Set([id]);
    const snappedUnits = units.filter(unit => {
      if (removed.has(unit.parentId)) removed.add(unit.id);
      return !removed.has(unit.id);
    });
    patch({ snappedUnits });
  }

  return <section className={origamiCard}>
    <h3 className="font-semibold">逐个吸附拼接</h3>
    <p>已拼接 {assembly.unitCount} / 24 个模块 · 平均接缝 {assembly.meanGapMm.toFixed(1)} mm</p>
    <div className="flex gap-1">
      {[0, 90, 180, 270].map(angle => <button type="button" key={angle} aria-pressed={(rollDeg + 360) % 360 === angle}
        className={pill + ((rollDeg + 360) % 360 === angle ? selected : idle)}
        onClick={() => onChangeOrigamiSnapOptions({ rollDeg: angle, tiltDeg })}>{angle}°</button>)}
    </div>
    <Slider label="吸附旋转角" value={signedRoll} min={-180} max={180} step={15} unit="°"
      change={angle => onChangeOrigamiSnapOptions({ rollDeg: angle, tiltDeg })} />
    {assembly.connectorKind === 'point' && <Slider label="铰接偏转角" value={tiltDeg} min={-90} max={90} step={5} unit="°"
      change={angle => onChangeOrigamiSnapOptions({ rollDeg, tiltDeg: angle })} />}
    <div className="flex flex-wrap gap-1">
      <button type="button" className={pill + 'border-swiss-cobalt bg-swiss-cobalt text-white disabled:opacity-40'}
        disabled={!next || assembly.unitCount >= 24} onClick={() => next && patch({ snappedUnits: [...units, { ...next, rollDeg, tiltDeg }] })}>+ 吸附一个模块</button>
      <button type="button" className={action} disabled={!units.length} onClick={() => patch({ snappedUnits: units.slice(0, -1) })}>撤销上一个</button>
      <button type="button" className={action} disabled={!units.length} onClick={() => patch({ snappedUnits: [] })}>清空吸附{units.length ? ` (${units.length}件)` : ''}</button>
    </div>
    {!!units.length && <ul className="max-h-28 overflow-y-auto divide-y divide-swiss-line">
      {units.map(u => <li key={u.id} className="flex items-center justify-between gap-2 py-0.5">
        <span className="font-mono">{u.id} → {u.parentId}</span>
        <button type="button" className="px-2" aria-label={'移除 ' + u.id + ' 及其子模块'} onClick={() => removeBranch(u.id)}>×</button>
      </li>)}
    </ul>}
    <p className="text-swiss-muted">也可直接点击 3D 模型上的橙色空端口吸附新模块</p>
  </section>;
}

function OrigamiControls({ state, output, onPatchState, origamiSnapOptions, onChangeOrigamiSnapOptions }: OrigamiControlsProps) {
  const patch = (update: Partial<OrigamiConfig>) => onPatchState({ origami: update });
  const assembly = output.origamiAssembly;
  const { origami, material } = state;
  const { pattern } = origami;
  const custom = origami.sourceMode === 'custom';
  const slider = slidersFor(origami, update => onPatchState({ origami: update }));
  const activeHinge = resolveOrigamiHingeMode(origami.hingeMode, material.thickness);
  const lace = activeHinge === 'edgeLace', metal = activeHinge === 'metalFold';
  const holes = output.parts2D.reduce((n,p) => n+p.cutCircles.length,0);
  const slits = output.parts2D.reduce((n,p) => n+(p.cutPaths?.length ?? 0),0);
  const warning = assembly?.fabricationWarning &&
    <p role="alert" className="rounded bg-amber-50 px-2 py-1 text-[10.5px] leading-relaxed text-amber-900">{assembly.fabricationWarning}</p>;
  const repeats: Record<typeof pattern, [number, number, number]> = {
    cylindricalV: [12, 36, 2], gatheredAccordion: [8, 28, 2], spiralPleat: [8, 28, 1],
    knifePleat: [6, 20, 2], vFoldSpan: [4, 16, 2], xFormSpan: [4, 16, 2],
    glideChevron: [4, 16, 2], waterbomb: [4, 16, 2],
  };
  const modeSwitch = <OrigamiModeSwitch variant="panel" mode={origami.assemblyMode} change={assemblyMode => patch({ assemblyMode })} />;
  const foldSlider = <Slider label="折叠进度" value={Math.round(origami.foldProgress * 100)} min={0} max={100} step={1} unit="%"
    change={pct => patch({ foldProgress: pct / 100 })} />;

  if (assembly && assembly.mode !== 'single') {
    const unitName = custom && origami.customPattern ? origami.customPattern.name : ORIGAMI_PATTERN_PRESETS.find(p => p.id === pattern)?.nameZh;
    const firstUnit = assembly.ports[0]?.unitId;
    const activePortCount = assembly.ports.filter(p => p.unitId === firstUnit && p.kind === assembly.connectorKind).length;
    return <>
      {modeSwitch}
      <section className={origamiCard}>
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 break-words">
            <h3 className="text-[10px] font-semibold text-swiss-muted">当前折纸单元</h3>
            <strong>{unitName}</strong>
            <p>{activePortCount} 个连接{assembly.connectorKind === 'point' ? '点' : '面'} · {ORIGAMI_HINGE_PRESETS.find(p => p.id === activeHinge)?.nameZh}</p>
          </div>
          <button type="button" className="shrink-0 text-[10px] font-semibold text-swiss-cobalt hover:underline"
            onClick={() => patch({ assemblyMode: 'single' })}>修改单元</button>
        </div>
        {foldSlider}
        {(lace || metal) && assembly.mode === 'surface' && <p className="text-swiss-muted">孔径与间距随单元等比缩放，请按展开图核对实际尺寸。</p>}
        {warning}
      </section>
      {assembly.mode === 'snap' && <OrigamiSnapControls config={origami} assembly={assembly} patch={patch}
        origamiSnapOptions={origamiSnapOptions} onChangeOrigamiSnapOptions={onChangeOrigamiSnapOptions} />}
      {assembly.mode === 'surface' && <section className={origamiCard}>
        <h3 className="font-semibold">三大曲面阵列参数</h3>
        <Slider label="横向单元数" value={origami.surfaceCols ?? 6} min={2} max={14} step={1} change={surfaceCols => patch({ surfaceCols })} />
        <Slider label="纵向单元数" value={origami.surfaceRows ?? 3} min={1} max={8} step={1} change={surfaceRows => patch({ surfaceRows })} />
        <Slider label="单元缩放" value={origami.surfaceUnitScale ?? 1} min={0.5} max={1.6} step={0.05} change={surfaceUnitScale => patch({ surfaceUnitScale })} />
        <p className="text-swiss-muted">共 {assembly.unitCount} 个单元 · 平均接缝 {assembly.meanGapMm.toFixed(1)} mm（可在下方切换莫比乌斯环 / 拱门环面 / 双曲马鞍面，或直接拖动 3D 蓝球调形）</p>
      </section>}
    </>;
  }

  return <>
    {modeSwitch}
    <div role="group" aria-label="折纹来源" className="my-2 grid grid-cols-2 gap-1">
      {(['preset','custom'] as const).map(mode => <button type="button" key={mode} aria-pressed={(origami.sourceMode ?? 'preset') === mode}
        className={pill+((origami.sourceMode ?? 'preset') === mode ? selected : idle)}
        onClick={() => onPatchState({origami:{ sourceMode:mode, ...(mode === 'custom' && {sheetWidth: Math.max(120,Math.min(480,origami.sheetWidth))}) }})}>{mode === 'preset' ? '预设折纹' : '导入图案'}</button>)}
    </div>
    {custom ? <OrigamiImportControls state={state} onPatchState={onPatchState}/> : <>
    <PresetSelector label="折纸样式（8 种）" presets={ORIGAMI_PATTERN_PRESETS} value={pattern}
      change={id => onPatchState({ origami: { pattern: id, ...ORIGAMI_PATTERN_PRESETS.find(p => p.id === id)?.defaults } })}/>
    {pattern === 'knifePleat' && <PresetSelector label="折叠扇翼变体（4 种）" presets={ORIGAMI_KNIFE_VARIANTS}
      value={origami.knifeVariant} change={knifeVariant => onPatchState({ origami: { knifeVariant } })}/>}
    </>}
    <OrigamiHingeSelector value={origami.hingeMode} change={hingeMode => patch({hingeMode})}/>
    {lace || metal ? <section className="mb-2 rounded border border-swiss-line bg-white p-2 text-[11px]">
      <div className="mb-1 flex items-center justify-between">
        <h3 className="font-semibold">{lace ? '折板边孔' : '点划折痕'}</h3>
        <span role="status" className="font-mono text-[10px] font-semibold tabular-nums text-swiss-cobalt">
          {lace ? `${output.parts2D.length} 块折板 · ${holes/2} 对孔` : `整板 · ${holes} 孔 · ${slits} 缝`}
        </span>
      </div>
      {lace ? <>
        {slider('laceHoleMm','穿线孔径',1,5,.1,' mm')}
        {slider('lacePitchMm','孔距',Math.max(5,Math.ceil(origami.laceHoleMm+1)),30,1,' mm')}
        {slider('laceInsetMm','孔心边距',Math.ceil(origami.laceHoleMm*5+5)/10,10,.1,' mm')}
        <Toggle label="显示蓝色穿线" value={origami.showLacing} change={showLacing => patch({showLacing})}/>
        <p className="leading-relaxed text-swiss-muted">相邻折板沿共边成对打孔。蓝线示意穿线位置，图纸只切板件和孔。</p>
      </> : <>
        {slider('foldDotMm','圆点孔径',.5,3,.1,' mm')}
        {slider('foldDashMm','短缝长度',2,15,.5,' mm')}
        {slider('foldBridgeMm','留桥长度',.5,6,.1,' mm')}
        <p className="leading-relaxed text-swiss-muted">圆孔与短缝交替切穿，间隔处留桥。橙色山折，青色谷折，均导出到红色 CUT 层。请先试折同厚小样。</p>
        {MATERIAL_PRESETS[material.id].category !== 'metal' && <div className="mt-1.5 flex items-center justify-between">
          <span>当前为{MATERIAL_PRESETS[material.id].nameZh}</span>
          <button type="button" className={pill+selected} onClick={() => onPatchState({material:{id:'aluminum',thickness:MATERIAL_PRESETS.aluminum.defaultThickness}})}>
            换用 1 mm 铝板
          </button>
        </div>}
      </>}
      {warning}
    </section> : <p role="status" className="mb-2 text-[10px] text-swiss-muted">{activeHinge === 'scoreCrease'
      ? '当前方式：薄材激光折痕（整张板材 · 导出折痕线）'
      : '当前方式：厚材齿形拼插（拆成独立折板 · 齿形互锁）'}</p>}
    <div className="rounded border border-swiss-line bg-white p-2">
      <h3 className="text-xs font-semibold">折纸参数</h3>
      {foldSlider}
      {custom ? <>
        <Slider label="折痕目标角" value={origami.customFoldAngle ?? 115} min={30} max={165} step={1} unit="°"
          change={customFoldAngle => onPatchState({ origami:{ customFoldAngle } })}/>
        {slider('sheetWidth','展开宽度',120,480,1,' mm')}
        {output.origamiSheetWidth !== undefined && output.origamiSheetWidth < origami.sheetWidth-1e-6 &&
          <p role="status" className="text-[10px] text-swiss-muted">按床面等比缩放，实际展开宽度 {+output.origamiSheetWidth.toFixed(2)} mm。</p>}
      </> : <>
      {pattern === 'vFoldSpan' && slider('pleatAngle', 'V 折角度', 55, 120, 1, '°')}
      {pattern === 'xFormSpan' && slider('pleatAngle', 'X 折角度', 55, 135, 1, '°')}
      {pattern === 'cylindricalV' && slider('pleatAngle', 'V 折角度', 55, 110, 1, '°')}
      {pattern === 'spiralPleat' && slider('pleatAngle', '斜折角度', 45, 80, 1, '°')}
      {pattern === 'glideChevron' && slider('pleatAngle', '波纹角度', 45, 80, 1, '°')}
      {slider('cols', '折痕数', ...repeats[pattern])}
      {pattern === 'vFoldSpan' && slider('rows', 'V 折道数', 1, 3, 1)}
      {pattern === 'xFormSpan' && slider('rows', '拱向折数', 3, 10, 1)}
      {pattern === 'cylindricalV' && slider('rows', '环向层数', 2, 3, 1)}
      {pattern === 'glideChevron' && slider('rows', '纵向排数', 2, 10, 2)}
      {pattern === 'waterbomb' && slider('rows', '纵向排数', 3, 8, 1)}
      {pattern === 'waterbomb' && slider('curvature', '弯曲度', 0, 1, 0.05)}
      {pattern === 'gatheredAccordion' && slider('curvature', '两端收口', 0.2, 1, 0.05)}
      {pattern === 'knifePleat' && slider('curvature', '收口弧度', 0.2, 1, 0.05)}
      {slider('sheetWidth', '板材宽度', 120, 560, 10, ' mm')}
      {slider('sheetHeight', '板材高度', 80, 380, 10, ' mm')}
      </>}

      {activeHinge === 'fingerJoint' && <>
        {slider('fingerTeeth', '拼齿数量', 3, 7, 2)}
        {slider('kerfTolerance', '槽宽余量', -.1, .4, .02, ' mm')}
      </>}
    </div>
    {assembly && <OrigamiConnectionControls config={origami} assembly={assembly} patch={patch} />}
    <div className="mt-2 rounded-md border border-swiss-cobalt/30 bg-swiss-cobaltSoft/50 p-2">
      <p className="mb-1.5 text-[11px] font-semibold text-swiss-cobalt">调好单元和连接后，选择一种组合呈现方式：</p>
      <div className="grid grid-cols-2 gap-1.5">
        {([['surface', '三大曲面', '按曲面自动生成 →'], ['snap', '逐个吸附', '点选端口拼接 →']] as const).map(([mode, label, hint]) =>
          <button key={mode} type="button" className="rounded bg-swiss-cobalt px-2 py-1 text-xs font-semibold text-white"
            onClick={() => patch({ assemblyMode: mode })}>{label}<span className="block text-[10px] font-normal">{hint}</span></button>)}
      </div>
    </div>
    <OrigamiFileGuide custom={custom}/>
  </>;
}

function RimPairIcon() {
  return <svg aria-hidden="true" viewBox="0 0 40 40" width="38" height="38" className="shrink-0 text-swiss-cobalt" fill="none" stroke="currentColor" strokeWidth="1.25">
    <path d="M3 20Q5 3 20 3T37 20Q35 37 20 37T3 20Z"/>
    {[6,10,15,25,30,34].map(y=><ellipse key={y} cx="20" cy={y} rx={17-(20-y)**2/24} ry="2.5"/>)}
    <ellipse cx="20" cy="20" rx="17" ry="3" strokeWidth="2"/>
  </svg>;
}

function RimThreadControls({config: c, patch}: {config: PullCutConfig; patch: (update: Partial<PullCutConfig>) => void}) {
  const max = maxRimThreadMm(c.rimHoleMm);
  return <div className="space-y-1.5 border-t border-swiss-line pt-1">
    <Toggle label="显示穿线" value={c.showRimThread} change={showRimThread => patch({showRimThread})}/>
    {c.showRimThread && <>
      <Millimetres label="线径" value={c.rimThreadMm} min={0.1} max={max} scale={1} change={rimThreadMm => patch({rimThreadMm})}/>
      <div role="group" aria-label="穿线颜色" className="grid grid-cols-[2.75rem_minmax(0,1fr)_4rem] items-center gap-2">
        <span className="font-semibold">线色</span>
        <div className="grid grid-cols-6 place-items-center gap-1">
          {Object.entries(RIM_THREAD_COLORS).map(([name, color]) =>
            <button type="button" key={color} aria-label={'线色 ' + name + '色'} title={name + '色 ' + color}
              aria-pressed={c.rimThreadColor.toUpperCase() === color}
              className="aspect-square w-full max-w-5 rounded-full border border-black/20 aria-pressed:ring-2 aria-pressed:ring-swiss-cobalt aria-pressed:ring-offset-1"
              style={{backgroundColor: color}} onClick={() => patch({rimThreadColor: color})}/>)}
        </div>
        <label className="flex cursor-pointer items-center justify-end gap-1">自选
          <input type="color" aria-label="自定义线色" title={c.rimThreadColor} value={c.rimThreadColor}
            className="h-6 w-8 cursor-pointer rounded border border-swiss-line bg-white px-0.5"
            onChange={e => patch({rimThreadColor: e.currentTarget.value})}/>
        </label>
      </div>
    </>}
    <p className="leading-relaxed text-swiss-muted">{c.showRimThread && '当前孔径允许线径最大 ' + max + ' mm。'}穿线仅影响三维预览和 GLB，隐藏后激光图仍保留孔位。</p>
  </div>;
}

function PullCutControls(props: UnitControlProps) {
  const {state,onPatchState,output,unitTools:t} = props;
  const assembly = output.pullCutAssembly;
  const connected = assembly?.mode === 'connect';
  const paired = connected && assembly.connectLayout==='rimPair';
  const lace = assembly?.rimLace;
  const c=state.pullCut, file=useRef<HTMLInputElement>(null);
  const [error,setError]=useState('');
  const [loading,setLoading]=useState(false);
  const patch=(pullCut:Partial<PullCutConfig>) => onPatchState({pullCut});
  const slider=slidersFor(c,patch);
  const percent=(key:'bridgeRatio'|'innerHoleRatio'|'pullOffsetX'|'pullOffsetY'|'pullProgress',
    label:string,min:number,max:number) => <Slider label={label} min={min} max={max} step={1} unit="%"
      value={Math.round(c[key]*100)} change={v => patch({[key]:v/100})}/>;
  const requestIdRef = useRef(0);
  useEffect(() => {
    setLoading(false);
    return () => { requestIdRef.current++; };
  }, [c.sourceMode]);
  const sampleName='标准拉花 110 mm.svg';
  async function load(source?: File, emitFeedback = true): Promise<void> {
    const requestId = ++requestIdRef.current;
    const fileName = source?.name ?? sampleName;
    let rawInput: string | ArrayBuffer = '';
    let customPattern: ImportedPullCut2D | undefined;
    setLoading(true);
    setError('');
    try {
      rawInput = source ? await source.arrayBuffer() : generatePullCutTemplateSVG();
      customPattern = await parsePullCutFile(fileName, rawInput);
      if (requestId !== requestIdRef.current) return;
      const sheetDiameter=Math.round(Math.min(450,Math.max(100,customPattern.origWidth,customPattern.origHeight))*10)/10;
      const next:Partial<PullCutConfig>={sourceMode:'custom',customPattern,sheetDiameter,pullOffsetX:0,pullOffsetY:0,controlPoints:[]};
      preparePullCutImport({...c,...next});
      patch(next);
      if (emitFeedback) emitImportReport(checkPullCutImport(fileName, rawInput, customPattern));
    } catch (e) {
      if (requestId !== requestIdRef.current) return;
      setError(e instanceof Error ? e.message : '无法读取图纸，请核对文件格式。');
      if (emitFeedback) emitImportReport(checkPullCutImport(fileName, rawInput, customPattern, e));
    } finally { if (requestId === requestIdRef.current) setLoading(false); }
  }
  const style=(active:boolean) => pill+'!px-1 '+(active ? selected : idle);
  const preset=PULLCUT_PATTERN_PRESETS.find(p => p.id===c.pattern)!;
  const drawing=c.customPattern, grid=c.pattern==='linearGrid', spiral=c.pattern==='spiralCut';
  const w=drawing?.origWidth ?? 0, h=drawing?.origHeight ?? 0, r=Math.max(w,h)/2;
  const points=(path:Point2D[]) => path.map(p => p.x+','+p.y).join(' ');
  return <div className="space-y-2 text-[11px]">
    <UnitModelStage composed={connected} tools={t}/>
    {!connected && <button type="button" disabled={loading} onClick={()=>patch({assemblyMode:'connect',connectLayout:'rimPair'})}
      className="flex w-full items-center gap-2 rounded border border-swiss-cobalt/30 bg-white p-2 text-left hover:bg-swiss-cobaltSoft">
      <RimPairIcon/>
      <span className="grow"><strong className="block text-xs text-swiss-cobalt">双片外圈对接</strong>
        <span className="text-swiss-muted">复制一片，沿外圈贴合，向两侧拉展。</span></span>
      <ArrowRight size={15} className="text-swiss-cobalt"/>
    </button>}
    {paired && <section aria-label="外圈穿线孔" className="space-y-1.5 rounded border border-swiss-line bg-white p-2">
      <div className="font-semibold">
        <Toggle label="外圈穿线孔" value={c.rimLacing} change={rimLacing => patch({rimLacing})}/>
      </div>
      {c.rimLacing && <>
        <Millimetres label="孔径" value={c.rimHoleMm} min={0.8} max={5} scale={1} change={rimHoleMm => patch({rimHoleMm})}/>
        <Millimetres label="目标孔距" value={c.rimPitchMm} min={Math.max(4,c.rimHoleMm+1)} max={60} scale={1} change={rimPitchMm => patch({rimPitchMm})}/>
        <Millimetres label="孔心边距" value={c.rimInsetMm} min={Math.max(1,Math.ceil(c.rimHoleMm*5+5)/10)} max={12} scale={1} change={rimInsetMm => patch({rimInsetMm})}/>
        <p aria-live="polite" className="rounded bg-swiss-cobaltSoft px-2 py-1 font-semibold tabular-nums text-swiss-cobalt">
          每片 {lace?.count ?? 0} 孔{lace && lace.count > 0 && <> · {lace.skipped ? '均分参考孔距' : '均分孔距'} {lace.pitchMm.toFixed(2)} mm</>}
        </p>
        <p className="leading-relaxed text-swiss-muted">单位 mm。孔心边距从外轮廓向内量。{lace && lace.count > 0 && '孔沿整圈均分。切割图中的红色小圆是穿线孔，上下片同向叠齐后逐孔穿线。'}</p>
      </>}
      {assembly.warning && <p role="status" className="leading-relaxed text-amber-800">{assembly.warning}</p>}
      {c.rimLacing && lace && lace.count > 0 && <RimThreadControls config={c} patch={patch}/>}
    </section>}
    {(!connected || paired) && <PullCutSculptControls state={state} output={output} tools={t} onPatchState={onPatchState}/>}
    {connected ? <>
      <div className="flex items-center gap-1 rounded border border-swiss-line bg-white p-2">
        <strong className="min-w-0 truncate" title={assembly.sourceLabel}>{assembly.sourceLabel}</strong>
        <span className="shrink-0">· {assembly.unitCount} 片 · {paired ? '外圈对接' : t.realRoot.length+' 个连接'+(c.connectorKind==='point'?'点':'面')}</span>
        <button className="ml-auto shrink-0 font-semibold text-swiss-cobalt" onClick={() => t.stage(false)}>修改单片</button>
      </div>
      {!paired && t.realRoot.length > t.ports.length && <p className="text-[10px] text-swiss-muted">已按布局自动选取外缘连接位，可回到「单片与连接」自选。</p>}
      <ConnectionControls {...props}/>
      {paired ? <>
        <div className="flex items-center gap-2 rounded border border-swiss-line bg-white p-2">
          <RimPairIcon/>
          <p className="leading-relaxed">上片 PC1 和下片 PC2 分别向上、向下拉展。两张图纸同向对齐，沿未开缝的外圈固定。</p>
        </div>
      </> : <p className="rounded border border-amber-200 bg-amber-50 p-2 text-[10px] leading-relaxed text-amber-950">
        切割图按 {assembly.unitCount} 片排料，保留原切缝。连接位和销钉仅作示意，未自动开孔。请先试装两片，检查转动时是否干涉。
      </p>}
    </> : <>
    {!!c.controlPoints?.length && <p className="text-[10px] text-swiss-muted">更换图案或导入新图会清除控制点。需要保留时，请先保存快照。</p>}
    <div className="grid grid-cols-2 gap-1 rounded-md border border-swiss-line bg-white p-1">
      {(['preset','custom'] as const).map(mode => <button type="button" key={mode} disabled={loading}
        aria-pressed={c.sourceMode===mode} className={'rounded py-1.5 text-[11px] font-semibold '+(c.sourceMode===mode?'bg-swiss-cobalt text-white':'hover:bg-swiss-subtle')}
        onClick={() => {
          setError('');
          // Source changes normally clear picked points. No drawing means the stock is unchanged.
          patch({sourceMode:mode, ...(!drawing && {controlPoints:c.controlPoints})});
        }}>{mode==='preset'?'预设拉花':'导入图纸'}</button>)}
    </div>
    {error && <p role="alert" className="rounded bg-red-50 p-2 text-xs text-red-800">{error}</p>}
    {c.sourceMode==='preset' ? <>
      <div className="grid grid-cols-2 gap-1">
        {PULLCUT_PATTERN_PRESETS.map(p => <button type="button" key={p.id} aria-pressed={p.id===c.pattern}
          className={style(p.id===c.pattern)+' flex items-center justify-between !px-2 '+(p.id==='linearGrid'?'col-span-2':'')}
          onClick={() => patch({pattern:p.id,...p.defaults})}>
          <strong className="text-[11px]">{p.nameZh}</strong><span className="opacity-60">{p.tagZh}</span>
        </button>)}
      </div>
      <p className="text-[10px] leading-relaxed text-swiss-muted">{preset.noteZh}</p>
      {c.pattern==='polygonRing' && <div className="grid grid-cols-3 gap-1">{[4,6,8].map(sides =>
        <button type="button" key={sides} aria-pressed={c.polygonSides===sides} className={style(c.polygonSides===sides)}
          onClick={() => patch({polygonSides:sides})}>{sides} 边</button>)}</div>}
      <div>
        {slider('sheetDiameter',grid?'板材宽度':'板材直径',100,450,1,' mm')}
        {slider('ringCount',grid?'排数':'圈数',4,18)}
        {!spiral && slider('bridgesPerRing',grid?'每排切缝数':'每圈桥数',3,12)}
        {!spiral && percent('bridgeRatio','连接桥比例',4,22)}
        {!grid && !spiral && percent('innerHoleRatio','中心孔径',0,35)}
      </div>
    </> : <>
      <input type="file" ref={file} hidden accept=".pdf,.svg,.dxf" aria-label="拉花图纸文件" onChange={e => {
        const item=e.currentTarget.files?.[0];
        e.currentTarget.value='';
        if (item) void load(item, true);
      }}/>
      <button type="button" disabled={loading} onClick={() => file.current?.click()}
        className="flex w-full items-center justify-center gap-2 rounded bg-swiss-cobalt py-2 text-xs font-semibold text-white hover:bg-swiss-cobaltHover">
        <Upload size={14}/>{loading?'正在解析图纸…':'选择 PDF/SVG/DXF 文件'}</button>
      <div className="grid grid-cols-2 gap-1">
        <button type="button" className={pill+idle} disabled={loading} onClick={() => void load(undefined, true)}>载入示例图纸</button>
        <button type="button" className={pill+idle} onClick={() => triggerDownload(generatePullCutTemplateSVG(),sampleName,'image/svg+xml')}>下载标准模板 (.svg)</button>
      </div>
      {drawing && <div className="rounded border border-swiss-line bg-white p-2 text-[10px]">
        <div className="truncate font-semibold text-swiss-cobalt" title={drawing.name}>{drawing.name}</div>
        <div className="my-1 font-mono">原图 {w.toFixed(2)} × {h.toFixed(2)} mm · {drawing.slitCount} 条缝
          {drawing.ringEstimate && ' · 约 '+drawing.ringEstimate+' 圈'}</div>
        <svg role="img" aria-label="切缝与提拉中心" className="h-32 w-full" fill="none"
          viewBox={[-.06*r,-.06*r,w+.12*r,h+.12*r].join(' ')}>
          <g transform={'translate(0 '+h+') scale(1 -1)'}>
            {[drawing.outerLoop,...drawing.holes].map((p,i) => <polygon key={i} points={points(p)} stroke="#000000" strokeWidth={r*.015}/>)}
            {drawing.slits.map((p,i) => <polyline key={i} points={points(p)} stroke="#DC2626" strokeWidth={r*.01}/>)}
            <circle cx={w/2+c.pullOffsetX*r} cy={h/2+c.pullOffsetY*r} r={.047*r} fill="#2546F0" stroke="white" strokeWidth={.014*r}/>
          </g>
        </svg>
        {(r<50 || r>225) && <p className="mt-1 text-amber-800">原图超出 100–450 mm 范围，已等比缩放。</p>}
        {!drawing.slitCount && <p className="text-amber-800">未检测到开放切线，拉展时没有切缝开口。</p>}
      </div>}
      {slider('sheetDiameter','缩放尺寸 (mm)',100,450,.1)}
      <details className="rounded border border-swiss-line bg-white p-2 text-[10px] leading-relaxed">
        <summary className="cursor-pointer font-semibold">图纸绘制与导入说明</summary>
        <ul className="mt-1 list-disc space-y-1 pl-4">
          <li>从 CAD 按 1:1 导出单页矢量 PDF，移除图框、标注和背景。扫描件无法提取切线。</li>
          <li>SVG 设置毫米宽高和 viewBox。DXF 使用二维实体和毫米单位，端点在 0.25 mm 内会拼接。</li>
          <li>闭合外轮廓和内孔。切缝用开放单线，相邻排的连接桥错开半格。桥宽先按至少两倍板厚试切。没有外框时自动补圆。</li>
          <li>蓝点是提拉中心。导出前核对缩放后的毫米尺寸。红色 CUT 切割，绿色 ENGRAVE 刻字，灰色 BED 仅标示板幅。</li>
        </ul>
      </details>
    </>}
    {t.sculpting
      ? <button className={pill+idle} onClick={()=>t.setPickSurface(true)}>切换到连接位自选</button>
      : <UnitPortEditor {...props} loading={loading}/>}
    {assembly?.warning && <p className="text-amber-800">{assembly.warning}</p>}
    </>}
    <div className="border-t border-swiss-line pt-2">
      <h3 className="mb-1 text-xs font-bold">3D 拉展成形</h3>
      {percent('pullProgress','拉展进度',0,100)}
      {slider('pullHeight',paired?'每片拉伸高度':'拉伸高度',20,320,1,' mm')}
      <div className="my-1 text-[11px]">拉展轮廓</div>
      <div className="grid grid-cols-5 gap-1">{PULLCUT_PROFILE_PRESETS.map(p =>
        <button type="button" key={p.id} aria-pressed={c.profileShape===p.id} className={style(c.profileShape===p.id)}
          onClick={() => patch({profileShape:p.id})}>{p.nameZh}</button>)}</div>
      {!paired && <div className="my-2 flex items-center gap-1 text-[11px]"><span className="mr-auto">提拉方式</span>
        {(['liftCenter','doublePull'] as const).map(mode => <button type="button" key={mode} className={style(c.pullMode===mode)+' w-20'}
          aria-pressed={c.pullMode===mode} onClick={() => patch({pullMode:mode})}>{mode==='liftCenter'?'单向提拉':'双向对拉'}</button>)}
      </div>}
      {slider('twistDeg','扭转角度',-180,180,1,'°')}
      {percent('pullOffsetX','提拉中心 X',-35,35)}
      {percent('pullOffsetY','提拉中心 Y',-35,35)}
      {(c.pullOffsetX!==0 || c.pullOffsetY!==0) && <button type="button" className={pill+idle}
        onClick={() => patch({pullOffsetX:0,pullOffsetY:0})}>提拉中心复位</button>}

    </div>
    {!connected && <button className={unitAction} disabled={loading} onClick={() => t.stage(true)}>进入 ② 自由连接组合 →</button>}
  </div>;
}

type KerfControlProps = Pick<LeftControlRackProps,'state'|'output'|'onPatchState'|'kerfTools'>;

function KerfAssemblyControls({state,output,kerfTools:t}:KerfControlProps) {
  const k = state.kerfBend, a = output.kerfAssembly!;
  const patch = t.update;
  const units = k.hingedUnits ?? [];
  const active = units.find(u=>u.id===t.selectedId) ?? units[units.length-1];
  const descCount = active ? t.countDescendants(active.id) : 0;
  const sliderRef = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if (t.selectedId && a.layout==='customSnap') sliderRef.current?.scrollIntoView({block:'nearest'});
  },[t.selectedId,a.layout]);
  const count = a.anchors.filter(p=>p.unitId==='KB1').length;
  return <div className="space-y-2 text-[11px]">
    <KerfStage hinge tools={t}/>
    <div className="flex items-center justify-between rounded border border-swiss-line bg-white p-2 text-[10px]">
      <span>{KERF_PATTERN_PRESETS.find(p=>p.id===k.pattern)?.nameZh} · {count} 个连接点 · 孔径 {a.rivetHoleMm} mm</span>
      <button className="font-semibold text-swiss-cobalt" onClick={()=>t.stage(false)}>修改单板</button>
    </div>
    <fieldset>
      <legend className="mb-1.5 font-semibold text-swiss-muted">成型方式</legend>
      <div className="grid grid-cols-2 gap-1.5">
        {KERF_HINGE_LAYOUT_PRESETS.map(p=><button key={p.id} aria-pressed={a.layout===p.id}
          className={pill+'py-2 text-left '+(a.layout===p.id?selected:idle)}
          onClick={()=>patch({hingeLayout:p.id})}>
          <strong className="block text-[11px]">{p.nameZh}</strong>
          <span className="opacity-75">{p.noteZh}</span>
        </button>)}
      </div>
    </fieldset>
    <div className="space-y-1 rounded-md border border-swiss-cobalt/30 bg-swiss-cobaltSoft/60 p-2">
      <Slider label="自由转动角" value={a.pivotMotionDeg} min={-65} max={65} step={1} unit="°" change={pivotMotionDeg=>patch({pivotMotionDeg})}/>
      <div className="grid grid-cols-4 gap-1">
        {[-35,0,25,45].map(deg=><button key={deg} className={pill+(a.pivotMotionDeg===deg?selected:idle)}
          onClick={()=>patch({pivotMotionDeg:deg})}>{deg>0?'+':''}{deg}°</button>)}
      </div>
      <button aria-pressed={t.playing} className="w-full rounded bg-swiss-cobalt p-2 font-semibold text-white hover:bg-swiss-cobaltHover"
        onClick={()=>t.setPlaying(!t.playing)}>{t.playing?'⏸ 暂停转动':'▶ 自动转动演示'}</button>
      <Slider label="弯曲程度" value={Math.round(k.bendProgress*100)} min={0} max={100} step={1} unit="%" change={v=>patch({bendProgress:v/100})}/>
      {a.warning && <p className="text-amber-800">{a.warning}</p>}
    </div>
    {a.layout==='staggeredGrid' ? <div>
      <Slider label="排数" value={k.gridRows ?? 2} min={2} max={4} step={1} change={gridRows=>patch({gridRows})}/>
      <Slider label="列数" value={k.gridCols ?? 3} min={2} max={4} step={1} change={gridCols=>patch({gridCols})}/>
    </div> : a.layout!=='customSnap' ? <div>
      <Slider label="单元数量" value={k.chainCount ?? 5} min={a.layout==='ring'?3:2} max={10} step={1} change={chainCount=>patch({chainCount})}/>
      <p className="text-[10px] text-swiss-muted">使用前两个连接点。{a.layout==='ring' && '偶数片交替开合，奇数片绕两孔连线同步翻转。'}</p>
    </div> : <div className="space-y-1.5 rounded border border-swiss-line bg-white p-2">
      <p className="font-semibold">点击橙色点挂接，点击蓝环选中铰点 · {a.unitCount}/16</p>
      <div className="grid grid-cols-[1fr_1fr_1.35fr] gap-1 disabled:opacity-40">
        <button className={pill+selected+' disabled:opacity-40'} disabled={!t.canAttach} onClick={()=>t.attach()}>+ 挂接一片</button>
        <button className={pill+idle+' disabled:opacity-40'} disabled={!units.length} onClick={()=>t.removeUnit(units[units.length-1].id)}>撤销上一片</button>
        <button className={pill+idle} onClick={()=>{patch({hingedUnits:[]}); t.select(null)}}>清空铰接{units.length ? ` (${units.length}件)` : ''}</button>
      </div>
      <label className="flex items-center justify-between">新件连接点
        <select className="rounded border border-swiss-line bg-white px-2 py-1" value={t.childPoint} onChange={e=>t.setChildPoint(e.target.value)}>
          {t.root.map(p=><option key={p.pointId} value={p.pointId}>{p.pointId}</option>)}
        </select>
      </label>
      <Slider label="新件默认转角" value={t.angle} min={-180} max={180} step={1} unit="°" change={t.setAngle}/>
      <Toggle label="翻转朝向" value={t.flip} change={t.setFlip}/>
      {active && <div ref={sliderRef} className="rounded bg-swiss-cobaltSoft px-1.5">
        <Slider label={active.id+' 独立转角'} value={active.pivotAngleDeg} min={-180} max={180} step={1} unit="°"
          change={pivotAngleDeg=>patch({hingedUnits:units.map(u=>u===active?{...u,pivotAngleDeg}:u)})}/>
        <button className="py-1 hover:text-red-600" onClick={()=>t.removeUnit(active.id)}>
          {descCount ? `移除该片及所挂 ${descCount} 片` : '移除该片'}
        </button>
      </div>}
      {units.map(u=><div key={u.id} className="flex items-center gap-1">
        <button className={pill+'flex-1 text-left '+(active===u?selected:idle)} onClick={()=>t.select(u.id)}>
          {u.id} → {u.parentId} ({u.parentPointId} ↔ {u.childPointId}) · {u.pivotAngleDeg}°{u.flip?' · 翻转':''}
        </button>
        <button className="px-1.5 text-sm hover:text-red-600" title="移除该片及所挂子片" aria-label={'删除'+u.id+'及子片'}
          onClick={()=>t.removeUnit(u.id)}>×</button>
      </div>)}
    </div>}
    <div className="rounded border border-amber-200 bg-amber-50/70 p-2 text-[10px] leading-relaxed text-amber-950">
      <strong className="block text-[11px]">活动铆钉制作要点</strong>
      不要把普通抽芯铆钉彻底拉死。建议用空心鸡眼铆钉、阶梯轴铆钉或子母螺钉，配尼龙薄垫片。连接孔已避开切缝，孔径比轴径大 0.2～0.3 mm 可作为试样起点。默认 Ø3.2 mm 孔配 Ø3 mm 轴。
      预览只检查孔心对齐，先试切两片确认孔轴方向、间隙和板间干涉。
    </div>
  </div>;
}

function KerfBendControls(props:KerfControlProps) {
  const {state,output,onPatchState,kerfTools} = props;
  const { kerfBend, material } = state;
  const slider = slidersFor(kerfBend, update => onPatchState({ kerfBend: update }));
  const activePreset = KERF_PATTERN_PRESETS.find(p => p.id === kerfBend.pattern) ?? KERF_PATTERN_PRESETS[0];
  const physics = output.kerfPhysics;
  const safetyStyle = physics?.bendSafety === 'safe'
    ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800'
    : physics?.bendSafety === 'tight'
      ? 'border-amber-200 bg-amber-50/80 text-amber-900'
      : 'border-red-200 bg-red-50/80 text-red-800';
  const safetyBadge = physics?.bendSafety === 'safe' ? '可放心弯' : physics?.bendSafety === 'tight' ? '弯曲偏紧' : '容易折断';

  const zones: KerfBendZone[] = kerfBend.zones.length > 0 ? kerfBend.zones : [createDefaultKerfZone()];
  const [selectedIdx, setSelectedIdx] = useState(0);
  const safeIdx = Math.min(selectedIdx, zones.length - 1);
  const activeZone = zones[safeIdx];

  const fileInputRef = useRef<HTMLInputElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [pinMode,setPinMode] = useState(false);
  const [dragState, setDragState] = useState<{ idx: number; mode: 'move' | 'rotate' | 'pin' } | null>(null);
  const requestIdRef = useRef(0);
  useEffect(() => () => { requestIdRef.current++; }, [kerfBend.sheetShape, kerfBend.assemblyMode]);

  if (kerfBend.assemblyMode === 'hinge') return <KerfAssemblyControls {...props}/>;

  const sheet = resolveKerfSheetOutline(kerfBend);
  const resolvedZones = resolveKerfZones(kerfBend, sheet);
  const pins = resolveKerfConnectionPoints2D(kerfBend,sheet);
  const normalized = pins.map(p=>({...p,x:p.x/sheet.width,y:p.y/sheet.height}));
  function setPin(pt:Point2D,idx:number) {
    if (idx>=8) return;
    const next = [...normalized];
    let n=1;
    while (next.some(p=>p.id==='J'+n)) n++;
    const pin = {...(next[idx] ?? {id:'J'+n}),x:pt.x/sheet.width,y:pt.y/sheet.height};
    // Resolve the dragged site last so its neighbours always stay fixed.
    const fixed = next.filter((_,i)=>i!==idx);
    const moved = resolveKerfConnectionPoints2D({...kerfBend,connectionPoints:[...fixed,pin]},sheet).find(p=>p.id===pin.id);
    if (!moved) return;
    next[idx] = {...moved,x:moved.x/sheet.width,y:moved.y/sheet.height};
    kerfTools.update({connectionPoints:next});
  }
  const hasOverflow = output.nestedLayout.overflowParts.length > 0;

  function patchZone(idx: number, update: Partial<KerfBendZone>) {
    const next = zones.map((z, i) => (i === idx ? { ...z, ...update } : z));
    onPatchState({ kerfBend: { zones: next } });
  }

  function addZone() {
    if (zones.length >= 3) return;
    const nextIdx = zones.length;
    const candidateCenters = [0.5, 0.3, 0.7];
    const usedX = zones.map((z) => z.centerX);
    let cx = candidateCenters.find((c) => usedX.every((u) => Math.abs(u - c) > 0.16)) ?? 0.68;
    if (zones.length === 1 && Math.abs(zones[0].centerX - 0.5) < 0.15) {
      // Shift existing zone slightly left and put new zone on right for clean U-bend
      const updatedFirst: KerfBendZone = { ...zones[0], centerX: 0.3, zoneWidth: Math.min(zones[0].zoneWidth, 0.28), bendAngleDeg: Math.min(110, zones[0].bendAngleDeg) };
      const added = createDefaultKerfZone(`Z${nextIdx + 1}`, {
        centerX: 0.7,
        centerY: zones[0].centerY,
        angleDeg: zones[0].angleDeg,
        zoneWidth: 0.26,
        bendAngleDeg: 95,
      });
      onPatchState({ kerfBend: { zones: [updatedFirst, added] } });
      setSelectedIdx(1);
      return;
    }
    cx = Math.max(0.15, Math.min(0.85, cx));
    const added = createDefaultKerfZone(`Z${nextIdx + 1}`, {
      centerX: cx,
      centerY: activeZone.centerY,
      angleDeg: activeZone.angleDeg,
      zoneWidth: 0.24,
      bendAngleDeg: 90,
    });
    onPatchState({ kerfBend: { zones: [...zones, added] } });
    setSelectedIdx(nextIdx);
  }

  function removeZone(idx: number) {
    if (zones.length <= 1) return;
    const next = zones.filter((_, i) => i !== idx).map((z, i) => ({ ...z, id: `Z${i + 1}` }));
    onPatchState({ kerfBend: { zones: next } });
    setSelectedIdx(Math.max(0, idx - 1));
  }

  async function handleVectorUpload(file: File | null): Promise<void> {
    if (!file) return;
    const requestId = ++requestIdRef.current;
    setImportError(null);
    let content = '';
    try {
      content = await file.text();
      if (requestId !== requestIdRef.current) return;
      const vec = parseVectorFile(file.name, content);
      const clampedW = Math.max(120, Math.min(520, Math.round(vec.origWidth)));
      const aspect = vec.origHeight / Math.max(1e-3, vec.origWidth);
      const clampedH = Math.max(60, Math.min(360, Math.round(clampedW * aspect)));
      const autoAngle = vec.origHeight > vec.origWidth * 1.15 ? 90 : 0;
      onPatchState({
        kerfBend: {
          sheetShape: 'custom',
          sheetWidth: clampedW,
          sheetHeight: clampedH,
          customVector: vec,
          bendProgress: 1,
          zones: [createDefaultKerfZone('Z1', { angleDeg: autoAngle, bendAngleDeg: 120, zoneWidth: 0.48 })],
        },
      });
      setSelectedIdx(0);
      emitImportReport(checkKerfVectorImport(file.name, content, vec));
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      emitImportReport(checkKerfVectorImport(file.name, content, undefined, err));
      setImportError(err instanceof Error ? err.message : '读取文件失败');
    }
  }

  const pad = Math.max(sheet.width, sheet.height) * 0.14;
  const vbX = -pad;
  const vbY = -pad;
  const vbW = sheet.width + pad * 2;
  const vbH = sheet.height + pad * 2;
  const handleLen = Math.min(sheet.width, sheet.height) * 0.34;
  const dotR = Math.max(4.5, Math.min(sheet.width, sheet.height) * 0.042);

  function clientToBoard(clientX: number, clientY: number): { x: number; y: number } | null {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    // Account for preserveAspectRatio="xMidYMid meet"
    const scale = Math.min(rect.width / vbW, rect.height / vbH);
    const drawnW = vbW * scale;
    const drawnH = vbH * scale;
    const offsetX = (rect.width - drawnW) * 0.5;
    const offsetY = (rect.height - drawnH) * 0.5;
    const svgX = (clientX - rect.left - offsetX) / scale + vbX;
    const svgY = (clientY - rect.top - offsetY) / scale + vbY;
    // Flip Y from SVG (top-down) back to board (bottom-up)
    return { x: svgX, y: sheet.height - svgY };
  }

  function handlePadPointerMove(e: React.PointerEvent<SVGSVGElement>) {
    if (!dragState) return;
    const pt = clientToBoard(e.clientX, e.clientY);
    if (!pt) return;
    const { idx, mode } = dragState;
    if (mode === 'pin') return setPin(pt,idx);
    if (mode === 'move') {
      const cx = Math.max(0.05, Math.min(0.95, pt.x / Math.max(1, sheet.width)));
      const cy = Math.max(0.05, Math.min(0.95, pt.y / Math.max(1, sheet.height)));
      patchZone(idx, { centerX: Number(cx.toFixed(2)), centerY: Number(cy.toFixed(2)) });
    } else {
      const rz = resolvedZones[idx];
      if (!rz) return;
      const dx = pt.x - rz.center.x;
      const dy = pt.y - rz.center.y;
      if (Math.hypot(dx, dy) < 2) return;
      let deg = (Math.atan2(dx, dy) * 180) / Math.PI;
      if (deg > 90) deg -= 180;
      if (deg < -90) deg += 180;
      patchZone(idx, { angleDeg: Math.round(deg) });
    }
  }

  function handlePadPointerUp(e: React.PointerEvent<SVGSVGElement>) {
    if (dragState) {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      setDragState(null);
    }
  }

  return <>
    <div className="mb-2"><KerfStage hinge={false} tools={kerfTools}/></div>
    {/* 1. Flat Sheet Outline & SVG/DXF Vector Import */}
    <fieldset className="mb-2">
      <legend className="mb-1 text-[11px] font-semibold text-swiss-muted">平面板材轮廓 / 导入矢量</legend>
      <div className="mb-1.5 grid grid-cols-3 gap-1">
        {KERF_SHEET_SHAPE_PRESETS.map(p => (
          <button type="button" key={p.id} aria-pressed={kerfBend.sheetShape === p.id}
            className={pill + '!px-1 text-center ' + (kerfBend.sheetShape === p.id ? selected : idle)}
            onClick={() => { requestIdRef.current++; setImportError(null); onPatchState({ kerfBend: { sheetShape: p.id } }); }}>
            <span className="block font-semibold">{p.nameZh}</span>
          </button>
        ))}
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept=".svg,.dxf,image/svg+xml"
        className="hidden"
        onChange={e => {
          const f = e.currentTarget.files?.[0] ?? null;
          void handleVectorUpload(f);
          e.currentTarget.value = '';
        }}
      />
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        className={'flex w-full items-center justify-center gap-1.5 rounded border px-2.5 py-1.5 text-[11px] font-semibold transition-colors ' +
          (kerfBend.sheetShape === 'custom'
            ? 'border-swiss-cobalt bg-swiss-cobaltSoft text-swiss-cobalt'
            : 'border-dashed border-swiss-cobalt/60 bg-white text-swiss-cobalt hover:bg-swiss-cobaltSoft/50')}
      >
        <Upload size={13} />
        <span>导入 SVG / DXF 平面图形</span>
      </button>
      {kerfBend.sheetShape === 'custom' && kerfBend.customVector && (
        <div className="mt-1 flex items-center justify-between rounded border border-swiss-cobalt/30 bg-swiss-cobaltSoft/40 px-2 py-1 text-[10px]">
          <span className="truncate font-semibold text-swiss-cobalt" title={kerfBend.customVector.name}>
            已导入：{kerfBend.customVector.name}
          </span>
          <span className="shrink-0 font-mono text-[9.5px] text-swiss-muted">
            {Math.round(sheet.width)}×{Math.round(sheet.height)} mm
            {kerfBend.customVector.holes.length > 0 ? ` · ${kerfBend.customVector.holes.length}孔` : ''}
          </span>
        </div>
      )}
      {importError && (
        <p role="alert" className="mt-1 rounded border border-red-200 bg-red-50 px-2 py-1 text-[10px] text-red-700">
          {importError}
        </p>
      )}
      <div className="mt-1.5 rounded border border-swiss-line bg-white px-2 py-1">
        {slider('sheetWidth', '板材宽度', 100, 560, 5, ' mm')}
        {kerfBend.sheetShape !== 'custom' && slider('sheetHeight', '板材高度', 60, 380, 5, ' mm')}
      </div>
    </fieldset>

    {/* 2. Interactive 2D Kerf Position & Direction Board */}
    <div className="mb-2 rounded border border-swiss-line bg-white p-2">
      <div className="mb-1.5 flex items-center justify-between gap-1">
        <span className="text-[11px] font-semibold text-swiss-ink">手动设定切缝位置与方向</span>
        {zones.length < 3 && (
          <button
            type="button"
            onClick={addZone}
            className="inline-flex items-center gap-0.5 rounded border border-swiss-line px-1.5 py-0.5 text-[10px] font-medium text-swiss-cobalt hover:border-swiss-cobalt hover:bg-swiss-cobaltSoft/50"
          >
            <Plus size={11} />添加弯折区
          </button>
        )}
      </div>

      {/* Zone selector pills */}
      <div className="mb-1.5 flex flex-wrap items-center gap-1">
        {zones.map((z, idx) => (
          <div key={z.id + idx} className="inline-flex items-center">
            <button
              type="button"
              aria-pressed={safeIdx === idx}
              onClick={() => setSelectedIdx(idx)}
              className={'rounded border px-2 py-0.5 text-[10px] font-semibold transition-colors ' + (safeIdx === idx ? selected : idle)}
            >
              切缝区 {idx + 1} ({z.angleDeg}° / {z.bendAngleDeg}°)
            </button>
            {zones.length > 1 && safeIdx === idx && (
              <button
                type="button"
                aria-label={`删除切缝区 ${idx + 1}`}
                onClick={() => removeZone(idx)}
                className="ml-0.5 rounded p-0.5 text-swiss-muted hover:text-red-600"
              >
                <Trash2 size={11} />
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="mb-1.5 grid grid-cols-2 gap-1">
        <button className={pill+(!pinMode?selected:idle)} aria-pressed={!pinMode} onClick={()=>setPinMode(false)}>编辑切缝区</button>
        <button className={pill+(pinMode?'border-emerald-500 bg-emerald-50 text-emerald-800':idle)}
          aria-pressed={pinMode} onClick={()=>setPinMode(true)}>放置连接点 ({pins.length})</button>
      </div>
      {/* Interactive 2D SVG Pad */}
      <svg
        ref={svgRef}
        role="img"
        aria-label="切缝位置与方向交互预览板"
        viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
        className="mb-1.5 block h-36 w-full touch-none select-none rounded border border-swiss-line/80 bg-[#FAFAF8]"
        style={{cursor:pinMode?'crosshair':'default'}}
        onPointerDown={e=>{
          if (!pinMode || pins.length>=8) return;
          const pt = clientToBoard(e.clientX,e.clientY);
          if (!pt || !pointInSheet(pt,sheet.outerLoop,sheet.holes)) return;
          setPin(pt,pins.length);
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragState({idx:pins.length,mode:'pin'});
        }}
        onPointerMove={handlePadPointerMove}
        onPointerUp={handlePadPointerUp}
        onPointerCancel={handlePadPointerUp}
      >
        <defs>
          <clipPath id="kerf-pad-sheet-clip">
            <polygon points={sheet.outerLoop.map(p => `${p.x},${p.y}`).join(' ')} />
          </clipPath>
        </defs>
        <g transform={`translate(0 ${sheet.height}) scale(1 -1)`}>
          {/* Board outer silhouette */}
          <polygon
            points={sheet.outerLoop.map(p => `${p.x},${p.y}`).join(' ')}
            fill="#EFECE4"
            stroke="#4B5563"
            vectorEffect="non-scaling-stroke"
            strokeWidth="1.2"
          />
          {/* Interior holes */}
          {sheet.holes.map((hole, hi) => (
            <polygon
              key={hi}
              points={hole.map(p => `${p.x},${p.y}`).join(' ')}
              fill="#FAFAF8"
              stroke="#6B7280"
              vectorEffect="non-scaling-stroke"
              strokeWidth="1"
            />
          ))}

          {/* Kerf strip zones clipped to silhouette */}
          <g clipPath="url(#kerf-pad-sheet-clip)">
            {resolvedZones.map((rz, idx) => {
              const isAct = idx === safeIdx;
              const vPad = Math.max(sheet.width, sheet.height) * 0.08;
              const v0 = rz.vMinMm - vPad;
              const v1 = rz.vMaxMm + vPad;
              const corners = [
                { x: rz.center.x - rz.halfWidthMm * rz.u.x + v0 * rz.v.x, y: rz.center.y - rz.halfWidthMm * rz.u.y + v0 * rz.v.y },
                { x: rz.center.x + rz.halfWidthMm * rz.u.x + v0 * rz.v.x, y: rz.center.y + rz.halfWidthMm * rz.u.y + v0 * rz.v.y },
                { x: rz.center.x + rz.halfWidthMm * rz.u.x + v1 * rz.v.x, y: rz.center.y + rz.halfWidthMm * rz.u.y + v1 * rz.v.y },
                { x: rz.center.x - rz.halfWidthMm * rz.u.x + v1 * rz.v.x, y: rz.center.y - rz.halfWidthMm * rz.u.y + v1 * rz.v.y },
              ];
              const previewLines = 5;
              const lines = Array.from({ length: previewLines }, (_, li) => {
                const t = (li + 0.5) / previewLines;
                const uOff = -rz.halfWidthMm + t * rz.halfWidthMm * 2;
                return {
                  x1: rz.center.x + uOff * rz.u.x + v0 * rz.v.x,
                  y1: rz.center.y + uOff * rz.u.y + v0 * rz.v.y,
                  x2: rz.center.x + uOff * rz.u.x + v1 * rz.v.x,
                  y2: rz.center.y + uOff * rz.u.y + v1 * rz.v.y,
                };
              });
              return (
                <g key={rz.id + idx}>
                  <polygon
                    points={corners.map(c => `${c.x},${c.y}`).join(' ')}
                    fill={isAct ? '#2546F0' : '#64748B'}
                    fillOpacity={isAct ? 0.16 : 0.1}
                    stroke={isAct ? '#2546F0' : '#94A3B8'}
                    vectorEffect="non-scaling-stroke"
                    strokeWidth={isAct ? '1' : '0.7'}
                    strokeDasharray="3 2"
                  />
                  {lines.map((ln, li) => (
                    <line
                      key={li}
                      x1={ln.x1} y1={ln.y1} x2={ln.x2} y2={ln.y2}
                      stroke={isAct ? '#DC2626' : '#9CA3AF'}
                      strokeOpacity={isAct ? 0.65 : 0.45}
                      vectorEffect="non-scaling-stroke"
                      strokeWidth="0.9"
                      strokeDasharray={li % 2 === 0 ? '6 3' : '3 3'}
                    />
                  ))}
                </g>
              );
            })}
          </g>

          {/* Draggable handles for every zone */}
          {!pinMode && resolvedZones.map((rz, idx) => {
            const isAct = idx === safeIdx;
            const rotX = rz.center.x + rz.v.x * handleLen;
            const rotY = rz.center.y + rz.v.y * handleLen;
            const bendArrowLen = Math.min(rz.halfWidthMm * 0.9, handleLen * 0.72);
            return (
              <g key={'h-' + rz.id + idx}>
                {/* Bend direction reference line (perpendicular to slits) */}
                {isAct && (
                  <line
                    x1={rz.center.x - rz.u.x * bendArrowLen}
                    y1={rz.center.y - rz.u.y * bendArrowLen}
                    x2={rz.center.x + rz.u.x * bendArrowLen}
                    y2={rz.center.y + rz.u.y * bendArrowLen}
                    stroke="#2546F0"
                    strokeOpacity="0.55"
                    vectorEffect="non-scaling-stroke"
                    strokeWidth="1.2"
                  />
                )}
                {/* Direction stem + orange rotation knob */}
                {isAct && (
                  <>
                    <line
                      x1={rz.center.x} y1={rz.center.y} x2={rotX} y2={rotY}
                      stroke="#EA580C"
                      vectorEffect="non-scaling-stroke"
                      strokeWidth="1.3"
                      strokeDasharray="3 2"
                    />
                    <circle
                      cx={rotX} cy={rotY} r={dotR * 0.95}
                      fill="#F97316" stroke="#FFFFFF" strokeWidth={dotR * 0.35}
                      style={{ cursor: 'grab' }}
                      onPointerDown={e => {
                        e.stopPropagation();
                        setSelectedIdx(idx);
                        svgRef.current?.setPointerCapture(e.pointerId);
                        setDragState({ idx, mode: 'rotate' });
                      }}
                    />
                  </>
                )}
                {/* Blue center position handle */}
                <circle
                  cx={rz.center.x} cy={rz.center.y} r={isAct ? dotR * 1.15 : dotR * 0.85}
                  fill={isAct ? '#2546F0' : '#64748B'}
                  stroke="#FFFFFF"
                  strokeWidth={dotR * 0.35}
                  style={{ cursor: 'move' }}
                  onPointerDown={e => {
                    e.stopPropagation();
                    setSelectedIdx(idx);
                    svgRef.current?.setPointerCapture(e.pointerId);
                    setDragState({ idx, mode: 'move' });
                  }}
                />
              </g>
            );
          })}
        </g>
        {pins.map((p,idx)=>{
          const right = p.x>sheet.width*.5;
          return <g key={p.id} transform={`translate(${p.x} ${sheet.height-p.y})`}
            style={{cursor:'grab',pointerEvents:pinMode?'auto':'none'}}
            onPointerDown={e=>{
              e.stopPropagation();
              svgRef.current?.setPointerCapture(e.pointerId);
              setDragState({idx,mode:'pin'});
            }}>
            <circle r={dotR*1.35} fill="transparent"/>
            <circle r={dotR*.83} fill="white" stroke="#059669" strokeWidth={dotR*.32}/>
            <circle r={dotR*.23} fill="#059669"/>
            <text x={(right?-1:1)*dotR*1.2} y={dotR*.5} textAnchor={right?'end':'start'}
              fontSize={dotR*1.75} fontWeight="bold" fill="#047857" stroke="white" strokeWidth={dotR*.36} paintOrder="stroke">{p.id}</text>
          </g>;
        })}
      </svg>
      <p className="mb-1.5 text-[9.5px] leading-snug text-swiss-muted">
        {pinMode ? '点板内放置，拖绿环移动。最多 8 孔，自动避让边界和内孔。' : '拖蓝点移动切缝区，拖橙点调整方向。弯折方向垂直于切缝。'}
      </p>
      <div className="mb-2 space-y-1.5 rounded border border-emerald-200 bg-emerald-50/50 p-1.5">
        <strong className="text-[11px] text-emerald-800">连接点设置 · 铆钉铰接</strong>
        <div className="flex flex-wrap gap-1">
          {([['corners4','四角铰接'],['ends2','左右对点'],['tri3','三角三点']] as const).map(([type,name])=>
            <button key={type} className={pill+'!px-1 '+idle} onClick={()=>{
              setPinMode(true);
              kerfTools.update({connectionPoints:defaultKerfConnectionPoints(type,sheet,kerfBend.edgeMarginMm,kerfBend.rivetHoleMm)});
            }}>{name}</button>)}
          <button className={pill+'!px-1 '+idle} onClick={()=>kerfTools.update({connectionPoints:[]})}>清空连接位</button>
        </div>
        {!!pins.length && <div className="flex flex-wrap gap-1">{pins.map((p,i)=><button key={p.id} aria-label={'删除连接点'+p.id}
          className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800"
          onClick={()=>kerfTools.update({connectionPoints:normalized.filter((_,j)=>i!==j)})}>{p.id} ×</button>)}</div>}
        {output.kerfAssembly?.warning && <p className="text-[10px] text-amber-800">{output.kerfAssembly.warning}</p>}
        <Slider label="连接孔径" value={kerfBend.rivetHoleMm ?? 3.2} min={1.8} max={6} step={.1} unit=" mm"
          change={rivetHoleMm=>kerfTools.update({rivetHoleMm})}/>
        <button className="w-full rounded bg-swiss-cobalt py-1.5 text-[11px] font-semibold text-white"
          onClick={()=>kerfTools.stage(true)}>进入 ② 铰接成型与自由转动 →</button>
      </div>

      {/* Sliders for active zone */}
      <Slider label="弯曲程度" value={Math.round(kerfBend.bendProgress * 100)} min={0} max={100} step={1} unit="%"
        change={pct => onPatchState({ kerfBend: { bendProgress: pct / 100 } })}/>
      <Slider label="弯折角度" value={Math.round(activeZone.bendAngleDeg)} min={-180} max={180} step={5} unit="°"
        change={bendAngleDeg => patchZone(safeIdx, { bendAngleDeg })}/>
      <div className="mb-1 flex justify-end gap-1">
        {[90, 135, 160, -90].map(deg => (
          <button key={deg} type="button"
            onClick={() => patchZone(safeIdx, { bendAngleDeg: deg })}
            className={'rounded border px-1.5 py-0.5 font-mono text-[9.5px] ' + (Math.round(activeZone.bendAngleDeg) === deg ? selected : idle)}>
            {deg > 0 ? `+${deg}°` : `${deg}°`}
          </button>
        ))}
      </div>
      <Slider label="切缝方向" value={Math.round(activeZone.angleDeg)} min={-90} max={90} step={1} unit="°"
        change={angleDeg => patchZone(safeIdx, { angleDeg })}/>
      <div className="mb-1 flex justify-end gap-1">
        {([[0, '0° 竖缝'], [45, '45° 斜缝'], [90, '90° 横缝']] as const).map(([deg, label]) => (
          <button key={deg} type="button"
            onClick={() => patchZone(safeIdx, { angleDeg: deg })}
            className={'rounded border px-1.5 py-0.5 text-[9.5px] ' + (Math.round(activeZone.angleDeg) === deg ? selected : idle)}>
            {label}
          </button>
        ))}
      </div>
      <Slider label="左右位置" value={Math.round(activeZone.centerX * 100)} min={5} max={95} step={1} unit="%"
        change={pct => patchZone(safeIdx, { centerX: pct / 100 })}/>
      <Slider label="上下位置" value={Math.round(activeZone.centerY * 100)} min={5} max={95} step={1} unit="%"
        change={pct => patchZone(safeIdx, { centerY: pct / 100 })}/>
      <Slider label="切缝区宽" value={Math.round(activeZone.zoneWidth * 100)} min={12} max={92} step={1} unit="%"
        change={pct => patchZone(safeIdx, { zoneWidth: pct / 100 })}/>
    </div>

    {/* 3. Kerf Pattern (6 Patterns) & Cut Parameters */}
    <fieldset className="mb-2">
      <legend className="mb-1 text-[11px] font-semibold text-swiss-muted">切缝样式（6 种）</legend>
      <div className="grid grid-cols-2 gap-1.5">
        {KERF_PATTERN_PRESETS.map(p => (
          <button type="button" key={p.id} aria-pressed={kerfBend.pattern === p.id}
            className={pill + 'text-left ' + (kerfBend.pattern === p.id ? selected : idle)}
            onClick={() => onPatchState({ kerfBend: { pattern: p.id, ...p.defaults } })}>
            <span className="flex items-center justify-between gap-1 font-semibold">
              <span>{p.nameZh}</span>
              <span className="rounded bg-black/5 px-1 py-0.2 text-[8.5px] font-normal">{p.flexLabel}</span>
            </span>
            <span className="block font-mono text-[9px] opacity-75">{p.nameEn}</span>
          </button>
        ))}
      </div>
      <p className="mt-1.5 rounded border border-swiss-line/80 bg-white px-2 py-1 text-[10px] leading-snug text-swiss-muted">
        {activePreset.noteZh}
      </p>
    </fieldset>

    <div className="mb-2 rounded border border-swiss-line bg-white p-2">
      <h3 className="mb-1 text-[11px] font-semibold text-swiss-ink">切缝细部参数</h3>
      {slider('kerfRows', '切缝排数', 8, 48, 2)}
      {slider('kerfCols', '横向列数', 2, 12, 1)}
      <Slider label="切口长度" value={Math.round(kerfBend.slitRatio * 100)} min={48} max={88} step={1} unit="%"
        change={pct => onPatchState({ kerfBend: { slitRatio: pct / 100 } })}/>
      {slider('edgeMarginMm', '留边宽度', 1.5, 12, 0.5, ' mm')}

      {hasOverflow && (
        <p className="mt-1.5 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] leading-snug text-amber-900">
          当前整板超出板幅（{material.bedWidth}×{material.bedHeight} mm），可调小板材宽度，或换 900×600 大幅面。
        </p>
      )}
    </div>

    {physics && (
      <div className={`rounded border p-2 text-[10px] leading-snug ${safetyStyle}`}>
        <div className="mb-1 flex items-center justify-between font-semibold">
          <span>弯曲安全提示</span>
          <span className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[9.5px]">{safetyBadge}</span>
        </div>
        <div className="mb-1 grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono text-[9.5px]">
          <span>连接桥长: {physics.avgSpringLengthMm} mm</span>
          <span>切缝间距: {physics.avgSpringWidthMm} mm</span>
          <span>当前弯曲 R: {Math.round(physics.surfaceMinRadiusMm)} mm</span>
          <span>建议最小 R: {Math.round(physics.achievableRadiusMm)} mm</span>
        </div>
        <p className="opacity-90">{physics.summaryZh}</p>
      </div>
    )}
  </>;
}

type UnitControlProps = Pick<LeftControlRackProps, 'state' | 'output' | 'onPatchState' | 'unitTools'>;
const unitBox = 'space-y-1.5 rounded-md border border-swiss-line bg-white p-2';
const unitAction = 'flex w-full items-center justify-center gap-1.5 rounded bg-swiss-cobalt p-2 text-[11px] font-semibold text-white hover:bg-swiss-cobaltHover disabled:opacity-50';
const portStyle = 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:border-emerald-600';
const zeroUnitRotation = { unitRotateX: 0, unitRotateY: 0, unitRotateZ: 0 };

function UnitRotationControls({state,onPatchState}: Pick<UnitControlProps,'state' | 'onPatchState'>) {
  const { unitRotateX: x = 0, unitRotateY: y = 0, unitRotateZ: z = 0 } = state.unitModel;
  return <div className="border-t border-swiss-line pt-1.5">
    <div className="flex items-center justify-between">
      <strong className="font-semibold">单元旋转角度</strong>
      <button type="button" className={pill + idle + ' disabled:opacity-40'} disabled={!x && !y && !z}
        onClick={() => onPatchState({unitModel:zeroUnitRotation})}>旋转归零</button>
    </div>
    <Slider label="X 轴旋转（俯仰）" value={x} min={-180} max={180} step={1} unit="°" change={unitRotateX => onPatchState({unitModel:{ unitRotateX }})}/>
    <Slider label="Y 轴旋转（法向自转）" value={y} min={-180} max={180} step={1} unit="°" change={unitRotateY => onPatchState({unitModel:{ unitRotateY }})}/>
    <Slider label="Z 轴旋转（侧倾）" value={z} min={-180} max={180} step={1} unit="°" change={unitRotateZ => onPatchState({unitModel:{ unitRotateZ }})}/>
    <p className="mb-1 text-[10px] font-semibold text-swiss-muted">Y 平面快捷角</p>
    <div className="grid grid-cols-5 gap-1">
      {[-90,-45,0,45,90].map(unitRotateY => <button type="button" key={unitRotateY} aria-pressed={y === unitRotateY}
        className={pill + (y === unitRotateY ? selected : idle)}
        onClick={() => onPatchState({unitModel:{ unitRotateY }})}>{unitRotateY > 0 ? '+' : ''}{unitRotateY}°</button>)}
    </div>
  </div>;
}

function UnitEditor(props: UnitControlProps) {
  const { state, output, unitTools: t, onPatchState } = props;
  const u = state.unitModel, a = output.unitModelAssembly;
  const file = useRef<HTMLInputElement>(null);
  const importing = useRef<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const custom = u.sourceMode === 'custom' ? u.customMesh : undefined;
  useEffect(() => () => { importing.current = null; }, []);

  function replaceSource(patch: Partial<UnitModelConfig>) {
    setError('');
    t.setPickSurface(false);
    t.setChildPort('');
    t.setSnapLinkMode('single');
    t.select('');
    onPatchState({unitModel:{ ...patch, connectionPorts: [], snappedUnits: [] }});
  }
  async function load(source: File): Promise<void> {
    let buffer = new ArrayBuffer(0);
    importing.current = source;
    setLoading(true);
    setError('');
    try {
      buffer = await source.arrayBuffer();
      const customMesh = await parseUnitModelFile(source.name, buffer);
      if (importing.current !== source) return;
      replaceSource({ sourceMode: 'custom', customMesh, orientation: 'orig' });
      emitImportReport(checkUnitModelImport(source.name, buffer, customMesh));
    } catch (reason) {
      if (importing.current !== source) return;
      setError(reason instanceof Error ? reason.message : '无法解析模型，请检查文件。');
      emitImportReport(checkUnitModelImport(source.name, buffer, undefined, undefined, reason));
    } finally {
      if (importing.current === source) setLoading(false);
    }
  }
  return <>
    <fieldset className={unitBox} disabled={loading}>
      <legend className="px-1 font-semibold">三维单元体来源</legend>
      <input hidden type="file" ref={file} accept=".stl,.step,.stp" onChange={e => {
        const source = e.currentTarget.files?.[0];
        e.currentTarget.value = '';
        if (source) void load(source);
      }}/>
      <button className={unitAction} onClick={() => file.current?.click()} aria-busy={loading}>
        <Upload size={14}/><span aria-live="polite">{loading ? '正在解析三维模型...' : '导入 STL / STEP 单元模型'}</span>
      </button>
      {error && <p role="alert" className="break-words text-red-700">{error}</p>}
      {custom && <div className="rounded border border-emerald-200 bg-emerald-50 p-2 text-emerald-900">
        <strong className="block truncate" title={custom.name}>{custom.name}</strong>
        <p className="text-[10px]">{custom.format.toUpperCase()} · {custom.triangleCount.toLocaleString('zh-CN')} 面 · 原始 {custom.origSizeMm.map(v => +v.toFixed(2)).join('×')} mm</p>
        <button className="mt-1 font-semibold underline" onClick={() => replaceSource({ sourceMode: 'preset', orientation: 'orig' })}>切换回预设</button>
      </div>}
      <div className="grid grid-cols-2 gap-1">
        {UNIT_MODEL_PRESETS.map(p => {
          const active = u.sourceMode === 'preset' && u.preset === p.id;
          return <button key={p.id} aria-pressed={active} title={p.nameEn} className={pill + (active ? selected : idle)}
            onClick={() => !active && replaceSource({ sourceMode: 'preset', preset: p.id, orientation: 'orig' })}>{p.nameZh}</button>;
        })}
      </div>
      <Slider label="单元尺寸" value={u.targetSizeMm} min={25} max={220} step={5} unit=" mm" change={targetSizeMm => onPatchState({unitModel:{ targetSizeMm }})}/>
      <p className="font-semibold text-swiss-muted">朝向修正</p>
      <div className="grid grid-cols-3 gap-1">
        {([['orig', '原始'], ['zToY', 'Z→Y 躺平'], ['xToY', 'X→Y 翻正']] as const).map(([orientation, label]) =>
          <button key={orientation} aria-pressed={orientation === u.orientation} className={pill + (orientation === u.orientation ? selected : idle)}
            onClick={() => orientation !== u.orientation && replaceSource({ orientation })}>{label}</button>)}
      </div>
      {t.ports.length + u.snappedUnits.length > 0 && <p className="text-[10px] text-swiss-muted">更换模型或修正朝向会重置连接位与搭接。</p>}
      <UnitRotationControls {...props}/>
      <p className="text-[10px] leading-relaxed text-swiss-muted">调整角度会实时生效并带入曲面铺排，不会重置已选连接位。</p>
      <details className="border-t border-swiss-line pt-1.5 text-[10px] leading-relaxed text-swiss-muted">
        <summary className="cursor-pointer font-semibold text-swiss-ink">STL / STEP 导入与导出说明</summary>
        <p className="mt-1">按 mm 读取，单元尺寸控制最长边。STEP（AP203 / AP214 / AP242）保留 B-Rep 真实面的分组，STL 自动聚类共面三角片。建议每件少于 3 万个三角面。</p>
        <p>顶部 GLB 可用于 3D 打印前处理，XR JSON 用于 Phase 2 辅助组装。二维图纸仅表示单元占位尺寸。</p>
      </details>
      {a?.warning && <p className="text-amber-800">{a.warning}</p>}
    </fieldset>
    <UnitPortEditor {...props} loading={loading}/>
    <button className={unitAction} disabled={loading} onClick={() => t.stage(true)}>进入 ② 构成与组合 →</button>
  </>;
}

function UnitPortEditor({state,output,unitTools:t,loading=false}: UnitControlProps & {loading?: boolean}) {
  const u = t.pullCut ? state.pullCut : state.unitModel;
  const a = output.pullCutAssembly ?? output.unitModelAssembly;
  const [candidateId, setCandidateId] = useState('');
  const kind = u.connectorKind;
  const available = (a?.candidates ?? []).filter(p => p.kind === kind && !p.selected);
  const candidate = available.find(p => p.portId === candidateId) ?? available[0];
  const full = t.ports.length >= 8;
  function recommend(connectorKind: UnitModelConfig['connectorKind']) {
    const connectionPorts = t.pullCut
      ? suggestPullCutPorts({...state.pullCut,connectorKind},t.snapLinkMode === 'twoPoint' ? 'hingeStrip' : u.connectLayout)
      : suggestDefaultUnitPorts(a?.candidates ?? [], connectorKind,
      u.connectLayout === 'hingeStrip' || t.snapLinkMode === 'twoPoint' ? 'hingeStrip' : 'single');
    setCandidateId('');
    t.setPickSurface(false);
    t.setChildPort('');
    t.setSnapLinkMode('single');
    t.select('');
    t.update({ connectorKind, connectionPorts, snappedUnits: [] });
  }

  return (
    <fieldset className={unitBox} disabled={loading}>
      <legend className="px-1 font-semibold">连接面 / 连接点设置</legend>
      <div className="grid grid-cols-2 gap-1">
        {(['face', 'point'] as const).map(k => <button key={k} aria-pressed={kind === k}
          className={pill + (kind === k ? selected : idle)} onClick={() => kind !== k && recommend(k)}>
          {k === 'face' ? '连接面 (Face)' : '连接点 (Point)'}
        </button>)}
      </div>
      <div className="grid grid-cols-[1fr_1.4fr_.8fr] gap-1">
        <button className={pill + idle} onClick={() => recommend(kind)}>自动推荐</button>
        <button className={pill + (t.pickSurface ? portStyle : idle) + ' disabled:opacity-40'} aria-pressed={t.pickSurface}
          disabled={full && !t.pickSurface} title={full && !t.pickSurface ? '已达 8 个连接位上限' : undefined}
          onClick={() => t.setPickSurface(!t.pickSurface)}>点击表面自选</button>
        <button className={pill + idle} onClick={() => t.setPorts([], true)}>清空连接位</button>
      </div>
      {!!t.ports.length && <div className="flex flex-wrap gap-1">
        {t.ports.map(p => <button key={p.id} className={pill + portStyle} title="移除连接位及依赖它的搭接"
          onClick={() => t.removePort(p.id)}>{p.id} · {p.label ?? (kind === 'face' ? '连接面 ' : '连接点 ') + (p.targetIndex + 1)} ×</button>)}
      </div>}
      <div className="flex gap-1">
        <select className="min-w-0 flex-1 rounded border border-swiss-line bg-white px-2 py-1" aria-label="候选连接位"
          value={candidate?.portId ?? ''} onChange={e => setCandidateId(e.target.value)} disabled={full || !candidate}>
          {!candidate && <option value="">无剩余候选位</option>}
          {available.map(p => <option key={p.portId} value={p.portId}>{p.label}</option>)}
        </select>
        <button className={pill + selected + ' disabled:opacity-40'} disabled={full || !candidate}
          onClick={() => t.toggleCandidate(candidate)}>+ 添加</button>
      </div>
      <p className={'text-[10px] leading-relaxed ' + (t.pickSurface ? 'text-emerald-800' : 'text-swiss-muted')}>
        {full ? '已设 8 个连接位，移除一个后可继续添加。' : t.pickSurface
          ? '当前为表面自选模式：直接点击右侧 3D 模型任意位置即可放置自定义连接位。'
          : '点击右侧 3D 模型上的候选面或点即可增删连接位（最多 8 个）。'}
      </p>
      {u.snappedUnits.length > 0 && <p className="text-[10px] text-amber-800">切换类型、自动推荐或清空会重置已有搭接。</p>}
    </fieldset>
  );
}

function ColumnSide({ side, change }: { side: 1 | -1; change: (side: 1 | -1) => void }) {
  return <div role="group" aria-label="同侧复制方向" className="grid grid-cols-2 gap-1">
    {([1, -1] as const).map(value =>
      <button key={value} className={pill + (side === value ? selected : idle)} aria-pressed={side === value}
        onClick={() => change(value)}>{value === 1 ? '同侧 A' : '另一侧 B'}</button>)}
  </div>;
}

function UnitSnapControls({ state, unitTools: t, output }: UnitControlProps) {
  const u = t.pullCut ? state.pullCut : state.unitModel, units = u.snappedUnits;
  const active = units.find(item => item.id === t.selectedId);
  const groupId = active?.colGroup ?? t.columnGroups[t.columnGroups.length - 1];
  const groupUnit = groupId && units.find(item => item.colGroup === groupId);
  const twoPoint = t.snapLinkMode === 'twoPoint', pending = t.pendingParentPort;
  const slider = useRef<HTMLDivElement>(null);
  useEffect(() => {
    slider.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [active?.id]);
  return <div className={unitBox}>
    <div className="grid grid-cols-2 gap-1">
      {([['single', '单点连接'], ['twoPoint', '双点铰接']] as const).map(([mode, label]) =>
        <button key={mode} className={pill + (t.snapLinkMode === mode ? selected : idle) + ' disabled:opacity-40'}
          aria-pressed={t.snapLinkMode === mode} disabled={mode === 'twoPoint' && t.realRoot.length < 2}
          onClick={() => t.setSnapLinkMode(mode)}>{label}</button>)}
    </div>
    {twoPoint && <p className="rounded bg-swiss-cobaltSoft p-1.5 leading-relaxed text-swiss-cobalt">
      {t.root.some(p => p.isDerived)
        ? '同位双点复制沿所选两点铰接。标有「自动对边」的橙色点可用于继续延伸和整列复制。'
        : '同位双点复制：自动以当前所选两点对位复制（不连接另外两点）'}
    </p>}
    {twoPoint && pending ? <div role="status" className="flex items-center gap-1 rounded bg-emerald-50 p-1.5 text-emerald-800">
      <span>已选第 1 点：{pending.unitId} · {pending.portId}（请点同件第 2 点）</span>
      <button className="ml-auto shrink-0 font-semibold underline" onClick={() => t.setPendingParentPort(null)}>取消</button>
    </div> : <p className="font-semibold">
      {twoPoint ? '依次点同件两个橙色点，点蓝轴调角' : '点击橙色端口挂接，点蓝环调角'} · {(output.pullCutAssembly ?? output.unitModelAssembly)?.unitCount}/{SNAP_UNIT_LIMIT}
    </p>}
    <div className="grid grid-cols-[1fr_1fr_1.35fr] gap-1">
      <button className={pill + selected + ' disabled:opacity-40'} disabled={!t.canAttach}
        onClick={() => t.attach()}>{twoPoint ? '+ 双点延伸' : '+ 挂接一个'}</button>
      <button className={pill + idle + ' disabled:opacity-40'} disabled={!units.length} onClick={() => t.setUnits(units.slice(0, -1))}>撤销上一个</button>
      <button className={pill + idle} onClick={() => t.setUnits([])}>清空搭接{units.length ? ` (${units.length}件)` : ''}</button>
    </div>
    {twoPoint ? <div className="space-y-1.5 rounded border border-swiss-line bg-swiss-subtle p-2">
      <p className="font-semibold">整列复制</p>
      <ColumnSide side={t.colSide} change={t.setColSide}/>
      <Slider label="新列默认转角" value={t.colRollDeg} min={-180} max={180} step={1} unit="°" change={t.setColRollDeg}/>
      <div className="grid grid-cols-[1.6fr_1fr] gap-1">
        <button className={pill + selected + ' disabled:opacity-40'} disabled={!t.canCopyColumn}
          onClick={t.copyColumn}>+ 整列复制{t.canCopyColumn && ' (×' + t.copyColumnCount + ' 件)'}</button>
        <button className={pill + idle + ' disabled:opacity-40'} disabled={!t.columnGroups.length}
          onClick={t.undoColumn}>撤销整列</button>
      </div>
      {groupUnit && <>
        <Slider label={'整列 ' + groupId + ' 统一转角'} value={groupUnit.rollDeg} min={-180} max={180} step={1} unit="°"
          change={deg => t.setColumnRoll(groupId, deg)}/>
        <Toggle label={'整列 ' + groupId + ' 翻转朝向'} value={!!groupUnit.flip} change={flip => t.setColumnFlip(groupId, flip)}/>
      </>}
    </div> : <label className="flex items-center justify-between">新件端口
        <select className="max-w-[65%] rounded border border-swiss-line bg-white px-2 py-1" value={t.childPort}
          onChange={e => t.setChildPort(e.target.value)}>
          {t.realRoot.map(p => <option key={p.portId} value={p.portId}>{p.portId} · {p.label}</option>)}
        </select>
      </label>}
    <Slider label="新件默认转角" value={t.rollDeg} min={-180} max={180} step={1} unit="°" change={t.setRollDeg}/>
    {!twoPoint && u.connectorKind === 'point' && <Slider label="倾角" value={t.tiltDeg} min={-60} max={60} step={1} unit="°" change={t.setTiltDeg}/>}
    <Toggle label={twoPoint ? '翻转朝向（' + (t.flip ? '对折' : '直立') + '）' : '翻转朝向'} value={t.flip} change={t.setFlip}/>
    {active && <div ref={slider} className="rounded border border-swiss-cobalt/30 bg-swiss-cobaltSoft px-1.5 text-swiss-cobalt">
      <Slider label={active.id + (active.parentPortId2 ? ' 双点铰接转角' : ' 独立转角')} value={active.rollDeg} min={-180} max={180} step={1} unit="°"
        change={rollDeg => t.setUnits(units.map(item => item === active ? { ...item, rollDeg } : item))}/>
      {active.parentPortId2 && <Toggle label="翻转朝向" value={!!active.flip}
        change={flip => t.setUnits(units.map(item => item === active ? { ...item, flip } : item))}/>}
    </div>}
    {units.map(item => <div key={item.id} className="flex items-center gap-1">
      <button className={pill + 'flex-1 text-left ' + (active === item ? selected : idle)} aria-pressed={active === item} onClick={() => t.select(item.id)}>
        {item.colGroup && <span className="mr-1 font-mono text-swiss-muted">[{item.colGroup}]</span>}
        {item.id} → {item.parentId} ({item.parentPortId}{item.parentPortId2 && '·' + item.parentPortId2} ↔ {item.flip && item.childPortId2
          ? item.childPortId2 + '·' + item.childPortId : item.childPortId + (item.childPortId2 ? '·' + item.childPortId2 : '')}) · {item.rollDeg}°
      </button>
      <button className="px-1.5 text-sm hover:text-red-600" title="删除该件及其子件" aria-label={'删除' + item.id + '及子件'}
        onClick={() => t.removeUnit(item.id)}>×</button>
    </div>)}
  </div>;
}

function ConnectionControls(props: UnitControlProps) {
  const {state,output,unitTools:t} = props;
  const u = t.pullCut ? state.pullCut : state.unitModel;
  const a = output.pullCutAssembly ?? output.unitModelAssembly;
  const face = u.connectorKind === 'face';
  const layout = u.connectLayout;
  const strip = layout === 'hingeStrip', motionLimit = strip ? 120 : 65;
  const hingeCols = u.hingeCols ?? 1;
  const motion = a?.pivotMotionDeg ?? u.pivotMotionDeg;
  const choices = <div className="grid grid-cols-2 gap-1.5">
      {(t.pullCut ? PULLCUT_CONNECT_LAYOUTS : UNIT_MODEL_CONNECT_LAYOUTS).map(p => <button key={p.id} aria-pressed={layout === p.id}
        className={pill + 'py-2 text-left ' + (!t.pullCut && p.id === 'snap' ? 'col-span-2 ' : '') + (layout === p.id ? selected : idle)}
        onClick={() => t.update({ connectLayout: p.id, ...(p.id === 'hingeStrip' && face && { connectorKind: 'point' }) })}>
        <strong className="block text-[11px]">{p.nameZh}</strong>
        <span className="opacity-75">{p.id === 'staggeredGrid' && (t.ports.length === 2 || t.ports.length === 3)
          ? '沿两点连线交替转动，组成菱形网格。' : p.noteZh}</span>
      </button>)}
    </div>;
  if (t.pullCut && layout==='rimPair') return choices;
  return <>
    {choices}
    <div className="space-y-1 rounded-md border border-swiss-cobalt/30 bg-swiss-cobaltSoft/60 p-2">
      <Slider label="自由转动角" value={motion} min={-motionLimit} max={motionLimit} step={1} unit="°"
        change={pivotMotionDeg => t.update({ pivotMotionDeg })}/>
      <div className="grid grid-cols-4 gap-1">
        {(strip ? [-60, 0, 30, 60] : [-35, 0, 25, 45]).map(deg => <button key={deg} className={pill + (motion === deg ? selected : idle)}
          onClick={() => t.update({ pivotMotionDeg: deg })}>{deg > 0 ? '+' : ''}{deg}°</button>)}
      </div>
      <button aria-pressed={t.playing} className={unitAction} onClick={() => t.setPlaying(!t.playing)}>
        {t.playing ? '⏸ 暂停转动' : '▶ 自动转动演示'}
      </button>
      <Toggle label="显示连接销钉" value={u.showPins ?? true} change={showPins => t.update({ showPins })}/>
      {a?.warning && <p className="text-amber-800">{a.warning}</p>}
    </div>
    {strip ? <div className={unitBox}>
      <p className="font-semibold">延伸姿态</p>
      <div className="grid grid-cols-2 gap-1">
        {([['curve', '同向弯卷'], ['zigzag', '交替折扇']] as const).map(([hingeMode, label]) => {
          const active = (u.hingeMode ?? 'curve') === hingeMode;
          return <button key={hingeMode} aria-pressed={active} className={pill + (active ? selected : idle)}
            onClick={() => t.update({ hingeMode })}>{label}</button>;
        })}
      </div>
      <Slider label="单元数量" value={u.chainCount} min={2} max={12} step={1} change={chainCount => t.update({ chainCount })}/>
      {a?.hingePairLabels && a.hingePairLabels.length > 1 && <>
        <p className="font-semibold">铰接点对</p>
        <div className="grid grid-cols-2 gap-1">
          {a.hingePairLabels.map((label, hingePairIndex) => {
            const active = (a.activeHingePairIndex ?? u.hingePairIndex ?? 0) === hingePairIndex;
            return <button key={label} aria-pressed={active} className={pill + (active ? selected : idle)}
              onClick={() => t.update({ hingePairIndex })}>{label}</button>;
          })}
        </div>
      </>}
      <div className="space-y-1 border-t border-swiss-line pt-1.5">
        <Slider label="整列复制（列数）" value={hingeCols} min={1} max={6} step={1} change={hingeCols => t.update({ hingeCols })}/>
        <button className={unitAction} disabled={hingeCols >= 6} onClick={() => t.update({ hingeCols: hingeCols + 1 })}>+ 复制一列</button>
        {hingeCols > 1 && <>
          <Slider label="列间侧向转角" value={u.hingeColAngleDeg ?? 0} min={-120} max={120} step={1} unit="°"
            change={hingeColAngleDeg => t.update({ hingeColAngleDeg })}/>
          <p className="font-semibold">同侧复制方向</p>
          <ColumnSide side={u.hingeColSide ?? 1} change={hingeColSide => t.update({ hingeColSide })}/>
        </>}
      </div>
    </div> : layout === 'snap' ? <UnitSnapControls {...props}/> : layout === 'staggeredGrid' ? <div>
      <Slider label="排数" value={u.gridRows} min={2} max={4} step={1} change={gridRows => t.update({ gridRows })}/>
      <Slider label="列数" value={u.gridCols} min={2} max={4} step={1} change={gridCols => t.update({ gridCols })}/>
    </div> : <Slider label="单元数量" value={u.chainCount} min={layout === 'ring' ? 3 : 2} max={12} step={1}
      change={chainCount => t.update({ chainCount })}/>}
  </>;
}

function UnitModelControls(props: UnitControlProps) {
  const { state, output, unitTools: t, onPatchState } = props;
  const u = state.unitModel, a = output.unitModelAssembly;
  const single = u.assemblyMode === 'single', surface = u.assemblyMode === 'surface';
  const face = u.connectorKind === 'face';
  const source = a?.sourceLabel ?? unitModeName({ ...u, assemblyMode: 'single' }, state.surface.type);
  return <div className="space-y-2.5 text-[11px]">
    <UnitModelStage composed={!single} tools={t}/>
    {single ? <UnitEditor {...props}/> : <>
      <div className="flex items-center gap-1 rounded border border-swiss-line bg-white p-2">
        <span className="min-w-0 truncate font-semibold" title={source}>{source}</span>
        <span className="shrink-0 text-[10px] text-swiss-muted">· {t.realRoot.length} 个连接{face ? '面' : '点'} · {u.targetSizeMm} mm</span>
        <button className="ml-auto shrink-0 font-semibold text-swiss-cobalt" onClick={() => t.stage(false)}>修改单元</button>
      </div>
      {t.realRoot.length > t.ports.length && <p className="text-[10px] text-swiss-muted">当前连接位不足，已采用自动推荐。可在「修改单元」中自选。</p>}
      <fieldset>
        <legend className="mb-1 font-semibold text-swiss-muted">构成方式</legend>
        <div className="grid grid-cols-2 gap-1.5">
          {(['surface', 'connect'] as const).map(mode => <button key={mode} aria-pressed={mode === u.assemblyMode}
            className={card + (mode === u.assemblyMode ? selected : idle)} onClick={() => t.setCompose(mode)}>
            <strong className="block text-xs">{mode === 'surface' ? '三大基本曲面' : '自由连接组合'}</strong>
            <span className="text-[9px] opacity-80">{mode === 'surface' ? '莫比乌斯环 / 环形 / 马鞍面' : '动网 / 折链 / 辐射环 / 双点延伸 / 搭接'}</span>
          </button>)}
        </div>
      </fieldset>
      {surface ? <div className={unitBox}>
        <Slider label="U 向排数" value={u.surfaceCols} min={3} max={12} step={1} change={surfaceCols => onPatchState({unitModel:{ surfaceCols }})}/>
        <Slider label="V 向排数" value={u.surfaceRows} min={2} max={8} step={1} change={surfaceRows => onPatchState({unitModel:{ surfaceRows }})}/>
        <Slider label="单元尺度" value={u.surfaceUnitScale} min={0.5} max={1.8} step={0.01} change={surfaceUnitScale => onPatchState({unitModel:{ surfaceUnitScale }})}/>
        <UnitRotationControls {...props}/>
        <p className="text-[10px] leading-relaxed text-swiss-muted">以 90 mm 单元适配曲面间距，尺寸与尺度共同控制疏密。可在下方「曲面调形」区选择曲面，或在 3D 视口拖动蓝色控制点。</p>
        {a?.warning && <p className="text-amber-800">{a.warning}</p>}
      </div> : <ConnectionControls {...props}/>}
      <div className="space-y-1 rounded border border-amber-200 bg-amber-50/70 p-2 text-[10px] leading-relaxed text-amber-950">
        <strong className="block text-[11px]">制造与导出</strong>
        <p>在顶部导出 <b>GLB</b> 装配模型，用 Rhino 或 Blender 核对尺寸、实体闭合与间隙后再做 3D 打印。导出 <b>XR JSON</b> 可用于 Phase 2 AR 辅助组装。</p>
        <p>{face ? '面连接可用磁铁、定位销或胶粘固定，先试装检查贴合范围。' : '点连接可用间隙配合的转轴销或铆钉，先试装两件检查转动间隙。'}</p>
      </div>
    </>}
  </div>;
}

export function LeftControlRack(props: LeftControlRackProps) {
  const { state, viewport, onPatchState, onUpdateControlPoint, onResetControlPoints, onChangeViewport } = props;
  const { surface, module, kirigami, interlocking, weaving, selfLock, material } = state;
  const { selectedCpId, onSelectCp, output } = props;
  const { sheetCount, overflowParts } = output.nestedLayout;
  const defaultThickness = MATERIAL_PRESETS[material.id].defaultThickness;

  const surfaceSlider = slidersFor(surface, update =>
    onPatchState(module === 'selfLock' && selfLock.viewMode === 'unit'
      ? { surface: update, selfLock: { viewMode: 'surface' } }
      : { surface: update }),
  );
  const foldSlider = slidersFor(kirigami, update => onPatchState({ kirigami: update }));
  const ribSlider = slidersFor(interlocking, update => onPatchState({ interlocking: update }));
  const [primaryRows, crossRows, depthLabel] = ribLabels[interlocking.pattern] ?? ribLabels.waffle;
  const weaveSlider = slidersFor(weaving, update => onPatchState({ weaving: update }));
  const selfLockSlider = slidersFor(selfLock, update => onPatchState({ selfLock: update }));

  const activeCp = surface.controlPoints.find(cp => cp.id === selectedCpId) ?? surface.controlPoints[0];
  const hasDeformation = surface.controlPoints.some(cp => cp.dx !== 0 || cp.dy !== 0 || cp.dz !== 0);
  const showSurfaceControls = (module !== 'unitModel' || state.unitModel.assemblyMode === 'surface') &&
    module !== 'ribbonArch' && module !== 'pullCut' && module !== 'kerfBend' && (module !== 'origami' || state.origami.assemblyMode === 'surface');
  const isSelfLockUnit = module === 'selfLock' && selfLock.viewMode === 'unit';
  const allowedJoinModes = getAllowedSelfLockJoinModes(selfLock.pattern);
  const joinPresets = SELFLOCK_JOIN_PRESETS.filter(p => allowedJoinModes.includes(p.id));
  const joinMode = resolveSelfLockJoinMode(selfLock.pattern, selfLock.joinMode);
  const kJoin = kirigami.joinMode ?? (kirigami.addTabs ? 'glueTab' : 'cord');
  const origami = isOrigamiPattern(selfLock.pattern);

  return <aside aria-label="设计参数" className="h-full min-h-0 w-[320px] max-w-full shrink-0 flex flex-col border-r border-swiss-line bg-swiss-paper text-swiss-ink">
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
    <Section zh="结构工艺" en="STRUCTURE">
      <div className="mb-2.5 grid grid-cols-3 gap-1">
        {modules.map(([type, zh, en]) => <button type="button" key={type} aria-pressed={module === type}
          onClick={() => onPatchState(type === 'selfLock' && module !== 'selfLock'
            ? { module: type, selfLock: { viewMode: 'unit' } }
            : buildModuleSwitchPatch(state, type))}
          className={card + (module === type ? 'border-swiss-cobalt bg-swiss-cobalt text-white [--card-bg:#2546F0]' : idle + ' [--card-bg:white]')}>
          <Thumbnail kind={type}/>
          <span className="block text-xs font-semibold">{zh}</span>
          <span className="block whitespace-nowrap text-[9px] opacity-80">{en}</span>
        </button>)}
      </div>

      {module === 'ribbonArch' && <RibbonArchControls {...props}/>}
      {module === 'unitModel' && <UnitModelControls {...props}/>}
      {module === 'origami' && <OrigamiControls {...props} />}
      {module === 'pullCut' && <PullCutControls key={props.sourceVersion} {...props}/>}
      {module === 'kerfBend' && <KerfBendControls key={props.sourceVersion} {...props}/>}
      {module === 'selfLock' && <>
        {/* 2-stage workflow toggle: Single Unit Sculpting -> Surface Interlocking Composition */}
        <div className="mb-2 grid grid-cols-2 gap-1 rounded-md border border-swiss-line bg-white p-1" role="group" aria-label="自锁工作阶段">
          <button type="button" aria-pressed={isSelfLockUnit}
            onClick={() => onPatchState({ selfLock: { viewMode: 'unit' } })}
            className={'rounded px-2 py-1.5 text-[11px] font-semibold transition-colors ' + (isSelfLockUnit ? 'bg-swiss-cobalt text-white' : 'text-swiss-muted hover:bg-swiss-subtle')}>
            ① 调单片
          </button>
          <button type="button" aria-pressed={!isSelfLockUnit}
            onClick={() => onPatchState({ selfLock: { viewMode: 'surface' } })}
            className={'rounded px-2 py-1.5 text-[11px] font-semibold transition-colors ' + (!isSelfLockUnit ? 'bg-swiss-cobalt text-white' : 'text-swiss-muted hover:bg-swiss-subtle')}>
            ② 拼曲面
          </button>
        </div>

        <PresetSelector label="拼片样式（4 种）" presets={SELFLOCK_PATTERN_PRESETS} value={selfLock.pattern}
          change={pattern => onPatchState({ selfLock: { pattern, joinMode: resolveSelfLockJoinMode(pattern, selfLock.joinMode) } })}/>

        <PresetSelector label="连接方式（3 种）" presets={joinPresets} value={joinMode}
          change={joinMode => onPatchState({ selfLock: { joinMode } })}/>
        <div className="mb-2 rounded-md border border-swiss-line bg-white px-2 py-1.5">
          <p className="mb-1 text-[10px] font-semibold text-swiss-muted">单片参数</p>
          {selfLockSlider('armWidth', origami ? '连接位置' : '臂宽比例', .18, .42, .01)}
          {selfLockSlider('waistCurve', origami ? '折痕比例' : '腰部收窄', .28, .72, .01)}
          {selfLockSlider('archLift', origami ? '折叠深度' : '拱起高度', 0, 22, .5, origami ? '' : ' mm')}
          {joinMode === 'slot' && selfLockSlider('slitDepth', '卡槽深度', .16, .38, .01)}
          {selfLockSlider('apertureRatio', '中心开孔', 0, .42, .01)}

          {joinMode === 'slot' ? <>
            {selfLockSlider('kerfTolerance', '槽宽余量', -.2, .6, .01, ' mm')}
            <div className="flex justify-between text-[10px] text-swiss-muted">
              <span>实切槽宽 (板厚+余量)</span>
              <span className="font-mono">{Math.max(0.01, material.thickness + selfLock.kerfTolerance).toFixed(2)} mm</span>
            </div>
          </> : <p className="text-[10px] text-swiss-muted">{{
            pinch: '双侧折边对齐孔位，扣上金属夹扣',
            cord: '边缘穿绳孔（每边 2 孔 · 交叉绑扎）',
            rivet: '折边对齐铆孔，装上铆钉固定',
          }[joinMode]}</p>}
          {origami && <Toggle label="反面折叠" value={selfLock.invertFold ?? false}
            change={invertFold => onPatchState({ selfLock: { invertFold } })}/>}
        </div>

        {isSelfLockUnit ? (
          <div className="rounded-md border border-swiss-cobalt/30 bg-swiss-cobaltSoft/60 p-2">
            <p className="mb-2 text-[10px] leading-relaxed text-swiss-ink">
              当前仅显示<strong>单个拼片</strong>，调好形状和连接方式后，点下方按钮或「曲面调形」区的形状就能自动拼成曲面。
            </p>
            <button type="button"
              onClick={() => onPatchState({ selfLock: { viewMode: 'surface' } })}
              className="flex w-full items-center justify-center gap-1.5 rounded bg-swiss-cobalt px-3 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95">
              <span>进入拼曲面 · 自动生成整体曲面</span>
              <ArrowRight size={14} />
            </button>
          </div>
        ) : (
          <div className="space-y-1 rounded-md border border-swiss-line bg-white px-2 py-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold text-swiss-muted">尺寸分级（3–5 种）</span>
              <div className="flex gap-1" role="group" aria-label="尺寸分级数">
                {[3, 4, 5].map(k => (
                  <button key={k} type="button" aria-pressed={selfLock.sizeClasses === k}
                    onClick={() => onPatchState({ selfLock: { sizeClasses: k } })}
                    className={'rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ' + (selfLock.sizeClasses === k ? selected : idle)}>
                    {k} 种
                  </button>
                ))}
              </div>
            </div>
            {selfLockSlider('uCount', '横向数量', 3, 14)}
            {selfLockSlider('vCount', '纵向数量', 2, 10)}
            {selfLockSlider('unitScale', '重叠比例', .95, 1.35, .01)}

            {props.output.moduleTiers && props.output.moduleTiers.length > 0 && (
              <div className="mt-1.5 border-t border-swiss-line/80 pt-1.5">
                <p className="mb-1 text-[10px] font-semibold text-swiss-muted">
                  切割尺寸清单（共 {props.output.moduleTiers.length} 种）
                </p>
                <div className="grid grid-cols-2 gap-1">
                  {props.output.moduleTiers.map(tier => (
                    <div key={tier.tier} className="flex items-center justify-between rounded border border-swiss-line/80 bg-swiss-paper px-1.5 py-1 font-mono text-[10px]">
                      <span className="flex items-center gap-1 font-bold">
                        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: tier.color }} />
                        {tier.tier}
                      </span>
                      <span className="text-swiss-muted">Ø{tier.diameterMm}mm</span>
                      <span className="font-semibold">×{tier.count}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </>}

      {module === 'interlocking' && <>
        <fieldset className="mb-2">
          <legend className="mb-1 text-[11px] font-semibold text-swiss-muted">插接样式（4 种）</legend>
          <div className="grid grid-cols-2 gap-1">
            {INTERLOCKING_PATTERN_PRESETS.map(p => (
              <button type="button" key={p.id} aria-pressed={interlocking.pattern === p.id}
                className={pill + 'text-left ' + (interlocking.pattern === p.id ? selected : idle)}
                onClick={() => onPatchState({ interlocking: { pattern: p.id } })}>
                <span className="block font-semibold">{p.nameZh}</span>
                <span className="block font-mono text-[9px] opacity-75">{p.nameEn}</span>
              </button>
            ))}
          </div>
        </fieldset>
        {ribSlider('xSlices', primaryRows, 2, 24)}
        {ribSlider('zSlices', crossRows, 2, 24)}
        {props.output.interlockingGrid && (props.output.interlockingGrid.xRows < interlocking.xSlices ||
          props.output.interlockingGrid.zRows < interlocking.zSlices) && (
          <p className="my-1 text-[10px] text-swiss-muted">
            按当前板厚与间距，实际排横向 {props.output.interlockingGrid.xRows} 排、纵向 {props.output.interlockingGrid.zRows} 排。
          </p>
        )}
        {ribSlider('ribDepth', depthLabel, 16, 55, .1, ' mm')}
        {ribSlider('kerfTolerance', '槽宽余量', -.2, .6, .01, ' mm')}
        <Toggle label="减重孔" value={interlocking.lighteningHoles} change={lighteningHoles => onPatchState({ interlocking: { lighteningHoles } })}/>
      </>}

      {module === 'kirigami' && <>
        <fieldset className="mb-2">
          <legend className="mb-1 text-[11px] font-semibold text-swiss-muted">镂空样式（4 种）</legend>
          <div className="grid grid-cols-2 gap-1">
            {KIRIGAMI_CUTOUT_PRESETS.map(p => (
              <button type="button" key={p.id} aria-pressed={kirigami.cutoutPattern === p.id}
                className={pill + 'text-left ' + (kirigami.cutoutPattern === p.id ? selected : idle)}
                onClick={() => onPatchState({ kirigami: { cutoutPattern: p.id } })}>
                <span className="block font-semibold">{p.nameZh}</span>
                <span className="block font-mono text-[9px] opacity-75">{p.nameEn}</span>
              </button>
            ))}
          </div>
        </fieldset>
        {foldSlider('uCount', '横向段数', 3, 48)}
        {foldSlider('vCount', '纵向段数', 2, 24)}
        {foldSlider('foldDepth', '折叠深度', 0, 30, .1, ' mm')}
        {foldSlider('cutoutRatio', '开孔大小', 0, .62, .01)}
        <Slider label="折叠进度" value={Math.round(kirigami.foldProgress * 100)} min={0} max={100} step={1} unit="%"
          change={pct => onPatchState({ kirigami: { foldProgress: pct / 100 } })}/>
        <PresetSelector label="连接方式（5 种）" presets={KIRIGAMI_JOIN_PRESETS} value={kJoin}
          change={joinMode => onPatchState({ kirigami: { joinMode, addTabs: joinMode !== 'cord' } })}/>
      </>}

      {module === 'weaving' && <>
        <fieldset className="mb-2">
          <legend className="mb-1 text-[11px] font-semibold text-swiss-muted">编织样式（3 种）</legend>
          <div className="flex flex-wrap gap-1">
            {([['plain', '平纹'], ['twill', '斜纹'], ['bias', '斜向编织']] as const).map(([pattern, label]) =>
              <button type="button" key={pattern} aria-pressed={weaving.pattern === pattern} className={pill + (weaving.pattern === pattern ? selected : idle)}
                onClick={() => onPatchState({ weaving: { pattern } })}>{label}</button>)}
          </div>
        </fieldset>
        {weaveSlider('uStrips', '横向条数', 2, 32)}
        {weaveSlider('vStrips', '纵向条数', 2, 32)}
        {weaveSlider('stripWidth', '条带宽度', 10, 34, .1, ' mm')}
        {weaveSlider('weaveAmp', '编织起伏', 1, 8, .1, ' mm')}
        {weaveSlider('rivetDiameter', '铆钉孔径', 1.5, 5, .1, ' mm')}
      </>}
    </Section>

    {showSurfaceControls && <Section zh="曲面调形" en="SURFACE SHAPE">
      {isSelfLockUnit && (
        <div className="mb-2 rounded border border-swiss-cobalt/30 bg-swiss-cobaltSoft/60 px-2 py-1 text-[10px] text-swiss-cobalt">
          点选下方任一形状，自动用当前拼片拼成整体曲面。
        </div>
      )}
      <div className="mb-2 grid grid-cols-3 gap-1.5">
        {SURFACE_PRESETS.map(preset => {
          const active = surface.type === preset.type && !isSelfLockUnit;
          return <button type="button" key={preset.type} aria-pressed={active} title={preset.description}
            onClick={() => onPatchState(buildSurfaceSwitchPatch(state, preset.type))}
            className={card + (active ? selected + ' border-[1.5px]' : idle)}>
            <Thumbnail kind={preset.type}/>
            <span className="block text-[11px] font-semibold">{module === 'unitModel' ? unitSurfaceNames[preset.type] : module === 'origami' ? ORIGAMI_SURFACE_NAMES[preset.type] : preset.nameZh}</span>
            <span className="block text-[9px] opacity-75">{shortNames[preset.type]}</span>
          </button>;
        })}
      </div>

      {/* Interactive Control Points Sub-panel */}
      <div className="mb-2.5 rounded-md border border-swiss-line bg-white p-2">
        <div className="mb-1.5 flex items-center justify-between gap-1">
          <span className="flex items-center gap-1 text-[11px] font-semibold">
            <Move3d size={13} className="text-swiss-cobalt" />
            拖点调形
          </span>
          <div className="flex items-center gap-1">
            <button type="button"
              onClick={() => onChangeViewport({ showControlPoints: !viewport.showControlPoints })}
              className={'rounded border px-1.5 py-0.5 text-[10px] ' + (viewport.showControlPoints ? selected : idle)}>
              {viewport.showControlPoints ? '3D 显示中' : '已隐藏'}
            </button>
            <button type="button" disabled={!hasDeformation} onClick={onResetControlPoints}
              title="将所有调形点恢复为默认形状"
              className="inline-flex items-center gap-0.5 rounded border border-swiss-line px-1.5 py-0.5 text-[10px] hover:border-swiss-cobalt disabled:opacity-40">
              <RotateCcw size={10} />重置曲面变形
            </button>
          </div>
        </div>
        <p className="mb-1.5 text-[10px] leading-snug text-swiss-muted">
          可在 3D 画面里直接拖动圆点，或点选下方节点微调位置。
        </p>
        <div className="mb-2 grid grid-cols-3 gap-1">
          {surface.controlPoints.map(cp => {
            const moved = cp.dx !== 0 || cp.dy !== 0 || cp.dz !== 0;
            const isSel = selectedCpId === cp.id;
            return (
              <button key={cp.id} type="button" aria-pressed={isSel} onClick={() => {
                if (isSelfLockUnit) onPatchState({ selfLock: { viewMode: 'surface' } });
                onChangeViewport({ showControlPoints: true, explodedFactor: 0, assemblyStep: 0 });
                onSelectCp(cp.id);
              }}
                className={'flex items-center justify-between rounded border px-1.5 py-1 text-[10px] ' + (isSel ? selected : idle)}>
                <span className="font-mono font-semibold">{cp.id}</span>
                <span className="truncate text-[9px]">{cp.label}</span>
                {moved && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-orange-500" />}
              </button>
            );
          })}
        </div>
        {activeCp && (
          <div className="space-y-0.5 border-t border-swiss-line/70 pt-1.5">
            <Slider label={`${activeCp.id} 左右 X`} value={Math.round(activeCp.dx * surface.scale)} min={-Math.round(surface.scale * 0.35)} max={Math.round(surface.scale * 0.35)} step={1} unit=" mm"
              change={mm => onUpdateControlPoint(activeCp.id, { dx: mm / surface.scale, dy: activeCp.dy, dz: activeCp.dz })} />
            <Slider label={`${activeCp.id} 高度 Y`} value={Math.round(activeCp.dy * surface.scale)} min={-Math.round(surface.scale * 0.35)} max={Math.round(surface.scale * 0.35)} step={1} unit=" mm"
              change={mm => onUpdateControlPoint(activeCp.id, { dx: activeCp.dx, dy: mm / surface.scale, dz: activeCp.dz })} />
            <Slider label={`${activeCp.id} 前后 Z`} value={Math.round(activeCp.dz * surface.scale)} min={-Math.round(surface.scale * 0.35)} max={Math.round(surface.scale * 0.35)} step={1} unit=" mm"
              change={mm => onUpdateControlPoint(activeCp.id, { dx: activeCp.dx, dy: activeCp.dy, dz: mm / surface.scale })} />
          </div>
        )}
      </div>

      {surfaceSlider('scale', '整体大小', 180, 450, 1, ' mm')}
      {surfaceSlider('widthRatio', '宽窄比例', .25, 1.2, .01)}
      {surfaceSlider('heightScale', '高度比例', .5, 1.8, .01)}
      {surfaceSlider('twist', '扭转程度', surface.type === 'mobius' ? 1 : -4, surface.type === 'mobius' ? 3 : 4, surface.type === 'mobius' ? 1 : .05)}
      {surfaceSlider('waveAmp', '起伏幅度', 0, 1, .01)}
      {surfaceSlider('baseFlare', '底部加宽', .7, 1.6, .01)}
      {surface.type === 'torus' && surfaceSlider('arcSpan', '拱门弧度', .45, 1, .01)}
      {surfaceSlider('tiltX', '前后倾斜', -45, 45, 1, '°')}
    </Section>}

    <Section id="material-section" zh="材料与板幅" en="MATERIAL & BED">
      <div className="mb-2 grid grid-cols-4 gap-1">
        {Object.values(MATERIAL_PRESETS).map(p => {
          const texture = p.category === 'metal' ? '105deg' : '7deg';
          const surfaceFinish = p.category === 'polymer' ? 'linear-gradient(125deg, transparent 35%, #ffffffbb 50%, transparent 65%)'
            : `repeating-linear-gradient(${texture}, transparent 0 3px, ${p.secondaryColor}66 4px, transparent 5px)`;
          return <button type="button" key={p.id} title={p.nameEn} aria-pressed={material.id === p.id}
            className={card + (material.id === p.id ? selected : idle)}
            onClick={() => material.id !== p.id && onPatchState({ material: { id: p.id, thickness: p.defaultThickness } })}>
            <span aria-hidden="true" className="mx-auto mb-1 block h-4 w-full rounded-sm" style={{ background: `${surfaceFinish}, linear-gradient(115deg, ${p.secondaryColor}, ${p.color} 45%, ${p.secondaryColor})` }}/>
            <span className="block text-[10px]">{p.nameZh}</span>
          </button>;
        })}
      </div>
      <Slider label="板材厚度" action={material.thickness !== defaultThickness &&
        <button type="button" className="ml-1 text-[10px] text-swiss-cobalt hover:underline"
          onClick={() => onPatchState({ material: { thickness: defaultThickness } })}>恢复默认</button>}
        value={material.thickness} min={.3} max={5} step={.1} unit=" mm" change={thickness => onPatchState({ material: { thickness } })}/>
      <fieldset className="mt-2 flex gap-1"><legend className="mb-1 text-xs">切割板幅 (mm)</legend>
        {LASER_BED_PRESETS.map(bed => {
          const active = material.bedWidth === bed.width && material.bedHeight === bed.height;
          return <button type="button" key={bed.width} title={bed.nameZh} aria-pressed={active} className={pill + 'font-mono ' + (active ? selected : idle)}
            onClick={() => onPatchState({ material: { bedWidth: bed.width, bedHeight: bed.height } })}>{bed.width}×{bed.height}</button>;
        })}
      </fieldset>
    </Section>

    <Section zh={module === 'unitModel' ? '2D 单元占位图' : '2D 切割图纸'} en={module === 'unitModel' ? 'FOOTPRINTS' : '2D CUT SHEET'}>
      {module === 'unitModel' && <p className="mb-2 text-[10px] text-swiss-muted">矩形标注各单元的占位尺寸，三维几何请导出 GLB。</p>}
      <Blueprint output={props.output} onOpenBlueprint={props.onOpenBlueprint}/>
    </Section>
    </div>
    <footer className="flex shrink-0 items-center justify-between border-t border-swiss-line bg-swiss-paper/95 px-3 py-2 text-xs">
      <div>
        <strong>{output.parts2D.length} 件 · {sheetCount} 板</strong>
        {!!overflowParts.length && <span className="ml-2 font-bold text-red-600">超幅 {overflowParts.length}</span>}
        <div className="font-mono text-[11px] text-swiss-muted">{output.stability.boundingBoxMm.map(Math.round).join('×')} mm</div>
      </div>
      <button type="button" className="rounded bg-swiss-cobalt px-3 py-1.5 font-semibold text-white" onClick={props.onOpenBlueprint}>看图纸</button>
    </footer>
  </aside>;
}
