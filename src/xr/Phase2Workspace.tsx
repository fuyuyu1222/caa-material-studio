import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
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
} from 'lucide-react';
import type { DesignState, PipelineOutput } from '../types/design';
import { buildLiveXRAsset, disposeXRAsset, importXRAssetFiles } from './assetAdapter';
import {
  DEFAULT_XR_ANCHOR,
  DEFAULT_XR_OPTIONS,
  type RokidConfig,
  type XRAnchorTransform,
  type XRAssemblyAsset,
  type XRAssemblyOptions,
  type XROverlayStyle,
} from './types';
import { XRAssemblyViewport } from './XRAssemblyViewport';
import { XRShareModal } from './XRShareModal';

interface Phase2WorkspaceProps {
  designState: DesignState;
  output: PipelineOutput;
  initialViewMode?: XRAssemblyOptions['viewMode'];
  initialRokidDisplayMode?: RokidConfig['displayMode'];
  onSyncImportedDesignState?: (state: DesignState) => void;
  onNotify: (text: string) => void;
}

export function Phase2Workspace({
  designState,
  output,
  initialViewMode,
  initialRokidDisplayMode,
  onSyncImportedDesignState,
  onNotify,
}: Phase2WorkspaceProps) {
  const [options, setOptions] = useState<XRAssemblyOptions>(() => ({
    ...DEFAULT_XR_OPTIONS,
    viewMode: initialViewMode ?? DEFAULT_XR_OPTIONS.viewMode,
    rokid: {
      ...DEFAULT_XR_OPTIONS.rokid,
      displayMode: initialRokidDisplayMode ?? DEFAULT_XR_OPTIONS.rokid.displayMode,
    },
  }));
  const [importedAsset, setImportedAsset] = useState<XRAssemblyAsset | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);

  // Collapsible side panels: docked on wide desktop (>=1200px), overlay drawers on narrower/mobile screens
  const [leftOpen, setLeftOpen] = useState(() => (typeof window === 'undefined' ? true : window.innerWidth >= 1080));
  const [rightOpen, setRightOpen] = useState(() => (typeof window === 'undefined' ? true : window.innerWidth >= 1280));

  const fileInputRef = useRef<HTMLInputElement>(null);

  const liveAsset = useMemo(() => buildLiveXRAsset(designState, output), [designState, output]);
  const activeAsset = importedAsset ?? liveAsset;

  // Dispose imported geometries on unmount
  useEffect(() => {
    return () => {
      disposeXRAsset(importedAsset);
    };
  }, [importedAsset]);

  // Clamp currentStep and clear stale focused/checked part IDs when asset changes
  useEffect(() => {
    const validIds = new Set(activeAsset.parts.map((p) => p.id));
    const maxStep = activeAsset.assemblySteps.length;
    setOptions((prev) => {
      const nextStep = prev.currentStep > maxStep ? (maxStep > 0 ? 1 : 0) : prev.currentStep;
      const nextFocused = prev.focusedPartId && validIds.has(prev.focusedPartId) ? prev.focusedPartId : null;
      const nextChecked = prev.checkedPartIds.filter((id) => validIds.has(id));
      if (
        nextStep === prev.currentStep &&
        nextFocused === prev.focusedPartId &&
        nextChecked.length === prev.checkedPartIds.length
      ) {
        return prev;
      }
      return {
        ...prev,
        currentStep: nextStep,
        focusedPartId: nextFocused,
        checkedPartIds: nextChecked,
      };
    });
  }, [activeAsset]);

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

  const handleChangeRokid = useCallback((patch: Partial<RokidConfig>) => {
    setOptions((prev) => ({ ...prev, rokid: { ...prev.rokid, ...patch } }));
  }, []);

  const handleImportFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;
      setIsImporting(true);
      try {
        const res = await importXRAssetFiles(files);
        setImportedAsset((prev) => {
          disposeXRAsset(prev);
          return res.asset;
        });
        setOptions((prev) => ({
          ...prev,
          currentStep: res.asset.assemblySteps.length > 0 ? 1 : 0,
          focusedPartId: null,
          checkedPartIds: [],
          explodedFactor: 0,
        }));
        onNotify(res.summary);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '资产导入失败';
        onNotify(msg);
      } finally {
        setIsImporting(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      }
    },
    [onNotify],
  );

  const handleReturnToLive = useCallback(() => {
    setImportedAsset((prev) => {
      disposeXRAsset(prev);
      return null;
    });
    onNotify('已切回实时同步 Phase 1 当前设计');
  }, [onNotify]);

  const handleDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setIsDraggingFile(false);
      if (e.dataTransfer.files?.length) {
        void handleImportFiles(e.dataTransfer.files);
      }
    },
    [handleImportFiles],
  );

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

  const overlayModes: Array<{ id: XROverlayStyle; label: string; desc: string }> = [
    { id: 'hologram', label: '全息透视', desc: '推荐 AR 叠影' },
    { id: 'wireframe', label: '线框校准', desc: '零遮挡比对' },
    { id: 'solid', label: '标准实体', desc: '真实材质' },
  ];

  const isCleanProjection = options.viewMode === 'rokid' && options.rokid.cleanProjection;

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden bg-swiss-paper">
      {/* Left Panel: Asset Source + Assembly Steps + Interactive Part Checklist */}
      {leftOpen && !isCleanProjection && (
        <aside className="absolute inset-y-0 left-0 z-30 flex w-[300px] max-w-[85vw] shrink-0 flex-col overflow-hidden border-r border-swiss-line bg-white/98 shadow-xl backdrop-blur xl:static xl:z-20 xl:w-[308px] xl:bg-white xl:shadow-none">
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

            {/* Drag & Drop / Pick GLB + XR JSON */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFile(true);
              }}
              onDragLeave={() => setIsDraggingFile(false)}
              onDrop={handleDrop}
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
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".glb,.gltf,.json"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.length) void handleImportFiles(e.target.files);
                  }}
                />
                <button
                  type="button"
                  disabled={isImporting}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex shrink-0 items-center gap-1 rounded border border-swiss-line bg-swiss-paper px-2 py-1 text-[11px] font-semibold text-swiss-ink hover:border-swiss-cobalt hover:text-swiss-cobalt"
                >
                  <FileUp className="h-3 w-3" />
                  {isImporting ? '载入中…' : '导入 GLB/JSON'}
                </button>
              </div>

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
            <div className="mt-2.5">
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
            </div>
          </div>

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
        </aside>
      )}

      {/* Center Stage: XR / Camera AR / Desktop Viewport + Panel Toggle Buttons */}
      <section className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {!isCleanProjection && (
          <>
            <button
              type="button"
              onClick={toggleLeftPanel}
              className="absolute left-2 top-1/2 z-40 inline-flex -translate-y-1/2 items-center gap-1 rounded-md border border-swiss-line bg-white/95 px-2 py-1.5 text-[11px] font-semibold text-swiss-ink shadow-md backdrop-blur hover:border-swiss-cobalt hover:text-swiss-cobalt"
              title={leftOpen ? '收起步骤栏（全屏 AR）' : '展开装配步骤与零件清单'}
            >
              {leftOpen ? <PanelLeftClose className="h-3.5 w-3.5" /> : <PanelLeftOpen className="h-3.5 w-3.5" />}
              {!leftOpen && <span className="hidden sm:inline">步骤清单</span>}
            </button>

            <button
              type="button"
              onClick={toggleRightPanel}
              className="absolute right-2 top-1/2 z-40 inline-flex -translate-y-1/2 items-center gap-1 rounded-md border border-swiss-line bg-white/95 px-2 py-1.5 text-[11px] font-semibold text-swiss-ink shadow-md backdrop-blur hover:border-swiss-cobalt hover:text-swiss-cobalt"
              title={rightOpen ? '收起校准面板（全屏 AR）' : '展开叠影与 1:1 校准'}
            >
              {!rightOpen && <span className="hidden sm:inline">叠影校准</span>}
              {rightOpen ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}
            </button>
          </>
        )}

        <XRAssemblyViewport
          asset={activeAsset}
          options={options}
          onChangeOptions={handleChangeOptions}
          onChangeAnchor={handleChangeAnchor}
          onChangeRokid={handleChangeRokid}
          onSelectPart={(id) => handleChangeOptions({ focusedPartId: id })}
          onNotify={onNotify}
        />
      </section>

      {/* Right Panel: Hardware Calibration + Overlay Visuals + 1:1 Table Anchor */}
      {rightOpen && !isCleanProjection && (
        <aside className="absolute inset-y-0 right-0 z-30 flex w-[288px] max-w-[85vw] shrink-0 flex-col overflow-y-auto border-l border-swiss-line bg-white/98 shadow-xl backdrop-blur xl:static xl:z-20 xl:w-[292px] xl:bg-white xl:shadow-none">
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
                  <strong className="text-swiss-cobalt">中指握柄</strong>：6DoF 抓取移动
                </div>
                <div className="rounded border border-swiss-line bg-white p-1.5">
                  <strong className="text-swiss-cobalt">A / X</strong>：下一步 / 上一步
                </div>
                <div className="rounded border border-swiss-line bg-white p-1.5">
                  <strong className="text-swiss-cobalt">B / Y</strong>：插接动效 / 爆炸
                </div>
                <div className="rounded border border-swiss-line bg-white p-1.5">
                  <strong className="text-swiss-cobalt">扳机</strong>：命中桌面落点
                </div>
              </div>
            </div>
          )}

          {/* Overlay Style Section */}
          <div className="border-b border-swiss-line p-3.5 space-y-3">
            <div className="flex items-center gap-1.5 text-xs font-bold text-swiss-ink">
              <Eye className="h-3.5 w-3.5 text-swiss-cobalt" />
              虚实叠影显示样式
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              {overlayModes.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => handleChangeOptions({ overlayStyle: mode.id })}
                  className={`rounded border px-2 py-1.5 text-center transition ${
                    options.overlayStyle === mode.id
                      ? 'border-swiss-cobalt bg-swiss-cobaltSoft text-swiss-cobalt'
                      : 'border-swiss-line bg-white text-swiss-ink hover:border-swiss-cobalt/50'
                  }`}
                >
                  <div className="text-[11px] font-bold">{mode.label}</div>
                  <div className="text-[9px] text-swiss-muted">{mode.desc}</div>
                </button>
              ))}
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

          {/* 1:1 Table Anchor Pose Calibration */}
          <div className="border-b border-swiss-line p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-bold text-swiss-ink">
                <Compass className="h-3.5 w-3.5 text-swiss-cobalt" />
                1:1 台面锚点校准
              </div>
              <button
                type="button"
                onClick={() => handleChangeAnchor({ ...DEFAULT_XR_ANCHOR })}
                className="inline-flex items-center gap-1 text-[10px] font-semibold text-swiss-cobalt hover:underline"
              >
                <RotateCcw className="h-3 w-3" />
                归零
              </button>
            </div>

            <button
              type="button"
              onClick={() =>
                handleChangeAnchor({
                  lockRealScale: !options.anchor.lockRealScale,
                  scale: !options.anchor.lockRealScale ? 1 : options.anchor.scale,
                })
              }
              className={`flex w-full items-center justify-between rounded border px-2.5 py-1.5 text-[11px] font-semibold ${
                options.anchor.lockRealScale
                  ? 'border-swiss-cobalt bg-swiss-cobaltSoft text-swiss-cobalt'
                  : 'border-swiss-line bg-swiss-paper text-swiss-ink'
              }`}
            >
              <span className="flex items-center gap-1.5">
                {options.anchor.lockRealScale ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                1:1 真实尺幅锁定
              </span>
              <span className="font-mono text-[10px]">
                {options.anchor.lockRealScale ? '100% 锁定' : `${Math.round(options.anchor.scale * 100)}%`}
              </span>
            </button>

            {!options.anchor.lockRealScale && (
              <div>
                <div className="flex justify-between text-[11px]">
                  <span className="text-swiss-muted">微调缩放比例</span>
                  <span className="font-mono font-semibold">{Math.round(options.anchor.scale * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={1.5}
                  step={0.02}
                  value={options.anchor.scale}
                  onChange={(e) => handleChangeAnchor({ scale: parseFloat(e.target.value) })}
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
                      onClick={() => handleChangeAnchor({ [axis.key]: options.anchor[axis.key] - 5 })}
                      className="rounded border border-swiss-line px-1 text-[10px] hover:border-swiss-cobalt"
                    >
                      -5
                    </button>
                    <span className="w-12 text-center font-semibold text-swiss-ink">
                      {options.anchor[axis.key]}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleChangeAnchor({ [axis.key]: options.anchor[axis.key] + 5 })}
                      className="rounded border border-swiss-line px-1 text-[10px] hover:border-swiss-cobalt"
                    >
                      +5
                    </button>
                  </div>
                </div>
                <input
                  type="range"
                  min={axis.min}
                  max={axis.max}
                  step={1}
                  value={options.anchor[axis.key]}
                  onChange={(e) => handleChangeAnchor({ [axis.key]: parseInt(e.target.value, 10) })}
                  className="swiss-slider mt-1"
                />
              </div>
            ))}

            {/* Yaw rotation */}
            <div>
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-swiss-muted">水平旋转 Yaw (°)</span>
                <div className="flex items-center gap-1 font-mono">
                  <button
                    type="button"
                    onClick={() => handleChangeAnchor({ yawDeg: Math.max(-180, options.anchor.yawDeg - 15) })}
                    className="rounded border border-swiss-line px-1 text-[10px] hover:border-swiss-cobalt"
                  >
                    -15°
                  </button>
                  <span className="w-11 text-center font-semibold text-swiss-ink">{options.anchor.yawDeg}°</span>
                  <button
                    type="button"
                    onClick={() => handleChangeAnchor({ yawDeg: Math.min(180, options.anchor.yawDeg + 15) })}
                    className="rounded border border-swiss-line px-1 text-[10px] hover:border-swiss-cobalt"
                  >
                    +15°
                  </button>
                </div>
              </div>
              <input
                type="range"
                min={-180}
                max={180}
                step={1}
                value={options.anchor.yawDeg}
                onChange={(e) => handleChangeAnchor({ yawDeg: parseInt(e.target.value, 10) })}
                className="swiss-slider mt-1"
              />
            </div>
          </div>

          {/* Physical Fabrication & Stability Summary */}
          <div className="p-3.5 space-y-2.5 text-[11px]">
            <div className="flex items-center gap-1.5 text-xs font-bold text-swiss-ink">
              <Ruler className="h-3.5 w-3.5 text-swiss-cobalt" />
              实尺工艺参数核对
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded border border-swiss-line bg-swiss-paper p-2">
                <div className="text-[10px] text-swiss-muted">片材材质</div>
                <div className="mt-0.5 font-semibold text-swiss-ink">{activeAsset.material.nameZh}</div>
              </div>
              <div className="rounded border border-swiss-line bg-swiss-paper p-2">
                <div className="text-[10px] text-swiss-muted">板材厚度</div>
                <div className="mt-0.5 font-mono font-semibold text-swiss-ink">
                  {activeAsset.material.thicknessMm.toFixed(1)} mm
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
        designState={activeAsset.designState ?? designState}
        title={activeAsset.title}
        isImportedAsset={Boolean(importedAsset)}
        onClose={() => setShareOpen(false)}
      />
    </div>
  );
}
