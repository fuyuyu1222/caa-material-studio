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
import { createDefaultControlPoints, DEFAULT_DESIGN_STATE, pullCutName, KERF_PATTERN_PRESETS, ORIGAMI_PATTERN_PRESETS, ORIGAMI_SURFACE_NAMES, MATERIAL_PRESETS, SURFACE_PRESETS } from './data/presets';
import { runDesignPipeline } from './engine/pipeline';
import { exportLayoutToDXF } from './exporters/dxf';
import { exportLayoutToSVG } from './exporters/svg';
import { buildXRManifest, exportSceneToGLB, triggerDownload } from './exporters/xrExport';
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
import { parseInitialStudioUrl } from './xr/assetAdapter';
import { Phase2Workspace } from './xr/Phase2Workspace';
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
    '激光切割提示：导出的 DXF / SVG 已按 1:1 毫米分好红（切穿）、蓝（折痕）、绿（编号刻字）三层。',
    '在「切缝弯板」中可上传自定义平面矢量文件，实时拖动蓝点调位置、橙点调切缝方向。',
  ],
};

export default function App() {
  const initialUrl = useMemo(() => parseInitialStudioUrl(), []);
  const [activePhase, setActivePhase] = useState<StudioPhase>(() => initialUrl.phase ?? 'phase1');
  const [parameters, setDesignState] = useState<DesignState>(() => {
    const base: DesignState = {
      ...DEFAULT_DESIGN_STATE,
      surface: {
        ...DEFAULT_DESIGN_STATE.surface,
        controlPoints: DEFAULT_DESIGN_STATE.surface.controlPoints.map((cp) => ({ ...cp })),
      },
    };
    return initialUrl.statePatch ? applyDesignPatch(base, initialUrl.statePatch) : base;
  });
  const [origamiSnapOptions, setOrigamiSnapOptions] = useState({ rollDeg: 0, tiltDeg: 0 });
  const [viewport, setViewport] = useState<ViewportOptions>({
    showBaseSurface: true,
    showControlPoints: true,
    showPartLabels: false,
    wireframeCompare: false,
    showStabilityOverlay: true,
    explodedFactor: 0,
    assemblyStep: 0,
  });

  const [deepseekSettings, setDeepseekSettings] = useState<DeepSeekSettings>(loadStoredSettings);
  const [snapshots, setSnapshots] = useState<DesignSnapshot[]>(loadStoredSnapshots);
  const [messages, setMessages] = useState<AgentMessage[]>([WELCOME_MESSAGE]);
  const [isThinking, setIsThinking] = useState(false);

  const [blueprintOpen, setBlueprintOpen] = useState(false);
  const [deepSeekModalOpen, setDeepSeekModalOpen] = useState(false);
  const [isExportingGLB, setIsExportingGLB] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((text: string) => {
    setToast(text);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(id);
  }, [toast]);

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
    setDesignState(prev => prev.module === 'kerfBend' && prev.kerfBend.assemblyMode === 'hinge'
      && prev.kerfBend.pivotMotionDeg !== pivotMotionDeg ? {...prev,kerfBend:{...prev.kerfBend,pivotMotionDeg}} : prev);
  },[]);
  const kerfTools = useKerfTools(designState.kerfBend,output.kerfAssembly,
    kerfBend=>handlePatchState({kerfBend}),animateKerf);
  const {setPlaying} = kerfTools;
  useEffect(()=>{
    if (activePhase !== 'phase1' || output.kerfAssembly?.mode !== 'hinge' || blueprintOpen) setPlaying(false);
  },[activePhase,output.kerfAssembly?.mode,blueprintOpen,setPlaying]);

  const animateUnitModel = useCallback((pivotMotionDeg: number) => {
    setDesignState(prev => {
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

  const handlePatchState = useCallback((patch: DeepPartial<DesignState>) => {
    if (patch.kerfBend?.pivotMotionDeg !== undefined || patch.kerfBend?.assemblyMode || patch.module) setPlaying(false);
    if (patch.unitModel?.pivotMotionDeg !== undefined || patch.unitModel?.assemblyMode || patch.module) setUnitPlaying(false);
    if (patch.pullCut?.pivotMotionDeg !== undefined || patch.pullCut?.assemblyMode || patch.pullCut?.connectLayout || patch.module) setPullPlaying(false);
    if (patch.kerfBend?.assemblyMode || patch.kerfBend?.hingeLayout ||
        patch.module === 'pullCut' || patch.pullCut?.assemblyMode || patch.pullCut?.connectLayout ||
        patch.module === 'unitModel' || patch.unitModel?.assemblyMode || patch.unitModel?.connectLayout) {
      setViewport(v=>({...v,assemblyStep:0,explodedFactor:0}));
    }
    setDesignState((prev) => {
      const next = applyDesignPatch(prev, patch);
      if (next.module === 'unitModel') return next;
      if (
        !patch.title &&
        ((patch.surface?.type !== undefined && (next.module !== 'origami' || next.origami.assemblyMode === 'surface')) ||
          patch.module !== undefined ||
          patch.origami?.assemblyMode !== undefined ||
          patch.origami?.snappedUnits !== undefined ||
          patch.origami?.pattern !== undefined ||
          patch.origami?.sourceMode !== undefined ||
          (patch.origami && 'customPattern' in patch.origami) ||
          patch.kerfBend !== undefined ||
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
          const name = `${matName} · ${imported?.name ?? pattern?.nameZh ?? next.origami.pattern}`;
          if (next.origami.assemblyMode === 'surface') return { ...next, title: `${name} · ${ORIGAMI_SURFACE_NAMES[next.surface.type]}` };
          if (next.origami.assemblyMode === 'snap') return { ...next, title: `${name} · ${1 + (next.origami.snappedUnits?.length ?? 0)} 模块` };
          return { ...next, title: name };
        }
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
    });
  }, []);

  const handleChangeMaterial = useCallback((id: MaterialId) => {
    handlePatchState({ material: { id } });
  }, [handlePatchState]);

  const handleUpdateControlPoint = useCallback((id: string, offset: { dx: number; dy: number; dz: number }) => {
    const clamp = (v: number) => Math.max(-0.35, Math.min(0.35, Number.isFinite(v) ? v : 0));
    setDesignState((prev) => ({
      ...prev,
      surface: {
        ...prev.surface,
        controlPoints: prev.surface.controlPoints.map((cp) =>
          cp.id === id ? { ...cp, dx: clamp(offset.dx), dy: clamp(offset.dy), dz: clamp(offset.dz) } : cp,
        ),
      },
    }));
  }, []);

  const handleResetControlPoints = useCallback(() => {
    setDesignState((prev) => ({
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
      setDesignState(applyDesignPatch(DEFAULT_DESIGN_STATE, JSON.parse(JSON.stringify(recipe))));
      setViewport((v) => ({ ...v, assemblyStep: 0, explodedFactor: 0 }));
      showToast(`已载入案例：${recipe.title}`);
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

  const handleSendMessage = useCallback(
    async (prompt: string) => {
      const trimmed = prompt.trim();
      if (!trimmed || isThinking) return;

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
        if (res.patch && Object.keys(res.patch).length > 0) {
          handlePatchState(res.patch);
        }
        const assistantMsg: AgentMessage = {
          id: `a-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'assistant',
          content: res.reply,
          timestamp: Date.now(),
          craftAdvice: res.craftAdvice,
          appliedSummary: res.appliedSummary,
          variants: res.variants,
          engineSource: res.engineSource,
        };
        setMessages((prev) => [...prev, assistantMsg]);
      } catch {
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            content: '对话请求出现异常，请检查网络或 DeepSeek 配置后重试。',
            timestamp: Date.now(),
            engineSource: 'local',
          },
        ]);
      } finally {
        setIsThinking(false);
      }
    },
    [deepseekSettings, designState, handlePatchState, isThinking, messages, output.stability],
  );

  const handleApplyVariant = useCallback(
    (variant: DesignVariantProposal) => {
      handlePatchState(variant.patch);
      showToast(`已应用方案：${variant.name}`);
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
      setDesignState(applyDesignPatch(DEFAULT_DESIGN_STATE, JSON.parse(JSON.stringify(snapshot.state))));
      setViewport((v) => ({ ...v, assemblyStep: 0, explodedFactor: 0 }));
      showToast(`已恢复快照：${snapshot.name}`);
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

  const handleExportDXF = useCallback(
    (sheetIndex = 0) => {
      const dxf = exportLayoutToDXF(output.nestedLayout, sheetIndex);
      const name = `${safeSlug(designState.title)}_sheet${sheetIndex + 1}.dxf`;
      triggerDownload(dxf, name, 'application/dxf');
      showToast(`已导出 1:1 毫米级 DXF：${name}`);
    },
    [designState.title, output.nestedLayout, showToast],
  );

  const handleExportSVG = useCallback(
    (sheetIndex = 0) => {
      const svg = exportLayoutToSVG(output.nestedLayout, sheetIndex);
      const name = `${safeSlug(designState.title)}_sheet${sheetIndex + 1}.svg`;
      triggerDownload(svg, name, 'image/svg+xml;charset=utf-8');
      showToast(`已导出 1:1 毫米级 SVG：${name}`);
    },
    [designState.title, output.nestedLayout, showToast],
  );

  const handleExportGLB = useCallback(async () => {
    if (isExportingGLB) return;
    setIsExportingGLB(true);
    try {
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
  }, [designState.material, designState.title, isExportingGLB, output.parts3D, showToast]);

  const handleExportXRJson = useCallback(() => {
    const json = buildXRManifest(designState, output);
    const name = `${safeSlug(designState.title)}_xr_assembly.json`;
    triggerDownload(json, name, 'application/json;charset=utf-8');
    showToast(`已导出 XR 装配清单：${name}`);
  }, [designState, output, showToast]);

  const handleChangePhase = useCallback(
    (phase: StudioPhase) => {
      setActivePhase(phase);
      if (phase === 'phase2') {
        showToast('已切换至 Phase 2 · 象山 XR 虚实辅助搭建');
      }
    },
    [showToast],
  );

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#F6F6F4] text-[#111111]">
      <TopInstrumentBar
        activePhase={activePhase}
        onChangePhase={handleChangePhase}
        state={designState}
        output={output}
        deepseekSettings={deepseekSettings}
        onSelectRecipe={handleSelectRecipe}
        onOpenDeepSeekSettings={() => setDeepSeekModalOpen(true)}
        onOpenBlueprint={() => setBlueprintOpen(true)}
        onExportDXF={() => handleExportDXF(0)}
        onExportSVG={() => handleExportSVG(0)}
        onExportGLB={handleExportGLB}
        onExportXRJson={handleExportXRJson}
        isExportingGLB={isExportingGLB}
      />

      {activePhase === 'phase1' ? (
        <main className="flex min-h-0 flex-1 overflow-hidden">
          <LeftControlRack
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
            <Viewport3D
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

          <RightAgentDeck
            state={designState}
            output={output}
            messages={messages}
            isThinking={isThinking}
            deepseekSettings={deepseekSettings}
            snapshots={snapshots}
            onSendMessage={handleSendMessage}
            onApplyVariant={handleApplyVariant}
            onSaveSnapshot={handleSaveSnapshot}
            onRestoreSnapshot={handleRestoreSnapshot}
            onDeleteSnapshot={handleDeleteSnapshot}
            onOpenDeepSeekSettings={() => setDeepSeekModalOpen(true)}
          />
        </main>
      ) : (
        <main className="flex min-h-0 flex-1 overflow-hidden">
          <Phase2Workspace
            designState={designState}
            onPatchDesignState={handlePatchState}
            output={output}
            initialViewMode={initialUrl.viewMode}
            initialRokidDisplayMode={initialUrl.rokidDisplayMode}
            onUpdateControlPoint={handleUpdateControlPoint}
            onResetControlPoints={handleResetControlPoints}
            onChangeMaterial={handleChangeMaterial}
            onSyncImportedDesignState={(imported) => {
              setDesignState(applyDesignPatch(DEFAULT_DESIGN_STATE, JSON.parse(JSON.stringify(imported))));
              setActivePhase('phase1');
            }}
            onNotify={showToast}
          />
        </main>
      )}

      <BlueprintModal
        open={blueprintOpen}
        state={designState}
        output={output}
        onPatchState={handlePatchState}
        onClose={() => setBlueprintOpen(false)}
        onExportDXF={handleExportDXF}
        onExportSVG={handleExportSVG}
      />

      <DeepSeekModal
        open={deepSeekModalOpen}
        settings={deepseekSettings}
        onSave={handleSaveDeepSeekSettings}
        onClose={() => setDeepSeekModalOpen(false)}
      />

      {toast && (
        <div className="pointer-events-none fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full border border-[#111111]/15 bg-[#111111] px-4 py-2 text-xs font-medium text-white shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
}
