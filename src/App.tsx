import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  applyDesignPatch,
  askMaterialAgent,
  DEFAULT_DEEPSEEK_SETTINGS,
  isDeepSeekConfigured,
} from './ai/deepseek';
import { BlueprintModal } from './components/BlueprintModal';
import { DeepSeekModal } from './components/DeepSeekModal';
import { LeftControlRack } from './components/LeftControlRack';
import { RightAgentDeck } from './components/RightAgentDeck';
import { TopInstrumentBar } from './components/TopInstrumentBar';
import { Viewport3D } from './components/Viewport3D';
import { DEFAULT_DESIGN_STATE, MATERIAL_PRESETS, SURFACE_PRESETS } from './data/presets';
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
  PipelineOutput,
  ViewportOptions,
} from './types/design';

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
    '欢迎来到中国美院「材料探索」AI 工作台。你可以先在左侧选择或雕塑一个母体曲面（莫比乌斯环、环面、马鞍、波浪拱或谐波壳），再在其上自由切换「切割折叠 / 开槽互锁 / 条带编织」三种工业片材工艺；也可以直接在这里用自然语言告诉我你的造型与结构想法。',
  craftAdvice: [
    '良渚激光切割提示：导出 DXF / SVG 已按 1:1 毫米比例自动分红（全切）、蓝（折痕）、绿（编号雕刻）三层。',
    '站立承重检测会实时计算重心投影与着地凸包，确保你的设计能独立站立。',
  ],
};

export default function App() {
  const [designState, setDesignState] = useState<DesignState>(() => ({ ...DEFAULT_DESIGN_STATE }));
  const [viewport, setViewport] = useState<ViewportOptions>({
    showBaseSurface: true,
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
  const output = useMemo<PipelineOutput>(() => runDesignPipeline(designState), [designState]);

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

  const handlePatchState = useCallback((patch: DeepPartial<DesignState>) => {
    setDesignState((prev) => {
      const next = applyDesignPatch(prev, patch);
      if (
        !patch.title &&
        (patch.surface?.type !== undefined || patch.module !== undefined || patch.material?.id !== undefined)
      ) {
        const sName = SURFACE_PRESETS.find((p) => p.type === next.surface.type)?.nameZh ?? next.surface.type;
        const mName =
          next.module === 'kirigami' ? '切割折叠' : next.module === 'interlocking' ? '开槽互锁' : '条带编织';
        const matName = MATERIAL_PRESETS[next.material.id]?.nameZh ?? next.material.id;
        return { ...next, title: `${sName} · ${matName}${mName}` };
      }
      return next;
    });
  }, []);

  const handleSelectRecipe = useCallback(
    (recipe: DesignState) => {
      setDesignState(JSON.parse(JSON.stringify(recipe)));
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
          setDesignState((prev) => applyDesignPatch(prev, res.patch!));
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
    [deepseekSettings, designState, isThinking, messages, output.stability],
  );

  const handleApplyVariant = useCallback(
    (variant: DesignVariantProposal) => {
      setDesignState((prev) => applyDesignPatch(prev, variant.patch));
      showToast(`已应用方案：${variant.name}`);
    },
    [showToast],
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
      // ignore storage errors
    }
    showToast(`已保存版本快照：${snap.name}`);
  }, [designState, output.parts2D.length, output.stability.stabilityLevel, showToast, snapshots]);

  const handleRestoreSnapshot = useCallback(
    (snapshot: DesignSnapshot) => {
      setDesignState(JSON.parse(JSON.stringify(snapshot.state)));
      setViewport((v) => ({ ...v, assemblyStep: 0 }));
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

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[#F6F6F4] text-[#111111]">
      <TopInstrumentBar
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

      <main className="flex min-h-0 flex-1 overflow-hidden">
        <LeftControlRack
          state={designState}
          output={output}
          onPatchState={handlePatchState}
          onOpenBlueprint={() => setBlueprintOpen(true)}
        />

        <section className="relative flex min-w-0 flex-1 overflow-hidden bg-[#F7F7F5]">
          <Viewport3D
            state={designState}
            output={output}
            viewport={viewport}
            onChangeViewport={handleChangeViewport}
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

      <BlueprintModal
        open={blueprintOpen}
        state={designState}
        output={output}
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
