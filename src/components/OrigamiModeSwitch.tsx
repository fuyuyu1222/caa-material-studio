import type { OrigamiAssemblyMode } from '../types/design';

const modes = [
  ['single', '① 单元与连接'], ['surface', '② 三大曲面'], ['snap', '③ 逐个吸附'],
] as const;

export function OrigamiModeSwitch({ mode = 'single', change }: {
  mode?: OrigamiAssemblyMode;
  change: (mode: OrigamiAssemblyMode) => void;
}) {
  return <div role="group" aria-label="折纸装配阶段" className="flex items-center gap-0.5 text-[11px]">
    {modes.map(([id, label]) => <button key={id} type="button" aria-pressed={id === mode}
      className={'flex-1 whitespace-nowrap rounded px-2 py-1 font-semibold ' +
        (id === mode ? 'bg-swiss-cobalt text-white' : 'text-swiss-muted hover:bg-swiss-subtle')}
      onClick={() => change(id)}>{label}</button>)}
  </div>;
}
