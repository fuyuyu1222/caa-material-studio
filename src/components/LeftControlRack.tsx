import { useState, type ReactNode } from 'react';
import { ArrowRight, Move3d, RotateCcw } from 'lucide-react';
import {
  ORIGAMI_PATTERN_PRESETS, ORIGAMI_KNIFE_VARIANTS, ORIGAMI_HINGE_PRESETS,
  INTERLOCKING_PATTERN_PRESETS,
  KERF_PATTERN_PRESETS,
  KIRIGAMI_CUTOUT_PRESETS,
  LASER_BED_PRESETS,
  MATERIAL_PRESETS,
  SELFLOCK_PATTERN_PRESETS,
  SELFLOCK_JOIN_PRESETS,
  KIRIGAMI_JOIN_PRESETS,
  SURFACE_PRESETS,
} from '../data/presets';
import { placedLaserGeometry } from '../engine/nesting';
import { getAllowedSelfLockJoinModes, isOrigamiPattern, resolveOrigamiHingeMode, resolveSelfLockJoinMode, type ModuleType, type SurfaceType } from '../types/design';
import type { LeftControlRackProps } from '../types/ui';

const modules = [
  ['selfLock', '自锁模块', 'Self-Lock'],
  ['interlocking', '开槽互锁', 'Interlock'],
  ['kirigami', '切割折叠', 'Kirigami'],
  ['weaving', '条带编织', 'Weaving'],
  ['origami', '折纸成型', 'Origami'],
  ['kerfBend', '切缝弯木', 'Kerf Bend'],
] as const;

const shortNames: Record<SurfaceType, string> = {
  mobius: 'Möbius',
  torus: 'Torus Arch',
  saddle: 'Hyperbolic',
};

const drawings: Record<SurfaceType | ModuleType, ReactNode> = {
  origami: <><path d="M3 17 25 3 47 17 25 31ZM3 17l22 5 22-5M25 3v19"/><path strokeDasharray="2 2" d="m3 17 22-5 22 5M25 22v9"/></>,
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

function Section({ step, zh, en, children }: { step?: string; zh: string; en: string; children: ReactNode }) {
  return <section className="border-b border-swiss-line px-3 py-3">
    <h2 className="mb-2 flex flex-wrap items-baseline gap-x-1.5 text-sm font-bold">
      {step && <span className="inline-grid h-4 w-4 place-items-center rounded-full bg-swiss-cobalt font-mono text-[10px] text-white">{step}</span>}
      <span>{zh}</span>
      <span className="text-[9px] font-semibold tracking-wider text-swiss-muted">{en}</span>
    </h2>
    {children}
  </section>;
}

function Slider({ label, value, min, max, step, unit = '', change }: {
  label: string; value: number; min: number; max: number; step: number; unit?: string; change: (value: number) => void;
}) {
  const readout = Number(value.toFixed(3)) + unit;
  return <label className="grid min-h-7 grid-cols-[7.4rem_1fr_3.1rem] items-center gap-2 text-[11px]">
    <span>{label}</span>
    <input type="range" className="swiss-slider focus-visible:ring-2 focus-visible:ring-swiss-cobalt" min={min} max={max} step={step} value={value}
      aria-label={label} aria-valuetext={readout} onChange={e => change(e.currentTarget.valueAsNumber)} />
    <span className="text-right font-mono text-[10px] tabular-nums">{readout}</span>
  </label>;
}

function Toggle({ label, value, change }: { label: string; value: boolean; change: (value: boolean) => void }) {
  return <label className="flex min-h-7 items-center justify-between text-xs">{label}
    <input type="checkbox" checked={value} className="h-4 w-4 accent-swiss-cobalt" onChange={e => change(e.currentTarget.checked)}/>
  </label>;
}

function Blueprint({ output, onOpenBlueprint }: Pick<LeftControlRackProps, 'output' | 'onOpenBlueprint'>) {
  const layout = output.nestedLayout;
  return <>
    <button type="button" aria-label="放大检视 / Inspect" onClick={onOpenBlueprint} className="group relative block w-full rounded border border-swiss-line bg-white p-2 hover:border-swiss-cobalt">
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
      <span className="absolute bottom-2 right-2 rounded bg-swiss-cobalt px-2 py-1 text-xs text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">放大检视 / Inspect</span>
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
            <span className="text-swiss-muted">Ø{t.diameterMm}×{t.count}</span>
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
  waffle: ['主向肋片数', '交叉肋片数', '肋片深度'],
  diagrid: ['主向肋片数', '交叉肋片数', '肋片深度'],
  staggeredBaffle: ['鳞片列数', '鳞片排数', '鳞片叠深'],
  waveTenon: ['竖向龙骨数', '波浪编织排数', '龙骨深度'],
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

function OrigamiControls({ state, onPatchState }: Pick<LeftControlRackProps, 'state' | 'onPatchState'>) {
  const { origami, material } = state;
  const { pattern } = origami;
  const slider = slidersFor(origami, update => onPatchState({ origami: update }));
  const activeHinge = resolveOrigamiHingeMode(origami.hingeMode, material.thickness);
  const repeats: Record<typeof pattern, [number, number, number]> = {
    cylindricalV: [12, 36, 2], gatheredAccordion: [8, 28, 2], spiralPleat: [8, 28, 1],
    knifePleat: [6, 20, 2], vFoldSpan: [4, 16, 2], xFormSpan: [4, 16, 2],
    glideChevron: [4, 16, 2], waterbomb: [4, 16, 2],
  };
  return <>
    <PresetSelector label="折纸形态（8 种）" presets={ORIGAMI_PATTERN_PRESETS} value={pattern}
      change={id => onPatchState({ origami: { pattern: id, ...ORIGAMI_PATTERN_PRESETS.find(p => p.id === id)?.defaults } })}/>
    {pattern === 'knifePleat' && <PresetSelector label="刀折形态变体（4 种）" presets={ORIGAMI_KNIFE_VARIANTS}
      value={origami.knifeVariant} change={knifeVariant => onPatchState({ origami: { knifeVariant } })}/>}
    <PresetSelector label="成型工艺（折痕 / 齿榫）" presets={ORIGAMI_HINGE_PRESETS} value={origami.hingeMode}
      change={hingeMode => onPatchState({ origami: { hingeMode } })}/>
    <p role="status" className="mb-2 text-[10px] text-swiss-muted">{activeHinge === 'scoreCrease'
      ? '当前生效：薄材激光折痕（整张片材 · 导出 SCORE 折痕线）'
      : '当前生效：厚材齿状榫卯（拆分为独立刚性折板 · 互补齿榫）'}</p>
    <div className="rounded border border-swiss-line bg-white p-2">
      <h3 className="text-xs font-semibold">折纸参数（Crane 折展）</h3>
      <Slider label="折展进度 Fold Progress" value={Math.round(origami.foldProgress * 100)} min={0} max={100} step={1} unit="%"
        change={pct => onPatchState({ origami: { foldProgress: pct / 100 } })}/>
      {pattern === 'vFoldSpan' && slider('pleatAngle', 'V 折夹角 V-Angle', 55, 120, 1, '°')}
      {pattern === 'xFormSpan' && slider('pleatAngle', 'X 折夹角 X-Angle', 55, 135, 1, '°')}
      {pattern === 'cylindricalV' && slider('pleatAngle', 'V 折夹角 V-Angle', 55, 110, 1, '°')}
      {pattern === 'spiralPleat' && slider('pleatAngle', '斜折角 Skew Angle', 45, 80, 1, '°')}
      {pattern === 'glideChevron' && slider('pleatAngle', '错折角 Chevron Angle', 45, 80, 1, '°')}
      {slider('cols', '折数 Repeats', ...repeats[pattern])}
      {pattern === 'vFoldSpan' && slider('rows', 'V 折道数 V-Rows (1/2/3)', 1, 3, 1)}
      {pattern === 'xFormSpan' && slider('rows', '拱向折数 Rows', 3, 10, 1)}
      {pattern === 'cylindricalV' && slider('rows', '环向层数 Tiers', 2, 3, 1)}
      {pattern === 'glideChevron' && slider('rows', '纵向排数 Rows', 2, 10, 2)}
      {pattern === 'waterbomb' && slider('rows', '纵向排数 Rows', 3, 8, 1)}
      {pattern === 'waterbomb' && slider('curvature', '柔性卷曲 Curvature', 0, 1, 0.05)}
      {pattern === 'gatheredAccordion' && slider('curvature', '两端收束 Gather', 0.2, 1, 0.05)}
      {pattern === 'knifePleat' && slider('curvature', '收束弧度 Gather', 0.2, 1, 0.05)}
      {slider('sheetWidth', '板幅宽 Sheet W', 120, 560, 10, ' mm')}
      {slider('sheetHeight', '板幅高 Sheet H', 80, 380, 10, ' mm')}
      <Slider label="板厚 Thickness" value={material.thickness} min={.3} max={5} step={.1} unit=" mm"
        change={thickness => onPatchState({ material: { thickness } })}/>
      {activeHinge === 'fingerJoint' && <>
        {slider('fingerTeeth', '榫齿数 Teeth', 3, 7, 2)}
        {slider('kerfTolerance', '齿榫公差 Kerf', -.1, .4, .02, ' mm')}
      </>}
    </div>
  </>;
}

function KerfBendControls({ state, output, onPatchState }: Pick<LeftControlRackProps, 'state' | 'output' | 'onPatchState'>) {
  const { kerfBend, material } = state;
  const slider = slidersFor(kerfBend, update => onPatchState({ kerfBend: update }));
  const activePreset = KERF_PATTERN_PRESETS.find(p => p.id === kerfBend.pattern) ?? KERF_PATTERN_PRESETS[0];
  const physics = output.kerfPhysics;
  const safetyStyle = physics?.bendSafety === 'safe'
    ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800'
    : physics?.bendSafety === 'tight'
      ? 'border-amber-200 bg-amber-50/80 text-amber-900'
      : 'border-red-200 bg-red-50/80 text-red-800';
  const safetyBadge = physics?.bendSafety === 'safe' ? '扭转安全' : physics?.bendSafety === 'tight' ? '弯折较紧' : '易裂风险';

  const isWholeSheet = kerfBend.stripCount <= 1;
  const hasOverflow = output.nestedLayout.overflowParts.length > 0;

  return <>
    <div className="mb-2 grid grid-cols-2 gap-1 rounded-md border border-swiss-line bg-white p-1" role="group" aria-label="切缝弯木成板方式">
      <button type="button" aria-pressed={isWholeSheet}
        onClick={() => onPatchState({ kerfBend: { stripCount: 1, kerfCols: Math.max(5, kerfBend.kerfCols) } })}
        className={'rounded px-2 py-1.5 text-[11px] font-semibold transition-colors ' + (isWholeSheet ? 'bg-swiss-cobalt text-white' : 'text-swiss-muted hover:bg-swiss-subtle')}>
        整板切缝（1 块）
      </button>
      <button type="button" aria-pressed={!isWholeSheet}
        onClick={() => onPatchState({ kerfBend: { stripCount: Math.max(2, kerfBend.stripCount === 1 ? 4 : kerfBend.stripCount) } })}
        className={'rounded px-2 py-1.5 text-[11px] font-semibold transition-colors ' + (!isWholeSheet ? 'bg-swiss-cobalt text-white' : 'text-swiss-muted hover:bg-swiss-subtle')}>
        多条分片（2–8 块）
      </button>
    </div>

    <fieldset className="mb-2">
      <legend className="mb-1 text-[11px] font-semibold text-swiss-muted">激光切缝晶格纹样（6 种 · Lattice Hinges）</legend>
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
      <h3 className="mb-1 text-[11px] font-semibold text-swiss-ink">
        {isWholeSheet ? '整板展开与切缝参数（Morph 2D）' : '分片展开与切缝参数（Morph 2D）'}
      </h3>
      <Slider label="展弯进度 Bend" value={Math.round(kerfBend.bendProgress * 100)} min={0} max={100} step={1} unit="%"
        change={pct => onPatchState({ kerfBend: { bendProgress: pct / 100 } })}/>
      {!isWholeSheet && slider('stripCount', '分片条数 Strips', 2, 8, 1)}
      {slider('kerfRows', '切缝排数 Rows', 10, 56, 2)}
      {slider('kerfCols', '横向单元 Cols', 2, 10, 1)}
      <Slider label="切缝开度 Slit Ratio" value={Math.round(kerfBend.slitRatio * 100)} min={48} max={88} step={1} unit="%"
        change={pct => onPatchState({ kerfBend: { slitRatio: pct / 100 } })}/>
      <Slider label="曲率自适应 Adapt" value={Math.round(kerfBend.curvatureAdaptive * 100)} min={0} max={100} step={5} unit="%"
        change={pct => onPatchState({ kerfBend: { curvatureAdaptive: pct / 100 } })}/>
      <Slider label="实心边距 Margin" value={Math.round(kerfBend.borderMargin * 100)} min={4} max={20} step={1} unit="%"
        change={pct => onPatchState({ kerfBend: { borderMargin: pct / 100 } })}/>
      <Slider label="板厚 Thickness" value={material.thickness} min={.3} max={5} step={.1} unit=" mm"
        change={thickness => onPatchState({ material: { thickness } })}/>
      <Toggle
        label={isWholeSheet ? '合缝定位孔（闭合端对齐）' : '边缘接缝定位孔（多片拼合）'}
        value={kerfBend.seamHoles}
        change={seamHoles => onPatchState({ kerfBend: { seamHoles } })}/>
      {isWholeSheet && hasOverflow && (
        <p className="mt-1.5 rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[10px] leading-snug text-amber-900">
          当前整板展开超出现有板幅（{material.bedWidth}×{material.bedHeight} mm），可在下方调小整体尺度，或在加工蓝图切换 900×600 工业机。
        </p>
      )}
    </div>

    {physics && (
      <div className={`rounded border p-2 text-[10px] leading-snug ${safetyStyle}`}>
        <div className="mb-1 flex items-center justify-between font-semibold">
          <span>扭转弹簧力学估算</span>
          <span className="rounded bg-white/80 px-1.5 py-0.5 font-mono text-[9.5px]">{safetyBadge}</span>
        </div>
        <div className="mb-1 grid grid-cols-2 gap-x-2 gap-y-0.5 font-mono text-[9.5px]">
          <span>弹簧臂长 Ls: {physics.avgSpringLengthMm} mm</span>
          <span>弹簧间距 Ws: {physics.avgSpringWidthMm} mm</span>
          <span>曲面最小 R: {Math.round(physics.surfaceMinRadiusMm)} mm</span>
          <span>允许半径 R: {Math.round(physics.achievableRadiusMm)} mm</span>
        </div>
        <p className="opacity-90">{physics.summaryZh}</p>
      </div>
    )}
  </>;
}

export function LeftControlRack(props: LeftControlRackProps) {
  const { state, viewport, onPatchState, onUpdateControlPoint, onResetControlPoints, onChangeViewport } = props;
  const { surface, module, kirigami, interlocking, weaving, selfLock, material } = state;
  const [activeCpId, setActiveCpId] = useState<string>('P1');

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

  const activeCp = surface.controlPoints.find(cp => cp.id === activeCpId) ?? surface.controlPoints[0];
  const hasDeformation = surface.controlPoints.some(cp => cp.dx !== 0 || cp.dy !== 0 || cp.dz !== 0);
  const isSelfLockUnit = module === 'selfLock' && selfLock.viewMode === 'unit';
  const allowedJoinModes = getAllowedSelfLockJoinModes(selfLock.pattern);
  const joinPresets = SELFLOCK_JOIN_PRESETS.filter(p => allowedJoinModes.includes(p.id));
  const joinMode = resolveSelfLockJoinMode(selfLock.pattern, selfLock.joinMode);
  const kJoin = kirigami.joinMode ?? (kirigami.addTabs ? 'glueTab' : 'cord');
  const origami = isOrigamiPattern(selfLock.pattern);

  return <aside aria-label="设计参数" className="h-full min-h-0 w-[320px] max-w-full shrink-0 overflow-y-auto overscroll-contain border-r border-swiss-line bg-swiss-paper text-swiss-ink">
    {/* STEP 1: SHEET STRUCTURE MODULE FIRST */}
    <Section step="1" zh="片材结构模块" en="SHEET MODULE">
      <div className="mb-2.5 grid grid-cols-2 gap-1.5">
        {modules.map(([type, zh, en]) => <button type="button" key={type} aria-pressed={module === type}
          onClick={() => onPatchState(type === 'selfLock' && module !== 'selfLock'
            ? { module: type, selfLock: { viewMode: 'unit' } }
            : { module: type })}
          className={card + (module === type ? 'border-swiss-cobalt bg-swiss-cobalt text-white [--card-bg:#2546F0]' : idle + ' [--card-bg:white]')}>
          <Thumbnail kind={type}/>
          <span className="block text-xs font-semibold">{zh}</span>
          <span className="text-[10px] opacity-80">{en}</span>
        </button>)}
      </div>

      {module === 'origami' && <OrigamiControls state={state} onPatchState={onPatchState}/>}
      {module === 'kerfBend' && <KerfBendControls state={state} output={props.output} onPatchState={onPatchState}/>}
      {module === 'selfLock' && <>
        {/* 2-stage workflow toggle: Single Unit Sculpting -> Surface Interlocking Composition */}
        <div className="mb-2 grid grid-cols-2 gap-1 rounded-md border border-swiss-line bg-white p-1" role="group" aria-label="自锁工作阶段">
          <button type="button" aria-pressed={isSelfLockUnit}
            onClick={() => onPatchState({ selfLock: { viewMode: 'unit' } })}
            className={'rounded px-2 py-1.5 text-[11px] font-semibold transition-colors ' + (isSelfLockUnit ? 'bg-swiss-cobalt text-white' : 'text-swiss-muted hover:bg-swiss-subtle')}>
            ① 单模块造型
          </button>
          <button type="button" aria-pressed={!isSelfLockUnit}
            onClick={() => onPatchState({ selfLock: { viewMode: 'surface' } })}
            className={'rounded px-2 py-1.5 text-[11px] font-semibold transition-colors ' + (!isSelfLockUnit ? 'bg-swiss-cobalt text-white' : 'text-swiss-muted hover:bg-swiss-subtle')}>
            ② 曲面构成
          </button>
        </div>

        <PresetSelector label="自锁单元结构（4 种）" presets={SELFLOCK_PATTERN_PRESETS} value={selfLock.pattern}
          change={pattern => onPatchState({ selfLock: { pattern, joinMode: resolveSelfLockJoinMode(pattern, selfLock.joinMode) } })}/>

        <PresetSelector label="连接方式（3 种）" presets={joinPresets} value={joinMode}
          change={joinMode => onPatchState({ selfLock: { joinMode } })}/>
        <div className="mb-2 rounded-md border border-swiss-line bg-white px-2 py-1.5">
          <p className="mb-1 text-[10px] font-semibold text-swiss-muted">单模块造型参数</p>
          {selfLockSlider('armWidth', origami ? '连接位置 Joint Pos' : '臂宽比 Arm Width', .18, .42, .01)}
          {selfLockSlider('waistCurve', origami ? '折痕比例 Crease Ratio' : '腰部收弧 Waist', .28, .72, .01)}
          {selfLockSlider('archLift', origami ? '折纸起拱 Fold Depth' : '折痕起拱 Fold Arch', 0, 22, .5, origami ? '' : ' mm')}
          {joinMode === 'slot' && selfLockSlider('slitDepth', '卡槽深度 Slit', .16, .38, .01)}
          {selfLockSlider('apertureRatio', '中心镂空 Aperture', 0, .42, .01)}
          <Slider label="板厚 Thickness" value={material.thickness} min={.3} max={5} step={.1} unit=" mm" change={thickness => onPatchState({ material: { thickness } })}/>
          {joinMode === 'slot' ? <>
            {selfLockSlider('kerfTolerance', '卡槽公差 Kerf', -.2, .6, .01, ' mm')}
            <div className="flex justify-between text-[10px] text-swiss-muted">
              <span>实切槽宽 (板厚+公差)</span>
              <span className="font-mono">{Math.max(0.01, material.thickness + selfLock.kerfTolerance).toFixed(2)} mm</span>
            </div>
          </> : <p className="text-[10px] text-swiss-muted">{{
            pinch: '双侧折边对齐配对孔，安装金属夹扣',
            cord: '边缘穿绳孔（每边 2 孔 · 交叉绑扎）',
            rivet: '折边铆接（按实切孔径选配铆钉）',
          }[joinMode]}</p>}
          {origami && <Toggle label="正反折面 Inside-Out" value={selfLock.invertFold ?? false}
            change={invertFold => onPatchState({ selfLock: { invertFold } })}/>}
        </div>

        {isSelfLockUnit ? (
          <div className="rounded-md border border-swiss-cobalt/30 bg-swiss-cobaltSoft/60 p-2">
            <p className="mb-2 text-[10px] leading-relaxed text-swiss-ink">
              当前仅展示<strong>单个自锁模块</strong>，调好单件造型与连接方式后，点击下方按钮或步骤 2 的曲面拓扑即可自动拼装互锁曲面。
            </p>
            <button type="button"
              onClick={() => onPatchState({ selfLock: { viewMode: 'surface' } })}
              className="flex w-full items-center justify-center gap-1.5 rounded bg-swiss-cobalt px-3 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95">
              <span>进入曲面构成 · 自动生成自锁曲面</span>
              <ArrowRight size={14} />
            </button>
          </div>
        ) : (
          <div className="space-y-1 rounded-md border border-swiss-line bg-white px-2 py-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold text-swiss-muted">标准尺寸分级（3–5 种）</span>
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
            {selfLockSlider('uCount', 'U 向铺装密度', 3, 14)}
            {selfLockSlider('vCount', 'V 向铺装密度', 2, 10)}
            {selfLockSlider('unitScale', '咬合延展比 Reach', .95, 1.35, .01)}

            {props.output.moduleTiers && props.output.moduleTiers.length > 0 && (
              <div className="mt-1.5 border-t border-swiss-line/80 pt-1.5">
                <p className="mb-1 text-[10px] font-semibold text-swiss-muted">
                  激光切割分级清单（共 {props.output.moduleTiers.length} 种尺寸）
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
          <legend className="mb-1 text-[11px] font-semibold text-swiss-muted">互锁结构体系（4 种）</legend>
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
            当前板厚与装配间距可排主向 {props.output.interlockingGrid.xRows} 排、交叉向 {props.output.interlockingGrid.zRows} 排。
          </p>
        )}
        {ribSlider('ribDepth', depthLabel, 16, 55, .1, ' mm')}
        {ribSlider('kerfTolerance', '切缝公差 Kerf', -.2, .6, .01, ' mm')}
        <Toggle label="减重孔" value={interlocking.lighteningHoles} change={lighteningHoles => onPatchState({ interlocking: { lighteningHoles } })}/>
      </>}

      {module === 'kirigami' && <>
        <fieldset className="mb-2">
          <legend className="mb-1 text-[11px] font-semibold text-swiss-muted">切折镂空结构（4 种）</legend>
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
        {foldSlider('uCount', 'U 向分段', 3, 48)}
        {foldSlider('vCount', 'V 向分段', 2, 24)}
        {foldSlider('foldDepth', '折脊深度 Fold Depth', 0, 30, .1, ' mm')}
        {foldSlider('cutoutRatio', '镂空比例 Cutout', 0, .62, .01)}
        <Slider label="折展动画 Fold Progress" value={Math.round(kirigami.foldProgress * 100)} min={0} max={100} step={1} unit="%"
          change={pct => onPatchState({ kirigami: { foldProgress: pct / 100 } })}/>
        <PresetSelector label="折带连接方式（5 种）" presets={KIRIGAMI_JOIN_PRESETS} value={kJoin}
          change={joinMode => onPatchState({ kirigami: { joinMode, addTabs: joinMode !== 'cord' } })}/>
      </>}

      {module === 'weaving' && <>
        <fieldset className="mb-2">
          <legend className="mb-1 text-[11px] font-semibold text-swiss-muted">编织纹样（3 种）</legend>
          <div className="flex flex-wrap gap-1">
            {([['plain', '平纹 Plain'], ['twill', '斜纹 Twill'], ['bias', '45°斜编 Bias']] as const).map(([pattern, label]) =>
              <button type="button" key={pattern} aria-pressed={weaving.pattern === pattern} className={pill + (weaving.pattern === pattern ? selected : idle)}
                onClick={() => onPatchState({ weaving: { pattern } })}>{label}</button>)}
          </div>
        </fieldset>
        {weaveSlider('uStrips', '经向条数', 2, 32)}
        {weaveSlider('vStrips', '纬向条数', 2, 32)}
        {weaveSlider('stripWidth', '带宽 Strip Width', 10, 34, .1, ' mm')}
        {weaveSlider('weaveAmp', '起伏高度 Weave Amp', 1, 8, .1, ' mm')}
        {weaveSlider('rivetDiameter', '铆钉孔径 Rivet Ø', 1.5, 5, .1, ' mm')}
      </>}
    </Section>

    {/* STEP 2: SURFACE TOPOLOGY (3 TOPOLOGIES) & INTERACTIVE CONTROL POINTS */}
    {module !== 'origami' && <Section step="2" zh="曲面构成与操控点" en="TOPOLOGY & CONTROL">
      {isSelfLockUnit && (
        <div className="mb-2 rounded border border-swiss-cobalt/30 bg-swiss-cobaltSoft/60 px-2 py-1 text-[10px] text-swiss-cobalt">
          点选下方任一曲面拓扑，将自动以当前自锁模块构成整体曲面。
        </div>
      )}
      <div className="mb-2 grid grid-cols-3 gap-1.5">
        {SURFACE_PRESETS.map(preset => {
          const active = surface.type === preset.type && !isSelfLockUnit;
          return <button type="button" key={preset.type} aria-pressed={active} title={preset.description}
            onClick={() => onPatchState({
              surface: {
                ...preset.config,
                controlPoints: preset.config.controlPoints.map(cp => ({ ...cp })),
              },
              ...(module === 'selfLock' ? { selfLock: { viewMode: 'surface' } } : {}),
            })}
            className={card + (active ? selected + ' border-[1.5px]' : idle)}>
            <Thumbnail kind={preset.type}/>
            <span className="block text-[11px] font-semibold">{preset.nameZh}</span>
            <span className="block text-[9px] opacity-75">{shortNames[preset.type]}</span>
          </button>;
        })}
      </div>

      {/* Interactive Control Points Sub-panel */}
      <div className="mb-2.5 rounded-md border border-swiss-line bg-white p-2">
        <div className="mb-1.5 flex items-center justify-between gap-1">
          <span className="flex items-center gap-1 text-[11px] font-semibold">
            <Move3d size={13} className="text-swiss-cobalt" />
            自由塑形操控点
          </span>
          <div className="flex items-center gap-1">
            <button type="button"
              onClick={() => onChangeViewport({ showControlPoints: !viewport.showControlPoints })}
              className={'rounded border px-1.5 py-0.5 text-[10px] ' + (viewport.showControlPoints ? selected : idle)}>
              {viewport.showControlPoints ? '3D 显示中' : '已隐藏'}
            </button>
            <button type="button" disabled={!hasDeformation} onClick={onResetControlPoints}
              title="将所有操控点恢复为初始拓扑形态"
              className="inline-flex items-center gap-0.5 rounded border border-swiss-line px-1.5 py-0.5 text-[10px] hover:border-swiss-cobalt disabled:opacity-40">
              <RotateCcw size={10} />重置
            </button>
          </div>
        </div>
        <p className="mb-1.5 text-[10px] leading-snug text-swiss-muted">
          可直接在 3D 视口中拖动橙/蓝色球形操控点，或点选下方节点精调 X / Y / Z 偏移。
        </p>
        <div className="mb-2 grid grid-cols-3 gap-1">
          {surface.controlPoints.map(cp => {
            const moved = cp.dx !== 0 || cp.dy !== 0 || cp.dz !== 0;
            const isSel = activeCp?.id === cp.id;
            return (
              <button key={cp.id} type="button" onClick={() => setActiveCpId(cp.id)}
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
            <Slider label={`${activeCp.id} 进深 Z`} value={Math.round(activeCp.dz * surface.scale)} min={-Math.round(surface.scale * 0.35)} max={Math.round(surface.scale * 0.35)} step={1} unit=" mm"
              change={mm => onUpdateControlPoint(activeCp.id, { dx: activeCp.dx, dy: activeCp.dy, dz: mm / surface.scale })} />
          </div>
        )}
      </div>

      {surfaceSlider('scale', '整体尺寸 Scale', 180, 450, 1, ' mm')}
      {surfaceSlider('widthRatio', '宽度比 Width', .25, 1.2, .01)}
      {surfaceSlider('heightScale', '高度伸展 Height', .5, 1.8, .01)}
      {surfaceSlider('twist', '扭转 Twist', surface.type === 'mobius' ? 1 : -4, surface.type === 'mobius' ? 3 : 4, surface.type === 'mobius' ? 1 : .05)}
      {surfaceSlider('waveAmp', '波浪振幅 Wave', 0, 1, .01)}
      {surfaceSlider('baseFlare', '底座外扩 Base Flare', .7, 1.6, .01)}
      {surface.type === 'torus' && surfaceSlider('arcSpan', '开弧 Arc Span', .45, 1, .01)}
      {surfaceSlider('tiltX', '倾角 Tilt X', -45, 45, 1, '°')}
    </Section>}

    {/* STEP 3: MATERIAL & LASER BED */}
    <Section step={module === 'origami' ? '2' : '3'} zh="材料与激光板幅" en="MATERIAL & LASER BED">
      <div className="mb-2 grid grid-cols-4 gap-1">
        {Object.values(MATERIAL_PRESETS).map(p => {
          const texture = p.category === 'metal' ? '105deg' : '7deg';
          const surfaceFinish = p.category === 'polymer' ? 'linear-gradient(125deg, transparent 35%, #ffffffbb 50%, transparent 65%)'
            : `repeating-linear-gradient(${texture}, transparent 0 3px, ${p.secondaryColor}66 4px, transparent 5px)`;
          return <button type="button" key={p.id} title={p.nameEn} aria-pressed={material.id === p.id}
            className={card + (material.id === p.id ? selected : idle)}
            onClick={() => onPatchState({ material: { id: p.id, thickness: p.defaultThickness } })}>
            <span aria-hidden="true" className="mx-auto mb-1 block h-4 w-full rounded-sm" style={{ background: `${surfaceFinish}, linear-gradient(115deg, ${p.secondaryColor}, ${p.color} 45%, ${p.secondaryColor})` }}/>
            <span className="block text-[10px]">{p.nameZh}</span>
          </button>;
        })}
      </div>
      <Slider label="板厚 Thickness" value={material.thickness} min={.3} max={5} step={.1} unit=" mm" change={thickness => onPatchState({ material: { thickness } })}/>
      <fieldset className="mt-2 flex gap-1"><legend className="mb-1 text-xs">激光板幅 (mm)</legend>
        {LASER_BED_PRESETS.map(bed => {
          const active = material.bedWidth === bed.width && material.bedHeight === bed.height;
          return <button type="button" key={bed.width} title={bed.nameZh} aria-pressed={active} className={pill + 'font-mono ' + (active ? selected : idle)}
            onClick={() => onPatchState({ material: { bedWidth: bed.width, bedHeight: bed.height } })}>{bed.width}×{bed.height}</button>;
        })}
      </fieldset>
    </Section>

    {/* STEP 4: 2D BLUEPRINT */}
    <Section step={module === 'origami' ? '3' : '4'} zh="2D 激光切割实时蓝图" en="2D LASER BLUEPRINT">
      <Blueprint output={props.output} onOpenBlueprint={props.onOpenBlueprint}/>
    </Section>
  </aside>;
}
