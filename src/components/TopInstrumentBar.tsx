import { FileUp, Glasses, Layers } from 'lucide-react';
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
    <header className="flex min-h-[60px] shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-2 border-b border-swiss-line bg-swiss-paper px-3 py-2 text-swiss-ink">
      <div className="contents items-center gap-2 md:flex md:flex-wrap 2xl:gap-4">
        <div>
          <h1 className="flex items-baseline gap-2 whitespace-nowrap">
            <span className="text-xl font-black tracking-tight">材料探索</span>
            <span className="hidden text-base font-semibold tracking-tight text-swiss-ink/[.85] min-[1360px]:inline">/ MATERIAL STUDIO</span>
          </h1>
          <p className="hidden text-[10px] tracking-wider text-swiss-muted md:block">中国美院 · 参数化与片材实验</p>
        </div>

        {/* Phase 1 / Phase 2 Mode Switcher */}
        <nav
          aria-label="工作坊阶段切换"
          className="inline-flex items-center rounded-md border border-swiss-line bg-white p-0.5 shadow-sm max-md:order-last max-md:w-full max-md:justify-center max-md:[&>button]:flex-1 max-md:[&>button]:justify-center max-md:[&>button]:px-1"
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
        <button type="button" onClick={props.onImportModel} className={button + ' border-swiss-cobalt/30 bg-swiss-cobaltSoft text-swiss-cobalt hover:border-swiss-cobalt'}
          title="导入 STEP、GLB、OBJ、STL 等文件，进入虚拟装配台">
          <FileUp className="h-3.5 w-3.5" />导入模型
        </button>
      </div>

      {props.importedTitle !== undefined ? (
        <div className="flex min-w-0 items-center gap-3">
          <span className="hidden max-w-52 truncate text-xs font-semibold md:inline" title={props.importedTitle}>{props.importedTitle}</span>
          <button type="button" className={secondary} onClick={props.onExportGLB} disabled={props.isExportingGLB}
            title="按原始装配位置保存独立零件，不包含临时移动与材质预览">
            {props.isExportingGLB ? '正在生成…' : '导出装配 GLB'}
          </button>
        </div>
      ) : <>
      <label className="flex items-center gap-2 text-xs">
        <span className="font-semibold max-2xl:sr-only">快速案例</span>
        <select className="h-8 max-w-32 rounded border border-swiss-line bg-white px-2 2xl:max-w-44" value=""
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
        <button type="button" onClick={props.onOpenBlueprint} className={secondary} title="打开 1:1 激光切割图纸">
          切割图纸 ({props.output.parts2D.length})
        </button>
        <button type="button" onClick={props.onExportDXF} className={button + ' border-swiss-cobalt bg-swiss-cobalt text-white hover:bg-swiss-cobaltHover'}>DXF</button>
        <button type="button" onClick={props.onExportSVG} className={secondary}>SVG</button>
        <button type="button" onClick={props.onExportAI} disabled={!props.output.nestedLayout.sheetCount}
          className={secondary + ' disabled:opacity-40'} title="导出第一张板的 Adobe Illustrator 图纸（.ai）">AI</button>
        <button type="button" onClick={props.onExportGLB} disabled={props.isExportingGLB} aria-busy={props.isExportingGLB} className={secondary + ' disabled:cursor-wait'}>
          {props.isExportingGLB && <span aria-hidden="true" className="h-3 w-3 animate-spin rounded-full border-2 border-swiss-line border-t-swiss-cobalt" />}
          GLB
        </button>
        <button type="button" onClick={props.onExportXRJson} className={secondary}>XR JSON</button>
      </div>
      </>}
    </header>
  );
}
