import { useEffect, useId, useRef, useState } from 'react';
import { Eye, EyeOff, LoaderCircle, X } from 'lucide-react';
import { testDeepSeekConnection } from '../ai/deepseek';
import type { DeepSeekAuthMode, DeepSeekSettings } from '../types/design';
import type { DeepSeekModalProps } from '../types/ui';

const defaultUrl = 'https://api.deepseek.com';
const inputStyle = 'mt-1.5 w-full rounded-md border border-swiss-line bg-white px-3 py-2.5 text-sm outline-none focus:border-swiss-cobalt';
const secondary = 'rounded-md border border-swiss-line bg-white px-3 py-2 text-sm hover:bg-swiss-subtle disabled:opacity-50';

function SettingsDialog({ settings, onSave, onClose }: DeepSeekModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [draft, setDraft] = useState<DeepSeekSettings>({
    ...settings,
    mode: settings.mode || 'passcode',
    passcode: settings.passcode || '',
    baseUrl: settings.baseUrl || defaultUrl,
  });
  const [visible, setVisible] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const testVersion = useRef(0);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      testVersion.current++;
      element?.close();
    };
  }, []);

  function update(patch: Partial<DeepSeekSettings>) {
    testVersion.current++;
    setTesting(false);
    setResult(null);
    setDraft(previous => ({ ...previous, ...patch }));
  }

  function currentSettings(): DeepSeekSettings {
    return {
      ...draft,
      passcode: draft.passcode.trim(),
      apiKey: draft.apiKey.trim(),
      baseUrl: draft.baseUrl.trim() || defaultUrl,
    };
  }

  async function test() {
    const version = ++testVersion.current;
    setTesting(true);
    setResult(null);
    try {
      const response = await testDeepSeekConnection(currentSettings());
      if (version === testVersion.current) setResult(response);
    } catch {
      if (version === testVersion.current) setResult({ ok: false, message: '连接测试失败，请检查网络和配置后重试。' });
    } finally {
      if (version === testVersion.current) setTesting(false);
    }
  }

  const modeTabs: Array<{ id: DeepSeekAuthMode; label: string }> = [
    { id: 'passcode', label: '课程口令（推荐）' },
    { id: 'custom', label: '自备 API Key' },
  ];

  return (
    <dialog ref={dialog} onClick={e => { if (e.target === dialog.current) onClose(); }} aria-labelledby={titleId} onCancel={e => { e.preventDefault(); onClose(); }}
      className="m-auto max-h-[90dvh] w-[430px] max-w-[calc(100%-2rem)] overflow-y-auto rounded-xl border border-swiss-line bg-swiss-paper p-0 font-sans text-swiss-ink shadow-xl backdrop:bg-black/25">
      <header className="flex items-center justify-between border-b border-swiss-line px-5 py-4">
        <h2 id={titleId} className="text-xl font-semibold tracking-tight">DeepSeek 设置</h2>
        <button onClick={onClose} aria-label="关闭设置" className="rounded p-2 text-swiss-muted hover:bg-swiss-subtle"><X size={17} /></button>
      </header>
      <form onSubmit={e => { e.preventDefault(); onSave(currentSettings()); }}>
        <div className="space-y-4 p-5">
          <div role="tablist" aria-label="连接方式" className="grid grid-cols-2 gap-1 rounded-lg border border-swiss-line bg-white p-1">
            {modeTabs.map(tab => (
              <button key={tab.id} type="button" role="tab" aria-selected={draft.mode === tab.id}
                onClick={() => { setVisible(false); update({ mode: tab.id }); }}
                className={'rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ' + (
                  draft.mode === tab.id ? 'bg-swiss-cobalt text-white' : 'text-swiss-muted hover:bg-swiss-subtle hover:text-swiss-ink'
                )}>
                {tab.label}
              </button>
            ))}
          </div>

          {draft.mode === 'passcode' ? (
            <div>
              <label htmlFor={titleId + '-passcode'} className="text-xs font-semibold">课程访问口令 / Access Passcode</label>
              <div className="relative">
                <input id={titleId + '-passcode'} type={visible ? 'text' : 'password'} autoComplete="off" spellCheck={false}
                  value={draft.passcode} onChange={e => update({ passcode: e.target.value })} placeholder="输入老师提供的访问口令（留空用离线引擎）" className={inputStyle + ' pr-11'} />
                <button type="button" onClick={() => setVisible(!visible)} aria-label={visible ? '隐藏口令' : '显示口令'}
                  className="absolute inset-y-0 right-1 mt-1.5 px-2 text-swiss-muted">
                  {visible ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
          ) : (
            <div>
              <label htmlFor={titleId + '-key'} className="text-xs font-semibold">DeepSeek API Key</label>
              <div className="relative">
                <input id={titleId + '-key'} type={visible ? 'text' : 'password'} autoComplete="off" spellCheck={false}
                  value={draft.apiKey} onChange={e => update({ apiKey: e.target.value })} placeholder="留空使用离线引擎" className={inputStyle + ' pr-11'} />
                <button type="button" onClick={() => setVisible(!visible)} aria-label={visible ? '隐藏 API Key' : '显示 API Key'}
                  className="absolute inset-y-0 right-1 mt-1.5 px-2 text-swiss-muted">
                  {visible ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>
          )}

          <label className="block text-xs font-semibold">模型 / Model
            <select value={draft.model} onChange={e => update({ model: e.target.value as DeepSeekSettings['model'] })} className={inputStyle + ' font-normal'}>
              <option value="deepseek-chat">deepseek-chat · 推荐快速对话</option>
              <option value="deepseek-reasoner">deepseek-reasoner · 深度结构推演</option>
            </select>
          </label>

          {draft.mode === 'custom' && (
            <label className="block text-xs font-semibold">Base URL
              <input type="url" value={draft.baseUrl} placeholder={defaultUrl} spellCheck={false} onChange={e => update({ baseUrl: e.target.value })}
                className={inputStyle + ' font-mono font-normal'} />
            </label>
          )}

          <p className="rounded-md border border-swiss-line bg-white p-3 text-xs leading-relaxed text-swiss-muted">
            {draft.mode === 'passcode'
              ? '输入课程口令即可直接使用站点提供的 DeepSeek 云端额度，API Key 仅保存在服务器不会泄露；留空时也可使用内置离线引擎。'
              : '自备 API Key 仅保存在当前浏览器本地；未填 Key 时也可使用内置离线自然语言引擎流畅调参。'}
          </p>

          <div role="status" aria-live="polite" className="text-xs">
            {testing && <span className="flex items-center gap-2"><LoaderCircle size={14} className="motion-safe:animate-spin" />正在测试连接…</span>}
            {result && <span className={result.ok ? 'text-green-800' : 'text-red-700'}>{result.ok ? '测试通过' : '测试未通过'} · {result.message}</span>}
          </div>
        </div>
        <footer className="flex items-center gap-2 border-t border-swiss-line px-5 py-4">
          <button type="button" disabled={testing} onClick={() => void test()} className={secondary + ' mr-auto'}>测试连接</button>
          <button type="button" onClick={onClose} className={secondary}>取消</button>
          <button type="submit" className="rounded-md bg-swiss-cobalt px-4 py-2 text-sm font-medium text-white hover:bg-swiss-cobaltHover">保存配置</button>
        </footer>
      </form>
    </dialog>
  );
}

export function DeepSeekModal(props: DeepSeekModalProps) {
  return props.open ? <SettingsDialog {...props} /> : null;
}
