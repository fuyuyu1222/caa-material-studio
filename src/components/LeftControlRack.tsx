import type { ReactNode } from 'react';
import { LASER_BED_PRESETS, MATERIAL_PRESETS, SURFACE_PRESETS } from '../data/presets';
import { placedLaserGeometry } from '../engine/nesting';
import type { ModuleType, SurfaceType } from '../types/design';
import type { LeftControlRackProps } from '../types/ui';

const modules = [
  ['kirigami', '切割折叠', 'Kirigami'],
  ['interlocking', '开槽互锁', 'Waffle'],
  ['weaving', '条带编织', 'Weaving'],
] as const;
const shortNames = { mobius: 'Möbius', torus: 'Torus', saddle: 'Saddle', waveVault: 'Wave Vault', aiShell: 'AI Shell' };
const drawings: Record<SurfaceType | ModuleType, ReactNode> = {
  mobius: <>
    <path d="M5 19C7 9 24 3 39 8C49 12 46 23 36 27C25 32 17 21 11 17C8 15 6 17 5 19ZM5 19C3 24 9 28 16 27L24 24M14 16C24 9 37 10 42 16M20 20C29 28 39 24 44 18"/>
  </>,
  torus: <g transform="rotate(-14 25 17)">
    <ellipse cx="25" cy="17" rx="21" ry="11"/><ellipse cx="25" cy="16" rx="11" ry="5"/>
    <path d="M4 17Q21 36 46 17M8 11Q24 2 42 13M12 9Q10 13 15 16M35 16Q41 15 42 11M25 21V28"/>
  </g>,
  saddle: <><path d="M4 12Q14 20 24 5Q34 23 46 20Q37 21 26 30Q16 15 4 12ZM10 14Q21 17 29 12M17 20Q30 17 36 18M24 27Q33 20 42 20M11 15Q18 11 24 5M18 13Q25 21 32 25"/></>,
  waveVault: <><path d="M4 26Q9 0 24 16L45 8Q31 -4 24 5L4 13ZM4 26L25 18Q31 -3 45 8M9 24Q15 0 30 14M15 22Q21 -1 36 11M4 13L24 5"/></>,
  aiShell: <><path d="M4 26Q17 23 20 12Q23 0 33 6Q43 12 46 24Q29 34 4 26ZM9 26Q23 22 24 11Q26 2 33 6M18 27Q29 22 29 12Q29 7 33 6M27 28Q37 19 33 8M37 27Q42 18 35 9"/></>,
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
  return <svg aria-hidden="true" viewBox="0 0 50 34" className="mx-auto h-8 w-14" fill="none" stroke="currentColor" strokeWidth="1.15" strokeLinejoin="round" strokeLinecap="round">{drawings[kind]}</svg>;
}

function Section({ zh, en, children }: { zh: string; en: string; children: ReactNode }) {
  return <section className="border-b border-swiss-line px-3 py-3">
    <h2 className="mb-2 flex flex-wrap items-baseline gap-x-2 text-sm font-bold">{zh}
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
            const { contours, circles, scores, labels } = placedLaserGeometry(p);
            return <g key={p.part.id}>
              {contours.map((loop, i) => <polygon key={i} points={loop.map(pt => pt.x + ',' + pt.y).join(' ')} stroke="#DC2626" vectorEffect="non-scaling-stroke" strokeWidth=".7"/>)}
              {circles.map((c, i) => <circle key={i} cx={c.x} cy={c.y} r={c.r} stroke="#DC2626" vectorEffect="non-scaling-stroke" strokeWidth=".65"/>)}
              {scores.map(({ start, end }, i) => <line key={i} x1={start.x} y1={start.y} x2={end.x} y2={end.y} stroke="#2563EB" vectorEffect="non-scaling-stroke" strokeWidth=".6"/>)}
              {labels.map((t, i) => <text key={i} transform={`translate(${t.x} ${t.y}) rotate(${t.angle}) scale(1 -1)`} fontSize={t.size} fill="#15803D">{t.text}</text>)}
            </g>;
          })}
        </g>
      </svg>
      {!layout.sheetCount && <span className="absolute inset-0 grid place-items-center text-xs text-swiss-muted">暂无已排版零件</span>}
      <span className="absolute bottom-2 right-2 rounded bg-swiss-cobalt px-2 py-1 text-xs text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">放大检视 / Inspect</span>
    </button>
    <div className="mt-2 flex flex-wrap gap-2 font-mono text-[10px]">
      <span>{output.parts2D.length} 件</span><span>{layout.sheetCount} 张</span><span>利用率 {(layout.utilization * 100).toFixed(1)}%</span>
      {layout.overflowParts.length > 0 && <span className="rounded bg-red-50 px-1 font-bold text-swiss-cut">超幅 {layout.overflowParts.length} 件</span>}
    </div>
  </>;
}

function slidersFor<T extends object>(config: T, patch: (update: Partial<T>) => void) {
  return (key: { [K in keyof T]: T[K] extends number ? K : never }[keyof T],
    label: string, min: number, max: number, step = 1, unit = '') => (
    <Slider label={label} value={Number(config[key])} min={min} max={max} step={step} unit={unit}
      change={value => patch({ ...config, [key]: value })}/>
  );
}

const card = 'rounded border px-1 py-1.5 text-center leading-tight transition-colors ';
const idle = 'border-swiss-line bg-white hover:border-swiss-cobalt';
const selected = 'border-swiss-cobalt bg-swiss-cobaltSoft text-swiss-cobalt';
const pill = 'rounded border px-2 py-1 font-mono text-[10px] ';

export function LeftControlRack(props: LeftControlRackProps) {
  const { state, onPatchState } = props;
  const { surface, module, kirigami, interlocking, weaving, material } = state;
  const surfaceSlider = slidersFor(surface, update => onPatchState({ surface: update }));
  const foldSlider = slidersFor(kirigami, update => onPatchState({ kirigami: update }));
  const ribSlider = slidersFor(interlocking, update => onPatchState({ interlocking: update }));
  const weaveSlider = slidersFor(weaving, update => onPatchState({ weaving: update }));

  return <aside aria-label="设计参数" className="h-full min-h-0 w-[312px] max-w-full shrink-0 overflow-y-auto overscroll-contain border-r border-swiss-line bg-swiss-paper text-swiss-ink">
    <Section zh="曲面构成" en="SURFACE COMPOSITION">
      <div className="mb-2 grid grid-cols-3 gap-1.5">
        {SURFACE_PRESETS.map(preset => {
          const active = surface.type === preset.type;
          return <button type="button" key={preset.type} aria-pressed={active} title={preset.description}
            onClick={() => onPatchState({ surface: { ...preset.config } })}
            className={card + (active ? selected + ' border-[1.5px]' : idle)}>
            <Thumbnail kind={preset.type}/>
            <span className="block text-[11px] font-semibold">{preset.nameZh}</span>
            <span className="block text-[10px]">{shortNames[preset.type]}</span>
          </button>;
        })}
      </div>
      {surfaceSlider('scale', '尺寸 Scale', 180, 450, 1, ' mm')}
      {surfaceSlider('widthRatio', '宽度比 Width', .25, 1.2, .01)}
      {surfaceSlider('heightScale', '高度伸展 Height', .5, 1.8, .01)}
      {surfaceSlider('twist', '扭转 Twist', -8, 8, .01)}
      {surfaceSlider('waveAmp', '波浪振幅 Wave', 0, 1, .01)}
      {surfaceSlider('baseFlare', '底座外扩 Base Flare', .7, 1.6, .01)}
      {['torus', 'waveVault', 'aiShell'].includes(surface.type) && surfaceSlider('arcSpan', '开弧 Arc Span', .45, 1, .01)}
      {surfaceSlider('tiltX', '倾角 Tilt X', -45, 45, 1, '°')}
    </Section>

    <Section zh="片材结构模块" en="SHEET MODULE">
      <div className="mb-2 grid grid-cols-3 gap-1.5">
        {modules.map(([type, zh, en]) => <button type="button" key={type} aria-pressed={module === type} onClick={() => onPatchState({ module: type })}
          className={card + (module === type ? 'border-swiss-cobalt bg-swiss-cobalt text-white [--card-bg:#2546F0]' : idle + ' [--card-bg:white]')}>
          <Thumbnail kind={type}/><span className="block text-xs font-semibold">{zh}</span><span className="text-[10px]">{en}</span>
        </button>)}
      </div>
      {module === 'kirigami' && <>
        {foldSlider('uCount', 'U 向分段', 3, 48)}
        {foldSlider('vCount', 'V 向分段', 2, 24)}
        {foldSlider('foldDepth', '折脊深度 Fold Depth', 0, 30, .1, ' mm')}
        {foldSlider('cutoutRatio', '镂空比例 Cutout', 0, .62, .01)}
        <Slider label="折展动画 Fold Progress" value={Math.round(kirigami.foldProgress * 100)} min={0} max={100} step={1} unit="%"
          change={pct => onPatchState({ kirigami: { foldProgress: pct / 100 } })}/>
        <Toggle label="搭接耳" value={kirigami.addTabs} change={addTabs => onPatchState({ kirigami: { addTabs } })}/>
      </>}
      {module === 'interlocking' && <>
        {ribSlider('xSlices', 'X 向肋片数', 2, 32)}
        {ribSlider('zSlices', 'Z 向肋片数', 2, 32)}
        {ribSlider('ribDepth', '肋深 Rib Depth', 16, 55, .1, ' mm')}
        {ribSlider('kerfTolerance', '切缝公差 Kerf', -.2, .6, .01, ' mm')}
        <Toggle label="减重孔" value={interlocking.lighteningHoles} change={lighteningHoles => onPatchState({ interlocking: { lighteningHoles } })}/>
      </>}
      {module === 'weaving' && <>
        <fieldset className="my-2 flex flex-wrap gap-1"><legend className="mb-1 text-xs">编织纹样</legend>
          {([['plain', '平纹 Plain'], ['twill', '斜纹 Twill'], ['bias', '45°斜编 Bias']] as const).map(([pattern, label]) =>
            <button type="button" key={pattern} aria-pressed={weaving.pattern === pattern} className={pill + (weaving.pattern === pattern ? selected : idle)}
              onClick={() => onPatchState({ weaving: { pattern } })}>{label}</button>)}
        </fieldset>
        {weaveSlider('uStrips', '经向条数', 2, 32)}
        {weaveSlider('vStrips', '纬向条数', 2, 32)}
        {weaveSlider('stripWidth', '带宽 Strip Width', 10, 34, .1, ' mm')}
        {weaveSlider('weaveAmp', '起伏高度 Weave Amp', 1, 8, .1, ' mm')}
        {weaveSlider('rivetDiameter', '铆钉孔径 Rivet Ø', 1.5, 5, .1, ' mm')}
      </>}
    </Section>

    <Section zh="材料与激光板幅" en="MATERIAL & LASER BED">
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
      <Slider label="板厚 Thickness" value={material.thickness} min={.5} max={5} step={.1} unit=" mm" change={thickness => onPatchState({ material: { thickness } })}/>
      <fieldset className="mt-2 flex gap-1"><legend className="mb-1 text-xs">激光板幅 (mm)</legend>
        {LASER_BED_PRESETS.map(bed => {
          const active = material.bedWidth === bed.width && material.bedHeight === bed.height;
          return <button type="button" key={bed.width} title={bed.nameZh} aria-pressed={active} className={pill + (active ? selected : idle)}
            onClick={() => onPatchState({ material: { bedWidth: bed.width, bedHeight: bed.height } })}>{bed.width}×{bed.height}</button>;
        })}
      </fieldset>
    </Section>
    <Section zh="2D 激光切割实时蓝图" en="2D LASER BLUEPRINT">
      <Blueprint output={props.output} onOpenBlueprint={props.onOpenBlueprint}/>
    </Section>
  </aside>;
}
