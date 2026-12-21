import { buildZipBlob } from './exporters/zip';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyDesignPatch,
  askMaterialAgent,
  DEFAULT_DEEPSEEK_SETTINGS,
  isDeepSeekConfigured,
} from './ai/deepseek';
import { BlueprintModal } from './components/BlueprintModal';
import { DeepSeekModal } from './components/DeepSeekModal';
import { unitModeName, useUnitModelTools } from './components/UnitModelStage';
import { useKerfTools } from './components/KerfStage';
import { LeftControlRack } from './components/LeftControlRack';
import { RightAgentDeck } from './components/RightAgentDeck';
import { TopInstrumentBar } from './components/TopInstrumentBar';
import { Viewport3D } from './components/Viewport3D';
import { createDefaultControlPoints, DEFAULT_DESIGN_STATE, RIBBON_ARCH_ROSETTE_EXAMPLE, RIBBON_ARCH_TUNNEL_EXAMPLE, ribbonArchName, PULLCUT_RIM_EXAMPLE, pullCutName, KERF_PATTERN_PRESETS, ORIGAMI_PATTERN_PRESETS, ORIGAMI_SURFACE_NAMES, MATERIAL_PRESETS, SURFACE_PRESETS } from './data/presets';
import { runDesignPipeline } from './engine/pipeline';
import { exportLayoutToDXF } from './exporters/dxf';
import { exportLayoutToSVG } from './exporters/svg';
import { buildXRManifest, exportAssemblyFile, exportSceneToGLB, triggerDownload } from './exporters/xrExport';
import type {
  AgentMessage,
  DeepPartial,
  DeepSeekSettings,
  DesignSnapshot,
  DesignState,
  DesignVariantProposal,
  MaterialId,
  PipelineOutput,
  ViewportOptions,
} from './types/design';
import { disposeXRAsset, parseInitialStudioUrl } from './xr/assetAdapter';
import { ModelImportDialog } from './xr/ModelImportDialog';
import type { ImportedModel } from './xr/liveSyncClient';
import { Phase2Workspace, usePicoBridgeStatus } from './xr/Phase2Workspace';
import { connectLiveRoomStream, generateClientId, pushLiveRoomState } from './xr/liveSyncClient';
import type { XRLiveRoomModelState } from './xr/liveBridgeTypes';
import type { StudioPhase } from './xr/types';

const STORAGE_SETTINGS_KEY = 'caa_material_studio_deepseek_v1';
const STORAGE_SNAPSHOTS_KEY = 'caa_material_studio_snapshots_v1';

function loadStoredSettings(): DeepSeekSettings {
  try {
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    if (!raw) return DEFAULT_DEEPSEEK_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<DeepSeekSettings>;
    const apiKey = typeof parsed.apiKey === 'string' ? parsed.apiKey : DEFAULT_DEEPSEEK_SETTINGS.apiKey;
    const passcode = typeof parsed.passcode === 'string' ? parsed.passcode : DEFAULT_DEEPSEEK_SETTINGS.passcode;
    const mode =
      parsed.mode === 'passcode' || parsed.mode === 'custom'
        ? parsed.mode
        : apiKey.trim()
          ? 'custom'
          : DEFAULT_DEEPSEEK_SETTINGS.mode;
    return {
      mode,
      passcode,
      apiKey,
      baseUrl: typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim() ? parsed.baseUrl : DEFAULT_DEEPSEEK_SETTINGS.baseUrl,
      model: parsed.model === 'deepseek-reasoner' ? 'deepseek-reasoner' : 'deepseek-chat',
    };
  } catch {
    return DEFAULT_DEEPSEEK_SETTINGS;
  }
}

function loadStoredSnapshots(): DesignSnapshot[] {
  try {
    const raw = localStorage.getItem(STORAGE_SNAPSHOTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function safeSlug(title: string): string {
  return (title || 'material-studio')
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

const WELCOME_MESSAGE: AgentMessage = {
  id: 'welcome-0',
  role: 'assistant',
  timestamp: Date.now(),
  engineSource: 'local',
  content:
    '欢迎来到中国美院「材料探索」AI 工作台。推荐按左侧步骤探索：① 先选结构方式「自锁拼片 / 开槽插接 / 切割折叠 / 条带编织 / 折纸成型 / 切缝弯板」；② 「切缝弯板」支持直接导入 SVG / DXF 平面图形，手动拖动设定切缝位置与方向并自动弯折成型；③ 其余曲面结构可在 3D 画面里直接拖动圆点调形，或打字告诉我你的想法。',
  craftAdvice: [
    '激光图纸可按 1:1 毫米导出为 DXF、SVG 或 Illustrator（.ai）。红色用于切穿，蓝色用于折痕，绿色用于编号刻字。',
    '在「切缝弯板」中可上传自定义平面矢量文件，实时拖动蓝点调位置、橙点调切缝方向。',
  ],
};

// Only repeated numeric controls and edits within existing arrays can merge.
function editGroup(patch: DeepPartial<DesignState>, current: DesignState): string {
  const fields = Object.entries(patch);
  if (fields.length !== 1) return '';
  const [section, values] = fields[0];
  if (!values || typeof values !== 'object') return '';
  const keys = Object.entries(values);
  const base = current[section as keyof DesignState];
  for (const [key, value] of keys) {
    if (typeof value === 'number') continue;
    const before: unknown = Reflect.get(Object(base), key);
    if (!Array.isArray(value) || !Array.isArray(before) || value.length !== before.length) return '';
  }
  return section + '.' + Object.keys(values).join('.');
}

export default function App() {
  const initialUrl = useMemo(() => parseInitialStudioUrl(), []);
  const example = !initialUrl.phase && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('example');
  const ribbonExample = example === 'ribbonArch' ? RIBBON_ARCH_TUNNEL_EXAMPLE :
    example === 'ribbonRosette' ? RIBBON_ARCH_ROSETTE_EXAMPLE : null;
  const startWithPullCut = !initialUrl.phase && (import.meta.env.VITE_STUDIO_EXAMPLE === 'rimPair' ||
    (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('example') === 'rimPair'));
  const [activePhase, setActivePhase] = useState<StudioPhase>(() => initialUrl.phase ?? 'phase1');
  const [importRequest, setImportRequest] = useState<File[] | null>(null);
  const [rightDeckOpen, setRightDeckOpen] = useState(() => window.innerWidth >= 1280);
  const [feedback, setFeedback] = useState<{ text: string } | null>(null);
  const confirmation = useRef<HTMLDialogElement>(null);
  const pendingExport = useRef<(() => void) | null>(null);
  const [importedModel, setImportedModel] = useState<ImportedModel | null>(null);
  useEffect(() => () => disposeXRAsset(importedModel?.asset ?? null), [importedModel]);
  const [initialDesign] = useState<DesignState>(() => {
    if (ribbonExample) return structuredClone(ribbonExample);
    if (startWithPullCut) return structuredClone(PULLCUT_RIM_EXAMPLE);
    const base: DesignState = {
      ...DEFAULT_DESIGN_STATE,
      surface: {
        ...DEFAULT_DESIGN_STATE.surface,
        controlPoints: DEFAULT_DESIGN_STATE.surface.controlPoints.map((cp) => ({ ...cp })),
      },
    };
    return initialUrl.statePatch ? applyDesignPatch(base, initialUrl.statePatch) : base;
  });
  const [history, setHistory] = useState({
    present: initialDesign, past: [] as DesignState[], future: [] as DesignState[],
    group: '', time: 0, sourceVersion: 0,
  });
  const parameters = history.present;
  const designRevisionRef = useRef(0);
  const activeAiReqIdRef = useRef(0);
  const phaseRef = useRef(activePhase);
  const [draft, setDraft] = useState('');
  const [tab, setTab] = useState<'chat' | 'snapshots'>('chat');
  const [origamiSnapOptions, setOrigamiSnapOptions] = useState({ rollDeg: 0, tiltDeg: 0 });
  const [viewport, setViewport] = useState<ViewportOptions>({
    showBaseSurface: true,
    showControlPoints: true,
    showPartLabels: false,
    wireframeCompare: false,
    showStabilityOverlay: !startWithPullCut,
    explodedFactor: 0,
    assemblyStep: 0,
  });

  const [deepseekSettings, setDeepseekSettings] = useState<DeepSeekSettings>(loadStoredSettings);
  const [snapshots, setSnapshots] = useState<DesignSnapshot[]>(loadStoredSnapshots);
  const [messages, setMessages] = useState<AgentMessage[]>([startWithPullCut ? {
    ...WELCOME_MESSAGE,
    content: '点右上角「针脚特写」，能看到线从上片穿到下片，再绕回下一组孔。左侧「外圈穿线孔」可调孔径、孔距、线径和线色。取消「显示穿线」可以单独检查孔位。\n\n点「添加控制点」，选一条纸带再拖动小球。缩小「影响半径」可以单独提拉一条。',
    craftAdvice: ['先把两片同向叠好，核对外圈孔位，再向相反方向提拉。对齐相隔较远的两组孔后逐孔穿线，避免过度收紧。','局部塑形会保留图纸上的孔位。需要原版无孔图纸时，关闭「外圈穿线孔」。'],
  } : WELCOME_MESSAGE]);
  const [isThinking, setIsThinking] = useState(false);

  const [selectedCpId, setSelectedCpId] = useState<string | null>(null);
  useEffect(() => setSelectedCpId(null), [parameters.surface.type, parameters.module, activePhase]);
  const shortcuts = useRef<HTMLDialogElement>(null);
  const [blueprintOpen, setBlueprintOpen] = useState(false);
  const [deepSeekModalOpen, setDeepSeekModalOpen] = useState(false);
  const [isExportingGLB, setIsExportingGLB] = useState(false);
  const [toast, setToast] = useState<{ text: string; undoable?: boolean } | null>(null);

  const showToast = useCallback((text: string, undoable = false) => {
    setToast({ text, undoable });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), toast.undoable ? 4500 : 2600);
    return () => window.clearTimeout(id);
  }, [toast]);

  // Keep history transitions pure even when React batches several edits.
  const commitDesign = useCallback((edit: DesignState | ((prev: DesignState) => DesignState), group = '') => {
    designRevisionRef.current++;
    setToast(t => t?.undoable ? null : t);
    const time = performance.now();
    setHistory(h => {
      const present = typeof edit === 'function' ? edit(h.present) : edit;
      const merge = group && group === h.group && time - h.time <= 450;
      return {
        present, group, time, future: [],
        past: merge ? h.past : [...h.past.slice(-49), h.present],
        sourceVersion: h.sourceVersion + (typeof edit === 'function' ? 0 : 1),
      };
    });
  }, []);

  // Playback frames are previews, not individual user edits.
  const animateDesign = useCallback((edit: (prev: DesignState) => DesignState) => {
    setHistory(h => {
      const present = edit(h.present);
      return present === h.present ? h : { ...h, present };
    });
  }, []);

  // Run full parametric + fabrication + stability pipeline
  const prevOutputRef = useRef<PipelineOutput | null>(null);
  const output = useMemo<PipelineOutput>(() => runDesignPipeline(parameters), [parameters]);
  // Use the actual count after mesh-budget limits and invalid attachments are accounted for.
  const designState = useMemo(() => {
    const model = output.unitModelAssembly ?? output.pullCutAssembly;
    if (!model) return parameters;
    const material = MATERIAL_PRESETS[parameters.material.id].nameZh;
    if (parameters.module === 'pullCut') {
      if (model.mode === 'single') return parameters;
      const name = unitModeName(parameters.pullCut, parameters.surface.type);
      return { ...parameters, title: `${material} · ${model.sourceLabel} · ${name} (${model.unitCount}片)` };
    }
    const name = unitModeName(parameters.unitModel, parameters.surface.type);
    return { ...parameters, title: `${material} · 单元构成 · ${name} (${model.unitCount}件)` };
  }, [parameters, output.unitModelAssembly, output.pullCutAssembly]);

  // The workspace unmounts in Phase 1. Keep one host identity, room and auto-sync
  // preference across the handoff, with only one phase bidding for writes at a time.
  const room = initialUrl.room ?? 'studio';
  const role = initialUrl.role ?? 'host';
  const [clientId] = useState(() => generateClientId(role));
  const bridgeStatus = usePicoBridgeStatus(room, role);
  const [autoSync, setAutoSync] = useState(true);
  const [liveStarted, setLiveStarted] = useState(initialUrl.sync === 'live');
  const lastRoomState = useRef<XRLiveRoomModelState | null>(null);
  const remoteDesignRef = useRef<DesignState | null>(null);
  const onSyncDesignStateFromLive = useCallback((state: DesignState) => {
    if (!state.ribbonArch) state = { ...state, ribbonArch: { ...DEFAULT_DESIGN_STATE.ribbonArch } };
    const next = state.pullCut?.connectionPorts && state.pullCut.snappedUnits && state.pullCut.rimLacing !== undefined && state.pullCut.showRimThread !== undefined
      ? state : { ...state, pullCut: { ...DEFAULT_DESIGN_STATE.pullCut, ...state.pullCut } };
    remoteDesignRef.current = next;
    commitDesign(next);
  }, [commitDesign]);
  const hasBridge = !!bridgeStatus?.bridgeAvailable;
  useEffect(() => {
    if (!hasBridge || role !== 'host') return;
    if (activePhase === 'phase2') {
      setLiveStarted(true);
      return;
    }
    return connectLiveRoomStream({
      room, role, clientId,
      onPresence: presence => {
        if (presence.headsetConnected) {
          if (!lastRoomState.current) phaseOneEdit.current = true;
          setLiveStarted(true);
        }
      },
      onState: state => {
        if (state.rev <= (lastRoomState.current?.rev ?? 0)) return;
        lastRoomState.current = state;
        if (state.source === 'headset' && state.clientId !== clientId && state.designState && !state.importedAsset) {
          onSyncDesignStateFromLive(state.designState);
        }
      },
    });
  }, [activePhase, hasBridge, role, clientId, room, onSyncDesignStateFromLive]);

  const previousDesign = useRef(designState);
  const phaseOneEdit = useRef(false);
  useEffect(() => {
    if (previousDesign.current !== designState) {
      previousDesign.current = designState;
      phaseOneEdit.current = activePhase === 'phase1' && parameters !== remoteDesignRef.current;
    }
    if (activePhase !== 'phase1') {
      phaseOneEdit.current = false;
      return;
    }
    if (role !== 'host' || !hasBridge || !autoSync || !liveStarted || (!phaseOneEdit.current && lastRoomState.current)) return;
    const timer = window.setTimeout(async () => {
      // The bridge stores snapshots, not patches. Retain the student's placement
      // while explicitly switching from an imported file to the edited design.
      const last = lastRoomState.current;
      const sent = await pushLiveRoomState(room, {
        source: 'host', clientId, title: designState.title, designState, importedAsset: null, materialOverride: null,
        anchor: last?.anchor, desk: last?.desk, enableDeskPhysics: last?.enableDeskPhysics,
        overlayStyle: last?.overlayStyle, animateInsertion: last?.animateInsertion,
        currentStep: Math.min(last?.currentStep ?? 1, output.assemblySteps.length),
        checkedPartIds: last?.importedAsset ? [] : last?.checkedPartIds,
        explodedFactor: last?.explodedFactor, partTransforms: last?.importedAsset ? {} : last?.partTransforms,
      });
      if (sent && sent.rev > (lastRoomState.current?.rev ?? 0)) lastRoomState.current = sent;
      if (sent && previousDesign.current === designState) phaseOneEdit.current = false;
      if (!sent) showToast('模型同步失败，请检查本地 PICO 桥接服务');
    }, 180);
    return () => window.clearTimeout(timer);
  }, [activePhase, parameters, designState, role, hasBridge, autoSync, liveStarted, room, clientId, output, showToast]);

  // Cleanly dispose superseded Three.js geometries after commit
  useEffect(() => {
    const prev = prevOutputRef.current;
    if (prev && prev !== output) {
      prev.baseSurfaceGeometry.dispose();
      for (const part of prev.parts3D) {
        part.geometry.dispose();
      }
    }
    prevOutputRef.current = output;
  }, [output]);

  // Clamp assemblyStep if module changed to fewer steps
  useEffect(() => {
    const maxStep = output.assemblySteps.length;
    setViewport((v) => (v.assemblyStep > maxStep ? { ...v, assemblyStep: 0 } : v));
  }, [output.assemblySteps.length]);

  const animateKerf = useCallback((pivotMotionDeg:number) => {
    animateDesign(prev => prev.module === 'kerfBend' && prev.kerfBend.assemblyMode === 'hinge'
      && prev.kerfBend.pivotMotionDeg !== pivotMotionDeg ? {...prev,kerfBend:{...prev.kerfBend,pivotMotionDeg}} : prev);
  },[]);
  const kerfTools = useKerfTools(designState.kerfBend,output.kerfAssembly,
    kerfBend=>handlePatchState({kerfBend}),animateKerf);
  const {setPlaying} = kerfTools;
  useEffect(()=>{
    if (activePhase !== 'phase1' || output.kerfAssembly?.mode !== 'hinge' || blueprintOpen) setPlaying(false);
  },[activePhase,output.kerfAssembly?.mode,blueprintOpen,setPlaying]);

  const animateUnitModel = useCallback((pivotMotionDeg: number) => {
    animateDesign(prev => {
      const key = prev.module;
      if (key !== 'unitModel' && key !== 'pullCut') return prev;
      const cfg = prev[key];
      return cfg.assemblyMode === 'connect' && cfg.pivotMotionDeg !== pivotMotionDeg
        ? { ...prev, [key]: { ...cfg, pivotMotionDeg } } : prev;
    });
  }, []);
  const modelTools = useUnitModelTools(designState.unitModel, output.unitModelAssembly,
    unitModel => handlePatchState({ unitModel }), animateUnitModel);
  const pullTools = useUnitModelTools(designState.pullCut, output.pullCutAssembly,
    ({ assemblyMode, ...patch }) => {
      if (assemblyMode !== 'surface') handlePatchState({ pullCut: { ...patch, assemblyMode } });
    }, animateUnitModel);
  const unitTools = designState.module === 'pullCut' ? pullTools : modelTools;
  const { setPlaying: setUnitPlaying } = modelTools;
  const { setPlaying: setPullPlaying } = pullTools;
  useEffect(() => {
    if (activePhase !== 'phase1' || blueprintOpen) {
      setUnitPlaying(false);
      setPullPlaying(false);
    }
  }, [activePhase, blueprintOpen, setUnitPlaying, setPullPlaying]);

  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;
  const travel = useCallback((redo: boolean) => {
    if (phaseRef.current !== 'phase1' || !(redo ? canRedo : canUndo)) return;
    setPlaying(false);
    setUnitPlaying(false);
    setPullPlaying(false);
    setToast(null);
    designRevisionRef.current++;
    setHistory(h => {
      const from = redo ? h.future : h.past;
      if (!from.length) return h;
      return {
        ...h, group: '', sourceVersion: h.sourceVersion + 1,
        present: from[from.length - 1],
        past: redo ? [...h.past.slice(-49), h.present] : h.past.slice(0, -1),
        future: redo ? h.future.slice(0, -1) : [...h.future, h.present],
      };
    });
  }, [canUndo, canRedo, setPlaying, setUnitPlaying, setPullPlaying]);

  useEffect(() => {
    if (activePhase !== 'phase1' || blueprintOpen || deepSeekModalOpen || importRequest) return;
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.altKey) return;
      const target = document.activeElement;
      if (target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select'))) return;
      if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
      if (!e.ctrlKey && !e.metaKey) {
        if (!importedModel && e.key === '?' && !e.repeat) {
          e.preventDefault();
          shortcuts.current?.showModal();
        }
        return;
      }
      const key = e.key.toLowerCase();
      if (key !== 'z' && !(e.ctrlKey && !e.shiftKey && key === 'y')) return;
      e.preventDefault();
      travel(key === 'y' || e.shiftKey);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activePhase, blueprintOpen, deepSeekModalOpen, importRequest, importedModel, travel]);

  const handlePatchState = useCallback((patch: DeepPartial<DesignState>, discrete = false) => {
    if (patch.kerfBend?.pivotMotionDeg !== undefined || patch.kerfBend?.assemblyMode || patch.module) setPlaying(false);
    if (patch.unitModel?.pivotMotionDeg !== undefined || patch.unitModel?.assemblyMode || patch.module) setUnitPlaying(false);
    if (patch.pullCut?.pivotMotionDeg !== undefined || patch.pullCut?.assemblyMode || patch.pullCut?.connectLayout || patch.module) setPullPlaying(false);
    if (patch.surface?.type || patch.kerfBend?.assemblyMode || patch.kerfBend?.hingeLayout ||
        patch.module === 'origami' || (patch.origami?.assemblyMode && patch.origami.assemblyMode !== parameters.origami.assemblyMode) ||
        (patch.origami?.hingeMode && patch.origami.hingeMode !== parameters.origami.hingeMode) ||
        patch.module === 'ribbonArch' || patch.ribbonArch?.pattern || patch.ribbonArch?.layerCount ||
        patch.module === 'pullCut' || patch.pullCut?.assemblyMode || patch.pullCut?.connectLayout ||
        patch.module === 'unitModel' || patch.unitModel?.assemblyMode || patch.unitModel?.connectLayout) {
      setViewport(v=>({...v,assemblyStep:0,explodedFactor:0}));
    }
    const group = discrete ? '' : editGroup(patch, parameters);
    commitDesign((prev) => {
      const next = applyDesignPatch(prev, patch);
      if (next.module === 'unitModel') return next;
      if (
        !patch.title &&
        ((patch.surface?.type !== undefined && (next.module !== 'origami' || next.origami.assemblyMode === 'surface')) ||
          patch.module !== undefined ||
          patch.origami?.assemblyMode !== undefined ||
          patch.origami?.hingeMode !== undefined ||
          patch.origami?.snappedUnits !== undefined ||
          patch.origami?.pattern !== undefined ||
          patch.origami?.sourceMode !== undefined ||
          (patch.origami && 'customPattern' in patch.origami) ||
          patch.ribbonArch?.pattern !== undefined || patch.kerfBend !== undefined ||
          patch.pullCut?.pattern !== undefined || patch.pullCut?.sourceMode !== undefined ||
          patch.pullCut?.customPattern !== undefined || patch.pullCut?.assemblyMode !== undefined ||
          patch.material?.id !== undefined ||
          patch.selfLock?.viewMode !== undefined)
      ) {
        const sName = SURFACE_PRESETS.find((p) => p.type === next.surface.type)?.nameZh ?? next.surface.type;
        const mName =
          next.module === 'selfLock'
            ? next.selfLock.viewMode === 'unit'
              ? '自锁单片'
              : '自锁拼片'
            : next.module === 'kirigami'
              ? '切割折叠'
              : next.module === 'interlocking'
                ? '开槽插接'
                : next.module === 'kerfBend'
                  ? '切缝弯板'
                  : '条带编织';
        const matName = MATERIAL_PRESETS[next.material.id]?.nameZh ?? next.material.id;
        if (next.module === 'origami') {
          const pattern = ORIGAMI_PATTERN_PRESETS.find(p => p.id === next.origami.pattern);
          const imported = next.origami.sourceMode === 'custom' ? next.origami.customPattern : undefined;
          const craft = next.origami.hingeMode === 'edgeLace' ? ' · 打孔穿线' : next.origami.hingeMode === 'metalFold' ? ' · 点划折痕' : '';
          const name = `${matName} · ${imported?.name ?? pattern?.nameZh ?? next.origami.pattern}${craft}`;
          if (next.origami.assemblyMode === 'surface') return { ...next, title: `${name} · ${ORIGAMI_SURFACE_NAMES[next.surface.type]}` };
          if (next.origami.assemblyMode === 'snap') return { ...next, title: `${name} · ${1 + (next.origami.snappedUnits?.length ?? 0)} 模块` };
          return { ...next, title: name };
        }
        if (next.module === 'ribbonArch') return { ...next, title: matName+' · '+ribbonArchName(next.ribbonArch) };
        if (next.module === 'pullCut') return { ...next, title: matName+' · '+pullCutName(next.pullCut) };
        if (next.module === 'kerfBend') {
          const k = next.kerfBend;
          if (k.assemblyMode === 'hinge') {
            const count = k.hingeLayout==='customSnap' ? 1+(k.hingedUnits?.length ?? 0)
              : k.hingeLayout==='chain' || k.hingeLayout==='ring' ? k.chainCount ?? 5 : (k.gridRows ?? 2)*(k.gridCols ?? 3);
            return {...next,title:matName+' · 铰接弯板 ('+count+'片)'};
          }
          const kPattern = KERF_PATTERN_PRESETS.find(p => p.id === next.kerfBend.pattern);
          return { ...next, title: `${matName} · ${kPattern?.nameZh ?? next.kerfBend.pattern}弯板` };
        }
        return {
          ...next,
          title:
            next.module === 'selfLock' && next.selfLock.viewMode === 'unit'
              ? `${matName} · ${mName}`
              : `${sName} · ${matName}${mName}`,
        };
      }
      return next;
    }, group);
  }, [parameters, commitDesign, setPlaying, setUnitPlaying, setPullPlaying]);

  const handleChangeMaterial = useCallback((id: MaterialId) => {
    handlePatchState({ material: { id } });
  }, [handlePatchState]);

  const handleUpdateControlPoint = useCallback((id: string, offset: { dx: number; dy: number; dz: number }) => {
    const clamp = (v: number) => Math.max(-0.35, Math.min(0.35, Number.isFinite(v) ? v : 0));
    commitDesign((prev) => ({
      ...prev,
      surface: {
        ...prev.surface,
        controlPoints: prev.surface.controlPoints.map((cp) =>
          cp.id === id ? { ...cp, dx: clamp(offset.dx), dy: clamp(offset.dy), dz: clamp(offset.dz) } : cp,
        ),
      },
    }), `surface.point.${id}`);
  }, [commitDesign]);

  const handleResetControlPoints = useCallback(() => {
    commitDesign((prev) => ({
      ...prev,
      surface: {
        ...prev.surface,
        controlPoints: createDefaultControlPoints(prev.surface.type),
      },
    }));
    showToast('已恢复默认曲面形状');
  }, [showToast]);

  const handleSelectRecipe = useCallback(
    (recipe: DesignState) => {
      setPlaying(false);
      setUnitPlaying(false);
      setPullPlaying(false);
      commitDesign(applyDesignPatch(DEFAULT_DESIGN_STATE, JSON.parse(JSON.stringify(recipe))));
      setViewport((v) => ({ ...v, assemblyStep: 0, explodedFactor: 0 }));
      showToast(`已载入案例：${recipe.title}`, true);
    },
    [showToast],
  );

  const handleChangeViewport = useCallback((next: Partial<ViewportOptions>) => {
    setViewport((prev) => ({ ...prev, ...next }));
  }, []);

  const handleSaveDeepSeekSettings = useCallback(
    (next: DeepSeekSettings) => {
      setDeepseekSettings(next);
      try {
        localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(next));
      } catch {
        // ignore quota errors
      }
      setDeepSeekModalOpen(false);
      if (!isDeepSeekConfigured(next)) {
        showToast('已切换为本地离线规则引擎');
      } else if (next.mode === 'passcode') {
        showToast(`已保存课程口令 (${next.model})`);
      } else {
        showToast(`已保存 DeepSeek 配置 (${next.model})`);
      }
    },
    [showToast],
  );

  const handleCancelAI = () => {
    activeAiReqIdRef.current++;
    setIsThinking(false);
  };

  const applyAI = useCallback((patch: DeepPartial<DesignState>) => {
    handlePatchState(patch, true);
    showToast('已应用 AI 修改', true);
  }, [handlePatchState, showToast]);

  const handleSendMessage = useCallback(
    async (prompt: string) => {
      const trimmed = prompt.trim();
      if (!trimmed || isThinking) return;

      const reqId = ++activeAiReqIdRef.current;
      const sentRev = designRevisionRef.current;
      const userMsg: AgentMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: trimmed,
        timestamp: Date.now(),
      };
      setMessages((prev) => [...prev, userMsg]);
      setIsThinking(true);

      try {
        const res = await askMaterialAgent(
          trimmed,
          designState,
          output.stability,
          [...messages, userMsg],
          deepseekSettings,
        );
        if (reqId !== activeAiReqIdRef.current) return;
        let deferredPatch: AgentMessage['deferredPatch'];
        if (res.patch && Object.keys(res.patch).length > 0) {
          if (sentRev === designRevisionRef.current && phaseRef.current === 'phase1') applyAI(res.patch);
          else deferredPatch = res.patch;
        }
        const assistantMsg: AgentMessage = {
          id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'assistant',
          content: res.reply,
          timestamp: Date.now(),
          craftAdvice: res.craftAdvice,
          retryPrompt: isDeepSeekConfigured(deepseekSettings) && res.engineSource === 'local' ? trimmed : undefined,
          deferredPatch,
          appliedSummary: res.appliedSummary,
          variants: res.variants,
          engineSource: res.engineSource,
        };
        setMessages((prev) => [...prev, assistantMsg]);
      } catch {
        if (reqId !== activeAiReqIdRef.current) return;
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            retryPrompt: trimmed,
            content: '对话请求出现异常，请检查网络或 DeepSeek 配置后重试。',
            timestamp: Date.now(),
            engineSource: 'local',
          },
        ]);
      } finally {
        if (reqId === activeAiReqIdRef.current) setIsThinking(false);
      }
    },
    [deepseekSettings, designState, applyAI, isThinking, messages, output.stability],
  );

  const handleApplyVariant = useCallback(
    (variant: DesignVariantProposal) => {
      handlePatchState(variant.patch, true);
      showToast(`已应用方案：${variant.name}`, true);
    },
    [handlePatchState, showToast],
  );

  const handleSaveSnapshot = useCallback(() => {
    const snap: DesignSnapshot = {
      id: `snap-${Date.now()}`,
      name: `${designState.title} #${snapshots.length + 1}`,
      createdAt: Date.now(),
      state: JSON.parse(JSON.stringify(designState)),
      partCount: output.parts2D.length,
      stabilityLevel: output.stability.stabilityLevel,
    };
    const next = [snap, ...snapshots].slice(0, 24);
    setSnapshots(next);
    try {
      localStorage.setItem(STORAGE_SNAPSHOTS_KEY, JSON.stringify(next));
    } catch {
      showToast('快照已保留在本次会话，浏览器存储空间不足或不可用。');
      return;
    }
    showToast(`已保存版本快照：${snap.name}`);
  }, [designState, output.parts2D.length, output.stability.stabilityLevel, showToast, snapshots]);

  const handleRestoreSnapshot = useCallback(
    (snapshot: DesignSnapshot) => {
      setPlaying(false);
      setUnitPlaying(false);
      setPullPlaying(false);
      const saved: DesignState = JSON.parse(JSON.stringify(snapshot.state));
      // A snapshot saved before rim lacing existed must retain its original cut paths.
      if (saved.pullCut?.connectLayout === 'rimPair' && saved.pullCut.rimLacing === undefined) {
        saved.pullCut.rimLacing = false;
      }
      commitDesign(applyDesignPatch(DEFAULT_DESIGN_STATE, saved));
      setViewport((v) => ({ ...v, assemblyStep: 0, explodedFactor: 0 }));
      showToast(`已恢复快照：${snapshot.name}`, true);
    },
    [showToast],
  );

  const handleDeleteSnapshot = useCallback((id: string) => {
    setSnapshots((prev) => {
      const next = prev.filter((s) => s.id !== id);
      try {
        localStorage.setItem(STORAGE_SNAPSHOTS_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 3500);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  function exportDrawing(ext: 'dxf' | 'svg' | 'ai', target: number | 'all') {
    const layout = output.nestedLayout;
    const { sheetCount, overflowParts, bedWidth, bedHeight } = layout;
    const notify = (text: string) => {
      if (blueprintOpen && document.getElementById('blueprint-heading')) setFeedback({ text });
      else showToast(text);
    };
    if (!sheetCount) return notify('暂无可导出的排版图纸');

    async function download() {
      try {
        const slug = safeSlug(designState.title);
        const render = ext === 'dxf' ? exportLayoutToDXF : ext === 'svg' ? exportLayoutToSVG
          : (await import('./exporters/ai')).exportLayoutToAI;
        const fileName = (i: number) => `${slug}_sheet${i + 1}.${ext}`;
        if (target === 'all' && sheetCount > 1) {
          const entries = Array.from({ length: sheetCount }, (_, i) => ({
            name: fileName(i), data: render(layout, i),
          }));
          const manifest = [
            designState.title, `共 ${sheetCount} 板 · 1:1 · ${bedWidth} × ${bedHeight} mm`,
            `未排入 ${overflowParts.length} 件 ${overflowParts.join('、')}`,
            ...entries.map(entry => entry.name),
          ].join('\r\n');
          entries.push({ name: 'manifest.txt', data: manifest });
          const name = `${slug}_all_${sheetCount}sheets_${ext}.zip`;
          triggerDownload(buildZipBlob(entries), name);
          notify(`已导出 ${name}`);
        } else {
          const i = target === 'all' ? 0 : target;
          const mime = { dxf: 'application/dxf', svg: 'image/svg+xml;charset=utf-8', ai: 'application/postscript' };
          triggerDownload(render(layout, i), fileName(i), mime[ext]);
          notify(`已导出 1:1 毫米图纸 ${fileName(i)}`);
        }
      } catch (error) {
        console.error(error);
        notify('图纸导出失败，请重试。');
      }
    }

    if (overflowParts.length) {
      pendingExport.current = download;
      confirmation.current?.showModal();
    } else void download();
  }

  const drawingExports = {
    onExportDXF: (i = 0) => exportDrawing('dxf', i),
    onExportSVG: (i = 0) => exportDrawing('svg', i),
    onExportAI: (i = 0) => exportDrawing('ai', i),
    exportAllDXF: () => exportDrawing('dxf', 'all'),
    exportAllSVG: () => exportDrawing('svg', 'all'),
    exportAllAI: () => exportDrawing('ai', 'all'),
  };

  const handleExportGLB = useCallback(async () => {
    if (isExportingGLB) return;
    setIsExportingGLB(true);
    try {
      if (importedModel) {
        const file = await exportAssemblyFile(importedModel.asset);
        triggerDownload(file, file.name);
        showToast('已按装配原位导出 GLB，保留独立零件');
        return;
      }
      const blob = await exportSceneToGLB(output.parts3D, designState.material);
      const name = `${safeSlug(designState.title)}_1to1_meters.glb`;
      triggerDownload(blob, name, 'model/gltf-binary');
      showToast(`已导出 XR 1:1 模型：${name}`);
    } catch (err) {
      console.error(err);
      showToast('GLB 导出失败，请查看控制台日志');
    } finally {
      setIsExportingGLB(false);
    }
  }, [designState.material, designState.title, importedModel, isExportingGLB, output.parts3D, showToast]);

  const handleExportXRJson = useCallback(() => {
    const json = buildXRManifest(designState, output);
    const name = `${safeSlug(designState.title)}_xr_assembly.json`;
    triggerDownload(json, name, 'application/json;charset=utf-8');
    showToast(`已导出 XR 装配清单：${name}`);
  }, [designState, output, showToast]);

  const handleChangePhase = useCallback(
    (phase: StudioPhase) => {
      if (phase !== phaseRef.current) designRevisionRef.current++;
      phaseRef.current = phase;
      if (phase === 'phase1') {
        setImportedModel(null);
        setImportRequest(null);
      }
      setActivePhase(phase);
      if (phase === 'phase2') {
        showToast('已切换至 Phase 2 · 象山 XR 虚实辅助搭建');
      }
    },
    [showToast],
  );

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#F6F6F4] text-[#111111]"
      onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
      onDrop={e => {
        if (e.defaultPrevented || !e.dataTransfer.files.length) return;
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files);
        if (files.some(file => /\.(glb|gltf|obj|stl|step|stp|iges|igs|3mf)$/i.test(file.name))) {
          setImportRequest(files);
        } else if (activePhase === 'phase1' && files.some(file => /\.(svg|dxf|pdf)$/i.test(file.name))) {
          showToast('请在左侧选择折纸、切缝或拉花工艺，使用矢量图纸导入区。');
        } else showToast('请拖入支持的三维模型文件');
      }}>
      {importRequest && <ModelImportDialog initialFiles={importRequest} syncing={hasBridge && autoSync && role === 'host'}
        onClose={() => setImportRequest(null)}
        onImport={(model, summary) => {
          setImportedModel(model);
          handleChangePhase('phase2');
          setImportRequest(null);
          showToast(summary);
        }} />}
      <TopInstrumentBar
        onOpenShortcuts={() => shortcuts.current?.showModal()}
        activePhase={activePhase}
        canUndo={canUndo} canRedo={canRedo}
        onUndo={() => travel(false)} onRedo={() => travel(true)}
        importedTitle={importedModel?.asset.title}
        onImportModel={() => setImportRequest([])}
        onChangePhase={handleChangePhase}
        state={designState}
        output={output}
        deepseekSettings={deepseekSettings}
        onSelectRecipe={handleSelectRecipe}
        onOpenDeepSeekSettings={() => setDeepSeekModalOpen(true)}
        onOpenBlueprint={() => setBlueprintOpen(true)}
        {...drawingExports}
        onExportGLB={handleExportGLB}
        onExportXRJson={handleExportXRJson}
        isExportingGLB={isExportingGLB}
      />

      {activePhase === 'phase1' ? (
        <main className="relative flex min-h-0 flex-1 overflow-hidden">
          <LeftControlRack selectedCpId={selectedCpId} onSelectCp={setSelectedCpId} sourceVersion={history.sourceVersion}
            unitTools={unitTools}
            kerfTools={kerfTools}
            origamiSnapOptions={origamiSnapOptions}
            onChangeOrigamiSnapOptions={setOrigamiSnapOptions}
            state={designState}
            output={output}
            viewport={viewport}
            onPatchState={handlePatchState}
            onUpdateControlPoint={handleUpdateControlPoint}
            onResetControlPoints={handleResetControlPoints}
            onChangeViewport={handleChangeViewport}
            onOpenBlueprint={() => setBlueprintOpen(true)}
          />

          <section className="relative flex min-w-0 flex-1 overflow-hidden bg-[#F7F7F5]">
            <Viewport3D selectedCpId={selectedCpId} onSelectCp={setSelectedCpId}
              unitTools={unitTools}
              kerfTools={kerfTools}
              origamiSnapOptions={origamiSnapOptions}
              onChangeOrigamiSnapOptions={setOrigamiSnapOptions}
              state={designState}
              output={output}
              viewport={viewport}
              onPatchState={handlePatchState}
              onChangeViewport={handleChangeViewport}
              onUpdateControlPoint={handleUpdateControlPoint}
              onResetControlPoints={handleResetControlPoints}
            />
          </section>

          {!rightDeckOpen && <button className="absolute right-2 top-1/2 z-30 rounded border border-swiss-line bg-white px-3 py-2 text-xs shadow hover:text-swiss-cobalt"
            onClick={() => setRightDeckOpen(true)}>展开 AI 助手</button>}
          {rightDeckOpen && <RightAgentDeck
            onCollapse={() => setRightDeckOpen(false)}
            state={designState}
            output={output}
            messages={messages}
            isThinking={isThinking}
            draft={draft} setDraft={setDraft} tab={tab} setTab={setTab}
            onCancelAI={handleCancelAI}
            onApplyDeferred={message => {
              if (!message.deferredPatch) return;
              applyAI(message.deferredPatch);
              setMessages(list => list.map(m => m.id === message.id ? { ...m, deferredPatch: undefined } : m));
            }}
            deepseekSettings={deepseekSettings}
            snapshots={snapshots}
            onSendMessage={handleSendMessage}
            onApplyVariant={handleApplyVariant}
            onSaveSnapshot={handleSaveSnapshot}
            onRestoreSnapshot={handleRestoreSnapshot}
            onDeleteSnapshot={handleDeleteSnapshot}
            onOpenDeepSeekSettings={() => setDeepSeekModalOpen(true)}
          />}
        </main>
      ) : (
        <main className="flex min-h-0 flex-1 overflow-hidden">
          <Phase2Workspace
            importedModel={importedModel}
            onChangeImport={setImportedModel}
            onOpenImport={() => setImportRequest([])}
            designState={designState}
            onPatchDesignState={handlePatchState}
            output={output}
            initialLiveRoom={initialUrl.room}
            initialLiveRole={initialUrl.role}
            initialLiveSync={initialUrl.sync}
            clientId={clientId}
            bridgeStatus={bridgeStatus}
            autoSync={autoSync}
            onAutoSync={setAutoSync}
            lastRoomState={lastRoomState}
            onSyncDesignStateFromLive={onSyncDesignStateFromLive}
            initialViewMode={initialUrl.viewMode}
            initialRokidDisplayMode={initialUrl.rokidDisplayMode}
            onUpdateControlPoint={handleUpdateControlPoint}
            onResetControlPoints={handleResetControlPoints}
            onChangeMaterial={handleChangeMaterial}
            onSyncImportedDesignState={(imported) => {
              commitDesign(applyDesignPatch(DEFAULT_DESIGN_STATE, JSON.parse(JSON.stringify(imported))));
              handleChangePhase('phase1');
            }}
            onNotify={showToast}
          />
        </main>
      )}

      <dialog ref={shortcuts} aria-labelledby="shortcuts-heading"
        className="m-auto w-[min(24rem,92vw)] rounded-lg bg-swiss-paper p-0 text-swiss-ink shadow-xl backdrop:bg-black/35"
        onClick={e => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
        <div className="space-y-4 p-5">
          <div className="flex items-center justify-between">
            <h2 id="shortcuts-heading" className="font-bold">Phase 1 · 快捷键指南</h2>
            <button type="button" className="text-xs text-swiss-cobalt" onClick={() => shortcuts.current?.close()}>关闭</button>
          </div>
          {Object.entries({
            '编辑与文件': [['⌘/Ctrl + Z', '撤销'], ['⌘/Ctrl + ⇧ + Z', '重做'], ['Ctrl + Y', '重做'], ['?', '快捷键指南']],
            '3D 视口': [['1 / 2 / 3', '透视 / 正视 / 俯视'], ['F', '适配全景'], ['Space', '播放 / 暂停演示'],
              ['Esc', '逐级取消拖动 / 拾取 / 选中'], ['Delete / Backspace', '删除当前选中件']],
            '激光图纸弹窗': [['← / →', '切换板材'], ['+ / -', '缩放'], ['0', '视图适配']],
          }).map(([group, rows]) => <section key={group} className="space-y-1.5 text-xs">
            <h3 className="border-b border-swiss-line pb-1 font-semibold text-swiss-cobalt">{group}</h3>
            {rows.map(([key, description]) => <div key={key} className="flex items-center justify-between gap-2">
              <span>{description}</span><kbd className="rounded border border-swiss-line bg-white px-1.5 py-0.5">{key}</kbd>
            </div>)}
          </section>)}
        </div>
      </dialog>
      <BlueprintModal
        open={blueprintOpen}
        state={designState}
        output={output}
        onPatchState={handlePatchState}
        feedback={feedback}
        onClose={() => { setFeedback(null); setBlueprintOpen(false); }}
        {...drawingExports}
      />

      <dialog ref={confirmation} aria-labelledby="overflow-title" onCancel={() => { pendingExport.current = null; }}
        className="m-auto max-w-[94vw] rounded-lg bg-white p-5 text-sm shadow-xl backdrop:bg-black/30">
        <h2 id="overflow-title" className="font-semibold text-amber-800">有 {output.nestedLayout.overflowParts.length} 件超出板幅未排入</h2>
        <p className="my-3 max-w-sm break-words">未导出的零件编号 {output.nestedLayout.overflowParts.slice(0, 5).join('、')}
          {output.nestedLayout.overflowParts.length > 5 && '…'}</p>
        <div className="flex flex-wrap gap-2">
          <button className="rounded border px-3 py-2" onClick={() => {
            pendingExport.current = null;
            confirmation.current?.close();
            setBlueprintOpen(true);
          }}>返回蓝图调整尺寸</button>
          <button className="rounded bg-swiss-cobalt px-3 py-2 text-white" onClick={() => {
            confirmation.current?.close();
            pendingExport.current?.();
            pendingExport.current = null;
          }}>仍仅导出已排入零件</button>
        </div>
      </dialog>

      <DeepSeekModal
        open={deepSeekModalOpen}
        settings={deepseekSettings}
        onSave={handleSaveDeepSeekSettings}
        onClose={() => setDeepSeekModalOpen(false)}
      />

      {toast && (
        <div role="status" className={`pointer-events-none fixed ${importedModel ? 'bottom-24 sm:bottom-20' : 'bottom-5'} left-1/2 z-50 w-max max-w-[85vw] -translate-x-1/2 rounded-full border border-[#111111]/15 bg-[#111111] px-4 py-2 text-xs font-medium text-white shadow-lg`}>
          {toast.text}
          {toast.undoable && <button type="button" className="pointer-events-auto ml-3 font-semibold underline"
            onClick={() => travel(false)}>撤销</button>}
        </div>
      )}
    </div>
  );
}
