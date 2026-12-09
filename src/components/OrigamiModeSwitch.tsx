import { useEffect, useRef } from 'react';
import type { OrigamiAssemblyMode } from '../types/design';

const presentations = [
  ['surface', '三大曲面', '按曲面自动生成'],
  ['snap', '逐个吸附', '点选端口逐个拼接'],
] as const;

const button = 'whitespace-nowrap rounded px-2 py-1 font-semibold ';
const active = 'bg-swiss-cobalt text-white';
const neutral = 'text-swiss-muted hover:bg-swiss-subtle';
const composedAccent = 'border-swiss-cobalt/40 bg-swiss-cobaltSoft text-swiss-cobalt';

export function OrigamiModeSwitch({ mode = 'single', change, variant = 'panel' }: {
  mode?: OrigamiAssemblyMode;
  change: (mode: OrigamiAssemblyMode) => void;
  variant?: 'panel' | 'toolbar';
}) {
  const lastComposed = useRef<'surface' | 'snap'>('surface');
  useEffect(() => {
    if (mode === 'surface' || mode === 'snap') lastComposed.current = mode;
  }, [mode]);

  const composed = mode !== 'single';
  const panel = variant === 'panel';
  const heading = composed ? '当前呈现方式（二选一）' : '组合呈现方式（二选一）';
  const singleButton = <button type="button" aria-pressed={!composed}
    className={button + (composed ? neutral : active)} onClick={() => change('single')}>① 单元与连接</button>;
  const inactivePresentation = panel
    ? 'border-swiss-line bg-white text-swiss-ink hover:border-swiss-cobalt'
    : (composed ? 'bg-white/75 text-swiss-ink hover:bg-white' : neutral);
  const choices = presentations.map(([id, label, description]) => (
    <button key={id} type="button" aria-pressed={mode === id} onClick={() => change(id)}
      className={button + (panel ? 'border ' : '') +
        (mode === id ? 'border-swiss-cobalt ' + active : inactivePresentation)}>
      {label}
      {panel && <span className="block text-[9.5px] font-normal opacity-80">{description}</span>}
    </button>
  ));

  if (!panel) return <div role="group" aria-label="折纸装配阶段" className="flex items-center text-[11px]">
    {singleButton}
    <span aria-hidden="true" className="mx-1 h-5 w-px bg-swiss-line" />
    <div role="group" aria-label="② 组合" className={'flex items-center gap-1 rounded border px-1.5 py-0.5 ' +
      (composed ? composedAccent : 'border-transparent bg-swiss-subtle text-swiss-muted')}>
      <span className="whitespace-nowrap px-1 text-[10px] font-semibold">② 组合</span>
      {choices}
    </div>
  </div>;

  return <div role="group" aria-label="折纸装配阶段" className="space-y-1 text-[11px]">
    <div className="grid grid-cols-2 gap-1 rounded border border-swiss-line bg-white p-1">
      {singleButton}
      <button type="button" aria-pressed={composed} onClick={() => change(lastComposed.current)}
        className={button + 'border ' + (composed ? composedAccent : 'border-transparent ' + neutral)}>② 组合呈现</button>
    </div>
    <div role="group" aria-label={heading} className={'ml-3 rounded border bg-swiss-paper/90 p-1.5 ' +
      (composed ? 'border-swiss-cobalt/40 border-l-2 border-l-swiss-cobalt' : 'border-swiss-line')}>
      <div className={'mb-1 text-[10px] font-semibold ' + (composed ? 'text-swiss-cobalt' : 'text-swiss-muted')}>{heading}</div>
      <div className="grid grid-cols-2 gap-1">{choices}</div>
    </div>
  </div>;
}
