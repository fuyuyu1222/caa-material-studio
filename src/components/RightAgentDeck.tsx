import { useEffect, useMemo, useRef, useState } from 'react';
import { PanelRightClose, ArrowUp, BookmarkPlus, LoaderCircle, Settings2, Trash2 } from 'lucide-react';
import { DEEPSEEK_PROMPT_CHIPS, isDeepSeekConfigured } from '../ai/deepseek';
import { unitModeName } from './UnitModelStage';
import { ribbonArchName, pullCutName, KERF_PATTERN_PRESETS, ORIGAMI_PATTERN_PRESETS, ORIGAMI_SURFACE_NAMES, MATERIAL_PRESETS, SURFACE_PRESETS } from '../data/presets';
import { getImportMessages, subscribeImportMessages } from '../engine/importCheck';
import type { AgentMessage, DesignVariantProposal, ImportCheckReport, ImportCheckSeverity } from '../types/design';
import type { RightAgentDeckProps } from '../types/ui';

const primary = 'rounded-md bg-swiss-cobalt px-3 py-2 text-xs font-medium text-white hover:bg-swiss-cobaltHover';
const outline = 'rounded-md border border-swiss-line bg-white px-2 py-1.5 text-xs hover:border-swiss-lineStrong hover:bg-swiss-subtle';
const unitModelPrompts = ['单元铺莫比乌斯环', '单元铺马鞍面', '单元交错动网', '单元连动链', '单元辐射环', '单元逐个搭接', '对比3种单元构成方案']
  .map(prompt => ({ label: prompt, prompt }));
const origamiPrompts = ['用折纸铺满莫比乌斯环', '按连接点生成马鞍面', '再吸附 3 个模块', '对比折纸三大曲面方案']
  .map(prompt => ({ label: prompt, prompt }));
const kerfPrompts = ['弯板加连接点','四角连接点','铰接网','铰接链','辐射环','转大一点','反向转动','对比3种铰接方案']
  .map(prompt => ({ label: prompt, prompt }));
const pullCutPrompts = ['双片外圈对接','外圈穿线孔径 2 mm，孔距 12 mm','怎样添加控制点？','拉高一点','加扭转','六边形拉花','花瓣拉花','螺旋拉花','拉花交错动网','拉花辐射环','拉花逐个搭接','对比3种拉花方案']
  .map(prompt => ({ label: prompt, prompt }));
const ribbonPrompts = ['螺旋拱筒','波浪花环','层叠拱壳','连续螺旋波带','加多层数','加大波幅','加长错位','订书钉条带','对比三种弯带叠拱']
  .map(prompt => ({label:prompt,prompt}));
const moduleNames = { ribbonArch: '弯带叠拱', unitModel: '单元构成', pullCut: '拉花成型', kirigami: '切割折叠', interlocking: '开槽插接', weaving: '条带编织', selfLock: '自锁拼片', origami: '折纸成型', kerfBend: '切缝弯板' };
const levels = { stable: '稳定', marginal: '临界', unstable: '不稳定' };
const levelColors = { stable: 'text-green-800 bg-green-50', marginal: 'text-amber-800 bg-amber-50', unstable: 'text-red-800 bg-red-50' };

const feedback: Record<ImportCheckSeverity, { icon: string; label: string; panel: string; ink: string }> = {
  pass: { icon: '✓', label: '检查通过', panel: 'border-emerald-200 bg-emerald-50 text-emerald-900', ink: 'text-emerald-700' },
  warn: { icon: '⚠', label: '发现可优化项', panel: 'border-amber-200 bg-amber-50 text-amber-900', ink: 'text-amber-700' },
  error: { icon: '✕', label: '未通过检查', panel: 'border-red-200 bg-red-50 text-red-900', ink: 'text-red-700' },
};

function ImportCard({ report }: { report: ImportCheckReport }): JSX.Element {
  const tone = feedback[report.status];
  return (
    <article className="min-w-0 space-y-3 rounded-lg border border-swiss-line bg-white p-3 text-xs leading-relaxed">
      <header className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
        <span className="text-swiss-muted">文件自动检查 · {report.moduleLabel}</span>
        <span className={'rounded-full border px-2 py-0.5 ' + tone.panel}>{tone.icon} {tone.label}</span>
      </header>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="min-w-0 break-all font-semibold">{report.fileName}</span>
        <span className="rounded-full bg-swiss-subtle px-2 font-mono text-[10px]">{report.format}</span>
        {report.dimensionsMm && <span className="tabular-nums text-swiss-muted">{report.dimensionsMm}</span>}
      </div>
      <div>
        <h3 className="text-[13px] font-semibold">{report.headline}</h3>
        <p>{report.summary}</p>
      </div>
      {!!report.layers.length && <section>
        <h4 className="mb-1 font-semibold">图层 / 结构识别</h4>
        <ul className="flex flex-wrap gap-1">
          {report.layers.map((layer, i) => (
            <li key={i} title={layer.color} className={'max-w-full break-all rounded border px-1.5 py-0.5 text-[11px] ' + feedback[layer.status].panel}>
              {layer.name} · {layer.role} ({layer.count})
            </li>
          ))}
        </ul>
      </section>}
      <section>
        <h4 className="mb-1 font-semibold">检查明细</h4>
        <ul className="space-y-1.5">
          {report.checks.map(item => (
            <li key={item.label} className="flex gap-1.5">
              <span className={'w-3 shrink-0 font-semibold ' + feedback[item.status].ink}>{feedback[item.status].icon}</span>
              <div className="min-w-0 break-words">
                <strong className="font-medium">{item.label}</strong>
                <p className="text-swiss-muted">{item.detail}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>
      {!!report.suggestions.length && <section className={'rounded-md border p-2 ' + tone.panel}>
        <h4 className="mb-1 font-semibold">{report.status === 'pass' ? '使用建议' : '修改意见'}</h4>
        <ol className="list-decimal space-y-1 break-words pl-4">
          {report.suggestions.map((tip, i) => <li key={i}>{tip}</li>)}
        </ol>
      </section>}
    </article>
  );
}

function MessageCard({ message, apply, retry, defer, busy }: {
  retry: (prompt: string) => void;
  defer: (message: AgentMessage) => void;
  busy: boolean;
  message: AgentMessage; apply: (v: DesignVariantProposal) => void }) {
  if (message.importReport) return <ImportCard report={message.importReport} />;
  const assistant = message.role === 'assistant';
  return (
    <article className={'space-y-2 rounded-lg p-3 text-[13px] leading-relaxed ' + (assistant
      ? 'border border-swiss-line bg-white' : 'ml-8 bg-swiss-cobaltSoft')}>
      <div className="text-[10px] font-semibold tracking-wide text-swiss-muted">
        {assistant ? (message.engineSource === 'local' ? '离线助手' : 'AI 助手') : '你'}
      </div>
      <p className="whitespace-pre-wrap break-words">{message.content}</p>
      {message.deferredPatch && <div className="mt-2 rounded bg-amber-50 p-2 text-amber-900">
        等待期间你已修改当前设计，未自动覆盖
        <button className="block font-semibold underline" onClick={() => defer(message)}>仍应用此修改</button>
      </div>}
      {message.retryPrompt && <button disabled={busy} className="mt-2 font-semibold underline disabled:opacity-40"
        onClick={() => retry(message.retryPrompt!)}>重试</button>}
      {assistant && !message.deferredPatch && message.appliedSummary && (
        <span className="inline-block rounded bg-swiss-cobaltSoft px-2 py-1 text-xs text-swiss-cobalt">
          已更新 · {message.appliedSummary}
        </span>
      )}
      {assistant && !!message.craftAdvice?.length && (
        <details className="rounded border border-amber-200 bg-amber-50/60 px-2 py-1.5 text-xs leading-relaxed">
          <summary className="cursor-pointer font-medium text-amber-900">制作建议</summary>
          <ul className="mt-1 list-disc space-y-1 pl-4">{message.craftAdvice.map((tip, i) => <li key={i}>{tip}</li>)}</ul>
        </details>
      )}
      {assistant && !!message.variants?.length && (
        <div className="grid grid-cols-2 gap-2">
          {message.variants.map((v, i) => (
            <section key={i} className="flex min-w-0 flex-col gap-2 rounded-md border border-swiss-line p-2">
              <h3 className="font-semibold">{v.name}</h3>
              <p className="flex-1 text-xs leading-relaxed text-swiss-muted">{v.tagline}</p>
              <button className={primary} onClick={() => apply(v)}>应用此方案</button>
            </section>
          ))}
        </div>
      )}
    </article>
  );
}

export function RightAgentDeck(props: RightAgentDeckProps) {
  const { messages, snapshots, isThinking, output } = props;
  const { tab, setTab, draft, setDraft } = props;
  const [importMessages, setImportMessages] = useState<AgentMessage[]>(() => getImportMessages());
  const previousImports = useRef(importMessages);
  const allMessages = useMemo(() => [...messages, ...importMessages].sort((a, b) => a.timestamp - b.timestamp),
    [messages, importMessages]);
  const stream = useRef<HTMLDivElement>(null);
  const warnings = output.stability.craftWarnings;
  const live = isDeepSeekConfigured(props.deepseekSettings);

  useEffect(() => {
    const receive = (next: AgentMessage[]): void => {
      const previous = previousImports.current;
      // The oldest entry rolls off after 30 reports, so length alone is insufficient.
      if (next.length > previous.length || (next.length && next[next.length - 1] !== previous[previous.length - 1])) {
        setTab('chat');
      }
      previousImports.current = next;
      setImportMessages(next);
    };
    const unsubscribe = subscribeImportMessages(receive);
    receive(getImportMessages());
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (stream.current) stream.current.scrollTop = stream.current.scrollHeight;
  }, [allMessages, isThinking, tab]);

  function submit() {
    if (!isThinking && draft.trim()) {
      props.onSendMessage(draft.trim());
      setDraft('');
    }
  }

  return (
    <aside aria-label="AI 设计助手" className="flex h-full min-h-0 w-[340px] max-w-full max-lg:absolute max-lg:right-0 max-lg:z-40 shrink-0 flex-col overflow-hidden border-l border-swiss-line bg-swiss-paper font-sans text-swiss-ink">
      <header className="shrink-0 border-b border-swiss-line px-4 pt-4">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold tracking-tight">AI 设计助手</h2>
            <p className="mt-0.5 font-mono text-[9px] tracking-[.16em] text-swiss-muted">AI DESIGN ASSISTANT</p>
          </div>
          <button aria-label="收起 AI 助手" title="收起 AI 助手" className="rounded p-1 hover:bg-white" onClick={props.onCollapse}>
            <PanelRightClose size={16} />
          </button>
          <button onClick={props.onOpenDeepSeekSettings} title="打开 DeepSeek 设置" className="flex items-center gap-1 rounded-full border border-swiss-line bg-white px-2 py-1 text-[10px] hover:border-swiss-cobalt">
            <Settings2 size={12} className="text-swiss-cobalt" />{live ? 'DeepSeek 在线' : '离线模式'}
          </button>
        </div>
        <nav aria-label="助手面板" className="mt-3 flex items-center justify-between gap-2 text-xs">
          {(['chat', 'snapshots'] as const).map(item => (
            <button key={item} aria-pressed={tab === item} onClick={() => setTab(item)}
              className={'border-b-2 py-2.5 ' + (tab === item ? 'border-swiss-cobalt font-semibold text-swiss-cobalt' : 'border-transparent text-swiss-muted')}>
              {item === 'chat' ? '对话' : `历史记录 (${snapshots.length})`}
            </button>
          ))}
          <button onClick={props.onSaveSnapshot} className="flex items-center gap-1 whitespace-nowrap text-swiss-muted hover:text-swiss-cobalt"><BookmarkPlus size={13} />保存</button>
        </nav>
      </header>
      {tab === 'chat' ? <>
        <div ref={stream} role="log" aria-label="智能体对话" className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          {!allMessages.length && <p className="rounded-lg border border-swiss-line bg-white p-3 text-sm leading-relaxed">{props.state.module==='pullCut' ? '可以试试「同心圆拉花」或「拉高一点」，也可以在左侧导入自己的切割图纸。' : '想让曲面怎样变化？输入你的想法，或点选下方提示词。'}</p>}
          {allMessages.map(message => <MessageCard key={message.id} message={message} busy={isThinking} retry={props.onSendMessage} defer={props.onApplyDeferred} apply={props.onApplyVariant} />)}
          {isThinking && <p className="flex items-center gap-2 text-xs text-swiss-muted"><LoaderCircle size={14} className="motion-safe:animate-spin" />正在推演方案…<button className="font-semibold underline" onClick={props.onCancelAI}>停止</button></p>}
        </div>
        <footer className="max-h-[52%] shrink-0 space-y-2 overflow-y-auto border-t border-swiss-line p-3">
          <div aria-label="快捷提示词" className="flex flex-wrap gap-1">
            {(props.state.module === 'ribbonArch' ? ribbonPrompts : props.state.module === 'unitModel' ? unitModelPrompts : props.state.module === 'kerfBend' ? kerfPrompts : props.state.module === 'pullCut' ? pullCutPrompts : props.state.module === 'origami' ? origamiPrompts : DEEPSEEK_PROMPT_CHIPS).map(chip => <button key={chip.prompt} disabled={isThinking} onClick={() => props.onSendMessage(chip.prompt)}
              className="rounded-full border border-swiss-line bg-white px-2 py-1 text-[11px] hover:border-swiss-cobalt hover:text-swiss-cobalt disabled:opacity-50">{chip.label}</button>)}
          </div>
          {warnings.length > 0 && <details className="rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
            <summary className="cursor-pointer">工艺提醒 ({warnings.length}) · {output.stability.verdictZh}</summary>
            <ul className="mt-1 list-disc space-y-1 pl-4">{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
          </details>}
          <form onSubmit={e => { e.preventDefault(); submit(); }} className="flex items-end gap-2 rounded-lg border border-swiss-line bg-white p-2 focus-within:border-swiss-cobalt">
            <textarea aria-label="设计请求" rows={2} value={draft} disabled={isThinking} placeholder="描述你想探索的曲面或结构…"
              onChange={e => setDraft(e.target.value)} onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
                  e.preventDefault(); submit();
                }
              }} className="min-w-0 flex-1 resize-none bg-transparent p-1 text-sm outline-none" />
            <button type="submit" disabled={isThinking || !draft.trim()} aria-label="发送消息" className="grid h-8 w-8 place-items-center rounded-full bg-swiss-cobalt text-white disabled:opacity-45">
              {isThinking ? <LoaderCircle size={16} className="motion-safe:animate-spin" /> : <ArrowUp size={17} />}
            </button>
          </form>
        </footer>
      </> : (
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
          <button className={primary + ' w-full'} onClick={props.onSaveSnapshot}>保存当前设计快照</button>
          {!snapshots.length && <p className="text-xs text-swiss-muted">保存第一份快照，即可随时恢复这一版设计。</p>}
          {snapshots.map(s => (
            <article key={s.id} className="space-y-3 rounded-lg border border-swiss-line bg-white p-3">
              <div className="flex items-start justify-between gap-2">
                <h3 className="break-words text-sm font-semibold">{s.name}</h3>
                <span className={'shrink-0 rounded px-2 py-0.5 text-xs ' + levelColors[s.stabilityLevel]}>{levels[s.stabilityLevel]}</span>
              </div>
              <div className="flex flex-wrap gap-1 text-[11px]">
                {[
                  s.state.module === 'ribbonArch' ? ribbonArchName(s.state.ribbonArch) :
                  s.state.module === 'unitModel' ? unitModeName(s.state.unitModel, s.state.surface.type) :
                  s.state.module === 'pullCut' ? pullCutName(s.state.pullCut) : s.state.module === 'origami'
                    ? (s.state.origami.sourceMode === 'custom' ? s.state.origami.customPattern?.name : undefined) ?? ORIGAMI_PATTERN_PRESETS.find(p => p.id === s.state.origami.pattern)?.nameZh
                    : s.state.module === 'kerfBend'
                      ? (KERF_PATTERN_PRESETS.find(p => p.id === s.state.kerfBend.pattern)?.nameZh ?? '整板')
                      : SURFACE_PRESETS.find(p => p.type === s.state.surface.type)?.nameZh ?? s.state.surface.type,
                  ...(s.state.module === 'origami' && s.state.origami.assemblyMode === 'surface' ? [ORIGAMI_SURFACE_NAMES[s.state.surface.type]] : []),
                  ...(s.state.module === 'origami' && s.state.origami.assemblyMode === 'snap' ? [`${1 + (s.state.origami.snappedUnits?.length ?? 0)} 模块`] : []),
                  moduleNames[s.state.module], MATERIAL_PRESETS[s.state.material.id].nameZh].map(tag =>
                  <span key={tag} className="rounded bg-swiss-subtle px-1.5 py-0.5">{tag}</span>)}
              </div>
              <p className="font-mono text-[11px] text-swiss-muted">{new Date(s.createdAt).toLocaleString('zh-CN')} · {s.partCount} 件</p>
              <div className="flex items-center justify-between">
                <button className={outline} onClick={() => props.onRestoreSnapshot(s)}>恢复</button>
                <button className="p-2 text-swiss-muted hover:text-red-700" aria-label={`删除快照 ${s.name}`} onClick={() => props.onDeleteSnapshot(s.id)}><Trash2 size={14} /></button>
              </div>
            </article>
          ))}
        </div>
      )}
    </aside>
  );
}
