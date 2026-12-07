import { Glasses, Layers } from 'lucide-react';
import { isDeepSeekConfigured } from '../ai/deepseek';
import { WORKSHOP_RECIPES } from '../data/presets';
import type { TopInstrumentBarProps } from '../types/ui';

export function TopInstrumentBar(props: TopInstrumentBarProps) {
  const configured = isDeepSeekConfigured(props.deepseekSettings);
  const statusLabel = !configured
    ? '离线'
    : props.deepseekSettings.mode === 'passcode'
      ? '口令已解锁'
      : '已配置';
  const button = 'inline-flex h-8 items-center justify-center gap-1.5 rounded border px-2.5 text-xs font-semibold';
  const secondary = button + ' border-swiss-line bg-white hover:border-swiss-cobalt hover:text-swiss-cobalt';

  return (
    <header className="flex min-h-[60px] shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-swiss-line bg-swiss-paper px-4 py-2 text-swiss-ink">
      <div className="flex flex-wrap items-center gap-4">
        <div>
          <h1 className="flex items-baseline gap-2 whitespace-nowrap">
            <span className="text-xl font-black tracking-tight">材料探索</span>
            <span className="text-base font-semibold tracking-tight text-swiss-ink/[.85]">/ MATERIAL STUDIO</span>
          </h1>
          <p className="text-[10px] tracking-wider text-swiss-muted">中国美院 · 参数化与片材实验</p>
        </div>

        {/* Phase 1 / Phase 2 Mode Switcher */}
        <nav
          aria-label="工作坊阶段切换"
          className="inline-flex items-center rounded-md border border-swiss-line bg-white p-0.5 shadow-sm"
        >
          <button
            type="button"
            onClick={() => props.onChangePhase('phase1')}
            className={`inline-flex h-7 items-center gap-1.5 rounded px-2.5 text-xs font-semibold transition ${
              props.activePhase === 'phase1'
                ? 'bg-swiss-ink text-white'
                : 'text-swiss-muted hover:text-swiss-ink'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            Phase 1 · 参数化设计
          </button>
          <button
            type="button"
            onClick={() => props.onChangePhase('phase2')}
            className={`inline-flex h-7 items-center gap-1.5 rounded px-2.5 text-xs font-semibold transition ${
              props.activePhase === 'phase2'
                ? 'bg-swiss-cobalt text-white'
                : 'text-swiss-muted hover:text-swiss-cobalt'
            }`}
          >
            <Glasses className="h-3.5 w-3.5" />
            Phase 2 · XR 辅助搭建
          </button>
        </nav>
      </div>

      <label className="flex items-center gap-2 text-xs">
        <span className="font-semibold">工作坊案例预设</span>
        <select className="h-8 max-w-44 rounded border border-swiss-line bg-white px-2" value=""
          onChange={event => {
            const recipe = WORKSHOP_RECIPES.find(item => item.title === event.target.value);
            if (recipe) props.onSelectRecipe(structuredClone(recipe));
          }}>
          <option value="" disabled>{props.state.title || '选择案例'}</option>
          {WORKSHOP_RECIPES.map(recipe => <option key={recipe.title}>{recipe.title}</option>)}
        </select>
      </label>

      <div className="flex flex-wrap items-center gap-1.5">
        {props.activePhase === 'phase1' && (
          <button type="button" className={secondary + ' mr-1'} onClick={props.onOpenDeepSeekSettings} title="DeepSeek 设置">
            <span aria-hidden="true" className={'h-2 w-2 rounded-full ' + (configured ? 'bg-swiss-engrave' : 'bg-swiss-cobalt')} />
            DeepSeek · {statusLabel}
          </button>
        )}
        <button type="button" onClick={props.onOpenBlueprint} className={secondary} title="打开 1:1 激光切割展开图">
          2D 蓝图 ({props.output.parts2D.length})
        </button>
        <button type="button" onClick={props.onExportDXF} className={button + ' border-swiss-cobalt bg-swiss-cobalt text-white hover:bg-swiss-cobaltHover'}>DXF</button>
        <button type="button" onClick={props.onExportSVG} className={secondary}>SVG</button>
        <button type="button" onClick={props.onExportGLB} disabled={props.isExportingGLB} aria-busy={props.isExportingGLB} className={secondary + ' disabled:cursor-wait'}>
          {props.isExportingGLB && <span aria-hidden="true" className="h-3 w-3 animate-spin rounded-full border-2 border-swiss-line border-t-swiss-cobalt" />}
          GLB
        </button>
        <button type="button" onClick={props.onExportXRJson} className={secondary}>XR JSON</button>
      </div>
    </header>
  );
}
