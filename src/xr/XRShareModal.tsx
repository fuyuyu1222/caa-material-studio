import { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, ExternalLink, Glasses, Smartphone, X } from 'lucide-react';
import type { PicoBridgeStatus } from './liveBridgeTypes';
import type { DesignState } from '../types/design';
import { encodePhase2ShareUrl } from './assetAdapter';

interface XRShareModalProps {
  open: boolean;
  designState: DesignState;
  title: string;
  isImportedAsset: boolean;
  standalone?: boolean;
  onClose: () => void;
  bridgeStatus?: PicoBridgeStatus | null;
  onLaunchPicoUsb?: () => void;
  launchingPico?: boolean;
  room?: string;
}

function useQrCode(shareUrl: string) {
  const [qrDataUrl, setQrDataUrl] = useState<string | null>('');
  useEffect(() => {
    if (!shareUrl) return;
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
  }, [shareUrl]);

  return qrDataUrl;
}

export function XRShareModal({ open, designState, title, isImportedAsset, standalone, onClose, bridgeStatus,
  onLaunchPicoUsb, launchingPico, room = 'studio' }: XRShareModalProps) {
  const [customOrigin, setCustomOrigin] = useState('');
  const lanBase = bridgeStatus?.lanUrls[0];
  const lanUrl = lanBase ? lanBase + '#phase=2&mode=pico&sync=live&role=headset&room=' + encodeURIComponent(room) : '';
  const [copied, setCopied] = useState(false);

  const shareUrl = useMemo(() => {
    const trimmed = customOrigin.trim();
    return encodePhase2ShareUrl(designState, trimmed || undefined);
  }, [customOrigin, designState]);

  const isLocalhost = typeof window !== 'undefined' && /^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname);

  const qrDataUrl = useQrCode(open && !standalone ? shareUrl : '');
  const lanQr = useQrCode(open ? lanUrl : '');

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
        className="max-h-[94vh] w-full max-w-xl overflow-y-auto rounded-md border border-swiss-line bg-white shadow-2xl"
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
          {onLaunchPicoUsb && <>
            <section className="rounded-lg border border-swiss-cobalt/25 bg-swiss-cobaltSoft/50 p-3">
              <h3 className="text-sm font-bold text-swiss-ink">① USB 一键直连 PICO（推荐，免输网址、支持导入模型实时同步）</h3>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-swiss-muted">{!bridgeStatus?.bridgeAvailable
                  ? '请在运行本地桥接服务的电脑上打开工作台。'
                  : bridgeStatus.adbFound ? '用数据线连接头显，并允许 USB 调试。' : '未检测到 ADB，请检查 Android 平台工具。'}</p>
                <button type="button" disabled={launchingPico || !bridgeStatus?.bridgeAvailable} onClick={onLaunchPicoUsb}
                  className="rounded-md bg-swiss-cobalt px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                  {launchingPico ? '正在推送…' : '直连 PICO 推送模型'}
                </button>
              </div>
            </section>
            <section className="space-y-2">
              <h3 className="text-sm font-bold text-swiss-ink">② 同 Wi-Fi 局域网实时联动二维码</h3>
              {lanUrl ? <div className="flex items-center gap-3">
                {lanQr && <img src={lanQr} alt="PICO 局域网实时联动二维码" className="h-32 w-32 shrink-0" />}
                <div className="min-w-0 space-y-1 text-xs leading-relaxed text-swiss-muted">
                  <p>在同一网络扫码加入房间「{room}」。开启自动同步后，头显会载入电脑上的模型。</p>
                  <p>HTTP 局域网地址可平面预览，进入沉浸体验请优先使用 USB 直连。</p>
                  <a href={lanUrl} target="_blank" rel="noreferrer" className="block break-all font-mono text-[11px] text-swiss-cobalt">{lanUrl}</a>
                </div>
              </div> : <p className="text-xs text-swiss-muted">未检测到局域网地址，可在下方填写线上 HTTPS 地址。</p>}
            </section>
            {!standalone && <h3 className="border-t border-swiss-line pt-3 text-sm font-bold text-swiss-ink">③ 线上 HTTPS 二维码 · 参数快照</h3>}
          </>}
          {isImportedAsset && (
            <div className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] leading-relaxed text-amber-900">
              {standalone ? '可通过本地桥接服务同步模型和拆装进度。没有桥接服务时，点击顶部「导出装配 GLB」，在目标设备导入即可从完整装配开始。'
                : '线上二维码仅包含设计参数。导入模型请通过 USB 或局域网实时联动，或在目标设备重新导入文件。'}
            </div>
          )}

          {!standalone && <>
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
                    在 PICO 浏览器打开 HTTPS 链接，点击「PICO 4 Ultra」进入 1:1 WebXR 透视。支持双手柄抓取和 A/X 键切步。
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
          </>}
        </div>
      </div>
    </div>
  );
}
