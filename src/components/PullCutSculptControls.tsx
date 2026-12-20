import { useState } from 'react';
import { Move3d, RotateCcw, Trash2 } from 'lucide-react';
import type { PullCutControlPoint } from '../types/design';
import type { LeftControlRackProps } from '../types/ui';
import type { UnitModelTools } from './UnitModelStage';

export const MAX_PULL_POINTS = 12;
export const DEFAULT_PULL_RADIUS = 0.18;

type Props = Pick<LeftControlRackProps, 'state' | 'output' | 'onPatchState'> & { tools: UnitModelTools };
const button = 'rounded border border-swiss-line bg-white px-2 py-1 font-semibold hover:bg-swiss-subtle';
const axes = ['X', 'Y', 'Z'] as const;
const colors = ['text-red-600', 'text-green-700', 'text-blue-600'];

export function Millimetres({ label, color, value, min, max, scale, change }: {
  label: string; color?: string; value: number; min: number; max: number; scale: number; change: (v: number) => void;
}) {
  // Keep the field editable through intermediate values such as "-" and "0.".
  const [draft, setDraft] = useState<string | null>(null);
  const mm = (n: number) => Number((n * scale).toFixed(1));
  function apply(v: number) {
    if (Number.isFinite(v)) change(Math.max(min, Math.min(max, v / scale)));
  }
  return <div className="grid grid-cols-[2.75rem_minmax(0,1fr)_4rem] items-center gap-2">
    <span className={'font-semibold ' + (color ?? '')}>{label}</span>
    <input type="range" className="swiss-slider" aria-label={label + ' (mm)'} min={mm(min)} max={mm(max)}
      step={0.1} value={mm(value)} onChange={e => apply(e.currentTarget.valueAsNumber)}/>
    <input type="number" aria-label={label + ' 精调 (mm)'} min={mm(min)} max={mm(max)} step={0.1}
      className="w-full rounded border border-swiss-line bg-white px-1 py-0.5 text-right font-mono"
      value={draft ?? mm(value)} onChange={e => setDraft(e.currentTarget.value)}
      onBlur={e => {
        if (draft !== null) apply(e.currentTarget.valueAsNumber);
        setDraft(null);
      }} onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') { e.stopPropagation(); setDraft(null); }
      }}/>
  </div>;
}

export function PullCutSculptControls({ state, output, tools, onPatchState }: Props) {
  const { sculpting, setSculpting, selectedSculptId, selectSculptPoint, sculptPoints, rimPair } = tools;
  const { controlPoints = [], sheetDiameter } = state.pullCut;
  const selected = sculptPoints.find(p => p.id === selectedSculptId);
  const full = controlPoints.length >= MAX_PULL_POINTS;
  const hidden = controlPoints.length - sculptPoints.length;
  const available = output.controlHandles.some(h => h.id === selectedSculptId);

  function edit(patch: Partial<PullCutControlPoint>) {
    onPatchState({ pullCut: { controlPoints: controlPoints.map(p => p.id === selectedSculptId ? { ...p, ...patch } : p) } });
  }
  function remove() {
    const index = sculptPoints.findIndex(p => p.id === selectedSculptId);
    selectSculptPoint(sculptPoints[index+1]?.id ?? sculptPoints[index-1]?.id ?? null);
    onPatchState({ pullCut: { controlPoints: controlPoints.filter(p => p.id !== selectedSculptId) } });
  }

  return <section aria-label="拉花局部塑形" className={'space-y-2 rounded border p-2 text-[11px] ' +
    (sculpting ? 'border-swiss-cobalt bg-swiss-cobaltSoft' : 'border-swiss-line bg-white')}>
    <div className="flex flex-wrap items-center gap-1">
      <Move3d size={15} className="text-swiss-cobalt"/>
      <h3 className="text-xs font-bold">局部塑形</h3>
      <span className="font-mono text-swiss-muted">{controlPoints.length}/{MAX_PULL_POINTS}</span>
      <button type="button" aria-pressed={sculpting} onClick={() => setSculpting(!sculpting)}
        className="ml-auto rounded bg-swiss-cobalt px-2 py-1.5 font-semibold text-white hover:brightness-110">
        {sculpting ? '完成编辑' : sculptPoints.length ? '编辑控制点' : '添加控制点'}
      </button>
    </div>
    <p className="leading-relaxed text-swiss-muted">
      {sculpting ? full ? '已达上限，删除控制点后可继续添加。' : '点纸带加点，拖小球自由拉动，拖箭头沿轴移动。'
        : '在纸带上逐点提拉，切割图保持原样。'}
      {rimPair ? '外圈锁定，上下片可分别选点。' : hidden > 0 && '另有 ' + hidden + ' 个下片点，切到双片可编辑。'}
    </p>
    {sculpting && selected && <>
      <div className="flex flex-wrap gap-1" role="group" aria-label="拉花控制点">
        {sculptPoints.map(p => <button key={p.id} type="button" aria-pressed={p.id === selected.id}
          onClick={() => selectSculptPoint(p.id)}
          className={p.id === selected.id ? 'rounded border border-orange-500 bg-orange-50 px-2 py-1 font-semibold text-orange-800' : button}>
          {rimPair && (p.unitId === 'PC1' ? '上片 ' : '下片 ')}{p.id}
        </button>)}
      </div>
      {available ? <div key={selected.id} className="space-y-1">
        <div className="flex justify-between text-[10px] text-swiss-muted"><span>位移与影响半径</span><span>mm</span></div>
        {axes.map((axis, i) => <Millimetres key={axis} label={axis} color={colors[i]} scale={sheetDiameter}
          value={selected.offset[i]} min={-.35} max={.35} change={v => {
            const offset: PullCutControlPoint['offset'] = [...selected.offset];
            offset[i] = v;
            edit({ offset });
          }}/>)}
        <Millimetres label="影响半径" scale={sheetDiameter} value={selected.radius} min={.04} max={.6}
          change={radius => edit({ radius })}/>
        <p className="text-[10px] leading-relaxed text-swiss-muted">缩小半径可单独拉一条。靠近接缝或相邻控制点时，实际位移可能较小。</p>
      </div> : <p className="text-amber-800">当前图案中找不到此点，可删除后重新选取。</p>}
      <div className="flex justify-end gap-1">
        <button type="button" className={button + ' inline-flex items-center gap-1'}
          onClick={() => edit({ offset:[0,0,0], radius:DEFAULT_PULL_RADIUS })}><RotateCcw size={11}/>复位此点</button>
        <button type="button" className={button + ' inline-flex items-center gap-1 text-red-700'}
          onClick={remove}><Trash2 size={11}/>删除此点</button>
      </div>
    </>}
  </section>;
}
