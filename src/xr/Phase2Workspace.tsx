import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Circle,
  Compass,
  Eye,
  FileUp,
  Glasses,
  Layers,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  QrCode,
  RefreshCcw,
  RotateCcw,
  Ruler,
  Sliders,
  Sparkles,
  Unlock,
  Trash2,
} from 'lucide-react';
import { Quaternion, Vector3 } from 'three';
import { MATERIAL_PRESETS } from '../data/presets';
import type { ControlHandle3D, DesignState, MaterialId, PipelineOutput } from '../types/design';
import { buildLiveXRAsset, disposeXRAsset, importXRAssetFiles } from './assetAdapter';
import { applyAnchorTransformToMatrix, computeAssetLocalBounds, evaluateDeskPlacement } from './deskPhysics';
import { cloneAssetForPlacement, nextPlacementAnchor, placedLocalBounds } from './multiModel';
import {
  DEFAULT_XR_ANCHOR,
  DEFAULT_XR_DESK,
  DEFAULT_XR_OPTIONS,
  type RokidConfig,
  type XRAnchorTransform,
  type XRAssemblyAsset,
  type XRAssemblyOptions,
  type XRDesignCallbacks,
  type XRDeskSurface,
  type XRPlacedModel,
  type XROverlayStyle,
  type XRPartTransform,
} from './types';
import type { ImportedModel } from './liveSyncClient';
import { ImportedPartsPanel } from './ImportedPartsPanel';
import type { FoldTarget } from './useSpatialFold';
import { XRAssemblyViewport } from './XRAssemblyViewport';
import { activeSurface, buildModuleSwitchPatch, buildSurfaceSwitchPatch, modules, surfaces, parameters, parameterPatch, parameterValue, rotationPatch, toolModes } from './workbench';
import { XRShareModal } from './XRShareModal';
import { PicoConnectToolbar, PicoLiveHudOverlay } from './PicoLiveConnectPanel';
import type { PicoBridgeStatus, XRLiveRole, XRLiveRoomModelState, XRLiveTelemetry, XRLiveViewMirrorMode } from './liveBridgeTypes';
import {
  connectLiveRoomStream, downloadLiveImportedAssetFiles, fetchLiveRoomState, fetchPicoBridgeStatus,
  launchPicoUsbSession, pushLiveRoomState, pushLiveTelemetry, uploadLiveImportedAsset,
} from './liveSyncClient';
import type { TelemetryCollectorRef } from './PicoXRInteractionRig';

import { normalizedTransform, validPartTransforms } from './physicsEngine';

const NO_HANDLES: ControlHandle3D[] = [];

function FineSlider({ label, value, unit, min, max, step = 1, onChange, onPointerDown }: {
  label: string; value: number; unit: string; min: number; max: number; step?: number;
  onChange: (value: number) => void; onPointerDown?: () => void;
}) {
  return (
    <label className="grid grid-cols-[62px_1fr_62px] items-center gap-1.5 text-[11px]">
      <span className="text-swiss-muted">{label}</span>
      <input type="range" className="swiss-slider min-w-0" min={min} max={max} step={step} value={value}
        onPointerDown={onPointerDown} onChange={e => onChange(e.target.valueAsNumber)} />
      <span className="text-right font-mono font-semibold">{+value.toFixed(2)}{unit}</span>
    </label>
  );
}

interface Phase2WorkspaceProps extends Required<XRDesignCallbacks> {
  designState: DesignState;
  output: PipelineOutput;
  importedModel: ImportedModel | null;
  onChangeImport: (model: ImportedModel | null) => void;
  onOpenImport: () => void;
  initialLiveRoom?: string;
  initialLiveRole?: XRLiveRole;
  initialLiveSync?: 'live';
  clientId: string;
  autoSync: boolean;
  onAutoSync: (enabled: boolean) => void;
  onSyncDesignStateFromLive: (state: DesignState) => void;
  bridgeStatus: PicoBridgeStatus | null;
  lastRoomState: React.MutableRefObject<XRLiveRoomModelState | null>;
  initialViewMode?: XRAssemblyOptions['viewMode'];
  initialRokidDisplayMode?: RokidConfig['displayMode'];
  onSyncImportedDesignState?: (state: DesignState) => void;
  onNotify: (text: string) => void;
}

// Shared by both phases. Stop after the first absent bridge (e.g. a static Worker).
export function usePicoBridgeStatus(room: string, role: XRLiveRole) {
  const [status, setStatus] = useState<PicoBridgeStatus | null>(null);
  useEffect(() => {
    if (role !== 'host' || window.location.protocol === 'file:') return;
    let stopped = false;
    let timer: number;
    let previous = status;
    async function poll() {
      const next = await fetchPicoBridgeStatus(room);
      if (stopped) return;
      // lastHeadsetSeenAt changes on every pose, even when all status fields are unchanged.
      if (!equalValue(previous && { ...previous, lastHeadsetSeenAt: null }, next && { ...next, lastHeadsetSeenAt: null })) {
        previous = next;
        setStatus(next);
      }
      if (next?.bridgeAvailable) timer = window.setTimeout(poll, next.headsetConnected ? 10000 : 5000);
    }
    // Deferring the first check also avoids a duplicate probe in React StrictMode.
    timer = window.setTimeout(poll, 0);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [room, role]);
  return status;
}

function importOptions(asset: XRAssemblyAsset): Partial<XRAssemblyOptions> {
  const direct = !!asset.modelImport;
  return {
    toolMode: 'grab-part', showControlPoints: false, currentStep: direct ? 0 : 1,
    focusedPartId: null, checkedPartIds: [], explodedFactor: 0, animateInsertion: !direct,
    showFootprintRuler: !direct, showInsertionGuides: !direct, showPartBadges: !direct,
    enableDeskPhysics: !direct, colorByTier: false, showStabilityMarker: false,
  };
}
type AssetMeta = NonNullable<XRLiveRoomModelState['importedAsset']>;
type RoomState = Omit<XRLiveRoomModelState, 'rev' | 'updatedAt' | 'room'>;

function equalValue(a: unknown, b: unknown) {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function roomOptions(state: Partial<XRLiveRoomModelState>): Partial<XRAssemblyOptions> {
  const { currentStep, overlayStyle, explodedFactor, animateInsertion, enableDeskPhysics, anchor, toolMode } = state;
  return {
    ...(currentStep !== undefined && { currentStep }),
    ...(Array.isArray(state.checkedPartIds) && { checkedPartIds: state.checkedPartIds }),
    ...(overlayStyle && { overlayStyle }),
    ...(explodedFactor !== undefined && { explodedFactor }),
    ...(animateInsertion !== undefined && { animateInsertion }),
    ...(enableDeskPhysics !== undefined && { enableDeskPhysics }),
    ...(anchor && { anchor }),
    ...(toolMode && { toolMode }),
    ...((state.showControlPoints !== undefined || toolMode) && {
      showControlPoints: state.showControlPoints ?? toolMode === 'sculpt',
    }),
  };
}

type LiveRoomProps = Pick<Phase2WorkspaceProps, 'autoSync' | 'bridgeStatus' | 'clientId' | 'designState' |
  'lastRoomState' | 'onNotify' | 'onSyncDesignStateFromLive'> & {
  room: string; role: XRLiveRole;
  options: XRAssemblyOptions;
  foldTarget: FoldTarget;
  setFoldTarget: React.Dispatch<React.SetStateAction<FoldTarget>>;
  setOptions: React.Dispatch<React.SetStateAction<XRAssemblyOptions>>;
  desk: XRDeskSurface;
  setDesk: (desk: XRDeskSurface) => void;
  partTransforms: Record<string, XRPartTransform>;
  setPartTransforms: (parts: Record<string, XRPartTransform>) => void;
  materialOverride: MaterialId | null;
  setMaterialOverride: (material: MaterialId | null) => void;
  importedModel: ImportedModel | null;
  onChangeImport: Phase2WorkspaceProps['onChangeImport'];
  setSelectedModelId: (id: string) => void;
};

function useLiveRoom({
  room, role, clientId, autoSync, bridgeStatus, lastRoomState, onNotify, onSyncDesignStateFromLive,
  designState, options, setOptions, foldTarget, setFoldTarget, desk, setDesk, partTransforms, setPartTransforms,
  importedModel, onChangeImport, materialOverride, setMaterialOverride, setSelectedModelId,
}: LiveRoomProps) {
  const importedAsset = importedModel?.asset;
  const host = role === 'host';
  const ready = !host || !!bridgeStatus?.bridgeAvailable;
  const [connected, setConnected] = useState(false);
  const [peerPresent, setPeerPresent] = useState(false);
  const [launchingPico, setLaunchingPico] = useState(false);
  const [mirrorMode, setMirrorMode] = useState<XRLiveViewMirrorMode>('off');
  const manualView = useRef(false);
  const remoteTelemetryRef = useRef<XRLiveTelemetry | null>(null);
  const remoteMotionRef = useRef<XRLiveTelemetry | null>(null);
  const telemetryCollectorRef: TelemetryCollectorRef = useRef(null);
  const telemetryBusy = useRef(false);
  const loading = useRef(false);
  const [modelReady, setModelReady] = useState(host);
  const importedAssetMeta = useRef<AssetMeta | null>(null);
  const [applied, setApplied] = useState(0);
  const applyingRemoteRef = useRef(false);
  const { overlayStyle, currentStep, checkedPartIds, explodedFactor, animateInsertion, enableDeskPhysics, toolMode, showControlPoints, anchor } = options;
  const foldPlaying = foldTarget === 'play' || foldTarget === 'remote';
  const drivingFold = foldTarget !== null && foldTarget !== 'remote';
  const model = useMemo<RoomState>(() => ({
    clientId, source: role, title: importedAsset?.title ?? designState.title,
    designState: importedAsset ? undefined : designState, materialOverride, overlayStyle, currentStep,
    checkedPartIds, explodedFactor, animateInsertion, enableDeskPhysics, toolMode, showControlPoints, foldPlaying, anchor, desk, partTransforms,
  }), [clientId, role, importedAsset, designState, materialOverride, overlayStyle, currentStep,
    checkedPartIds, explodedFactor, animateInsertion, enableDeskPhysics, toolMode, showControlPoints, foldPlaying, anchor, desk, partTransforms]);

  // The same import may be requested by auto-sync and a USB launch concurrently.
  // Upload once per File pair, and serialize replacements (the room has one asset slot).
  const uploaded = useRef<{ model: ImportedModel; result: ReturnType<typeof uploadLiveImportedAsset> } | null>(null);
  useEffect(() => {
    if (uploaded.current?.model !== importedModel) uploaded.current = null;
  }, [importedModel]);
  const latestModel = useRef(model);
  const localDirty = useRef(host && (!!importedModel || !equalValue(lastRoomState.current?.designState, designState)));
  const publishing = useRef<Promise<boolean> | null>(null);
  const generation = useRef(0);
  const quietUntil = useRef(0);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; generation.current++; };
  }, []);

  async function publish(manual = false): Promise<boolean> {
    const version = generation.current;
    const data = latestModel.current;
    const current = () => alive.current && version === generation.current && !applyingRemoteRef.current;
    const previous = publishing.current;
    if (previous) {
      await previous;
      if (!current()) return false;
      if (!localDirty.current) return true;
    }
    if (!current() || loading.current || (!manual && !localDirty.current)) return false;
    async function write() {
      if (!data.designState && host) {
        if (!importedModel) return false;
        if (uploaded.current?.model !== importedModel) {
          uploaded.current = { model: importedModel, result: uploadLiveImportedAsset(room, importedModel) };
        }
        const meta = await uploaded.current.result;
        if (!meta) uploaded.current = null;
        if (!current()) return false;
        if (!meta) {
          onNotify('模型可在本机使用。同步失败，请检查桥接服务或将装配 GLB 与清单减至 45 MB 以内');
          return false;
        }
        importedAssetMeta.current = meta;
      }
      const meta = data.designState ? null : importedAssetMeta.current;
      if (!data.designState && !meta) return false;
      const sent = await pushLiveRoomState(room, { ...data, importedAsset: meta });
      if (sent && sent.rev > (lastRoomState.current?.rev ?? 0)) lastRoomState.current = sent;
      if (!current()) return false;
      if (!sent) {
        onNotify('模型同步失败，请检查本地 PICO 桥接服务');
        return false;
      }
      localDirty.current = false;
      quietUntil.current = performance.now() + 250;
      return true;
    }
    const task = write();
    publishing.current = task;
    try { return await task; }
    finally { if (publishing.current === task) publishing.current = null; }
  }

  // Keep the guard through React's batched commit, including parent design changes.
  // A remote event also invalidates any local debounce or unfinished upload.
  function beginRemote(confirmPause = false) {
    // A frame may have crossed the peer's pause in flight. Publish the stopped
    // pose once after committing it so both peers and the room agree.
    applyingRemoteRef.current = !confirmPause;
    localDirty.current = false;
    generation.current++;
    setApplied(v => v + 1);
  }

  useLayoutEffect(() => {
    if (applyingRemoteRef.current) {
      applyingRemoteRef.current = false;
      latestModel.current = model;
      return;
    }
    if (latestModel.current !== model) {
      latestModel.current = model;
      localDirty.current = true;
      generation.current++;
      remoteMotionRef.current = null;
    }
    if (!ready || !localDirty.current || (host ? !autoSync : !modelReady)) return;
    // A trailing debounce alone never fires during continuous fold updates.
    // Stream committed frames without building up an HTTP request queue.
    if (drivingFold && !publishing.current) {
      void publish();
      return;
    }
    const timer = window.setTimeout(() => void publish(), host ? 150 : 90);
    return () => window.clearTimeout(timer);
  }, [model, applied, ready, host, autoSync, modelReady, drivingFold]);

  async function launch() {
    if (launchingPico || !host) return;
    setLaunchingPico(true);
    try {
      if (!await publish(true)) return;
      const result = await launchPicoUsbSession(room);
      onNotify(result.ok ? '模型已推送，请在 PICO 中点击「进入 PICO 沉浸体验」'
        : result.error || '启动失败，请连接 USB 并在头显中允许调试');
    } finally {
      if (alive.current) setLaunchingPico(false);
    }
  }

  useEffect(() => {
    if (host || !connected || !modelReady) return;
    telemetryCollectorRef.current = sample => {
      if (telemetryBusy.current || loading.current) return;
      telemetryBusy.current = true;
      void pushLiveTelemetry(room, { ...sample, room, clientId, timestamp: Date.now() })
        .finally(() => { telemetryBusy.current = false; });
    };
    return () => { telemetryCollectorRef.current = null; };
  }, [host, connected, modelReady, room, clientId]);

  // SSE stays open through edits. Callbacks read the latest committed model.
  const receiveState = useRef<(state: XRLiveRoomModelState) => void>(() => {});
  const receiveTelemetry = useRef<(sample: XRLiveTelemetry) => void>(() => {});
  const newestRev = useRef(0);
  const lastSceneAt = useRef(-Infinity);
  const autoViewed = useRef(false);
  const download = useRef<{ id: string; result: Promise<File[]> } | null>(null);
  useLayoutEffect(() => {
    receiveState.current = async state => {
      const stopping = foldTarget === 'play' && state.foldPlaying === false
        && !state.importedAsset && state.designState?.module === designState.module;
      if (state.room !== room || state.clientId === clientId || state.source === role
        || state.rev <= newestRev.current || (host && !stopping && state.rev <= (lastRoomState.current?.rev ?? 0))) return;
      newestRev.current = state.rev;
      // Let a pending local pause, slider edit or takeover reach the sender.
      if (state.foldPlaying && localDirty.current && foldTarget !== 'play' && (!host || autoSync)) return;
      const current = () => alive.current && newestRev.current === state.rev;
      const meta = state.importedAsset;
      if (host && meta && meta.assetId !== importedAssetMeta.current?.assetId) return;
      let replacement: XRAssemblyAsset | undefined;
      if (!host && meta && meta.assetId !== importedAssetMeta.current?.assetId) {
        loading.current = true;
        setModelReady(false);
        try {
          if (download.current?.id !== meta.assetId) {
            download.current = { id: meta.assetId, result: downloadLiveImportedAssetFiles(room, meta) };
          }
          const files = await download.current.result;
          if (!current()) return;
          replacement = (await importXRAssetFiles(files)).asset;
          if (!current()) {
            disposeXRAsset(replacement);
            return;
          }
        } catch (err) {
          if (current()) {
            download.current = null;
            loading.current = false;
            onNotify(err instanceof Error ? err.message : '下载房间模型失败');
          }
          return;
        }
      }
      loading.current = false;
      beginRemote(stopping);
      lastRoomState.current = state;
      setFoldTarget(prev => state.foldPlaying && !meta && state.designState?.module === designState.module
        ? prev === 'play' ? 'play' : 'remote' : null);
      if (replacement || (!meta && state.designState && importedAsset)) {
        onChangeImport(replacement ? { asset: replacement } : null);
        setSelectedModelId('active');

        download.current = null;
      }
      importedAssetMeta.current = meta ?? null;
      if (!meta && state.designState && !equalValue(state.designState, designState)) {
        onSyncDesignStateFromLive(state.designState);
      }
      if (state.materialOverride !== undefined) setMaterialOverride(state.materialOverride);
      if (state.desk && !equalValue(state.desk, desk)) setDesk(state.desk);
      const returnedFocus = options.focusedPartId && state.partTransforms &&
        Object.prototype.hasOwnProperty.call(partTransforms, options.focusedPartId) &&
        !Object.prototype.hasOwnProperty.call(state.partTransforms, options.focusedPartId);
      if (state.partTransforms && !equalValue(state.partTransforms, partTransforms)) {
        setPartTransforms(validPartTransforms(state.partTransforms));
      }
      const patch = roomOptions(state);
      if (returnedFocus || (options.focusedPartId && patch.checkedPartIds?.includes(options.focusedPartId))) {
        patch.focusedPartId = null;
      }
      if (equalValue(patch.anchor, anchor)) delete patch.anchor;
      setOptions(prev => ({ ...prev, ...(replacement && importOptions(replacement)), ...patch,
        ...(state.currentStep !== undefined && state.currentStep !== prev.currentStep && { focusedPartId: null }),
      }));
      setModelReady(true);
    };

    receiveTelemetry.current = sample => {
      if (sample.room !== room || sample.clientId === clientId) return;
      remoteTelemetryRef.current = sample;
      const now = performance.now();
      if (sample.immersive && !autoViewed.current) {
        autoViewed.current = true;
        if (!manualView.current && mirrorMode === 'off') {
          setMirrorMode('third-person');
          onNotify('已连接 PICO 头显，正在实时显示操作画面');
        }
      }
      // Never let a late preview packet overwrite a pending teacher adjustment.
      if (localDirty.current || now < quietUntil.current) return;
      remoteMotionRef.current = sample.immersive && sample.partTransforms
        ? { ...sample, partTransforms: validPartTransforms(sample.partTransforms) }
        : sample.immersive ? sample : null;
      if (now - lastSceneAt.current < 83) return;
      lastSceneAt.current = now;
      const patch: Partial<XRAssemblyOptions> = {};
      if (sample.currentStep !== undefined && sample.currentStep !== currentStep) patch.currentStep = sample.currentStep;
      if (sample.explodedFactor !== undefined && sample.explodedFactor !== explodedFactor) patch.explodedFactor = sample.explodedFactor;
      if (sample.overlayStyle && sample.overlayStyle !== overlayStyle) patch.overlayStyle = sample.overlayStyle;
      if (sample.showControlPoints !== undefined && sample.showControlPoints !== showControlPoints
        && !importedAsset && activeSurface(designState)) patch.showControlPoints = sample.showControlPoints;
      const changedDesk = sample.desk && !equalValue(sample.desk, desk);
      if (!changedDesk && !Object.keys(patch).length) return;
      beginRemote();
      if (changedDesk) setDesk(sample.desk!);
      setOptions(prev => ({ ...prev, ...patch }));
    };
  });

  useEffect(() => {
    if (!ready) return;
    let closed = false;
    let timeout: number;
    const clearMotion = () => {
      remoteMotionRef.current = remoteTelemetryRef.current = null;
    };
    const receive = (state: XRLiveRoomModelState) => {
      if (!closed) receiveState.current(state);
    };
    if (!host) void fetchLiveRoomState(room).then(state => { if (state) receive(state); });
    const disconnect = connectLiveRoomStream({
      room, role, clientId, onState: receive,
      onConnectionChange: value => {
        if (closed) return;
        setConnected(value);
        if (!value) { setPeerPresent(false); clearMotion(); }
      },
      onPresence: presence => {
        setPeerPresent(host ? presence.headsetConnected : presence.hostConnected);
        if (host && !presence.headsetConnected) clearMotion();
      },
      onTelemetry: host ? sample => {
        receiveTelemetry.current(sample);
        window.clearTimeout(timeout);
        timeout = window.setTimeout(clearMotion, 3000);
      } : undefined,
    });
    return () => {
      closed = true;
      disconnect();
      window.clearTimeout(timeout);
      clearMotion();
    };
  }, [ready, host, room, role, clientId]);

  function chooseView(mode: XRLiveViewMirrorMode) {
    manualView.current = true;
    setMirrorMode(mode);
  }
  return {
    mirrorMode, chooseView, launch, launchingPico, remoteTelemetryRef, remoteMotionRef, telemetryCollectorRef,
    liveConnected: connected && peerPresent && modelReady,
    liveStatusLabel: !connected ? '正在连接本地桥接服务…' : !peerPresent
      ? host ? '待连接头显' : '等待电脑工作台连接' : !modelReady ? '正在同步模型…' : undefined,
  };
}

export function Phase2Workspace({
  importedModel, onChangeImport, onOpenImport,
  initialLiveRoom, initialLiveRole, initialLiveSync, clientId, autoSync, onAutoSync,
  bridgeStatus, lastRoomState, onSyncDesignStateFromLive,
  designState,
  output,
  initialViewMode,
  initialRokidDisplayMode,
  onPatchDesignState,
  onUpdateControlPoint,
  onResetControlPoints,
  onChangeMaterial,
  onSyncImportedDesignState,
  onNotify,
}: Phase2WorkspaceProps) {
  const room = initialLiveRoom ?? 'studio';
  const role = initialLiveRole ?? 'host';
  const host = role === 'host';
  const previous = lastRoomState.current;
  const importedAsset = importedModel?.asset ?? null;
  const [options, setOptions] = useState<XRAssemblyOptions>(() => ({
    ...DEFAULT_XR_OPTIONS,
    ...((designState.module === 'origami' || designState.module === 'kirigami') && { currentStep: 0 }),
    overlayStyle: initialViewMode === 'rokid' ? 'hologram' : DEFAULT_XR_OPTIONS.overlayStyle,
    ...(previous && roomOptions(previous)),
    ...(importedAsset && importOptions(importedAsset)),
    viewMode: initialViewMode ?? (host ? DEFAULT_XR_OPTIONS.viewMode : 'pico'),
    rokid: {
      ...DEFAULT_XR_OPTIONS.rokid,
      displayMode: initialRokidDisplayMode ?? DEFAULT_XR_OPTIONS.rokid.displayMode,
    },
  }));
  const [materialOverride, setMaterialOverride] = useState<MaterialId | null>(null);
  const [desk, setDesk] = useState<XRDeskSurface>(previous?.desk ?? DEFAULT_XR_DESK);
  const [placedModels, setPlacedModels] = useState<XRPlacedModel[]>([]);
  const [selectedModelId, setSelectedModelId] = useState<string>('active');
  const nextModelId = useRef(1);
  const actionRef = useRef<(action: string) => void>(null);
  const [partTransforms, setPartTransforms] = useState<Record<string, XRPartTransform>>(() =>
    !importedAsset && !previous?.importedAsset && previous?.partTransforms ? validPartTransforms(previous.partTransforms) : {});
  const [selectedHandleId, setSelectedHandleId] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);

  const [requestedFold, setFoldTarget] = useState<FoldTarget>(null);
  const foldModule = !importedAsset && (designState.module === 'origami' || designState.module === 'kirigami')
    ? designState.module : null;
  const foldTarget = foldModule ? requestedFold : null;
  useLayoutEffect(() => { setFoldTarget(null); }, [foldModule]);
  const foldPlaying = foldTarget === 'play' || foldTarget === 'remote';

  const live = useLiveRoom({
    room, role, clientId, autoSync, bridgeStatus, lastRoomState, onNotify, onSyncDesignStateFromLive,
    designState, options, setOptions, foldTarget, setFoldTarget, desk, setDesk, partTransforms, setPartTransforms,
    importedModel, onChangeImport, materialOverride, setMaterialOverride, setSelectedModelId,
  });

  // Collapsible side panels: docked on wide desktop (>=1200px), overlay drawers on narrower/mobile screens
  const [leftOpen, setLeftOpen] = useState(() => host && (typeof window === 'undefined' ? true : window.innerWidth >= 1080));
  const [rightOpen, setRightOpen] = useState(() => host && (typeof window === 'undefined' ? true : window.innerWidth >= 1280));


  const liveAsset = useMemo(() => buildLiveXRAsset(designState, output), [designState, output]);
  const activeAsset = importedAsset ?? liveAsset;
  const activeBounds = useMemo(() => computeAssetLocalBounds(activeAsset), [activeAsset]);
  const selectedModel = placedModels.find(model => model.id === selectedModelId);
  const selectedAnchor = selectedModel?.anchor ?? options.anchor;
  const selectedBounds = useMemo(() => selectedModel
    ? placedLocalBounds(selectedModel.asset) : activeBounds, [selectedModel?.asset, activeBounds]);
  const selectedPlacementReport = useMemo(() =>
    evaluateDeskPlacement(selectedBounds, selectedAnchor, desk), [selectedBounds, selectedAnchor, desk]);
  const selectedWorldBounds = useMemo(() => selectedBounds.clone().applyMatrix4(
    applyAnchorTransformToMatrix(selectedAnchor)), [selectedBounds, selectedAnchor]);

  // Release retired snapshots after commit. Moving a model replaces its record but retains its asset.
  const ownedSnapshots = useRef(new Set<XRAssemblyAsset>());
  useEffect(() => {
    const retained = new Set(placedModels.map(model => model.asset));
    for (const asset of ownedSnapshots.current) if (!retained.has(asset)) disposeXRAsset(asset);
    ownedSnapshots.current = retained;
  }, [placedModels]);
  useEffect(() => () => {
    for (const asset of ownedSnapshots.current) disposeXRAsset(asset);
    ownedSnapshots.current.clear();
  }, []);

  // The self-lock unit also gets evaluator handles, but only its surface uses them.
  const canSculpt = activeAsset.source === 'live' && output.controlHandles.length > 0 && !!activeSurface(designState);
  const selectedHandle = canSculpt
    ? output.controlHandles.find((handle) => handle.id === selectedHandleId) ?? output.controlHandles[0]
    : undefined;
  const movedCount = Object.keys(partTransforms).length;

  const handleUpdatePartTransform = useCallback((id: string, transform: XRPartTransform) => {
    const pose = normalizedTransform(transform);
    if (!pose) return;
    const home = pose.position.every(v => Math.abs(v) < 1e-6)
      && pose.quaternion.slice(0, 3).every(v => Math.abs(v) < 1e-6);
    setPartTransforms(prev => {
      if (!home) return { ...prev, [id]: pose };
      if (!Object.prototype.hasOwnProperty.call(prev, id)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);


  const handleChangeStyle = useCallback((overlayStyle: XROverlayStyle) => {
    if (selectedModelId === 'active') setOptions(prev => ({ ...prev, overlayStyle }));
    else setPlacedModels(models => models.map(model => model.id === selectedModelId
      ? { ...model, overlayStyle } : model));
  }, [selectedModelId]);

  const handleChangeMaterial = useCallback((id: MaterialId) => {
    if (selectedModelId !== 'active') {
      setPlacedModels(models => models.map(model => model.id === selectedModelId
        ? { ...model, materialId: id, overlayStyle: 'solid' } : model));
      return;
    }
    if (importedAsset) setMaterialOverride(id);
    else if (id !== designState.material.id) onChangeMaterial(id);
    setOptions((prev) => ({ ...prev, overlayStyle: 'solid', colorByTier: false }));
  }, [importedAsset, designState.material.id, onChangeMaterial, selectedModelId]);

  // A replacement can reuse every part ID. Never let poses from a different
  // assembly leak into it. Remote replacements already include the teacher's poses.
  useLayoutEffect(() => {
    if (!importedModel?.files) return;
    setPartTransforms({});
    setSelectedModelId('active');
    setMaterialOverride(null);
    setOptions(prev => ({ ...prev, ...importOptions(importedModel.asset),
      overlayStyle: prev.viewMode === 'rokid' ? 'hologram' : 'solid' }));
    if (window.innerWidth >= 1280) setLeftOpen(true);
  }, [importedModel]);

  // Clamp currentStep and clear stale focused/checked part IDs when asset changes
  useEffect(() => {
    const validIds = new Set(activeAsset.parts.map((p) => p.id));
    const maxStep = activeAsset.assemblySteps.length;
    setPartTransforms((prev) => {
      const entries = Object.entries(prev);
      if (entries.every(([id]) => validIds.has(id))) return prev;
      return Object.fromEntries(entries.filter(([id]) => validIds.has(id)));
    });
    setOptions((prev) => {
      const nextStep = Math.min(prev.currentStep, maxStep);
      const leaveSculpt = !canSculpt && prev.toolMode === 'sculpt';
      const nextFocused = prev.focusedPartId && validIds.has(prev.focusedPartId) ? prev.focusedPartId : null;
      const nextChecked = prev.checkedPartIds.filter((id) => validIds.has(id));
      if (
        !leaveSculpt && (canSculpt || !prev.showControlPoints) &&
        nextStep === prev.currentStep &&
        nextFocused === prev.focusedPartId &&
        nextChecked.length === prev.checkedPartIds.length
      ) {
        return prev;
      }
      return {
        ...prev,
        ...(!canSculpt && { showControlPoints: false }),
        ...(leaveSculpt && { toolMode: 'move-model' as const }),
        currentStep: nextStep,
        focusedPartId: nextFocused,
        checkedPartIds: nextChecked,
      };
    });
  }, [activeAsset, canSculpt]);

  // Auto-collapse sidebars on mobile / narrow screens when entering Camera AR
  useEffect(() => {
    if (options.viewMode === 'camera' && typeof window !== 'undefined' && window.innerWidth < 1200) {
      setLeftOpen(false);
      setRightOpen(false);
    }
  }, [options.viewMode]);

  const toggleLeftPanel = useCallback(() => {
    setLeftOpen((prev) => {
      const next = !prev;
      if (next && typeof window !== 'undefined' && window.innerWidth < 1180) {
        setRightOpen(false);
      }
      return next;
    });
  }, []);

  const toggleRightPanel = useCallback(() => {
    setRightOpen((prev) => {
      const next = !prev;
      if (next && typeof window !== 'undefined' && window.innerWidth < 1180) {
        setLeftOpen(false);
      }
      return next;
    });
  }, []);

  const handleChangeOptions = useCallback((patch: Partial<XRAssemblyOptions>) => {
    setOptions((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleChangeAnchor = useCallback((patch: Partial<XRAnchorTransform>) => {
    setOptions((prev) => ({ ...prev, anchor: { ...prev.anchor, ...patch } }));
  }, []);

  const handleUpdateModelAnchor = useCallback((id: string, patch: Partial<XRAnchorTransform>) => {
    if (id === 'active') return handleChangeAnchor(patch);
    setPlacedModels(models => models.map(model => model.id === id
      ? { ...model, anchor: { ...model.anchor, ...patch } } : model));
  }, [handleChangeAnchor]);

  const handleUpdateSelectedAnchor = useCallback((patch: Partial<XRAnchorTransform>) => {
    handleUpdateModelAnchor(selectedModelId, patch);
  }, [handleUpdateModelAnchor, selectedModelId]);

  const handleCloneActiveToSpace = useCallback(() => {
    const serial = nextModelId.current++;
    const id = `placed-${serial}`;
    const asset = cloneAssetForPlacement(activeAsset, materialOverride);
    const { anchor, overlayStyle } = options;
    setPlacedModels(models => {
      // Search from the nearest slot so deleting or moving an earlier copy never causes an overlap.
      const occupied = models.map(model => placedLocalBounds(model.asset)
        .applyMatrix4(applyAnchorTransformToMatrix(model.anchor)));
      let candidate = nextPlacementAnchor(anchor, 0, activeBounds);
      for (let slot = 1; slot <= models.length + 3; slot++) {
        const box = activeBounds.clone().applyMatrix4(applyAnchorTransformToMatrix(candidate));
        if (!occupied.some(other => other.intersectsBox(box))) break;
        if (slot === models.length + 3) {
          // Large earlier designs can span several slots. Fall back to the far right edge.
          const right = occupied.reduce((edge, other) => Math.max(edge, other.max.x), box.min.x);
          candidate.xMm += Math.ceil((right - box.min.x) * 1000) + 80;
          break;
        }
        candidate = nextPlacementAnchor(anchor, slot, activeBounds);
      }
      return [...models, { id, title: `#${serial} · ${asset.title}`, asset, anchor: candidate,
        overlayStyle, materialId: materialOverride }];
    });
    setSelectedModelId(id);
  }, [activeAsset, activeBounds, materialOverride, options.anchor, options.overlayStyle]);

  const handleDeletePlacedModel = useCallback((id: string) => {
    setPlacedModels(models => models.filter(model => model.id !== id));
    setSelectedModelId(current => current === id ? 'active' : current);
  }, []);

  const handleClearPlacedModels = useCallback(() => {
    setPlacedModels([]);
    setSelectedModelId('active');
  }, []);

  const handleSnapModel = (id: string) => {
    if (!desk.enabled) return;
    const model = placedModels.find(item => item.id === id);
    const local = model ? placedLocalBounds(model.asset) : activeBounds;
    const report = evaluateDeskPlacement(local, model?.anchor ?? options.anchor, desk);
    setSelectedModelId(id);
    handleUpdateModelAnchor(id, { yMm: report.snapYMm });
  };

  const handleSnapSelectedToDesk = useCallback(() => {
    if (desk.enabled) handleUpdateSelectedAnchor({ yMm: selectedPlacementReport.snapYMm });
  }, [desk.enabled, handleUpdateSelectedAnchor, selectedPlacementReport.snapYMm]);

  const handleQuickDeskPreset = useCallback((height?: number) => {
    const box = activeBounds.clone().applyMatrix4(applyAnchorTransformToMatrix(options.anchor));
    const center = box.getCenter(new Vector3());
    const surface: XRDeskSurface = { ...DEFAULT_XR_DESK, enabled: true,
      center: [center.x, height ?? box.min.y, center.z], yawDeg: options.anchor.yawDeg };
    setDesk(surface);
    if (options.toolMode === 'frame-desk') handleChangeOptions({ toolMode: 'move-model' });
    return surface;
  }, [activeBounds, options.anchor, options.toolMode, handleChangeOptions]);

  const handleChangeRokid = useCallback((patch: Partial<RokidConfig>) => {
    setOptions((prev) => ({ ...prev, rokid: { ...prev.rokid, ...patch } }));
  }, []);

  const handleReturnToLive = useCallback(() => {
    setPartTransforms({});
    setSelectedModelId('active');
    setMaterialOverride(null);
    onChangeImport(null);
    setOptions(prev => ({ ...prev, ...importOptions(liveAsset) }));
    onNotify('已切回实时同步 Phase 1 当前设计');
  }, [liveAsset, onChangeImport, onNotify]);

  const liveDesign = !importedAsset && selectedModelId === 'active';
  const surface = liveDesign ? activeSurface(designState) : null;
  const handleSwitchDesign = useCallback((patch: Parameters<typeof onPatchDesignState>[0], label: string) => {
    setSelectedModelId('active');
    if (patch.module && patch.module !== designState.module) setFoldTarget(null);
    if (importedAsset) {
      onChangeImport(null);
      setMaterialOverride(null);
    }
    // Old step filters and saved poses can hide a replacement that reuses part IDs.
    const replacing = importedAsset || (patch.module && patch.module !== designState.module)
      || (patch.origami?.assemblyMode && patch.origami.assemblyMode !== designState.origami.assemblyMode)
      || (patch.selfLock?.viewMode && patch.selfLock.viewMode !== designState.selfLock.viewMode)
      || (patch.unitModel?.assemblyMode && patch.unitModel.assemblyMode !== designState.unitModel.assemblyMode)
      || (patch.surface?.type && patch.surface.type !== activeSurface(designState));
    if (replacing) setPartTransforms({});
    setOptions(prev => ({
      ...prev, ...(importedAsset && importOptions(liveAsset)),
      ...(replacing && { checkedPartIds: [] }),
      currentStep: 0, focusedPartId: null, explodedFactor: 0,
    }));
    onPatchDesignState(patch);
    onNotify('已切换：' + label);
  }, [designState, importedAsset, liveAsset, onChangeImport, onPatchDesignState, onNotify]);

  const handleSelectPart = useCallback((focusedPartId: string | null) => {
    setOptions(prev => prev.focusedPartId === focusedPartId ? prev : { ...prev, focusedPartId });
  }, []);

  const handlePartSnapped = useCallback((partId: string) => {
    // Both controllers can complete a snap in the same frame, including in overview.
    setOptions(prev => ({
      ...prev,
      focusedPartId: prev.focusedPartId === partId ? null : prev.focusedPartId,
      checkedPartIds: prev.checkedPartIds.includes(partId) ? prev.checkedPartIds : [...prev.checkedPartIds, partId],
    }));
    onNotify(`✓ 零件 ${partId} 已磁吸拼接归位`);
  }, [onNotify]);

  const togglePartChecked = useCallback((partId: string) => {
    setOptions((prev) => {
      const exists = prev.checkedPartIds.includes(partId);
      return {
        ...prev,
        checkedPartIds: exists
          ? prev.checkedPartIds.filter((id) => id !== partId)
          : [...prev.checkedPartIds, partId],
      };
    });
  }, []);

  const checkedSet = useMemo(() => new Set(options.checkedPartIds), [options.checkedPartIds]);
  const activeStepInfo =
    options.currentStep > 0
      ? activeAsset.assemblySteps.find((s) => s.step === options.currentStep) ?? activeAsset.assemblySteps[0]
      : null;

  const visibleStepParts = useMemo(() => {
    const filtered =
      options.currentStep === 0
        ? activeAsset.parts
        : activeAsset.parts.filter((p) => p.stepIndex === options.currentStep);
    return filtered.filter((p) => p.group !== 'RIVET').length > 0
      ? filtered.filter((p) => p.group !== 'RIVET')
      : filtered;
  }, [activeAsset.parts, options.currentStep]);

  const totalNonRivet = useMemo(
    () => activeAsset.parts.filter((p) => p.group !== 'RIVET').length || activeAsset.parts.length,
    [activeAsset.parts],
  );
  const totalChecked = useMemo(
    () =>
      activeAsset.parts.filter((p) => (p.group !== 'RIVET' || totalNonRivet === activeAsset.parts.length) && checkedSet.has(p.id))
        .length,
    [activeAsset.parts, checkedSet, totalNonRivet],
  );
  const progressPct = totalNonRivet > 0 ? Math.round((totalChecked / totalNonRivet) * 100) : 0;

  const markVisibleStepChecked = (checked: boolean) => {
    const ids = visibleStepParts.map((p) => p.id);
    setOptions((prev) => {
      const next = new Set(prev.checkedPartIds);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return { ...prev, checkedPartIds: Array.from(next) };
    });
  };

  const overlayModes: Array<{ id: XROverlayStyle; label: string }> = [
    { id: 'solid', label: '实体材质' },
    { id: 'hologram', label: '全息透视' },
    { id: 'blueprint', label: '工程蓝图' },
    { id: 'xray', label: 'X光透视' },
    { id: 'wireframe', label: '精简线框' },
  ];
  const selectedStyle = selectedModel?.overlayStyle ?? options.overlayStyle;
  const selectedMaterial = selectedModel
    ? selectedModel.materialId ?? selectedModel.asset.material.id : materialOverride ?? activeAsset.material.id;
  const choiceClass = (active: boolean) =>
    `rounded border px-1 py-1.5 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-40 ${
      active ? 'border-swiss-cobalt bg-swiss-cobaltSoft text-swiss-cobalt'
        : 'border-swiss-line bg-white text-swiss-ink hover:border-swiss-cobalt/50'
    }`;

  // Desktop adjustments use the same anchor-local pose and normalized offsets as the XR tools.
  const editPoint = options.showControlPoints && canSculpt;
  const nudge = (axis: number, direction: number) => {
    const mm = direction * 5;
    if (editPoint && selectedHandle) {
      const [dx, dy, dz] = selectedHandle.offset;
      const offset = { dx, dy, dz };
      offset[(['dx', 'dy', 'dz'] as const)[axis]] += mm / designState.surface.scale;
      onUpdateControlPoint(selectedHandle.id, offset);
    } else if (options.toolMode === 'move-model') {
      const key = (['xMm', 'yMm', 'zMm'] as const)[axis];
      handleUpdateSelectedAnchor({ [key]: selectedAnchor[key] + mm });
    } else if (options.focusedPartId) {
      const id = options.focusedPartId;
      const current = Object.prototype.hasOwnProperty.call(partTransforms, id) ? partTransforms[id] : undefined;
      const position: XRPartTransform['position'] = current ? [...current.position] : [0, 0, 0];
      const rotation = new Quaternion(...(current?.quaternion ?? [0, 0, 0, 1]));
      if (axis === 3) {
        rotation.premultiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), direction * Math.PI / 12));
      } else {
        position[axis] += mm * 0.001;
      }
      handleUpdatePartTransform(id, { position, quaternion: rotation.toArray() });
    }
  };

  const isCleanProjection = options.viewMode === 'rokid' && options.rokid.cleanProjection;

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden bg-swiss-paper">
      {/* Left Panel: Asset Source + Assembly Steps + Interactive Part Checklist */}
      {leftOpen && !isCleanProjection && (
        <aside className="absolute inset-y-0 left-0 z-[35] flex w-[300px] max-w-[85vw] shrink-0 flex-col overflow-y-auto border-r border-swiss-line bg-white shadow-xl min-[1080px]:static min-[1080px]:z-20 min-[1080px]:shadow-none xl:w-[308px]">
          {/* Source Switcher & File Import */}
          <div className="border-b border-swiss-line bg-swiss-paper p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-wider text-swiss-cobalt">
                  PHASE 2 · 象山 XR 辅助搭建
                </p>
                <p className="truncate text-xs font-bold text-swiss-ink" title={activeAsset.title}>
                  {activeAsset.title}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShareOpen(true)}
                className="inline-flex h-7 shrink-0 items-center gap-1 rounded border border-swiss-cobalt bg-swiss-cobalt px-2 text-[11px] font-semibold text-white hover:bg-swiss-cobaltHover"
                title="生成二维码，用 PICO 或手机扫码直接打开"
              >
                <QrCode className="h-3.5 w-3.5" />
                发至设备
              </button>
            </div>

            {/* File drops are handled by the shared import dialog in App. */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFile(true);
              }}
              onDragLeave={() => setIsDraggingFile(false)}
              onDrop={() => setIsDraggingFile(false)}
              className={`mt-2.5 rounded border border-dashed px-2.5 py-2 text-[11px] transition ${
                isDraggingFile
                  ? 'border-swiss-cobalt bg-swiss-cobaltSoft'
                  : 'border-swiss-lineStrong bg-white'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium text-swiss-muted">
                  数据源：<strong className="text-swiss-ink">{activeAsset.sourceLabel}</strong>
                </span>
                <button
                  type="button"
                  onClick={onOpenImport}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-swiss-line bg-swiss-paper px-2 py-1 text-[11px] font-semibold text-swiss-ink hover:border-swiss-cobalt hover:text-swiss-cobalt"
                >
                  <FileUp className="h-3 w-3" />
                  导入模型
                </button>
              </div>

              <p className="mt-1.5 text-[10px] text-swiss-muted">
                {importedAsset?.modelImport
                  ? `解析单位 ${importedAsset.modelImport.unit} · ${importedAsset.modelImport.up} 向上 · 拖入文件可替换`
                  : '可拖入 STEP、GLB、OBJ、STL 或 XR JSON'}
              </p>
              {importedAsset && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-swiss-line pt-1.5">
                  <button
                    type="button"
                    onClick={handleReturnToLive}
                    className="inline-flex items-center gap-1 rounded border border-swiss-line bg-white px-2 py-0.5 text-[10px] font-semibold text-swiss-ink hover:border-swiss-cobalt hover:text-swiss-cobalt"
                  >
                    <RefreshCcw className="h-3 w-3" />
                    切回 Phase 1 实时同步
                  </button>
                  {importedAsset.designState && onSyncImportedDesignState && (
                    <button
                      type="button"
                      onClick={() => {
                        onSyncImportedDesignState(importedAsset.designState!);
                        handleReturnToLive();
                        onNotify('已将导入方案回写到 Phase 1 工作台');
                      }}
                      className="inline-flex items-center gap-1 rounded border border-swiss-cobalt/40 bg-swiss-cobaltSoft px-2 py-0.5 text-[10px] font-semibold text-swiss-cobalt"
                    >
                      同步回 Phase 1 编辑
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Overall Assembly Progress Bar */}
            {!activeAsset.modelImport && <div className="mt-2.5">
              <div className="flex items-center justify-between text-[10px] font-semibold">
                <span className="text-swiss-muted">物理搭建完成度</span>
                <span className="font-mono text-swiss-ink">
                  {totalChecked} / {totalNonRivet} 件 ({progressPct}%)
                </span>
              </div>
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-swiss-line">
                <div
                  className="h-full rounded-full bg-swiss-engrave transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>}
          </div>

          {activeAsset.modelImport ? <ImportedPartsPanel key={activeAsset.parts[0].geometry.uuid}
            asset={activeAsset} transforms={partTransforms} focused={options.focusedPartId}
            onFocus={focusedPartId => handleChangeOptions({ focusedPartId, currentStep: 0, toolMode: 'grab-part' })}
            onAction={action => actionRef.current?.(action)} /> : <>
          {/* Step Navigation Tabs */}
          <div className="border-b border-swiss-line px-3 py-2.5">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-bold text-swiss-ink">装配步骤导航</span>
              <span className="font-mono text-[10px] text-swiss-muted">
                共 {activeAsset.assemblySteps.length} 步
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => handleChangeOptions({ currentStep: 0, focusedPartId: null })}
                className={`rounded border px-2 py-1 text-[11px] font-semibold transition ${
                  options.currentStep === 0
                    ? 'border-swiss-cobalt bg-swiss-cobalt text-white'
                    : 'border-swiss-line bg-swiss-paper text-swiss-ink hover:border-swiss-cobalt'
                }`}
              >
                全景总览
              </button>
              {activeAsset.assemblySteps.map((step) => {
                const isActive = options.currentStep === step.step;
                const stepDoneCount = step.partIds.filter((id) => checkedSet.has(id)).length;
                const stepAllDone = step.partIds.length > 0 && stepDoneCount === step.partIds.length;
                return (
                  <button
                    key={step.step}
                    type="button"
                    onClick={() => handleChangeOptions({ currentStep: step.step, focusedPartId: null })}
                    className={`inline-flex items-center gap-1 rounded border px-2 py-1 font-mono text-[11px] font-semibold transition ${
                      isActive
                        ? 'border-swiss-cobalt bg-swiss-cobalt text-white'
                        : stepAllDone
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                          : 'border-swiss-line bg-white text-swiss-ink hover:border-swiss-cobalt'
                    }`}
                  >
                    {stepAllDone && <Check className="h-3 w-3" />}
                    S{step.step}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Current Step Instructions Card */}
          <div className="border-b border-swiss-line bg-swiss-cobaltSoft/45 px-3 py-2.5">
            {activeStepInfo ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="rounded bg-swiss-cobalt px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                    STEP {activeStepInfo.step}
                  </span>
                  <span className="font-mono text-[10px] text-swiss-muted">
                    {activeStepInfo.partIds.length} 个零件
                  </span>
                </div>
                <h3 className="mt-1.5 text-xs font-bold leading-snug text-swiss-ink">
                  {activeStepInfo.title}
                </h3>
                <p className="mt-1 text-[11px] leading-relaxed text-swiss-muted">
                  {activeStepInfo.description}
                </p>
              </>
            ) : (
              <>
                <h3 className="text-xs font-bold text-swiss-ink">全景总装视图</h3>
                <p className="mt-1 text-[11px] leading-relaxed text-swiss-muted">
                  当前显示全部 {activeAsset.parts.length} 个零件的 1:1 成品形态。点击上方 S1…S{activeAsset.assemblySteps.length} 进入分步插接引导，或在 3D 视口直接点击任意零件聚焦查看。
                </p>
              </>
            )}
          </div>

          {/* Interactive Part Checklist */}
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex items-center justify-between border-b border-swiss-line px-3 py-2">
              <span className="text-[11px] font-bold text-swiss-ink">
                {options.currentStep === 0 ? '全部零件清单' : `第 ${options.currentStep} 步零件清单`}
                <span className="ml-1 font-mono font-normal text-swiss-muted">({visibleStepParts.length})</span>
              </span>
              <div className="flex items-center gap-1.5 text-[10px]">
                <button
                  type="button"
                  onClick={() => markVisibleStepChecked(true)}
                  className="font-semibold text-swiss-cobalt hover:underline"
                >
                  全部已装
                </button>
                <span className="text-swiss-lineStrong">/</span>
                <button
                  type="button"
                  onClick={() => markVisibleStepChecked(false)}
                  className="text-swiss-muted hover:text-swiss-ink hover:underline"
                >
                  清空
                </button>
              </div>
            </div>

            <div className="flex-1 space-y-1 overflow-y-auto p-2">
              {visibleStepParts.map((part) => {
                const isFocused = options.focusedPartId === part.id;
                const isChecked = checkedSet.has(part.id);
                return (
                  <div
                    key={part.id}
                    className={`flex items-center gap-2 rounded border px-2 py-1.5 text-xs transition ${
                      isFocused
                        ? 'border-amber-500 bg-amber-50'
                        : isChecked
                          ? 'border-emerald-200 bg-emerald-50/60'
                          : 'border-swiss-line bg-white hover:border-swiss-cobalt/60'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => togglePartChecked(part.id)}
                      className="shrink-0 text-swiss-muted hover:text-swiss-engrave"
                      title={isChecked ? '取消已装标记' : '标记为已安装'}
                    >
                      {isChecked ? (
                        <CheckCircle2 className="h-4 w-4 text-swiss-engrave" />
                      ) : (
                        <Circle className="h-4 w-4" />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        handleChangeOptions({
                          focusedPartId: isFocused ? null : part.id,
                          currentStep: options.currentStep === 0 ? part.stepIndex : options.currentStep,
                        })
                      }
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="flex items-center gap-1.5 font-mono text-[11px] font-bold text-swiss-ink">
                          {part.tierColor && (
                            <span
                              className="inline-block h-2 w-2 rounded-full"
                              style={{ backgroundColor: part.tierColor }}
                            />
                          )}
                          {part.label}
                          {part.sizeTier && (
                            <span className="rounded bg-swiss-subtle px-1 py-0.2 text-[9px] font-semibold text-swiss-muted">
                              {part.sizeTier}
                            </span>
                          )}
                        </span>
                        {part.dimensionsMm && (
                          <span className="font-mono text-[10px] text-swiss-muted">
                            {part.dimensionsMm[0]}×{part.dimensionsMm[1]}mm
                          </span>
                        )}
                      </div>
                      {part.craftHint && (
                        <p className="mt-0.5 truncate text-[10px] text-swiss-muted">{part.craftHint}</p>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
          </>}
        </aside>
      )}

      {/* Center Stage: XR / Camera AR / Desktop Viewport + Panel Toggle Buttons */}
      <section className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {!isCleanProjection && (
          <>
            <button
              type="button"
              onClick={toggleLeftPanel}
              className={`absolute ${leftOpen ? 'left-[min(304px,86vw)] min-[1080px]:left-2' : 'left-2'} top-1/2 z-40 inline-flex -translate-y-1/2 items-center gap-1 rounded-md border border-swiss-line bg-white/95 px-2 py-1.5 text-[11px] font-semibold text-swiss-ink shadow-md backdrop-blur hover:border-swiss-cobalt hover:text-swiss-cobalt`}
              title={leftOpen ? '收起步骤栏（全屏 AR）' : '展开装配步骤与零件清单'}
            >
              {leftOpen ? <PanelLeftClose className="h-3.5 w-3.5" /> : <PanelLeftOpen className="h-3.5 w-3.5" />}
              {!leftOpen && <span className="hidden sm:inline">{activeAsset.modelImport ? '零件清单' : '步骤清单'}</span>}
            </button>

            <button
              type="button"
              onClick={toggleRightPanel}
              className={`absolute ${rightOpen ? 'right-[min(292px,86vw)] xl:right-2' : 'right-2'} top-1/2 z-40 inline-flex -translate-y-1/2 items-center gap-1 rounded-md border border-swiss-line bg-white/95 px-2 py-1.5 text-[11px] font-semibold text-swiss-ink shadow-md backdrop-blur hover:border-swiss-cobalt hover:text-swiss-cobalt`}
              title={rightOpen ? '收起校准面板（全屏 AR）' : '展开叠影与 1:1 校准'}
            >
              {!rightOpen && <span className="hidden sm:inline">叠影校准</span>}
              {rightOpen ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}
            </button>
          </>
        )}

        {host && !isCleanProjection && bridgeStatus?.bridgeAvailable && (
          <PicoConnectToolbar bridgeStatus={bridgeStatus} headsetConnected={live.liveConnected}
            launchingPico={live.launchingPico} onLaunchPicoUsb={live.launch} onNotify={onNotify}
            autoSync={autoSync} onAutoSync={onAutoSync} mirrorMode={live.mirrorMode} onMirrorMode={live.chooseView} />
        )}
        {host && !isCleanProjection && (live.mirrorMode !== 'off' || live.liveConnected) && (
          <PicoLiveHudOverlay remoteTelemetryRef={live.remoteTelemetryRef} mirrorMode={live.mirrorMode} onMirrorMode={live.chooseView} />
        )}
        <XRAssemblyViewport
          liveRole={role}
          liveConnected={live.liveConnected}
          liveStatusLabel={(!host || bridgeStatus || initialLiveSync) ? live.liveStatusLabel : undefined}
          telemetryCollectorRef={host ? undefined : live.telemetryCollectorRef}
          remoteTelemetryRef={live.remoteTelemetryRef}
          remoteMotionRef={live.remoteMotionRef}
          mirrorMode={live.mirrorMode}
          asset={activeAsset}
          boundsMeters={activeBounds}
          designState={designState}
          onPatchDesignState={onPatchDesignState}
          onSwitchDesign={handleSwitchDesign}
          desk={desk}
          onChangeDesk={setDesk}
          onPresetDesk={handleQuickDeskPreset}
          actionRef={actionRef}
          foldTarget={foldTarget}
          setFoldTarget={setFoldTarget}
          onPartSnapped={handlePartSnapped}
          onChangeStyle={handleChangeStyle}
          placedModels={placedModels}
          selectedModelId={selectedModelId}
          onSelectModel={setSelectedModelId}
          onUpdateModelAnchor={handleUpdateModelAnchor}
          onCloneActiveToSpace={handleCloneActiveToSpace}
          onDeletePlacedModel={handleDeletePlacedModel}
          onClearPlacedModels={handleClearPlacedModels}
          onSnapSelectedToDesk={handleSnapSelectedToDesk}
          placementReport={selectedPlacementReport}
          selectedWorldBounds={selectedWorldBounds}
          materialOverride={materialOverride}
          controlHandles={canSculpt ? output.controlHandles : NO_HANDLES}
          selectedHandleId={selectedHandle?.id}
          onSelectHandle={setSelectedHandleId}
          surfaceScale={designState.surface.scale}
          partTransforms={partTransforms}
          onUpdatePartTransform={handleUpdatePartTransform}
          onSetPartTransforms={setPartTransforms}
          onUpdateControlPoint={onUpdateControlPoint}
          onResetControlPoints={onResetControlPoints}
          onChangeMaterial={handleChangeMaterial}
          options={options}
          onChangeOptions={handleChangeOptions}
          onChangeAnchor={handleUpdateSelectedAnchor}
          onChangeRokid={handleChangeRokid}
          onSelectPart={handleSelectPart}
          onNotify={onNotify}
        />
      </section>

      {/* Right Panel: Hardware Calibration + Overlay Visuals + 1:1 Table Anchor */}
      {rightOpen && !isCleanProjection && (
        <aside className="absolute inset-y-0 right-0 z-[35] flex w-[288px] max-w-[85vw] shrink-0 flex-col overflow-y-auto border-l border-swiss-line bg-white shadow-xl xl:static xl:z-20 xl:w-[292px] xl:shadow-none">
          {/* Hardware-Specific Card: Rokid Max 2 (RA301) */}
          {options.viewMode === 'rokid' && (
            <div className="border-b border-sky-200 bg-sky-50/70 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-bold text-sky-950">
                  <Sparkles className="h-3.5 w-3.5 text-sky-600" />
                  Rokid Max 2 (RA301) 光学设置
                </div>
                <span className="rounded bg-sky-600 px-1.5 py-0.5 font-mono text-[9px] font-bold text-white">
                  OST 50°
                </span>
              </div>

              <div className="grid grid-cols-3 gap-1">
                {(
                  [
                    { id: 'ost-2d', label: '2D 透视', sub: '默认 1080p' },
                    { id: 'sbs-half', label: 'Half-SBS', sub: '亮度键 2s' },
                    { id: 'sbs-full', label: 'Full-SBS', sub: '亮度键 8s' },
                  ] as const
                ).map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => handleChangeRokid({ displayMode: mode.id })}
                    className={`rounded border px-1.5 py-1.5 text-center transition ${
                      options.rokid.displayMode === mode.id
                        ? 'border-sky-600 bg-sky-600 text-white'
                        : 'border-sky-200 bg-white text-sky-950 hover:border-sky-400'
                    }`}
                  >
                    <div className="text-[10px] font-bold">{mode.label}</div>
                    <div
                      className={`text-[9px] ${
                        options.rokid.displayMode === mode.id ? 'text-sky-100' : 'text-swiss-muted'
                      }`}
                    >
                      {mode.sub}
                    </div>
                  </button>
                ))}
              </div>

              {options.rokid.displayMode !== 'ost-2d' && (
                <div className="space-y-2 pt-0.5">
                  <div>
                    <div className="flex justify-between text-[11px]">
                      <span className="font-medium text-sky-900">瞳距 IPD（Max 2: 53–75mm）</span>
                      <span className="font-mono font-bold text-sky-950">{options.rokid.ipdMm} mm</span>
                    </div>
                    <input
                      type="range"
                      min={53}
                      max={75}
                      step={1}
                      value={options.rokid.ipdMm}
                      onChange={(e) => handleChangeRokid({ ipdMm: parseInt(e.target.value, 10) })}
                      className="swiss-slider mt-1"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px]">
                      <span className="font-medium text-sky-900">立体汇聚视距</span>
                      <span className="font-mono font-bold text-sky-950">
                        {options.rokid.convergenceMeters.toFixed(2)} m
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.35}
                      max={1.5}
                      step={0.05}
                      value={options.rokid.convergenceMeters}
                      onChange={(e) => handleChangeRokid({ convergenceMeters: parseFloat(e.target.value) })}
                      className="swiss-slider mt-1"
                    />
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => handleChangeRokid({ highContrastGlow: !options.rokid.highContrastGlow })}
                className={`flex w-full items-center justify-between rounded border px-2.5 py-1.5 text-[11px] font-semibold ${
                  options.rokid.highContrastGlow
                    ? 'border-sky-600 bg-white text-sky-900'
                    : 'border-sky-200 bg-white/70 text-swiss-muted'
                }`}
              >
                <span>Birdbath 棱镜高亮增透</span>
                <span className="font-mono text-[10px]">{options.rokid.highContrastGlow ? 'ON' : 'OFF'}</span>
              </button>

              <p className="rounded border border-sky-200/80 bg-white/90 p-2 text-[10px] leading-relaxed text-sky-950">
                <strong>佩戴提示：</strong>取下遮光罩，纯黑背景在 Micro-OLED 镜片中呈完全透明。支持键盘/Station 2 快捷键：
                <code className="mx-0.5 font-mono">←/→</code>切步 · <code className="mx-0.5 font-mono">空格</code>动效 ·{' '}
                <code className="mx-0.5 font-mono">WASD/QE</code>微调 · <code className="mx-0.5 font-mono">F</code>全屏 ·{' '}
                <code className="mx-0.5 font-mono">H</code>纯净投影。
              </p>
            </div>
          )}

          {/* Hardware-Specific Card: PICO 4 Ultra */}
          {options.viewMode === 'pico' && (
            <div className="border-b border-swiss-cobalt/25 bg-swiss-cobaltSoft/60 p-3.5 space-y-2 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 text-xs font-bold text-swiss-ink">
                  <Glasses className="h-3.5 w-3.5 text-swiss-cobalt" />
                  PICO 4 Ultra 手柄操控映射
                </span>
                <span className="rounded bg-swiss-cobalt px-1.5 py-0.5 font-mono text-[9px] font-bold text-white">
                  6DoF VST
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[10px] text-swiss-ink">
                <div className="rounded border border-swiss-line bg-white p-1.5">
                  <strong className="text-swiss-cobalt">左摇杆</strong>：桌面 X/Z 平移
                </div>
                <div className="rounded border border-swiss-line bg-white p-1.5">
                  <strong className="text-swiss-cobalt">右摇杆</strong>：Yaw 旋转 / 升降
                </div>
                <div className="rounded border border-swiss-line bg-white p-1.5">
                  <strong className="text-swiss-cobalt">中指握柄</strong>：握住模型或空处，转腕旋转
                </div>
                <div className="rounded border border-swiss-line bg-white p-1.5">
                  <strong className="text-swiss-cobalt">A / X</strong> · {activeAsset.modelImport ? '下一件 / 上一件' : '下一步 / 上一步'}
                </div>
                <div className="rounded border border-swiss-line bg-white p-1.5">
                  <strong className="text-swiss-cobalt">B / Y</strong> · {activeAsset.modelImport ? '取下或装回 / 全拆' : '插接动效 / 爆炸'}
                </div>
                <div className="rounded border border-swiss-line bg-white p-1.5">
                  <strong className="text-swiss-cobalt">扳机</strong>：移动旋转模式下抓取模型
                </div>
              </div>
            </div>
          )}

          <div className="shrink-0 space-y-2 border-b border-swiss-line p-3 text-[11px]">
            <strong>空间交互模式</strong>
            <div className="grid grid-cols-2 gap-1">
              {toolModes.map(({ id, label }) => (
                <button key={id} type="button" disabled={id === 'sculpt' && !!importedAsset}
                  aria-pressed={options.toolMode === id} className={choiceClass(options.toolMode === id)}
                  onClick={() => actionRef.current?.('mode:' + id)}>
                  {label}
                </button>
              ))}
            </div>
            <button type="button" className={`${choiceClass(options.showControlPoints)} w-full`}
              aria-pressed={options.showControlPoints} disabled={!!importedAsset}
              onClick={() => actionRef.current?.('toggle:control-points')}>
              空间操控点变形 · {options.showControlPoints ? '开' : '关'}
            </button>
            {importedAsset && <p className="text-swiss-muted">导入的静态模型不支持参数操控点，请切回实时设计</p>}
            <div className="space-y-1 rounded bg-swiss-cobaltSoft/60 p-2 leading-relaxed text-swiss-ink">
              {activeAsset.modelImport && options.toolMode === 'grab-part' ? <>
                <p><strong>桌面</strong> · 拖动零件，滚轮缩放。可用 ← / → 选择零件，在下方微调。</p>
                <p><strong>PICO</strong> · 按住扳机抓取，转腕旋转，摇杆调远近。A / X 选件，B 取下或装回，Y 全部拆开。</p>
              </> : <>
              <p><strong>PICO</strong> · 扳机选模型或点面板，拖标题栏移动面板。握柄抓模型，转腕旋转。双手同握转向，解锁实尺后可拉伸缩放。</p>
              <p>扳机抓零件或曲面控制点，摇杆调远近。框桌时面对桌边，用青色光标点两个对角，或按住扳机拖过 8 cm 后松开。</p>
              {options.viewMode === 'desktop' && <p className="text-swiss-cobalt">移动旋转模式下拖动平移，Shift 拖动旋转，Alt 拖动升降。点「空间面板」预览四个标签页。</p>}
              </>}
            </div>
            {editPoint && selectedHandle && (
              <select aria-label="曲面控制点" value={selectedHandle.id}
                className="w-full rounded border border-swiss-line bg-white p-1"
                onChange={(event) => setSelectedHandleId(event.target.value)}>
                {output.controlHandles.map((h) => <option key={h.id} value={h.id}>{h.id} · {h.label}</option>)}
              </select>
            )}
            {options.toolMode === 'frame-desk' ? (
              <p className="text-swiss-cobalt">鼠标从一个桌角拖至对角，松开确定。切换工具可取消。</p>
            ) : !editPoint && options.toolMode === 'grab-part' && !options.focusedPartId ? (
              <p className="text-swiss-muted">点选零件后，可微调位置和旋转角度。</p>
            ) : (
              <>
                <p className="truncate text-swiss-muted">
                  {editPoint ? selectedHandle?.id : options.toolMode === 'grab-part' ? options.focusedPartId : '整体'} · 每次移动 5 mm
                </p>
                <div className="flex gap-1">
                  {['X', 'Y', 'Z', ...(!editPoint && options.toolMode === 'grab-part' ? ['转15°'] : [])].map((axis, i) => (
                    <div key={axis} className="flex flex-1 items-center justify-between rounded border border-swiss-line">
                      <button type="button" aria-label={`${axis} 减少`} className="px-1.5 py-1 text-swiss-cobalt"
                        onClick={() => nudge(i, -1)}>−</button>
                      <span className="whitespace-nowrap text-[10px]">{axis}</span>
                      <button type="button" aria-label={`${axis} 增加`} className="px-1.5 py-1 text-swiss-cobalt"
                        onClick={() => nudge(i, 1)}>+</button>
                    </div>
                  ))}
                </div>
              </>
            )}
            <div className="flex gap-1">
              <button type="button" onClick={() => actionRef.current?.('reset:parts')}
                className={`${choiceClass(false)} flex-1`}>
                复位所有零件 <span className="rounded bg-swiss-cobaltSoft px-1 font-mono text-swiss-cobalt">{movedCount}</span>
              </button>
              {canSculpt && (
                <button type="button" onClick={() => actionRef.current?.('reset:sculpt')} className={`${choiceClass(false)} flex-1`}>
                  重置曲面变形
                </button>
              )}
            </div>
          </div>

          <details open={!activeAsset.modelImport} className="group shrink-0 border-b border-swiss-line p-3 text-[11px]">
            <summary className="cursor-pointer text-xs font-bold text-swiss-ink">
              网页参数同步
              <span className="float-right text-[10px] font-semibold text-swiss-cobalt">Phase 1 · 实时</span>
            </summary>
            <div className="mt-2.5 space-y-2">
              {(importedAsset || selectedModel) && (
                <p className="rounded bg-sky-50 px-2 py-1.5 text-sky-900">
                  选择工艺或曲面会切回实时主模型。滑块只调整实时设计，已复制的模型保持不变。
                </p>
              )}
              <div className="grid grid-cols-6 gap-1">
                {modules.map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={liveDesign && designState.module === id}
                    className={choiceClass(liveDesign && designState.module === id)}
                    onClick={() => handleSwitchDesign(buildModuleSwitchPatch(designState, id), id === 'origami' ? '折纸成型' : label)}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-1">
                {surfaces.map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={surface === id}
                    className={choiceClass(surface === id)}
                    onClick={() => handleSwitchDesign(buildSurfaceSwitchPatch(designState, id), label)}>
                    {label}
                  </button>
                ))}
              </div>
              {foldModule && (
                <section className="space-y-2 rounded border border-swiss-cobalt/30 bg-swiss-cobaltSoft/50 p-2">
                  <strong className="text-xs text-swiss-cobalt">{foldModule === 'origami' ? '折纸空间折展' : '折切空间折展'}</strong>
                  {foldModule === 'origami' && <div className="grid grid-cols-2 gap-1">
                    {(['single', 'surface'] as const).map(mode => {
                      const active = (designState.origami.assemblyMode ?? 'single') === mode;
                      return <button key={mode} type="button" aria-pressed={active} className={choiceClass(active)}
                        onClick={() => !active && actionRef.current?.('origami:mode:' + mode)}>
                        {mode === 'single' ? '单片折纸' : '曲面折纸'}
                      </button>;
                    })}
                  </div>}
                  <FineSlider label="折叠进度" min={0} max={100} unit="%"
                    value={Math.round(designState[foldModule].foldProgress * 100)}
                    onPointerDown={() => setFoldTarget(null)}
                    onChange={value => {
                      setFoldTarget(null);
                      onPatchDesignState({ [foldModule]: { foldProgress: value / 100 } });
                    }} />
                  <div className="grid grid-cols-3 gap-1">
                    {[['unfold', '完全展开'], ['half', '半折 50%'], ['fold', '完全折拢'],
                      ['step-', '展开 −'], ['play', foldPlaying ? '⏸ 暂停' : '▶ 自动折展'], ['step+', '折拢 +']].map(([key, label]) =>
                      <button key={key} type="button" className={choiceClass(key === 'play' && foldPlaying)}
                        onClick={() => actionRef.current?.('origami:fold:' + key)}>{label}</button>)}
                  </div>
                </section>
              )}
              {parameters.map(param => (
                <FineSlider key={param.key} label={param.key === 'thickness' ? '板材厚度' : param.label}
                  value={parameterValue(designState, param.key)} unit={param.unit}
                  min={param.min} max={param.max} step={param.key === 'scale' ? 1 : 0.01}
                  onChange={value => onPatchDesignState(parameterPatch(param, value))} />
              ))}
              <p className="leading-relaxed text-swiss-muted">以 Phase 1 校验值为准。莫比乌斯扭转按整数取值。</p>
            </div>
          </details>

          <section className="shrink-0 space-y-2 border-b border-swiss-line p-3 text-[11px]">
            <div className="flex items-center justify-between">
              <strong className="text-xs">空间多模型摆放</strong>
              <span className="font-mono text-swiss-muted">{placedModels.length + 1} 个模型</span>
            </div>
            <div className="grid grid-cols-[1.4fr_1fr] gap-1">
              <button type="button" className={choiceClass(true)} onClick={handleCloneActiveToSpace}>+ 克隆当前到空间</button>
              <button type="button" className={choiceClass(false)} disabled={!placedModels.length}
                onClick={handleClearPlacedModels}>清空副模型</button>
            </div>
            <p className="text-swiss-muted">克隆当前主模型，保留此刻的设计。点选副模型可单独移动、旋转和换材质。</p>
            <div className="max-h-52 space-y-1 overflow-y-auto">
              {[{ id: 'active', title: importedAsset ? '主模型 (导入)' : '主模型 (实时)' }, ...placedModels].map(model => (
                <div key={model.id} className="flex items-center gap-1">
                  <button type="button" aria-pressed={selectedModelId === model.id} title={model.title}
                    onClick={() => setSelectedModelId(model.id)}
                    className={`${choiceClass(selectedModelId === model.id)} min-w-0 flex-1 truncate text-left`}>
                    {model.title}
                  </button>
                  <button type="button" disabled={!desk.enabled} className="p-1 text-swiss-cobalt disabled:text-swiss-muted/50"
                    aria-label={`吸附桌面 ${model.title}`} onClick={() => handleSnapModel(model.id)}>吸附桌面</button>
                  <button type="button" disabled={model.id === 'active'} aria-label={`删除 ${model.title}`}
                    className="p-1 text-red-700 disabled:invisible" onClick={() => handleDeletePlacedModel(model.id)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </section>

          <section className="shrink-0 space-y-2 border-b border-swiss-line p-3 text-[11px]">
            <strong className="text-xs">桌面框定与阴影落地</strong>
            <div role="status" className={`rounded-md border p-2.5 ${selectedPlacementReport.status === 'grounded'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : selectedPlacementReport.status === 'penetrating' ? 'border-red-200 bg-red-50 text-red-900'
              : selectedPlacementReport.status === 'no-desk' ? 'border-cyan-200 bg-cyan-50 text-cyan-900'
              : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
              <strong className="text-xs">{selectedPlacementReport.labelZh}</strong>
              <p className="mt-1 leading-relaxed">{selectedPlacementReport.detailZh}</p>
            </div>
            <div className="grid grid-cols-2 gap-1">
              <button type="button" className={choiceClass(options.toolMode === 'frame-desk')}
                onClick={() => handleChangeOptions({ toolMode: 'frame-desk', showControlPoints: false })}>框定桌面（拖选两点）</button>
              <button type="button" className={choiceClass(false)} onClick={() => handleQuickDeskPreset()}>一键默认桌面</button>
              <button type="button" className={choiceClass(false)} disabled={!desk.enabled}
                onClick={handleSnapSelectedToDesk}>吸附到桌面</button>
              <button type="button" disabled={!desk.enabled} aria-pressed={desk.enabled && desk.showShadow}
                className={choiceClass(desk.enabled && desk.showShadow)}
                onClick={() => setDesk({ ...desk, showShadow: !desk.showShadow })}>阴影开关 · {desk.enabled && desk.showShadow ? '开' : '关'}</button>
              <button type="button" aria-pressed={options.enableDeskPhysics} title="桌面重力掉落"
                className={choiceClass(options.enableDeskPhysics)} onClick={() => actionRef.current?.('desk:physics')}>
                桌面重力 · {options.enableDeskPhysics ? '开' : '关'}
              </button>
              <button type="button" disabled={activeAsset.parts.length < 2} className={choiceClass(false)}
                onClick={() => actionRef.current?.('parts:scatter')}>散落零件到桌面</button>
            </div>
            <p className="leading-relaxed text-swiss-muted">
              在桌面上方松开模型或零件，它会自然落下并弹跳。抓起散落零件，靠近虚影后松手即可磁吸归位。PICO 手柄会在碰撞和拼接时震动。
            </p>
            {desk.enabled && <>
              <FineSlider label="高度 Y" unit=" mm" min={-1500} max={2500} value={Math.round(desk.center[1] * 1000)}
                onChange={y => setDesk({ ...desk, center: [desk.center[0], y / 1000, desk.center[2]] })} />
              {(['widthMeters', 'depthMeters'] as const).map(key => (
                <FineSlider key={key} label={key === 'widthMeters' ? '宽 W' : '深 D'} unit=" mm" min={180} max={2500}
                  value={Math.round(desk[key] * 1000)} onChange={value => setDesk({ ...desk, [key]: value / 1000 })} />
              ))}
              <FineSlider label="朝向 Yaw" unit="°" min={-180} max={180} value={desk.yawDeg}
                onChange={yawDeg => setDesk({ ...desk, yawDeg })} />
            </>}
            <button type="button" className="w-full py-1 text-swiss-muted hover:text-red-700 disabled:opacity-40"
              disabled={!desk.enabled && options.toolMode !== 'frame-desk'} onClick={() => {
                setDesk({ ...desk, enabled: false });
                if (options.toolMode === 'frame-desk') handleChangeOptions({ toolMode: 'move-model' });
              }}>清除桌面</button>
          </section>

          {/* 1:1 Table Anchor Pose Calibration */}
          <div className="border-b border-swiss-line p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-bold text-swiss-ink">
                <Compass className="h-3.5 w-3.5 text-swiss-cobalt" />
                1:1 台面锚点与旋转
              </div>
              <button
                type="button"
                onClick={() => handleUpdateSelectedAnchor({ ...DEFAULT_XR_ANCHOR })}
                className="inline-flex items-center gap-1 text-[10px] font-semibold text-swiss-cobalt hover:underline"
              >
                <RotateCcw className="h-3 w-3" />
                归零
              </button>
            </div>

            <div className="truncate rounded bg-swiss-cobaltSoft px-2 py-1.5 text-[11px] font-semibold text-swiss-cobalt">
              当前操控：{selectedModel?.title ?? '主模型'}
            </div>
            <div className="grid grid-cols-3 gap-1">
              {([['yaw-', '-45°'], ['yaw+', '+45°'], ['level', '摆正水平']] as const).map(([action, label]) =>
                <button type="button" key={action} className={choiceClass(false)}
                  onClick={() => handleUpdateSelectedAnchor(rotationPatch(selectedAnchor, action))}>{label}</button>)}
              <button type="button" className={`${choiceClass(selectedAnchor.freeRotate)} col-span-3`}
                aria-pressed={selectedAnchor.freeRotate}
                onClick={() => handleUpdateSelectedAnchor(rotationPatch(selectedAnchor, 'free'))}>
                3D 自由旋转 · {selectedAnchor.freeRotate ? '开' : '关'}
              </button>
            </div>
            {([['yawDeg', '水平 Yaw'], ['pitchDeg', '俯仰 Pitch'], ['rollDeg', '翻滚 Roll']] as const).map(([key, label]) => (
              <FineSlider key={key} label={label} value={selectedAnchor[key]} min={-180} max={180} unit="°"
                onChange={angle => handleUpdateSelectedAnchor({
                  [key]: angle, ...(key !== 'yawDeg' && { freeRotate: true }),
                })} />
            ))}

            <button
              type="button"
              onClick={() =>
                handleUpdateSelectedAnchor({
                  lockRealScale: !selectedAnchor.lockRealScale,
                  scale: !selectedAnchor.lockRealScale ? 1 : selectedAnchor.scale,
                })
              }
              className={`flex w-full items-center justify-between rounded border px-2.5 py-1.5 text-[11px] font-semibold ${
                selectedAnchor.lockRealScale
                  ? 'border-swiss-cobalt bg-swiss-cobaltSoft text-swiss-cobalt'
                  : 'border-swiss-line bg-swiss-paper text-swiss-ink'
              }`}
            >
              <span className="flex items-center gap-1.5">
                {selectedAnchor.lockRealScale ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                1:1 真实尺幅锁定
              </span>
              <span className="font-mono text-[10px]">
                {selectedAnchor.lockRealScale ? '100% 锁定' : `${Math.round(selectedAnchor.scale * 100)}%`}
              </span>
            </button>

            {!selectedAnchor.lockRealScale && (
              <div>
                <div className="flex justify-between text-[11px]">
                  <span className="text-swiss-muted">微调缩放比例</span>
                  <span className="font-mono font-semibold">{Math.round(selectedAnchor.scale * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.15}
                  max={3}
                  step={0.05}
                  value={selectedAnchor.scale}
                  onChange={(e) => handleUpdateSelectedAnchor({ scale: parseFloat(e.target.value) })}
                  className="swiss-slider mt-1"
                />
              </div>
            )}

            {/* X / Y / Z mm fine sliders */}
            {(
              [
                { key: 'xMm', label: '左右 X (mm)', min: -350, max: 350 },
                { key: 'yMm', label: '台面高度 Y (mm)', min: -350, max: 350 },
                { key: 'zMm', label: '前后 Z (mm)', min: -900, max: 350 },
              ] as const
            ).map((axis) => (
              <div key={axis.key}>
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-swiss-muted">{axis.label}</span>
                  <div className="flex items-center gap-1 font-mono">
                    <button
                      type="button"
                      onClick={() => handleUpdateSelectedAnchor({ [axis.key]: selectedAnchor[axis.key] - 5 })}
                      className="rounded border border-swiss-line px-1 text-[10px] hover:border-swiss-cobalt"
                    >
                      -5
                    </button>
                    <span className="w-12 text-center font-semibold text-swiss-ink">
                      {Math.round(selectedAnchor[axis.key])}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleUpdateSelectedAnchor({ [axis.key]: selectedAnchor[axis.key] + 5 })}
                      className="rounded border border-swiss-line px-1 text-[10px] hover:border-swiss-cobalt"
                    >
                      +5
                    </button>
                  </div>
                </div>
                <input
                  type="range"
                  min={Math.floor(Math.min(axis.min, selectedAnchor[axis.key]))}
                  max={Math.max(axis.max, selectedAnchor[axis.key])}
                  step={1}
                  value={Math.round(selectedAnchor[axis.key])}
                  onChange={(e) => handleUpdateSelectedAnchor({ [axis.key]: parseInt(e.target.value, 10) })}
                  className="swiss-slider mt-1"
                />
              </div>
            ))}

          </div>

          {/* Overlay Style Section */}
          <div className="border-b border-swiss-line p-3.5 space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-bold text-swiss-ink">
              <Eye className="h-3.5 w-3.5 text-swiss-cobalt" />
              虚实叠影显示样式
            </div>

            <div className="grid grid-cols-5 gap-1">
              {overlayModes.map((mode) => (
                <button key={mode.id} type="button" aria-pressed={selectedStyle === mode.id}
                  onClick={() => handleChangeStyle(mode.id)}
                  className={`${choiceClass(selectedStyle === mode.id)} leading-tight`}>
                  {mode.label.slice(0, 2)}<br />{mode.label.slice(2)}
                </button>
              ))}
            </div>

            <div className="flex items-center justify-between text-[11px]">
              <strong>材质效果切换</strong>
              {importedAsset && !selectedModel && (
                <button type="button" disabled={!materialOverride} className="text-swiss-cobalt disabled:text-swiss-muted"
                  onClick={() => setMaterialOverride(null)}>
                  {materialOverride ? '仅预览 · 恢复原材质' : '仅本地预览'}
                </button>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1">
              {Object.values(MATERIAL_PRESETS).map((preset) => (
                <button key={preset.id} type="button" title={preset.nameEn}
                  aria-pressed={selectedMaterial === preset.id}
                  onClick={() => handleChangeMaterial(preset.id)}
                  className={`${choiceClass(selectedMaterial === preset.id)} flex min-w-0 items-center gap-1`}>
                  <span className="h-4 w-3 shrink-0 rounded-sm border border-black/10"
                    style={{ background: `linear-gradient(135deg, ${preset.color}, ${preset.secondaryColor})` }} />
                  <span className="truncate">{preset.nameZh}</span>
                </button>
              ))}
            </div>

            <div className="space-y-1.5 border-t border-swiss-line pt-3 text-[11px]">
              <div className="flex justify-between">
                <strong>WebXR 清晰度倍率</strong>
                <span className="text-swiss-muted">下次进入 MR 生效</span>
              </div>
              <div className="grid grid-cols-4 gap-1">
                {[1, 1.15, 1.3, 1.5].map((scale) => (
                  <button type="button" key={scale} className={choiceClass(options.xrResolutionScale === scale)}
                    aria-pressed={options.xrResolutionScale === scale}
                    onClick={() => handleChangeOptions({ xrResolutionScale: scale })}>
                    {scale === 1 ? '1.0' : scale}x
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2 pt-1">
              <div>
                <div className="flex justify-between text-[11px]">
                  <span className="font-medium text-swiss-muted">当前步不透明度</span>
                  <span className="font-mono font-semibold text-swiss-ink">
                    {Math.round(options.activeOpacity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.25}
                  max={1}
                  step={0.05}
                  value={options.activeOpacity}
                  onChange={(e) => handleChangeOptions({ activeOpacity: parseFloat(e.target.value) })}
                  className="swiss-slider mt-1"
                />
              </div>

              <div>
                <div className="flex justify-between text-[11px]">
                  <span className="font-medium text-swiss-muted">已装基准件叠影</span>
                  <span className="font-mono font-semibold text-swiss-ink">
                    {Math.round(options.completedOpacity * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.05}
                  max={1}
                  step={0.05}
                  value={options.completedOpacity}
                  onChange={(e) => handleChangeOptions({ completedOpacity: parseFloat(e.target.value) })}
                  className="swiss-slider mt-1"
                />
              </div>
            </div>

            {/* Auxiliary Guide Switches */}
            <div className="grid grid-cols-2 gap-1.5 pt-1">
              {[
                { key: 'showPartBadges', label: '3D 编号标牌' },
                { key: 'showInsertionGuides', label: '插接方向箭' },
                { key: 'showFutureGhost', label: '待装幽灵框' },
                { key: 'showFootprintRuler', label: '1:1 着地标尺' },
                { key: 'colorByTier', label: '尺寸分色标' },
                { key: 'showStabilityMarker', label: '重心定位点' },
              ].map((item) => {
                const active = Boolean(options[item.key as keyof XRAssemblyOptions]);
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => handleChangeOptions({ [item.key]: !active } as Partial<XRAssemblyOptions>)}
                    className={`rounded border px-2 py-1.5 text-left text-[11px] font-semibold transition ${
                      active
                        ? 'border-swiss-cobalt bg-swiss-cobaltSoft text-swiss-cobalt'
                        : 'border-swiss-line bg-swiss-paper text-swiss-muted hover:text-swiss-ink'
                    }`}
                  >
                    {active ? '● ' : '○ '}
                    {item.label}
                  </button>
                );
              })}
            </div>

            {options.viewMode === 'desktop' && (
              <button
                type="button"
                onClick={() => handleChangeOptions({ darkStudioBackdrop: !options.darkStudioBackdrop })}
                className="flex w-full items-center justify-between rounded border border-swiss-line bg-swiss-paper px-2.5 py-1.5 text-[11px] font-semibold text-swiss-ink hover:border-swiss-cobalt"
              >
                <span className="flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-swiss-cobalt" />
                  暗色全息棚背景（桌面预览）
                </span>
                <span className="font-mono text-[10px] text-swiss-muted">
                  {options.darkStudioBackdrop ? 'ON' : 'OFF'}
                </span>
              </button>
            )}
          </div>

          {/* Physical Fabrication & Stability Summary */}
          <div className="p-3.5 space-y-2.5 text-[11px]">
            <div className="flex items-center gap-1.5 text-xs font-bold text-swiss-ink">
              <Ruler className="h-3.5 w-3.5 text-swiss-cobalt" />
              {activeAsset.modelImport ? '导入模型信息' : '实尺工艺参数核对'}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded border border-swiss-line bg-swiss-paper p-2">
                <div className="text-[10px] text-swiss-muted">{activeAsset.modelImport ? '显示材质' : '片材材质'}</div>
                <div className="mt-0.5 font-semibold text-swiss-ink">{activeAsset.material.nameZh}</div>
              </div>
              <div className="rounded border border-swiss-line bg-swiss-paper p-2">
                <div className="text-[10px] text-swiss-muted">板材厚度</div>
                <div className="mt-0.5 font-mono font-semibold text-swiss-ink">
                  {activeAsset.modelImport ? '—' : activeAsset.material.thicknessMm.toFixed(1) + ' mm'}
                </div>
              </div>
              {activeAsset.stability && (
                <>
                  <div className="rounded border border-swiss-line bg-swiss-paper p-2">
                    <div className="text-[10px] text-swiss-muted">外轮廓 (W×H×D)</div>
                    <div className="mt-0.5 font-mono font-semibold text-swiss-ink">
                      {Math.round(activeAsset.stability.boundingBoxMm[0])}×
                      {Math.round(activeAsset.stability.boundingBoxMm[1])}×
                      {Math.round(activeAsset.stability.boundingBoxMm[2])}
                    </div>
                  </div>
                  <div className="rounded border border-swiss-line bg-swiss-paper p-2">
                    <div className="text-[10px] text-swiss-muted">预估净重</div>
                    <div className="mt-0.5 font-mono font-semibold text-swiss-ink">
                      {activeAsset.stability.estimatedWeightGrams > 0
                        ? `${Math.round(activeAsset.stability.estimatedWeightGrams)} g`
                        : '—'}
                    </div>
                  </div>
                </>
              )}
            </div>

            {activeAsset.stability && (
              <div className="rounded border border-swiss-line bg-swiss-paper p-2.5">
                <div className="flex items-center gap-1.5 font-semibold text-swiss-ink">
                  <Layers className="h-3.5 w-3.5 text-swiss-cobalt" />
                  站立评估
                </div>
                <p className="mt-1 leading-relaxed text-swiss-muted">{activeAsset.stability.verdictZh}</p>
              </div>
            )}

            {activeAsset.material.laserNotes && (
              <div className="rounded border border-swiss-line bg-white p-2.5 text-[10px] leading-relaxed text-swiss-muted">
                <span className="inline-flex items-center gap-1 font-semibold text-swiss-ink">
                  <Sliders className="h-3 w-3 text-swiss-cobalt" />
                  材料工艺提示：
                </span>
                {activeAsset.material.laserNotes}
              </div>
            )}
          </div>
        </aside>
      )}

      <XRShareModal
        open={shareOpen}
        bridgeStatus={bridgeStatus}
        room={room}
        onLaunchPicoUsb={host ? live.launch : undefined}
        launchingPico={live.launchingPico}
        designState={activeAsset.designState ?? designState}
        title={activeAsset.title}
        isImportedAsset={Boolean(importedAsset)}
        standalone={!!activeAsset.modelImport}
        onClose={() => setShareOpen(false)}
      />
    </div>
  );
}
