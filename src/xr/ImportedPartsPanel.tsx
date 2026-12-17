import { useState } from 'react';
import { Check, Search } from 'lucide-react';
import type { XRAssemblyAsset, XRPartTransform } from './types';

export function ImportedPartsPanel({ asset, transforms, focused, onFocus, onAction }: {
  asset: XRAssemblyAsset;
  transforms: Record<string, XRPartTransform>;
  focused: string | null;
  onFocus: (id: string | null) => void;
  onAction: (action: string) => void;
}) {
  const [filter, setFilter] = useState('');
  const [loose, setLoose] = useState(false);
  const moved = (id: string) => Object.prototype.hasOwnProperty.call(transforms, id);
  const count = asset.parts.length;
  const away = asset.parts.filter(p => moved(p.id)).length;
  const parts = asset.parts.filter(p => (!loose || moved(p.id)) && (p.id + ' ' + p.label).toLowerCase().includes(filter.trim().toLowerCase()));
  const info = asset.modelImport!;
  const dimensions = asset.stability?.boundingBoxMm;
  return (
    <div className="flex min-h-[290px] flex-1 flex-col text-xs text-swiss-ink">
      <div className="shrink-0 space-y-3 border-b border-swiss-line px-3 py-3">
        <div className="flex items-center justify-between">
          <strong>虚拟装配</strong>
          <span className="font-mono text-[11px] text-swiss-muted">{dimensions?.join(' × ')} mm</span>
        </div>
        <div>
          <div className="flex justify-between text-[11px] font-semibold">
            <span className="text-swiss-engrave">已就位 {count - away} / {count} 件</span>
            <span className={away ? 'text-amber-700' : 'text-swiss-muted'}>待装 {away} 件</span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded bg-swiss-line">
            <div className="h-full bg-swiss-engrave transition-all" style={{ width: (1 - away / count) * 100 + '%' }} />
          </div>
        </div>
        {count > 1 ? (
          <p className="rounded bg-swiss-cobaltSoft/60 px-2.5 py-2 text-[11px] leading-relaxed">
            拖动零件取下，靠近蓝色原位虚影，变绿后松手装回。拖动空白处旋转视角。
            {info.separation === '独立网格' && ' 已按网格连通性拆分，可能包含装饰细节。'}
          </p>
        ) : (
          <p className="rounded bg-amber-50 p-2 text-[11px] leading-relaxed text-amber-900">
            仅识别到一个整体，可移动和旋转。若需拆装，请保留独立实体导出 STEP 或 GLB，或一起导入共用原点的多份 STL。
          </p>
        )}
      </div>
      <div className="flex items-center justify-between px-3 pb-1.5 pt-3">
        <strong>零件清单 <span className="font-mono font-normal text-swiss-muted">{parts.length}</span></strong>
        <button type="button" aria-pressed={loose} onClick={() => setLoose(!loose)}
          className={'flex items-center gap-0.5 text-[11px] font-semibold ' + (loose ? 'text-swiss-cobalt' : 'text-swiss-muted')}>
          {loose && <Check className="h-3 w-3" />}只看待装
        </button>
      </div>
      {count > 8 && <label className="mx-3 mb-1 flex items-center gap-1 rounded border border-swiss-line px-2 py-1.5">
        <Search className="h-3.5 w-3.5 text-swiss-muted" />
        <input className="w-full text-[11px] outline-none" type="search" placeholder="搜索编号或名称"
          value={filter} onChange={e => setFilter(e.target.value)} />
      </label>}
      <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-2">
        {parts.map(part => {
          const detached = moved(part.id);
          const action = detached ? '装回' : '取下';
          const selected = focused === part.id;
          return <div key={part.id} className={'flex items-center gap-2 rounded border px-2 py-1.5 ' +
            (selected ? 'border-amber-500 bg-amber-50' : 'border-swiss-line hover:border-swiss-cobalt/60')}>
            <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-pressed={selected}
              title={part.id + ' · ' + part.label} onClick={() => onFocus(selected ? null : part.id)}>
              <span className="h-2.5 w-2.5 shrink-0 rounded-sm border border-black/10" style={{ background: part.accentTint ?? asset.material.color }} />
              <span className="max-w-16 shrink-0 truncate font-mono text-[10px] text-swiss-muted">{part.id}</span>
              {part.id !== part.label && <span className="truncate text-[11px] font-semibold">{part.label}</span>}
            </button>
            {(count > 1 || detached) && <button type="button" aria-label={action + ' ' + part.id}
              className={'shrink-0 rounded px-2 py-1 text-[11px] font-semibold ' +
                (detached ? 'bg-swiss-cobalt text-white' : 'bg-swiss-paper text-swiss-cobalt hover:bg-swiss-cobaltSoft')}
              onClick={() => onAction('part:toggle:' + part.id)}>{action}</button>}
          </div>;
        })}
        {parts.length === 0 && <p className="p-3 text-center text-swiss-muted">{loose && !away ? '全部零件已就位' : '未找到匹配的零件'}</p>}
      </div>
    </div>
  );
}
