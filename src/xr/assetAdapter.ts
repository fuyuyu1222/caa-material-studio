import { resolveOrigamiHingeMode, resolveSelfLockJoinMode } from '../types/design';
import { Box3, Vector3 } from 'three';
import { readModelMeshes, type ModelImportSettings } from './modelMeshes';
import { applyDesignPatch } from '../ai/deepseek';
import { DEFAULT_DESIGN_STATE, ribbonArchName, RIBBON_ARCH_FASTENER_PRESETS, RIBBON_FILM_FINISH, pullCutName, KERF_PATTERN_PRESETS, MATERIAL_PRESETS } from '../data/presets';
import { runDesignPipeline } from '../engine/pipeline';
import type {
  AssemblyStepInfo,
  DeepPartial,
  DesignState,
  LaserPart2D,
  PipelineOutput,
} from '../types/design';
import type {
  StudioPhase,
  XRAssemblyAsset,
  XRManifestPayload,
  XRMaterialSummary,
  XRPartItem,
  XRStabilitySummary,
} from './types';

const MM_TO_METERS = 0.001;

function buildCraftHint(state: DesignState, part2D?: LaserPart2D, group?: XRPartItem['group']): string | undefined {
  if (state.module === 'ribbonArch') {
    const c = state.ribbonArch;
    const name = RIBBON_ARCH_FASTENER_PRESETS.find(p => p.id === c.fastenerMode)!.nameZh;
    return group === 'RIVET' ? name+' · 沿蓝色对位线固定接缝与层间接点' :
      ribbonArchName(c)+' · 按编号顺序弯拱，沿端部刻线搭接 '+part2D?.id;
  }
  if (state.module === 'pullCut' && state.pullCut.connectLayout === 'rimPair' && group === 'RIVET') {
    return `用 Ø${state.pullCut.rimThreadMm} mm 线逐对穿过上下片的孔，绕过外圈再穿下一组`;
  }
  if (state.module === 'origami' && state.origami.hingeMode === 'edgeLace') {
    return group === 'RIVET' ? '逐对穿线，调好折角后打结' : `对齐相邻折板的边孔 · 本片 ${part2D?.cutCircles.length ?? 0} 孔`;
  }
  if (state.module === 'origami' && state.origami.hingeMode === 'metalFold') return '沿点划孔缝折叠，保留连接桥';
  const join = state.module === 'selfLock' ? resolveSelfLockJoinMode(state.selfLock.pattern, state.selfLock.joinMode) : state.module === 'kirigami'
    ? state.kirigami.joinMode ?? (state.kirigami.addTabs ? 'glueTab' : 'cord') : undefined;
  if ((group === 'RIVET' || state.module === 'selfLock') && (join === 'cord' || join === 'pinch' || join === 'rivet')) {
    return { cord: '蜡绳交叉穿孔绑扎', pinch: '对齐折边并安装金属夹扣', rivet: '对齐圆孔后铆接' }[join];
  }
  if (group === 'RIVET') {
    return `铆钉 / 定位销 Ø${state.weaving.rivetDiameter.toFixed(1)} mm`;
  }
  const thickness = state.material.thickness;
  if (state.module === 'origami') {
    return resolveOrigamiHingeMode(state.origami.hingeMode, thickness) === 'fingerJoint' ? '按编号试配互补齿榫' : '沿山谷线压折';
  }
  if (state.module === 'interlocking') {
    const slotW = Math.max(0.2, thickness + state.interlocking.kerfTolerance);
    return `板厚 ${thickness.toFixed(1)} mm · 槽宽 ${slotW.toFixed(2)} mm`;
  }
  if (state.module === 'selfLock') {
    const slitW = Math.max(0.01, thickness + state.selfLock.kerfTolerance);
    return `板厚 ${thickness.toFixed(1)} mm · 锁槽 ${slitW.toFixed(2)} mm`;
  }
  if (state.module === 'kirigami') {
    if (part2D?.foldAngleSummary) return `折角 ${part2D.foldAngleSummary}`;
    return `折痕深 ${state.kirigami.foldDepth.toFixed(0)} mm`;
  }
  if (state.module === 'weaving') {
    return `带宽 ${state.weaving.stripWidth.toFixed(0)} mm · 孔径 Ø${state.weaving.rivetDiameter.toFixed(1)} mm`;
  }
  if (state.module === 'pullCut') {
    return pullCutName(state.pullCut)+' · '+(part2D?.cutPaths?.length ?? 0)+' 条缝 · 拉展 '+Math.round(state.pullCut.pullProgress*100)+'%';
  }
  if (state.module === 'kerfBend') {
    const patName = KERF_PATTERN_PRESETS.find((p) => p.id === state.kerfBend.pattern)?.nameZh ?? state.kerfBend.pattern;
    const zoneCount = Math.max(1, state.kerfBend.zones.length);
    return `${patName} · ${zoneCount} 处切缝 · 弯曲 ${Math.round(state.kerfBend.bendProgress * 100)}%`;
  }
  return undefined;
}

export function buildLiveXRAsset(state: DesignState, output: PipelineOutput): XRAssemblyAsset {
  const preset = MATERIAL_PRESETS[state.material.id] ?? MATERIAL_PRESETS.birch;
  const part2DById = new Map<string, LaserPart2D>();
  for (const p2 of output.parts2D) {
    part2DById.set(p2.id, p2);
  }

  // Normalize raw stepIndex values to 1..N matching assemblySteps ordering
  const stepOrder = new Map<string, number>();
  output.assemblySteps.forEach((stepInfo) => {
    for (const pid of stepInfo.partIds) {
      stepOrder.set(pid, stepInfo.step);
    }
  });

  const parts: XRPartItem[] = output.parts3D.map((part) => {
    const p2 = part2DById.get(part.id);
    return {
      id: part.id,
      label: part.label,
      group: part.group,
      stepIndex: stepOrder.get(part.id) ?? Math.max(1, part.stepIndex),
      geometry: part.geometry,
      centroidMeters: [
        part.centroid[0] * MM_TO_METERS,
        part.centroid[1] * MM_TO_METERS,
        part.centroid[2] * MM_TO_METERS,
      ],
      explodeDir: part.explodeDir,
      hardwareKind: part.hardwareKind,
      accentTint: part.accentTint,
      sizeTier: part.sizeTier,
      tierColor: part.tierColor,
      dimensionsMm: p2 ? [Number(p2.width.toFixed(1)), Number(p2.height.toFixed(1))] : undefined,
      craftHint: buildCraftHint(state, p2, part.group),
    };
  });

  const material: XRMaterialSummary = {
    id: preset.id,
    nameZh: preset.nameZh,
    nameEn: preset.nameEn,
    color: preset.color,
    secondaryColor: preset.secondaryColor,
    metalness: preset.metalness,
    roughness: preset.roughness,
    opacity: preset.opacity,
    ...(state.module === 'ribbonArch' && state.ribbonArch.tint !== 'material' && RIBBON_FILM_FINISH),
    thicknessMm: state.material.thickness,
    laserNotes: preset.laserNotes,
  };

  const stability: XRStabilitySummary = {
    boundingBoxMm: output.stability.boundingBoxMm,
    centerOfMassMeters: [
      output.stability.centerOfMass[0] * MM_TO_METERS,
      output.stability.centerOfMass[1] * MM_TO_METERS,
      output.stability.centerOfMass[2] * MM_TO_METERS,
    ],
    groundHull2D: output.stability.groundHull2D,
    estimatedWeightGrams: output.stability.estimatedWeightGrams,
    stabilityLevel: output.stability.stabilityLevel,
    verdictZh: output.stability.verdictZh,
    craftWarnings: output.stability.craftWarnings,
  };

  return {
    source: 'live',
    sourceLabel: '实时同步 Phase 1',
    title: state.title,
    unitScale: MM_TO_METERS,
    ownsGeometries: false,
    parts,
    assemblySteps: output.assemblySteps,
    material,
    stability,
    designState: state,
  };
}

export function disposeXRAsset(asset: XRAssemblyAsset | null): void {
  if (!asset || !asset.ownsGeometries) return;
  for (const part of asset.parts) {
    part.geometry.dispose();
  }
}

function normalizeDirection(vec: Vector3): [number, number, number] {
  const len = vec.length();
  if (len < 1e-5) return [0, 1, 0];
  return [vec.x / len, vec.y / len, vec.z / len];
}

function defaultMaterialFromManifest(manifest?: XRManifestPayload, fallbackColor?: string): XRMaterialSummary {
  const mat = manifest?.material;
  const fallbackPreset = MATERIAL_PRESETS.birch;
  return {
    id: mat?.id ?? fallbackPreset.id,
    nameZh: mat?.nameZh ?? '导入材质',
    nameEn: mat?.nameEn ?? 'Imported Material',
    color: mat?.color ?? fallbackColor ?? fallbackPreset.color,
    secondaryColor: mat?.secondaryColor ?? fallbackPreset.secondaryColor,
    metalness: typeof mat?.metalness === 'number' ? mat.metalness : fallbackPreset.metalness,
    roughness: typeof mat?.roughness === 'number' ? mat.roughness : fallbackPreset.roughness,
    opacity: mat?.opacity,
    thicknessMm: typeof mat?.thicknessMm === 'number' ? mat.thicknessMm : 3,
    laserNotes: mat?.laserNotes,
  };
}

function synthesizeStepsFromParts(parts: XRPartItem[]): AssemblyStepInfo[] {
  const byStep = new Map<number, XRPartItem[]>();
  for (const part of parts) {
    const s = Math.max(1, Math.round(part.stepIndex || 1));
    const list = byStep.get(s) ?? [];
    list.push(part);
    byStep.set(s, list);
  }
  const keys = Array.from(byStep.keys()).sort((a, b) => a - b);
  return keys.map((k, idx) => {
    const members = byStep.get(k) ?? [];
    for (const m of members) m.stepIndex = idx + 1;
    return {
      step: idx + 1,
      title: `第 ${idx + 1} 步装配（${members.length} 件）`,
      description: '依据 3D 高亮零件编号与插接导引箭头，依次定位并与前序基准件对齐锁合。',
      partIds: members.map((m) => m.id),
    };
  });
}

export async function importXRAssetFiles(
  files: File[], settings: ModelImportSettings = {},
): Promise<{ asset: XRAssemblyAsset; designState?: DesignState; summary: string }> {
  if (!files.length || files.reduce((total, f) => total + f.size, 0) > 100 * 1024 * 1024) {
    throw new Error('请选择模型文件，总大小请控制在 100 MB 内。');
  }
  const manifests = files.filter(f => /\.json$/i.test(f.name));
  if (manifests.length > 1) throw new Error('一次只能使用一份 XR 装配清单。');
  const jsonFile = manifests[0];

  let manifest: XRManifestPayload | undefined;
  if (jsonFile) {
    const raw = await jsonFile.text();
    try {
      manifest = JSON.parse(raw) as XRManifestPayload;
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error();
    } catch {
      throw new Error(`JSON 文件解析失败：${jsonFile.name}`);
    }
  }

  // Case 1: JSON-only with embedded DesignState -> reconstruct full exact pipeline!
  if (files.length === 1 && manifest?.designState) {
    const hydratedState = applyDesignPatch(
      DEFAULT_DESIGN_STATE,
      manifest.designState as DeepPartial<DesignState>,
    );
    const rebuiltOutput = runDesignPipeline(hydratedState);
    // Dispose unused baseSurfaceGeometry; keep parts3D owned by imported XR asset
    rebuiltOutput.baseSurfaceGeometry.dispose();
    const liveStyle = buildLiveXRAsset(hydratedState, rebuiltOutput);
    return {
      asset: {
        ...liveStyle,
        source: 'imported-json',
        sourceLabel: `已载入 ${jsonFile?.name ?? 'XR JSON'}`,
        ownsGeometries: true,
      },
      designState: hydratedState,
      summary: `已从 ${jsonFile?.name} 完整重建 ${liveStyle.parts.length} 个零件与 ${liveStyle.assemblySteps.length} 步装配指引`,
    };
  }

  if (files.length === 1 && manifest) {
    throw new Error('该 JSON 清单未包含 designState，请同时选择对应的 .glb 模型文件一起导入。');
  }

  const { parts: parsedMeshes, info, title: modelTitle } = await readModelMeshes(files, settings, !!manifest);
  const metaMap = new Map<string, NonNullable<XRManifestPayload['partMeta']>[number]>();
  for (const m of manifest?.partMeta ?? []) {
    metaMap.set(m.id, m);
  }

  // Compute overall bounding box to auto-ground and infer scale/explode directions if needed
  const totalBox = new Box3();
  for (const item of parsedMeshes) {
    if (item.geometry.boundingBox) totalBox.union(item.geometry.boundingBox);
  }
  // Apply one translation to the entire assembly. Studio manifests already have
  // a calibrated X/Z origin. Standalone CAD often uses a remote drawing origin.
  const offset = totalBox.getCenter(new Vector3()).negate();
  if (manifest) offset.set(0, 0, 0);
  offset.y = -totalBox.min.y;
  if (offset.lengthSq() > 1e-16) {
    for (const { geometry } of parsedMeshes) {
      geometry.translate(offset.x, offset.y, offset.z);
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
    }
    totalBox.translate(offset);
  }

  let autoScaledFromMeters: [number, number, number] | undefined;
  if (!manifest && settings.fitDeskMeters && settings.fitDeskMeters > 0) {
    const rawSize = totalBox.getSize(new Vector3());
    const maxExtent = Math.max(rawSize.x, rawSize.y, rawSize.z);
    if (maxExtent > 0.65 || (maxExtent > 0 && maxExtent < 0.03)) {
      const factor = settings.fitDeskMeters / maxExtent;
      autoScaledFromMeters = [rawSize.x, rawSize.y, rawSize.z];
      for (const item of parsedMeshes) {
        item.geometry.scale(factor, factor, factor);
        item.geometry.computeBoundingBox();
        item.geometry.computeBoundingSphere();
      }
      totalBox.min.multiplyScalar(factor);
      totalBox.max.multiplyScalar(factor);
    }
  }

  const sceneCenter = totalBox.getCenter(new Vector3());
  const stepLookup = new Map<string, number>();
  for (const step of manifest?.assemblySteps ?? []) {
    for (const pid of step.partIds) {
      stepLookup.set(pid, step.step);
    }
  }

  const usedIds = new Set<string>();
  const parts: XRPartItem[] = parsedMeshes.map((item, idx) => {
    const ud = item.userData;
    const fallback = 'P' + String(idx + 1).padStart(3, '0');
    const raw = String(ud.partId ?? (manifest ? item.name : fallback)).trim();
    const base = raw && !(raw in Object.prototype) ? raw : fallback;
    let partId = base;
    for (let n = 2; usedIds.has(partId); n++) partId = base + '-' + n;
    usedIds.add(partId);
    const meta = metaMap.get(partId) ?? metaMap.get(item.name);
    const box = item.geometry.boundingBox ?? new Box3();
    const c = box.getCenter(new Vector3());

    const rawGroup = (meta?.group ?? ud.group ?? 'UNIT') as XRPartItem['group'];
    const rawStep =
      stepLookup.get(partId) ??
      meta?.stepIndex ??
      (typeof ud.stepIndex === 'number' ? ud.stepIndex : 1);

    const centroidMeters: [number, number, number] = meta?.centroidMeters
      ? [meta.centroidMeters[0], meta.centroidMeters[1] + offset.y, meta.centroidMeters[2]]
      : [c.x, c.y, c.z];

    const explodeDir: [number, number, number] = meta?.explodeDir
      ? meta.explodeDir
      : normalizeDirection(new Vector3(c.x - sceneCenter.x, Math.max(0.05, c.y - sceneCenter.y + 0.08), c.z - sceneCenter.z));

    return {
      id: partId,
      label: String(meta?.label ?? ud.label ?? (item.name || partId)),
      group: rawGroup,
      stepIndex: Math.max(1, Math.round(rawStep)),
      geometry: item.geometry,
      centroidMeters,
      explodeDir,
      hardwareKind: ud.hardwareKind === 'cord' || ud.hardwareKind === 'metal' ? ud.hardwareKind : undefined,
      accentTint: item.colorHex,
    };
  });

  const assemblySteps =
    manifest?.assemblySteps && manifest.assemblySteps.length > 0
      ? manifest.assemblySteps
      : synthesizeStepsFromParts(parts);

  // Align each part's stepIndex to match assemblySteps
  const finalStepById = new Map<string, number>();
  assemblySteps.forEach((step) => {
    step.partIds.forEach((pid) => finalStepById.set(pid, step.step));
  });
  parts.forEach((p) => {
    const matched = finalStepById.get(p.id);
    if (matched) p.stepIndex = matched;
  });

  const finalSizeMm: [number, number, number] = [
    Math.round(totalBox.getSize(new Vector3()).x * 1000),
    Math.round(totalBox.getSize(new Vector3()).y * 1000),
    Math.round(totalBox.getSize(new Vector3()).z * 1000),
  ];

  const stability: XRStabilitySummary = {
    boundingBoxMm: manifest?.stability?.boundingBoxMm ?? finalSizeMm,
    centerOfMassMeters: manifest?.stability?.centerOfMassMeters ?? [sceneCenter.x, sceneCenter.y, sceneCenter.z],
    groundHull2D: manifest?.stability?.groundHull2D ?? [
      [totalBox.min.x * 1000, totalBox.min.z * 1000],
      [totalBox.max.x * 1000, totalBox.min.z * 1000],
      [totalBox.max.x * 1000, totalBox.max.z * 1000],
      [totalBox.min.x * 1000, totalBox.max.z * 1000],
    ],
    estimatedWeightGrams: manifest?.stability?.estimatedWeightGrams ?? 0,
    stabilityLevel: manifest?.stability?.stabilityLevel,
    verdictZh: manifest?.stability?.verdictZh ?? '仅计算模型外轮廓，未评估重量与站立稳定性。',
    craftWarnings: manifest?.stability?.craftWarnings ?? [],
  };

  const title = manifest?.title ?? modelTitle;
  const asset: XRAssemblyAsset = {
    source: manifest ? 'imported-glb-json' : ['GLB','GLTF'].includes(info.format) ? 'imported-glb' : 'imported-model',
    sourceLabel: manifest ? 'GLB + JSON · ' + modelTitle : info.format + ' · ' + info.separation,
    modelImport: manifest ? undefined : info,
    title,
    unitScale: 1,
    ownsGeometries: true,
    parts,
    assemblySteps,
    material: manifest ? defaultMaterialFromManifest(manifest, parsedMeshes[0]?.colorHex) : {
      id: 'imported', nameZh: '导入配色', nameEn: 'Imported', color: '#849DBE', secondaryColor: '#455F85',
      metalness: 0.08, roughness: 0.52, thicknessMm: 0,
    },
    stability,
    designState: manifest?.designState,
  };

  const fmtMeters = (v: number) => (v >= 1 ? `${v.toFixed(1)}m` : `${Math.round(v * 1000)}mm`);
  const fitNote = autoScaledFromMeters
    ? `（原 ${autoScaledFromMeters.map(fmtMeters).join('×')} → 已适配桌面 ${finalSizeMm.join('×')}mm）`
    : '';

  return {
    asset,
    designState: manifest?.designState,
    summary: manifest
      ? `已导入 ${modelTitle} + 装配清单（${parts.length} 件 / ${assemblySteps.length} 步）`
      : `已导入 ${modelTitle}${fitNote} · ${parts.length === 1 ? '仅识别到一个整体' : parts.length + ' 件可独立拆装'}`,
  };
}

// Compact diff helper for short QR-scannable Phase 2 URLs
function computeMinimalDiff(base: unknown, current: unknown): unknown {
  if (Object.is(base, current)) return undefined;
  if (Array.isArray(current)) {
    return JSON.stringify(base) === JSON.stringify(current) ? undefined : current;
  }
  if (current && typeof current === 'object' && base && typeof base === 'object') {
    const out: Record<string, unknown> = {};
    let hasDiff = false;
    for (const [k, v] of Object.entries(current as Record<string, unknown>)) {
      const sub = computeMinimalDiff((base as Record<string, unknown>)[k], v);
      if (sub !== undefined) {
        out[k] = sub;
        hasDiff = true;
      }
    }
    return hasDiff ? out : undefined;
  }
  return current;
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(b64: string): string {
  const padded = b64.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64.length + 3) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function encodePhase2ShareUrl(
  state: DesignState,
  originUrl?: string,
  targetMode?: 'pico' | 'rokid' | 'camera',
): string {
  const base = (originUrl ?? `${window.location.origin}${window.location.pathname}`).split('#')[0].split('?')[0];
  const diff = computeMinimalDiff(DEFAULT_DESIGN_STATE, state) as DeepPartial<DesignState> | undefined;
  // A layout change normally sets a suggested angle. Shared designs must
  // preserve even an explicit angle equal to the original grid default.
  if (diff?.pullCut?.connectLayout) diff.pullCut.pivotMotionDeg = state.pullCut.pivotMotionDeg;
  const params = new URLSearchParams();
  params.set('phase', '2');
  if (targetMode) params.set('mode', targetMode);
  if (diff && typeof diff === 'object' && Object.keys(diff as Record<string, unknown>).length > 0) {
    try {
      params.set('d', toBase64Url(JSON.stringify(diff)));
    } catch {
      // fallback without encoded diff
    }
  }
  return `${base}#${params.toString()}`;
}

export function parseInitialStudioUrl(): {
  phase?: StudioPhase;
  sync?: 'live';
  role?: 'host' | 'headset';
  room?: string;
  statePatch?: DeepPartial<DesignState>;
  viewMode?: 'desktop' | 'camera' | 'pico' | 'rokid';
  rokidDisplayMode?: 'ost-2d' | 'sbs-half' | 'sbs-full';
} {
  try {
    const searchParams = new URLSearchParams(window.location.search);
    const hashRaw = window.location.hash.replace(/^#/, '');
    const hashParams = new URLSearchParams(hashRaw);

    const get = (key: string) => hashParams.get(key) ?? searchParams.get(key);
    const sync = get('sync') === 'live' ? 'live' : undefined;
    const rawRole = get('role');
    const role = rawRole === 'host' || rawRole === 'headset' ? rawRole : undefined;
    const room = get('room')?.trim() || (sync ? 'studio' : undefined);
    const phaseRaw = get('phase');
    const phase: StudioPhase | undefined =
      phaseRaw === '1' || phaseRaw === 'phase1' ? 'phase1'
      : phaseRaw === '2' || phaseRaw === 'phase2' || role === 'headset' || sync ? 'phase2' : undefined;

    const modeRaw = get('mode');
    const viewMode =
      modeRaw === 'desktop' || modeRaw === 'camera' || modeRaw === 'pico' || modeRaw === 'rokid'
        ? modeRaw
        : role === 'headset' ? 'pico' : undefined;

    const sbsRaw = get('sbs');
    const rokidDisplayMode =
      sbsRaw === 'half' || sbsRaw === 'sbs-half'
        ? 'sbs-half'
        : sbsRaw === 'full' || sbsRaw === 'sbs-full'
          ? 'sbs-full'
          : sbsRaw === '2d' || sbsRaw === 'ost-2d'
            ? 'ost-2d'
            : undefined;

    const encoded = get('d');
    if (encoded) {
      try {
        const parsed = JSON.parse(fromBase64Url(encoded)) as DeepPartial<DesignState>;
        if (parsed && typeof parsed === 'object') {
          return { phase: phase ?? 'phase2', statePatch: parsed, viewMode, rokidDisplayMode, sync, role, room };
        }
      } catch {
        // A damaged design link should not prevent live room startup.
      }
    }
    return { phase, viewMode, rokidDisplayMode, sync, role, room };
  } catch {
    return {};
  }
}
