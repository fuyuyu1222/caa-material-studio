import { useEffect, useRef, useState } from 'react';
import { Cast, Glasses, MonitorPlay, Pause, Play, Usb, X } from 'lucide-react';
import type { PicoBridgeStatus, XRLiveTelemetry, XRLiveViewMirrorMode } from './liveBridgeTypes';
import { triggerPicoCast } from './liveSyncClient';

export const liveToolLabels = {
  'move-model': '移动模型', 'grab-part': '拆装零件', sculpt: '捏改曲面', 'frame-desk': '框定桌面',
};

type MirrorControls = {
  mirrorMode: XRLiveViewMirrorMode;
  onMirrorMode: (mode: XRLiveViewMirrorMode) => void;
};
const modes = ['off', 'first-person', 'third-person'] as const;
const labels = { off: '监看: 关', 'first-person': '第一视角', 'third-person': '旁观+射线' };

function MirrorSwitch({ mirrorMode, onMirrorMode, dark }: MirrorControls & { dark?: boolean }) {
  return <div role="group" aria-label="监看视角" className={`inline-flex rounded-md p-0.5 ${dark ? 'bg-black/30' : 'bg-slate-100'}`}>
    {modes.map(mode => <button key={mode} type="button" aria-pressed={mode === mirrorMode}
      onClick={() => onMirrorMode(mode)}
      className={`whitespace-nowrap rounded px-2 py-1 font-semibold transition ${mode === mirrorMode
        ? dark ? 'bg-white/20 text-white' : 'bg-white text-swiss-cobalt shadow-sm'
        : dark ? 'text-slate-300 hover:text-white' : 'text-slate-600 hover:text-swiss-cobalt'}`}>
      {dark && mode === 'off' ? '退出监看' : labels[mode]}
    </button>)}
  </div>;
}

function ScreenPreview({ connected, onClose, onNotify }: {
  connected: boolean; onClose: () => void; onNotify: (text: string) => void;
}) {
  const [paused, setPaused] = useState(false);
  const [failed, setFailed] = useState(false);
  const [casting, setCasting] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (!connected || paused) return;
    const img = image.current!;
    let timer: number;
    let started = 0;
    function refresh() {
      started = performance.now();
      img.src = '/api/pico/screen?t=' + Date.now();
    }
    function schedule(error: boolean) {
      setFailed(error);
      timer = window.setTimeout(refresh, error ? 2000 : Math.max(0, 667 - (performance.now() - started)));
    }
    img.onload = () => schedule(false);
    img.onerror = () => schedule(true);
    refresh();
    return () => {
      img.onload = img.onerror = null;
      window.clearTimeout(timer);
    };
  }, [connected, paused]);

  async function cast() {
    setCasting(true);
    const result = await triggerPicoCast();
    setCasting(false);
    onNotify(result.ok ? '已打开 PICO 投屏，请在头显中选择接收设备' : result.error || '投屏启动失败');
  }

  return <div className="absolute right-2 top-full z-40 mt-2 w-80 max-w-[95%] rounded-xl bg-slate-950 p-3 text-xs text-white shadow-xl">
    <div className="mb-2 flex items-center gap-2">
      <strong className="mr-auto">USB 真机画面</strong>
      <button type="button" disabled={!connected} onClick={() => setPaused(!paused)}
        className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-white/15 disabled:opacity-40">
        {paused ? <Play size={13} /> : <Pause size={13} />}{paused ? '继续' : '暂停'}
      </button>
      <button type="button" onClick={onClose} aria-label="关闭真机画面"><X size={16} /></button>
    </div>
    <div className="grid min-h-32 place-items-center overflow-hidden rounded bg-black text-center text-slate-300">
      <img alt="PICO 头显截屏" ref={image} className={connected && !failed ? 'max-h-[38vh] object-contain' : 'hidden'} />
      {(!connected || failed) && <p className="px-5 leading-relaxed">{connected
        ? '暂时无法截屏，正在重试。部分透视画面需使用 PICO 投屏。'
        : '请用 USB 数据线连接 PICO，并在头显内允许 USB 调试。'}</p>}
    </div>
    <div className="mt-2 flex items-center justify-between">
      <span className="text-[11px] text-slate-400">{paused ? '已暂停' : 'USB 预览约 1.5 帧/秒'}</span>
      <button type="button" onClick={cast} disabled={!connected || casting}
        className="inline-flex items-center gap-1 rounded bg-swiss-cobalt px-2 py-1.5 font-semibold disabled:opacity-50">
        <Cast size={14} />打开 PICO 投屏
      </button>
    </div>
  </div>;
}

export function PicoConnectToolbar({ bridgeStatus, headsetConnected, onLaunchPicoUsb, launchingPico,
  autoSync, onAutoSync, onNotify, ...mirror }: MirrorControls & {
  bridgeStatus: PicoBridgeStatus;
  headsetConnected: boolean;
  onLaunchPicoUsb: () => void;
  launchingPico: boolean;
  autoSync: boolean;
  onAutoSync: (value: boolean) => void;
  onNotify: (text: string) => void;
}) {
  const [screen, setScreen] = useState(false);
  const usb = bridgeStatus.devices.some(d => d.state === 'device' && d.isPico);
  return <div className="relative z-30 flex shrink-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 border-b border-swiss-line bg-white px-3 py-2 text-[11px] text-swiss-ink">
    <div className="mr-auto flex items-center gap-2.5 font-medium">
      <span className={`inline-flex items-center gap-1 ${usb ? 'text-emerald-700' : 'text-slate-500'}`}
        title={bridgeStatus.adbFound ? 'USB 调试连接' : '未检测到 ADB，请安装 Android 平台工具'}>
        <Usb size={14} />{usb ? 'USB 已连 PICO' : '未插 USB'}
      </span>
      <span className={headsetConnected ? 'text-emerald-700' : 'text-slate-500'}>
        {headsetConnected ? '● 头显实时联动中' : '待连接头显'}
      </span>
    </div>
    <button type="button" disabled={launchingPico} onClick={onLaunchPicoUsb}
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-swiss-cobalt px-2.5 py-2 font-bold text-white hover:bg-swiss-cobaltHover disabled:opacity-60">
      <Glasses size={14} />{launchingPico ? '正在推送…' : '直连 PICO 推送模型'}
    </button>
    <button type="button" role="switch" aria-checked={autoSync} onClick={() => onAutoSync(!autoSync)}
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-swiss-line px-2 py-1.5 font-semibold">
      <span className={`h-2 w-2 rounded-full ${autoSync ? 'bg-emerald-500' : 'bg-slate-300'}`} />自动同步
    </button>
    <MirrorSwitch {...mirror} />
    <button type="button" aria-expanded={screen} onClick={() => setScreen(!screen)}
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-swiss-line px-2 py-1.5 font-semibold hover:text-swiss-cobalt">
      <MonitorPlay size={14} />真机画面
    </button>
    {screen && <ScreenPreview connected={usb} onClose={() => setScreen(false)} onNotify={onNotify} />}
  </div>;
}

type LiveHudSample = Pick<XRLiveTelemetry, 'lastAction' | 'toolMode' | 'currentStep' | 'immersive'>;

export function PicoLiveHudOverlay({ remoteTelemetryRef, ...mirror }: MirrorControls & {
  remoteTelemetryRef: React.RefObject<XRLiveTelemetry>;
}) {
  const [sample, setSample] = useState<LiveHudSample | null>(null);
  useEffect(() => {
    // The stream clears the ref on timeout/disconnect. Ignore pose and clock changes.
    let previous: LiveHudSample | null = null;
    function refresh() {
      const next = remoteTelemetryRef.current;
      if (previous?.immersive === next?.immersive && previous?.toolMode === next?.toolMode &&
          previous?.lastAction === next?.lastAction && previous?.currentStep === next?.currentStep) return;
      previous = next && { immersive: next.immersive, toolMode: next.toolMode,
        lastAction: next.lastAction, currentStep: next.currentStep };
      setSample(previous);
    }
    refresh();
    const timer = window.setInterval(refresh, 350);
    return () => window.clearInterval(timer);
  }, [remoteTelemetryRef]);
  const live = !!sample;
  return <div className="pointer-events-none absolute inset-x-3 bottom-[18%] z-20 flex justify-start text-[11px]">
    <div className="pointer-events-auto flex max-w-full flex-wrap items-center gap-2 rounded-xl border border-white/15 bg-slate-950/85 px-3 py-2 text-white shadow-lg backdrop-blur-md">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5 font-bold tracking-wide">
          <span className={`h-2 w-2 rounded-full ${live ? 'animate-pulse bg-emerald-400' : 'bg-slate-400'}`} />
          LIVE · PICO 实时操作监看
          <span className="font-normal text-slate-300">{live ? sample.immersive ? '沉浸' : '平面预览' : '等待信号'}</span>
        </div>
        {sample && <p className="mt-0.5 truncate text-slate-200">
          {sample.toolMode && liveToolLabels[sample.toolMode]} · {sample.currentStep ? `第 ${sample.currentStep} 步` : '总览'}
          {sample.lastAction && <span className="ml-2 text-emerald-200">{sample.lastAction}</span>}
        </p>}
      </div>
      <MirrorSwitch dark {...mirror} />
    </div>
  </div>;
}
