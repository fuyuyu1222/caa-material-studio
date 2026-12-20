import { useEffect, useRef, useState } from 'react';
import { Box, FileUp, LampDesk, LoaderCircle, X } from 'lucide-react';
import { disposeXRAsset, importXRAssetFiles } from './assetAdapter';
import { MODEL_ACCEPT, type ModelImportSettings } from './modelMeshes';
import type { ImportedModel } from './liveSyncClient';

export function ModelImportDialog({ initialFiles, onClose, onImport, syncing }: {
  initialFiles: File[];
  onClose: () => void;
  onImport: (model: ImportedModel, summary: string) => void;
  syncing: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [settings, setSettings] = useState<ModelImportSettings>({ fitDeskMeters: 0.36 });
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const ticket = useRef(0);
  async function load(files: File[], demo = false) {
    if (busy || (!files.length && !demo)) return;
    const id = ++ticket.current;
    setBusy(true);
    setError('');
    try {
      if (demo) {
        const response = await fetch('./models/studio-lamp.glb');
        if (!response.ok) throw new Error('台灯示例加载失败。');
        files = [new File([await response.blob()], '工作台灯.glb')];
      }
      const { asset, summary } = await importXRAssetFiles(files, demo ? {} : settings);
      if (id !== ticket.current) return disposeXRAsset(asset);
      onImport({ asset, files }, summary);
    } catch (e) {
      if (id === ticket.current) {
        setError(e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) ? e.message
          : '无法读取模型。请检查网格和关联文件，或重新导出为未压缩的 GLB。');
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const timer = window.setTimeout(() => void load(initialFiles), 0);
    return () => { window.clearTimeout(timer); ticket.current++; el.close(); };
  }, []);

  const select = 'mt-1.5 h-9 w-full rounded border border-swiss-line bg-white px-1.5 text-xs font-semibold text-swiss-ink';
  return (
    <dialog ref={dialog} aria-labelledby="import-model-title" onCancel={onClose}
      className="w-[490px] max-w-[94vw] rounded-xl border border-swiss-line bg-white p-0 text-swiss-ink shadow-2xl backdrop:bg-slate-950/35 backdrop:backdrop-blur-sm"
      onDragOver={e => { e.preventDefault(); setDrag(true); }}
      onDragLeave={() => setDrag(false)}
      onDrop={e => { e.preventDefault(); setDrag(false); void load(Array.from(e.dataTransfer.files)); }}>
      <div className="flex items-center justify-between border-b border-swiss-line px-5 py-4">
        <h2 id="import-model-title" className="flex items-center gap-2 text-base font-bold">
          <Box className="h-5 w-5 text-swiss-cobalt" />导入模型到虚拟装配台
        </h2>
        <button type="button" aria-label="关闭导入" className="rounded p-1 hover:bg-swiss-paper" onClick={onClose}><X className="h-4 w-4" /></button>
      </div>
      <fieldset disabled={busy} className="min-w-0 space-y-4 p-5 text-xs">
        <input ref={picker} type="file" accept={MODEL_ACCEPT} multiple className="hidden"
          onChange={e => { void load(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
        <button type="button" onClick={() => picker.current?.click()}
          className={'flex w-full flex-col items-center gap-2 rounded-lg border border-dashed px-3 py-6 transition hover:bg-swiss-cobaltSoft ' +
            (drag ? 'border-swiss-cobalt bg-swiss-cobaltSoft' : 'border-swiss-cobalt/50 bg-swiss-cobaltSoft/40')}>
          {busy ? <LoaderCircle className="h-6 w-6 animate-spin text-swiss-cobalt" /> : <FileUp className="h-6 w-6 text-swiss-cobalt" />}
          <strong className="text-sm text-swiss-cobalt" role="status">{busy ? '正在识别零件…' : '选择文件或拖到这里'}</strong>
          <span className="font-mono text-[11px] text-swiss-muted">STEP / STP · GLB / glTF · OBJ · STL · XR JSON</span>
        </button>
        {error && <p role="alert" className="rounded bg-red-50 p-2 text-red-800">{error}</p>}
        <div className="grid grid-cols-[1.35fr_1fr_1fr] gap-2 text-swiss-muted">
          <label>拆分方式
            <select value={settings.split ?? 'auto'} className={select}
              onChange={e => setSettings({ ...settings, split: e.target.value as ModelImportSettings['split'] })}>
              <option value="auto">自动识别</option><option value="objects">保留原对象</option><option value="shells">按独立网格</option>
            </select>
          </label>
          <label>模型单位
            <select className={select} value={settings.unit ?? ''}
              title="默认：GLB/glTF 按米，OBJ/STL/STEP 按毫米；若 GLB 导出时单位不对，可手动改选。"
              onChange={e => setSettings({ ...settings, unit: (e.target.value || undefined) as ModelImportSettings['unit'] })}>
              <option value="">自动（默认）</option><option value="mm">毫米 mm</option><option value="cm">厘米 cm</option><option value="m">米 m</option>
            </select>
          </label>
          <label>向上轴
            <select aria-label="向上轴" title="用于 STEP、OBJ 和 STL。GLB 与 glTF 固定 Y 向上。" className={select} value={settings.up ?? ''}
              onChange={e => setSettings({ ...settings, up: (e.target.value || undefined) as ModelImportSettings['up'] })}>
              <option value="">默认朝向</option><option value="Z">Z 向上</option><option value="Y">Y 向上</option>
            </select>
          </label>
        </div>
        <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-swiss-line bg-swiss-paper/70 px-3 py-2 text-swiss-ink">
          <input type="checkbox" className="h-4 w-4 accent-swiss-cobalt"
            checked={Boolean(settings.fitDeskMeters)}
            onChange={e => setSettings({ ...settings, fitDeskMeters: e.target.checked ? 0.36 : undefined })} />
          <span className="leading-snug">
            <strong>自动适配桌面尺寸</strong>
            <span className="ml-1 text-swiss-muted">（大于 65 cm 或小于 3 cm 时自动缩放到约 36 cm 并贴地，正常桌面模型保持 1:1）</span>
          </span>
        </label>
        <div className="space-y-1 leading-relaxed text-swiss-muted">
          <p>推荐使用保留零件的 STEP 装配体或 GLB。多份 STL 请按同一装配原点导出后一起选择。glTF 请同时选择配套 BIN。</p>
          <p>{settings.split === 'objects' ? '每个实体、模型对象或 STL 文件作为一件，保留内部细节。'
            : settings.split === 'shells' ? '逐个对象拆出不相连的网格，装饰细节也可能分开。'
            : '优先保留原对象。只有一个网格时尝试拆出不相连的部分，已融合的实体会保持整体。'}</p>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-swiss-line pt-3">
          <span className="text-[11px] text-swiss-muted">{syncing ? '本地解析 · 已开启 PICO 自动同步' : '浏览器本地解析 · 最大 100 MB'}</span>
          <button type="button" className="inline-flex items-center gap-1.5 rounded border border-swiss-line px-3 py-2 font-semibold hover:border-swiss-cobalt hover:text-swiss-cobalt"
            onClick={() => void load([], true)}><LampDesk className="h-4 w-4" />试拆台灯 · 7 件</button>
        </div>
      </fieldset>
    </dialog>
  );
}
