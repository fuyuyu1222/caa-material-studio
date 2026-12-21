import { useLayoutEffect, useRef, useState } from 'react';
import { Keyboard, LoaderCircle, FileUp, Glasses, Layers, Undo2, Redo2 } from 'lucide-react';
import { isDeepSeekConfigured } from '../ai/deepseek';
import { WORKSHOP_RECIPES } from '../data/presets';
import type { TopInstrumentBarProps } from '../types/ui';

export function TopInstrumentBar(props: TopInstrumentBarProps) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const { sheetCount, overflowParts } = props.output.nestedLayout;
  useLayoutEffect(() => {
    // Handle Escape before the viewport's window capture shortcuts.
    const expanded = () => menu.current?.querySelector('button[aria-expanded="true"]');
    function outside(e: PointerEvent) {
      if (expanded() && !menu.current?.contains(e.target as Node)) setOpen(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && expanded()) {
        e.stopImmediatePropagation();
        setOpen(false);
        menu.current?.querySelector('button')?.focus();
      }
    }
    document.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', escape, true);
    };
  }, []);
  const configured = isDeepSeekConfigured(props.deepseekSettings);
  const statusLabel = !configured
    ? '离线'
    : props.deepseekSettings.mode === 'passcode'
      ? '口令已解锁'
      : '已配置';
  const button = 'inline-flex h-8 items-center justify-center gap-1.5 rounded border px-2.5 text-xs font-semibold';
  const secondary = button + ' border-swiss-line bg-white hover:border-swiss-cobalt hover:text-swiss-cobalt';

  return (
    <header className="relative z-[50] flex min-h-[60px] shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-2 border-b border-swiss-line bg-swiss-paper px-3 py-2 text-swiss-ink">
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

      {props.activePhase === 'phase2' && props.importedTitle !== undefined ? (
        <div className="flex min-w-0 items-center gap-3">
          <span className="hidden max-w-52 truncate text-xs font-semibold md:inline" title={props.importedTitle}>{props.importedTitle}</span>
          <button type="button" className={secondary} onClick={props.onExportGLB} disabled={props.isExportingGLB}
            title="按原始装配位置保存独立零件，不包含临时移动与材质预览">
            {props.isExportingGLB ? '正在生成…' : '导出装配 GLB'}
          </button>
        </div>
      ) : <>
      {props.activePhase === 'phase1' && props.importedTitle === undefined && <>
        <button type="button" title="快捷键指南 (?)" aria-label="快捷键指南" className={secondary} onClick={props.onOpenShortcuts}>
          <Keyboard size={15}/>?
        </button>
        <button type="button" title="撤销 (⌘Z)" aria-label="撤销" disabled={!props.canUndo}
          className={secondary + ' disabled:opacity-40'} onClick={props.onUndo}><Undo2 size={16}/></button>
        <button type="button" title="重做 (⌘⇧Z)" aria-label="重做" disabled={!props.canRedo}
          className={secondary + ' disabled:opacity-40'} onClick={props.onRedo}><Redo2 size={16}/></button>
      </>}
      <label className="flex items-center gap-2 text-xs">
        <span className="font-semibold">案例</span>
        <select className="h-8 max-w-32 rounded border border-swiss-line bg-white px-2 2xl:max-w-44" value=""
          onChange={event => {
            const recipe = WORKSHOP_RECIPES.find(item => item.title === event.target.value);
            if (recipe) props.onSelectRecipe(structuredClone(recipe));
          }}>
          <option value="" disabled>选择案例…</option>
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
          切割图纸 ({props.output.parts2D.length}件 · {sheetCount}板)
          {!!overflowParts.length && <span className="h-2 w-2 rounded-full bg-amber-500" aria-label="有超板幅零件" />}
        </button>
        <div ref={menu} className="relative max-sm:static" onBlur={e => {
          if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
        }}>
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
            className={button + ' border-swiss-cobalt bg-swiss-cobalt text-white'}>
            {props.isExportingGLB && <LoaderCircle size={14} className="animate-spin" />}导出 ▾
          </button>
          {open && <div className="absolute right-0 max-sm:right-2 max-sm:top-full z-[80] mt-2 grid max-h-[60dvh] w-72 max-w-[90vw] gap-2 overflow-auto rounded-md border border-swiss-line bg-white p-3 text-xs shadow-xl"
            onClick={e => { if ((e.target as Element).closest('button')) setOpen(false); }}>
            {!!overflowParts.length && <p className="rounded bg-amber-100 p-2 text-amber-900">有 {overflowParts.length} 件超出板幅未排入</p>}
            <strong>激光图纸 (1:1 mm)</strong>
            {sheetCount > 1 && <>
              <p className="text-swiss-muted">导出全部 {sheetCount} 张板 (ZIP)</p>
              <div className="grid grid-cols-3 gap-1">
                <button className={secondary + ' !px-0'} onClick={props.exportAllDXF}>DXF (全部)</button>
                <button className={secondary + ' !px-0'} onClick={props.exportAllSVG}>SVG (全部)</button>
                <button className={secondary + ' !px-0'} onClick={props.exportAllAI}>.AI (全部)</button>
              </div>
              <p className="text-swiss-muted">仅第 1 张板</p>
            </>}
            {!sheetCount && <p className="text-swiss-muted">暂无可排版零件</p>}
            <fieldset disabled={!sheetCount} className={'grid gap-1 disabled:opacity-50 ' + (sheetCount > 1 ? 'grid-cols-3' : '')}>
              <button className={secondary} onClick={() => props.onExportDXF()}>{sheetCount > 1 ? 'DXF' : 'DXF (.dxf)'}</button>
              <button className={secondary} onClick={() => props.onExportSVG()}>{sheetCount > 1 ? 'SVG' : 'SVG (.svg)'}</button>
              <button className={secondary} onClick={() => props.onExportAI()}>{sheetCount > 1 ? '.AI' : 'Illustrator (.ai)'}</button>
            </fieldset>
            <strong className="border-t pt-2">三维与 XR</strong>
            <button disabled={props.isExportingGLB} className={secondary} onClick={props.onExportGLB}>
              {props.isExportingGLB && <LoaderCircle size={14} className="animate-spin" />}三维模型 (.glb)
            </button>
            <button className={secondary} onClick={props.onExportXRJson}>XR 清单 (.json)</button>
          </div>}
        </div>
      </div>
      </>}
    </header>
  );
}
