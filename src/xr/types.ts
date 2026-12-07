import type * as THREE from 'three';
import type { AssemblyStepInfo, DesignState, StabilityMetrics } from '../types/design';

export type StudioPhase = 'phase1' | 'phase2';

export type XRViewMode = 'desktop' | 'camera' | 'pico' | 'rokid';

export type XROverlayStyle = 'solid' | 'hologram' | 'wireframe';

export type RokidDisplayMode = 'ost-2d' | 'sbs-half' | 'sbs-full';

export interface RokidConfig {
  /** Optical see-through display mode for Rokid Max 2 (RA301) */
  displayMode: RokidDisplayMode;
  /** Interpupillary distance in mm (Rokid Max 2 range: 53 - 75 mm) */
  ipdMm: number;
  /** Stereo zero-parallax convergence distance in meters */
  convergenceMeters: number;
  /** Boost emissive glow for high-contrast Birdbath Micro-OLED see-through visibility */
  highContrastGlow: boolean;
  /** Hide HUD chrome for pure black optical-see-through projection */
  cleanProjection: boolean;
}

export interface XRAnchorTransform {
  /** Offset along X in mm */
  xMm: number;
  /** Offset along Y (height above table) in mm */
  yMm: number;
  /** Offset along Z in mm */
  zMm: number;
  /** Rotation around vertical Y axis in degrees (-180..180) */
  yawDeg: number;
  /** Preview scale multiplier (1.0 = exact 1:1 physical scale) */
  scale: number;
  /** When true, scale is strictly locked to 1:1 real-world meters */
  lockRealScale: boolean;
}

export interface XRPartItem {
  id: string;
  label: string;
  group: 'A' | 'B' | 'STRIP' | 'PANEL' | 'UNIT' | 'RIVET';
  stepIndex: number;
  geometry: THREE.BufferGeometry;
  /** Part centroid in real-world meters (Y-up, grounded at y=0) */
  centroidMeters: [number, number, number];
  /** Normalized explosion / insertion guide direction */
  explodeDir: [number, number, number];
  hardwareKind?: 'metal' | 'cord';
  accentTint?: string;
  sizeTier?: string;
  tierColor?: string;
  /** 2D laser-cut flat dimensions [widthMm, heightMm] if available */
  dimensionsMm?: [number, number];
  /** Optional fabrication cue (fold angle, slot width, rivet diameter) */
  craftHint?: string;
}

export interface XRMaterialSummary {
  id: string;
  nameZh: string;
  nameEn: string;
  color: string;
  secondaryColor: string;
  metalness: number;
  roughness: number;
  opacity?: number;
  thicknessMm: number;
  laserNotes?: string;
}

export interface XRStabilitySummary {
  boundingBoxMm: [number, number, number];
  centerOfMassMeters: [number, number, number];
  groundHull2D: [number, number][];
  estimatedWeightGrams: number;
  stabilityLevel: StabilityMetrics['stabilityLevel'];
  verdictZh: string;
  craftWarnings: string[];
}

export interface XRAssemblyAsset {
  source: 'live' | 'imported-glb-json' | 'imported-json' | 'imported-glb';
  sourceLabel: string;
  title: string;
  /** Multiplier converting part geometry coordinates into meters (0.001 for live mm geometries, 1.0 for meter-baked GLB) */
  unitScale: number;
  /** True when geometries were created/cloned for Phase 2 import and should be disposed on replacement */
  ownsGeometries: boolean;
  parts: XRPartItem[];
  assemblySteps: AssemblyStepInfo[];
  material: XRMaterialSummary;
  stability?: XRStabilitySummary;
  designState?: DesignState;
}

export interface XRAssemblyOptions {
  viewMode: XRViewMode;
  overlayStyle: XROverlayStyle;
  /** 0 = all steps overview; 1..N = active assembly step */
  currentStep: number;
  /** Optional single-part spotlight inside the current step */
  focusedPartId: string | null;
  /** Part IDs marked as physically assembled by the student */
  checkedPartIds: string[];
  /** Opacity of current active step parts (0.25..1.0) */
  activeOpacity: number;
  /** Opacity of already completed parts (0.08..1.0) */
  completedOpacity: number;
  /** Show upcoming parts as faint wireframe ghost */
  showFutureGhost: boolean;
  /** Show 3D CanvasTexture sprite labels (visible in Desktop, Camera AR, and WebXR) */
  showPartBadges: boolean;
  /** Show insertion direction trajectory arrows for active step */
  showInsertionGuides: boolean;
  /** Smoothly animate active parts sliding along their insertion vector */
  animateInsertion: boolean;
  /** Global explode factor (0..1) */
  explodedFactor: number;
  /** Project 1:1 base footprint contour & millimeter ruler onto desk plane y=0 */
  showFootprintRuler: boolean;
  /** Show center-of-mass target marker */
  showStabilityMarker: boolean;
  /** Color parts by S1..S5 size tier to match engraved laser-cut pieces */
  colorByTier: boolean;
  /** Dark studio backdrop in Desktop simulation for high-contrast hologram inspection */
  darkStudioBackdrop: boolean;
  /** Anchor placement transform in real-world space */
  anchor: XRAnchorTransform;
  /** Rokid Max 2 (RA301) optical see-through & SBS stereo parameters */
  rokid: RokidConfig;
}

export interface XRManifestPayload {
  schemaVersion?: number;
  title?: string;
  units?: string;
  upAxis?: string;
  scaleToMeters?: number;
  designState?: DesignState;
  material?: {
    id?: string;
    nameZh?: string;
    nameEn?: string;
    color?: string;
    secondaryColor?: string;
    metalness?: number;
    roughness?: number;
    opacity?: number;
    thicknessMm?: number;
    laserNotes?: string;
  };
  partMeta?: Array<{
    id: string;
    label?: string;
    group?: XRPartItem['group'];
    stepIndex?: number;
    centroidMeters?: [number, number, number];
    explodeDir?: [number, number, number];
  }>;
  assemblySteps?: AssemblyStepInfo[];
  stability?: {
    boundingBoxMm?: [number, number, number];
    centerOfMassMeters?: [number, number, number];
    groundHull2D?: [number, number][];
    estimatedWeightGrams?: number;
    stabilityLevel?: StabilityMetrics['stabilityLevel'];
    verdictZh?: string;
    craftWarnings?: string[];
  };
}

export const DEFAULT_XR_ANCHOR: XRAnchorTransform = {
  xMm: 0,
  yMm: 0,
  zMm: 0,
  yawDeg: 0,
  scale: 1,
  lockRealScale: true,
};

export const DEFAULT_ROKID_CONFIG: RokidConfig = {
  displayMode: 'ost-2d',
  ipdMm: 63,
  convergenceMeters: 0.65,
  highContrastGlow: true,
  cleanProjection: false,
};

export const DEFAULT_XR_OPTIONS: XRAssemblyOptions = {
  viewMode: 'desktop',
  overlayStyle: 'hologram',
  currentStep: 1,
  focusedPartId: null,
  checkedPartIds: [],
  activeOpacity: 0.92,
  completedOpacity: 0.36,
  showFutureGhost: true,
  showPartBadges: true,
  showInsertionGuides: true,
  animateInsertion: true,
  explodedFactor: 0,
  showFootprintRuler: true,
  showStabilityMarker: false,
  colorByTier: false,
  darkStudioBackdrop: false,
  anchor: { ...DEFAULT_XR_ANCHOR },
  rokid: { ...DEFAULT_ROKID_CONFIG },
};
