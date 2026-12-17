import { resolveOrigamiHingeMode, resolveSelfLockJoinMode } from '../types/design';
import { Box3, Color, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { applyDesignPatch } from '../ai/deepseek';
import { DEFAULT_DESIGN_STATE, pullCutName, KERF_PATTERN_PRESETS, MATERIAL_PRESETS } from '../data/presets';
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

async function parseGLBFile(file: File): Promise<Array<{
  name: string;
  userData: Record<string, unknown>;
  geometry: XRPartItem['geometry'];
  colorHex?: string;
}>> {
  const buffer = await file.arrayBuffer();
  const loader = new GLTFLoader();
  const gltf = await loader.parseAsync(buffer, '');
  gltf.scene.updateMatrixWorld(true);

  const meshes: Array<{
    name: string;
    userData: Record<string, unknown>;
    geometry: XRPartItem['geometry'];
    colorHex?: string;
  }> = [];

  gltf.scene.traverse((obj) => {
    if (!(obj instanceof Mesh) || !obj.geometry) return;
    const cloned = obj.geometry.clone();
    cloned.applyMatrix4(obj.matrixWorld);
    cloned.computeBoundingBox();
    cloned.computeVertexNormals();

    let colorHex: string | undefined;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    if (mat && mat instanceof MeshStandardMaterial && mat.color instanceof Color) {
      colorHex = '#' + mat.color.getHexString();
    }

    meshes.push({
      name: obj.name || `PART_${meshes.length + 1}`,
      userData: (obj.userData ?? {}) as Record<string, unknown>,
      geometry: cloned,
      colorHex,
    });
  });

  if (meshes.length === 0) {
    throw new Error('GLB 文件中未解析到有效的 3D 网格。');
  }
  return meshes;
}

export async function importXRAssetFiles(
  files: File[],
): Promise<{ asset: XRAssemblyAsset; designState?: DesignState; summary: string }> {
  const glbFile = files.find((f) => /\.(glb|gltf)$/i.test(f.name));
  const jsonFile = files.find((f) => /\.json$/i.test(f.name));

  if (!glbFile && !jsonFile) {
    throw new Error('请选择 Phase 1 导出的 .glb 模型或 _xr_assembly.json 装配清单文件。');
  }

  let manifest: XRManifestPayload | undefined;
  if (jsonFile) {
    const raw = await jsonFile.text();
    try {
      manifest = JSON.parse(raw) as XRManifestPayload;
    } catch {
      throw new Error(`JSON 文件解析失败：${jsonFile.name}`);
    }
  }

  // Case 1: JSON-only with embedded DesignState -> reconstruct full exact pipeline!
  if (!glbFile && manifest?.designState) {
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

  if (!glbFile) {
    throw new Error('该 JSON 清单未包含 designState，请同时选择对应的 .glb 模型文件一起导入。');
  }

  const parsedMeshes = await parseGLBFile(glbFile);
  const metaMap = new Map<string, NonNullable<XRManifestPayload['partMeta']>[number]>();
  for (const m of manifest?.partMeta ?? []) {
    metaMap.set(m.id, m);
  }

  // Compute overall bounding box to auto-ground and infer scale/explode directions if needed
  const totalBox = new Box3();
  for (const item of parsedMeshes) {
    if (item.geometry.boundingBox) totalBox.union(item.geometry.boundingBox);
  }
  const totalSize = totalBox.getSize(new Vector3());
  // If user imported a raw millimeter GLB (extent > 8 meters), normalize to meters automatically
  const scaleFix = Math.max(totalSize.x, totalSize.y, totalSize.z) > 8 ? MM_TO_METERS : 1;
  if (scaleFix !== 1) {
    totalBox.makeEmpty();
    for (const item of parsedMeshes) {
      item.geometry.scale(scaleFix, scaleFix, scaleFix);
      item.geometry.computeBoundingBox();
      if (item.geometry.boundingBox) totalBox.union(item.geometry.boundingBox);
    }
  }

  // Ensure scene sits cleanly on y = 0 and centered horizontally if wildly offset
  const minY = Number.isFinite(totalBox.min.y) ? totalBox.min.y : 0;
  if (Math.abs(minY) > 1e-4) {
    for (const item of parsedMeshes) {
      item.geometry.translate(0, -minY, 0);
      item.geometry.computeBoundingBox();
    }
    totalBox.translate(new Vector3(0, -minY, 0));
  }

  const sceneCenter = totalBox.getCenter(new Vector3());
  const stepLookup = new Map<string, number>();
  for (const step of manifest?.assemblySteps ?? []) {
    for (const pid of step.partIds) {
      stepLookup.set(pid, step.step);
    }
  }

  const parts: XRPartItem[] = parsedMeshes.map((item, idx) => {
    const ud = item.userData;
    const partId = String(ud.partId ?? item.name ?? `P${idx + 1}`);
    const meta = metaMap.get(partId) ?? metaMap.get(item.name);
    const box = item.geometry.boundingBox ?? new Box3();
    const c = box.getCenter(new Vector3());

    const rawGroup = (meta?.group ?? ud.group ?? 'UNIT') as XRPartItem['group'];
    const rawStep =
      stepLookup.get(partId) ??
      meta?.stepIndex ??
      (typeof ud.stepIndex === 'number' ? ud.stepIndex : 1);

    const centroidMeters: [number, number, number] = meta?.centroidMeters
      ? [meta.centroidMeters[0], meta.centroidMeters[1], meta.centroidMeters[2]]
      : [c.x, c.y, c.z];

    const explodeDir: [number, number, number] = meta?.explodeDir
      ? meta.explodeDir
      : normalizeDirection(new Vector3(c.x - sceneCenter.x, Math.max(0.05, c.y - sceneCenter.y + 0.08), c.z - sceneCenter.z));

    return {
      id: partId,
      label: String(meta?.label ?? ud.label ?? partId),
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
    stabilityLevel: manifest?.stability?.stabilityLevel ?? 'stable',
    verdictZh: manifest?.stability?.verdictZh ?? '已导入 1:1 实尺模型，请配合台面轮廓对齐校准',
    craftWarnings: manifest?.stability?.craftWarnings ?? [],
  };

  const title = manifest?.title ?? glbFile.name.replace(/\.(glb|gltf)$/i, '');
  const asset: XRAssemblyAsset = {
    source: manifest ? 'imported-glb-json' : 'imported-glb',
    sourceLabel: manifest ? `GLB + JSON · ${glbFile.name}` : `GLB · ${glbFile.name}`,
    title,
    unitScale: 1,
    ownsGeometries: true,
    parts,
    assemblySteps,
    material: defaultMaterialFromManifest(manifest, parsedMeshes[0]?.colorHex),
    stability,
    designState: manifest?.designState,
  };

  return {
    asset,
    designState: manifest?.designState,
    summary: manifest
      ? `已导入 ${glbFile.name} + 装配清单（${parts.length} 件 / ${assemblySteps.length} 步）`
      : `已导入 ${glbFile.name}（${parts.length} 件 / 自动生成 ${assemblySteps.length} 步）`,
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
  statePatch?: DeepPartial<DesignState>;
  viewMode?: 'desktop' | 'camera' | 'pico' | 'rokid';
  rokidDisplayMode?: 'ost-2d' | 'sbs-half' | 'sbs-full';
} {
  try {
    const searchParams = new URLSearchParams(window.location.search);
    const hashRaw = window.location.hash.replace(/^#/, '');
    const hashParams = new URLSearchParams(hashRaw);

    const phaseRaw = hashParams.get('phase') ?? searchParams.get('phase');
    const phase: StudioPhase | undefined =
      phaseRaw === '2' || phaseRaw === 'phase2' ? 'phase2' : phaseRaw === '1' ? 'phase1' : undefined;

    const modeRaw = hashParams.get('mode') ?? searchParams.get('mode');
    const viewMode =
      modeRaw === 'desktop' || modeRaw === 'camera' || modeRaw === 'pico' || modeRaw === 'rokid'
        ? modeRaw
        : undefined;

    const sbsRaw = hashParams.get('sbs') ?? searchParams.get('sbs');
    const rokidDisplayMode =
      sbsRaw === 'half' || sbsRaw === 'sbs-half'
        ? 'sbs-half'
        : sbsRaw === 'full' || sbsRaw === 'sbs-full'
          ? 'sbs-full'
          : sbsRaw === '2d' || sbsRaw === 'ost-2d'
            ? 'ost-2d'
            : undefined;

    const encoded = hashParams.get('d') ?? searchParams.get('d');
    if (encoded) {
      const parsed = JSON.parse(fromBase64Url(encoded)) as DeepPartial<DesignState>;
      if (parsed && typeof parsed === 'object') {
        return { phase: phase ?? 'phase2', statePatch: parsed, viewMode, rokidDisplayMode };
      }
    }
    return { phase, viewMode, rokidDisplayMode };
  } catch {
    return {};
  }
}
