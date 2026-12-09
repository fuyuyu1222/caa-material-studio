import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, ExternalLink, Glasses, Smartphone, X } from 'lucide-react';
import type { DesignState } from '../types/design';
import { encodePhase2ShareUrl } from './assetAdapter';

interface XRShareModalProps {
  open: boolean;
  designState: DesignState;
  title: string;
  isImportedAsset: boolean;
  onClose: () => void;
}

export function XRShareModal({ open, designState, title, isImportedAsset, onClose }: XRShareModalProps) {
  const [customOrigin, setCustomOrigin] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState<string | null>('');
  const [copied, setCopied] = useState(false);

  const shareUrl = useMemo(() => {
    const trimmed = customOrigin.trim();
    return encodePhase2ShareUrl(designState, trimmed || undefined);
  }, [customOrigin, designState]);

  const isLocalhost = typeof window !== 'undefined' && /^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setQrDataUrl('');
    QRCode.toDataURL(shareUrl, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 240,
      color: { dark: '#111111', light: '#FFFFFF' },
    })
      .then((url) => {
        if (alive) setQrDataUrl(url);
      })
      .catch(() => {
        if (alive) setQrDataUrl(null);
      });
    return () => {
      alive = false;
    };
  }, [open, shareUrl]);

  if (!open) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-md border border-swiss-line bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-swiss-line bg-swiss-paper px-5 py-3.5">
          <div>
            <h2 className="text-sm font-bold text-swiss-ink">发送到 PICO 4 Ultra / Rokid Max 2 进入 Phase 2</h2>
            <p className="text-[11px] text-swiss-muted">当前模型：{title}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-swiss-muted hover:bg-swiss-subtle hover:text-swiss-ink"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          {isImportedAsset && (
            <div className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-900">
              提示：二维码编码的是当前 Phase 1 参数化状态；如果你加载的是本地外部 <code>.glb</code> 文件，请在目标设备打开页面后再次导入该 <code>.glb + _xr_assembly.json</code>。
            </div>
          )}

          <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
            <div className="flex h-48 w-48 shrink-0 items-center justify-center rounded border border-swiss-line bg-white p-2">
              {qrDataUrl ? (
                <img src={qrDataUrl} alt="Phase 2 XR 二维码" className="h-full w-full object-contain" />
              ) : (
                <span className="text-xs text-swiss-muted">{qrDataUrl === null ? '图案数据较长，请复制分享链接。' : '生成二维码中…'}</span>
              )}
            </div>

            <div className="min-w-0 flex-1 space-y-2 text-xs">
              <div className="flex items-start gap-2 rounded border border-swiss-line bg-swiss-paper p-2.5">
                <Glasses className="mt-0.5 h-4 w-4 shrink-0 text-swiss-cobalt" />
                <div>
                  <p className="font-semibold text-swiss-ink">PICO 4 Ultra · 彩色 VST 透视 MR</p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-swiss-muted">
                    在 PICO 浏览器打开 HTTPS 链接 → 点击「PICO 4 Ultra」进入 1:1 WebXR 透视；支持 3D 空间 HUD、双手柄摇杆/握持抓取校准及 A/X 键切步。
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-2 rounded border border-swiss-line bg-swiss-paper p-2.5">
                <Glasses className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
                <div>
                  <p className="font-semibold text-swiss-ink">Rokid Max 2 (RA301) · 光学透视 AR</p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-swiss-muted">
                    USB-C 直连电脑/手机或在 Station 2 浏览器打开 → 摘下遮光罩，切换「Rokid Max 2」纯黑透明全屏；长按镜腿亮度键 2s 进 Half-SBS / 8s 进 Full-SBS 立体 3D。
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-2 rounded border border-swiss-line bg-swiss-paper p-2">
                <Smartphone className="mt-0.5 h-3.5 w-3.5 shrink-0 text-swiss-muted" />
                <p className="text-[11px] leading-relaxed text-swiss-muted">
                  <span className="font-semibold text-swiss-ink">手机 / iPad 辅助：</span>
                  扫码后切换「摄像头 AR」，将 1:1 着地蓝框套在物理件上核对插接方向。
                </p>
              </div>
            </div>
          </div>

          {isLocalhost && (
            <div className="space-y-1 rounded border border-swiss-cobalt/30 bg-swiss-cobaltSoft/60 p-3">
              <label className="block text-[11px] font-semibold text-swiss-cobalt">
                当前为 localhost（PICO 浏览器进入 WebXR 需 HTTPS 或 ADB 端口转发），可填入线上 HTTPS 地址：
              </label>
              <input
                type="url"
                value={customOrigin}
                onChange={(e) => setCustomOrigin(e.target.value)}
                placeholder="例如：https://your-studio.pages.dev 或 http://192.168.x.x:5173"
                className="w-full rounded border border-swiss-line bg-white px-2.5 py-1.5 font-mono text-[11px] text-swiss-ink focus:border-swiss-cobalt focus:outline-none"
              />
            </div>
          )}

          <div className="flex items-center gap-2">
            <input
              type="text"
              readOnly
              value={shareUrl}
              className="min-w-0 flex-1 rounded border border-swiss-line bg-swiss-paper px-2.5 py-1.5 font-mono text-[11px] text-swiss-muted"
            />
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded border border-swiss-cobalt bg-swiss-cobalt px-3 text-xs font-semibold text-white hover:bg-swiss-cobaltHover"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? '已复制' : '复制链接'}
            </button>
            <a
              href={shareUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded border border-swiss-line bg-white px-2.5 text-xs font-semibold text-swiss-ink hover:border-swiss-cobalt hover:text-swiss-cobalt"
              title="在新窗口测试打开"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
