import type * as THREE from 'three';

export type SurfaceType = 'mobius' | 'torus' | 'saddle';

export type ModuleType = 'kirigami' | 'interlocking' | 'weaving' | 'selfLock' | 'origami' | 'kerfBend' | 'pullCut' | 'unitModel' | 'ribbonArch';

export type UnitModelSourceMode = 'preset' | 'custom';
export type UnitModelPreset = 'archedShell' | 'octaPod' | 'tetArch' | 'starBlock';
export type UnitModelAssemblyMode = 'single' | 'surface' | 'connect';
export type UnitModelConnectLayout = 'staggeredGrid' | 'chain' | 'ring' | 'hingeStrip' | 'snap' | 'rimPair';
export type UnitModelHingeMode = 'curve' | 'zigzag';
export type UnitModelConnectorKind = 'face' | 'point';
export type UnitModelOrientation = 'orig' | 'zToY' | 'xToY';

export interface ImportedUnitMesh3D {
  removedDegenerates?: number;
  name: string;
  format: 'stl' | 'step';
  /** Flat XYZ coordinates in mm, centered on the original bounding box. */
  positions: number[];
  indices?: number[];
  /** Inclusive triangle ranges, in file order. */
  brepFaces?: { first: number; last: number }[];
  origSizeMm: [number, number, number];
  triangleCount: number;
}

export interface UnitModelPortDef {
  id: string;
  kind: UnitModelConnectorKind;
  /** Index within this kind of candidate, or -1 for a custom anchor. */
  targetIndex: number;
  label?: string;
  /** Oriented, bottom-centered local XYZ divided by targetSizeMm. */
  customPosition?: [number, number, number];
  customNormal?: [number, number, number];
  customTangent?: [number, number, number];
  /** Flat X/Y relative to sheet diameter, and lift coordinate to distinguish slit lips. */
  sheetPoint?: [number, number, number];
}

export interface UnitModelSnappedUnit {
  id: string;
  parentId: string;
  parentPortId: string;
  childPortId: string;
  /** Together with the first port pair, these fix a shared hinge axis. */
  parentPortId2?: string;
  childPortId2?: string;
  /** Copied column (C2 onwards). Ungrouped units form the base column with M1. */
  colGroup?: string;
  rollDeg: number;
  tiltDeg?: number;
  flip?: boolean;
}

export interface UnitModelPortAnchor3D {
  unitId: string;
  portId: string;
  kind: UnitModelConnectorKind;
  targetIndex: number;
  label: string;
  position: [number, number, number];
  normal: [number, number, number];
  tangent: [number, number, number];
  faceOutline?: [number, number, number][];
  /** Shared triangulation in the port frame for curved or concave highlights. */
  localFaceTriangles?: Float32Array;
  occupied?: boolean;
  selected?: boolean;
  isCustom?: boolean;
  /** Generated hinge anchor, never a user-selectable port in the unit editor. */
  isDerived?: boolean;
}

export interface UnitModelJoint3D {
  id: string;
  unitA: string;
  portA: string;
  unitB: string;
  portB: string;
  from: [number, number, number];
  to: [number, number, number];
  axis: [number, number, number];
  angleDeg: number;
  gapMm: number;
  childUnitId?: string;
  /** Shared by the two pins of one hinge. */
  hingeGroupId?: string;
}

export interface UnitModelAssemblyInfo {
  rootId: string;
  mode: UnitModelAssemblyMode;
  connectLayout: UnitModelConnectLayout;
  connectorKind: UnitModelConnectorKind;
  unitCount: number;
  jointCount: number;
  pivotMotionDeg: number;
  candidates: UnitModelPortAnchor3D[];
  ports: UnitModelPortAnchor3D[];
  joints: UnitModelJoint3D[];
  hingePairLabels?: string[];
  activeHingePairIndex?: number;
  maxGapMm: number;
  unitSizeMm: [number, number, number];
  triangleCount: number;
  sourceLabel: string;
  /** Number of matched hole pairs and the actual equalized pitch on the inset path. */
  rimLace?: { count: number; pitchMm: number; skipped: number; warning?: string; frontHole?: Point2D };
  warning?: string;
}

export interface UnitConnectionConfig {
  assemblyMode: UnitModelAssemblyMode;
  connectLayout: UnitModelConnectLayout;
  hingeMode?: UnitModelHingeMode;
  hingePairIndex?: number;
  hingeCols?: number;
  hingeColAngleDeg?: number;
  hingeColSide?: 1 | -1;
  connectorKind: UnitModelConnectorKind;
  connectionPorts: UnitModelPortDef[];
  gridRows: number;
  gridCols: number;
  chainCount: number;
  pivotMotionDeg: number;
  snappedUnits: UnitModelSnappedUnit[];
  showPins?: boolean;
}

export interface UnitModelConfig extends UnitConnectionConfig {
  sourceMode: UnitModelSourceMode;
  preset: UnitModelPreset;
  customMesh?: ImportedUnitMesh3D;
  targetSizeMm: number;
  orientation: UnitModelOrientation;
  unitRotateX?: number;
  unitRotateY?: number;
  unitRotateZ?: number;
  surfaceCols: number;
  surfaceRows: number;
  surfaceUnitScale: number;
}

export type PullCutSourceMode = 'preset' | 'custom';
export type PullCutPattern = 'concentricCircle' | 'polygonRing' | 'spiralCut' | 'petalWave' | 'linearGrid';
export type PullCutProfile = 'dome' | 'cone' | 'lantern' | 'funnel' | 'wave';
export type PullCutPullMode = 'liftCenter' | 'doublePull';

export interface PullCutControlPoint {
  id: string;
  unitId: 'PC1' | 'PC2';
  /** Material X/Y divided by the stock diameter and the original lift coordinate. */
  sheetPoint: [number, number, number];
  /** Neutral triangle indices distinguish coincident slit lips on unchanged stock. */
  faceHint?: [number, number, number];
  /** World XYZ displacement and influence distance, in sheet diameters. */
  offset: [number, number, number];
  radius: number;
}

export interface ImportedPullCut2D {
  inferredOutline?: boolean;
  name: string;
  outerLoop: Point2D[];
  holes: Point2D[][];
  slits: Point2D[][];
  origWidth: number;
  origHeight: number;
  slitCount: number;
  ringEstimate?: number;
}

export interface PullCutConfig extends UnitConnectionConfig {
  assemblyMode: 'single' | 'connect';
  sourceMode: PullCutSourceMode;
  pattern: PullCutPattern;
  polygonSides: number;
  sheetDiameter: number;
  ringCount: number;
  bridgesPerRing: number;
  bridgeRatio: number;
  innerHoleRatio: number;
  pullProgress: number;
  pullHeight: number;
  profileShape: PullCutProfile;
  twistDeg: number;
  pullMode: PullCutPullMode;
  pullOffsetX: number;
  pullOffsetY: number;
  /** Rim-to-rim only. Dimensions are in the flat cutting pattern, in millimetres. */
  rimLacing: boolean;
  rimHoleMm: number;
  rimPitchMm: number;
  rimInsetMm: number;
  /** Physical cord in the 3D assembly only. Toggling it never changes the laser paths. */
  showRimThread: boolean;
  rimThreadMm: number;
  rimThreadColor: string;
  controlPoints?: PullCutControlPoint[];
  customPattern?: ImportedPullCut2D;
}

export type KerfPattern = 'straight' | 'wave' | 'cross' | 'fillet' | 'beehive' | 'bastian';

export type KirigamiCutoutPattern = 'diamond' | 'slitLattice' | 'hexCell' | 'chevron';

export type InterlockingPattern = 'waffle' | 'diagrid' | 'staggeredBaffle' | 'waveTenon';

export type SelfLockJoinMode = 'slot' | 'pinch' | 'cord' | 'rivet';
export type KirigamiJoinMode = 'tabSlot' | 'pinch' | 'rivet' | 'cord' | 'glueTab';

export type SelfLockPattern = 'tripodShell' | 'crossLattice' | 'origamiStar' | 'origamiCrown';

export function isOrigamiPattern(pattern: SelfLockPattern): pattern is 'origamiStar' | 'origamiCrown' {
  return pattern === 'origamiStar' || pattern === 'origamiCrown';
}

export function getAllowedSelfLockJoinModes(pattern: SelfLockPattern): readonly SelfLockJoinMode[] {
  return isOrigamiPattern(pattern) ? ['pinch', 'cord', 'rivet'] : ['slot', 'cord', 'rivet'];
}

export function resolveSelfLockJoinMode(pattern: SelfLockPattern, joinMode?: SelfLockJoinMode): SelfLockJoinMode {
  const allowed = getAllowedSelfLockJoinModes(pattern);
  return joinMode && allowed.includes(joinMode) ? joinMode : allowed[0];
}

export type MaterialId =
  | 'aluminum'
  | 'brass'
  | 'stainless'
  | 'birch'
  | 'basswood'
  | 'polypropylene'
  | 'walnut'
  | 'cardboard'
  | 'acrylic';

export type WeavePattern = 'plain' | 'twill' | 'bias';

export interface SurfaceControlPoint {
  id: string;
  label: string;
  u: number;
  v: number;
  /** Normalized displacement relative to surface scale (-0.35 .. 0.35) */
  dx: number;
  dy: number;
  dz: number;
  /** Gaussian RBF influence radius in UV space */
  radius: number;
}

export interface SurfaceConfig {
  type: SurfaceType;
  /** Overall scale / radius in mm (roughly 180 - 450mm desktop architectural scale) */
  scale: number;
  /** Strip / shell width or minor radius ratio (0.25 - 1.2) */
  widthRatio: number;
  /** Height stretch multiplier (0.5 - 1.8) */
  heightScale: number;
  /** Twist factor (for Mobius: half-twists 1..3; for others: helical twist in turns) */
  twist: number;
  /** Arch opening ratio (for Torus: 0.45..1.0 full loop) */
  arcSpan: number;
  /** Wave amplitude (0..1) for sculptural undulation */
  waveAmp: number;
  /** Wave frequency (1..5) */
  waveFreq: number;
  /** Base flare / widening ratio (0.7..1.6) to help self-standing stability */
  baseFlare: number;
  /** Tilt angle around X axis in degrees (-45..45) to orient resting footprint */
  tiltX: number;
  /** Interactive 3D deformation control points */
  controlPoints: SurfaceControlPoint[];
}

export interface KirigamiConfig {
  joinMode?: KirigamiJoinMode;
  uCount: number;
  vCount: number;
  /** Out-of-plane pleat / origami fold depth in mm (0 - 30mm) */
  foldDepth: number;
  /** Kirigami aperture cutout ratio (0 - 0.62) */
  cutoutRatio: number;
  /** Kirigami aperture / slit pattern */
  cutoutPattern: KirigamiCutoutPattern;
  /** Fold animation state (0 = flat unfolded strip preview, 1 = full 3D folded form) */
  foldProgress: number;
  /** Add glue/rivet tabs on 2D unfolded strips */
  addTabs: boolean;
}

export interface InterlockingConfig {
  /** Interlocking structural system */
  pattern: InterlockingPattern;
  /** Number of primary slices / ribs / spines */
  xSlices: number;
  /** Number of secondary slices / rings / wave tiers */
  zSlices: number;
  /** Shell thickness / rib depth in mm (16 - 55mm) */
  ribDepth: number;
  /** Extra slot clearance / kerf tolerance in mm (-0.2 to +0.6mm) */
  kerfTolerance: number;
  /** Optional circular lightening cutouts inside wide ribs */
  lighteningHoles: boolean;
}

export interface WeavingConfig {
  uStrips: number;
  vStrips: number;
  /** Strip width in mm (10 - 34mm) */
  stripWidth: number;
  /** Over-under weave undulation amplitude in mm (1 - 8mm) */
  weaveAmp: number;
  /** Weave pattern */
  pattern: WeavePattern;
  /** Rivet / pin fastener hole diameter in mm (1.5 - 5mm) */
  rivetDiameter: number;
}

export interface SelfLockConfig {
  joinMode?: SelfLockJoinMode;
  /** Self-interlocking modular system type */
  pattern: SelfLockPattern;
  /** Reflect the star or select the second corner-folded crown branch. */
  invertFold?: boolean;
  /** 'unit' shows only the single module for sculpting; 'surface' tiles & interlocks onto topology */
  viewMode: 'unit' | 'surface';
  /** Arm width / origami connector position (0.18 - 0.42) */
  armWidth: number;
  /** Waist / origami crease proportion (0.28 - 0.72) */
  waistCurve: number;
  /** Interlocking slit depth ratio (0.16 - 0.38) */
  slitDepth: number;
  /** Unit divisions along U */
  uCount: number;
  /** Unit divisions along V */
  vCount: number;
  /** Standardized module size classes for fabrication (3 - 5) */
  sizeClasses: number;
  /** Unit overlap / arm reach ratio (0.95 - 1.35) */
  unitScale: number;
  /** Arch lift (0 - 22). For rigid origami this drives the fold angle. */
  archLift: number;
  /** Slit width clearance / kerf tolerance in mm (-0.2 to +0.6mm) */
  kerfTolerance: number;
  /** Central lightening aperture ratio (0 - 0.42) */
  apertureRatio: number;
}

export interface MaterialConfig {
  id: MaterialId;
  /** Sheet thickness in mm (0.3 - 5mm) */
  thickness: number;
  /** Laser cutting bed width in mm */
  bedWidth: number;
  /** Laser cutting bed height in mm */
  bedHeight: number;
}

export interface ViewportOptions {
  showBaseSurface: boolean;
  showControlPoints: boolean;
  showPartLabels: boolean;
  wireframeCompare: boolean;
  showStabilityOverlay: boolean;
  explodedFactor: number; // 0..1
  assemblyStep: number; // 1..totalSteps, or 0 for all
}

export type OrigamiPattern = 'vFoldSpan' | 'xFormSpan' | 'cylindricalV' | 'knifePleat'
  | 'gatheredAccordion' | 'spiralPleat' | 'glideChevron' | 'waterbomb';
export type OrigamiKnifeVariant = 'centerFan' | 'edgeSpiral' | 'bowtie' | 'edgeWave';
export type OrigamiHingeMode = 'auto' | 'scoreCrease' | 'fingerJoint' | 'edgeLace' | 'metalFold';
export type OrigamiCreaseKind = 'M' | 'V';
export type OrigamiSourceMode = 'preset' | 'custom';

export interface ImportedOrigamiCrease {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  kind: OrigamiCreaseKind;
  /** Relative fold strength (0.1–1, default 1). */
  foldStrength?: number;
}

export interface ImportedOrigami2D {
  inferredOutline?: boolean;
  name: string;
  /** CCW boundary in millimetres, with its lower-left bounds at the origin. */
  outerLoop: Point2D[];
  creases: ImportedOrigamiCrease[];
  origWidth: number;
  origHeight: number;
  mountainCount: number;
  valleyCount: number;
}

export type OrigamiAssemblyMode = 'single' | 'surface' | 'snap';
export type OrigamiConnectorKind = 'face' | 'point';

export interface OrigamiConnectionPort {
  id: string;
  kind: OrigamiConnectorKind;
  targetIndex: number;
  label?: string;
}

export interface OrigamiSnappedUnit {
  id: string;
  parentId: string;
  parentPortId: string;
  childPortId: string;
  rollDeg?: number;
  tiltDeg?: number;
}

export interface OrigamiPortAnchor3D {
  unitId: string;
  portId: string;
  kind: OrigamiConnectorKind;
  targetIndex: number;
  label: string;
  position: [number, number, number];
  normal: [number, number, number];
  tangent: [number, number, number];
  faceOutline?: [number, number, number][];
  occupied?: boolean;
  selected?: boolean;
}

export interface OrigamiAssemblyInfo {
  /** Unfabricated seams or short creases in the source unit. */
  fabricationWarning?: string;
  mode: OrigamiAssemblyMode;
  connectorKind: OrigamiConnectorKind;
  unitCount: number;
  candidates: OrigamiPortAnchor3D[];
  ports: OrigamiPortAnchor3D[];
  joints: { from: [number, number, number]; to: [number, number, number]; gapMm: number }[];
  meanGapMm: number;
}

export interface OrigamiConfig {
  assemblyMode?: OrigamiAssemblyMode;
  connectorKind?: OrigamiConnectorKind;
  connectionPorts?: OrigamiConnectionPort[];
  surfaceCols?: number;
  surfaceRows?: number;
  surfaceUnitScale?: number;
  snappedUnits?: OrigamiSnappedUnit[];
  pattern: OrigamiPattern;
  /** Omitted in older designs and in parametric preset patches. */
  sourceMode?: OrigamiSourceMode;
  customPattern?: ImportedOrigami2D;
  /** Target dihedral angle for imported creases (30–165 degrees, default 115). */
  customFoldAngle?: number;
  hingeMode: OrigamiHingeMode;
  /** Thread holes on either side of a panel seam, in drawing millimetres. */
  laceHoleMm: number;
  lacePitchMm: number;
  laceInsetMm: number;
  showLacing: boolean;
  /** Dot diameter, slit length and intact bridge length in drawing millimetres. */
  foldDotMm: number;
  foldDashMm: number;
  foldBridgeMm: number;
  /** 0 = flat sheet, 1 = fully folded. */
  foldProgress: number;
  sheetWidth: number;
  sheetHeight: number;
  cols: number;
  rows: number;
  /** Characteristic crease angle in degrees. */
  pleatAngle: number;
  knifeVariant: OrigamiKnifeVariant;
  /** Global bend or gather intensity (0–1). */
  curvature: number;
  /** Requested odd segment count (3, 5 or 7). */
  fingerTeeth: number;
  /** Kerf fit adjustment in millimetres. */
  kerfTolerance: number;
}

export interface OrigamiCrease3D {
  /** Positions along the undeformed crease (0–1). An empty pattern has no cuts. */
  perforation?: { dots: number[]; dashes: [number, number][]; radius: number };
  partId?: string;
  p1: [number, number, number];
  p2: [number, number, number];
  /** Displacements from neutral endpoints to the visible sheet skin. */
  offsets?: [[number, number, number], [number, number, number]];
  kind: 'M' | 'V';
}

export function resolveOrigamiHingeMode(hingeMode: OrigamiHingeMode | undefined, thickness: number) {
  if (hingeMode === 'scoreCrease' || hingeMode === 'fingerJoint' || hingeMode === 'edgeLace' || hingeMode === 'metalFold') return hingeMode;
  return thickness > 1.5 ? 'fingerJoint' : 'scoreCrease';
}

export type KerfSheetShape = 'rect' | 'rounded' | 'arch' | 'custom';

export interface KerfBendZone {
  id: string;
  /** Normalized center X on flat sheet (0.05 - 0.95) */
  centerX: number;
  /** Normalized center Y on flat sheet (0.05 - 0.95) */
  centerY: number;
  /** Slit direction angle in degrees (-90 - 90; 0 = vertical slits, bends left-right) */
  angleDeg: number;
  /** Kerf strip width ratio along the bend axis (0.12 - 0.92) */
  zoneWidth: number;
  /** Target bend angle in degrees (-180 - 180; positive = arch downward, negative = cradle upward) */
  bendAngleDeg: number;
}

export interface ImportedVector2D {
  /** Before auto-scaling and discarding disconnected paths. */
  sourceGeometry?: { width: number; height: number; openChains: number; disconnected: number };
  name: string;
  /** Outer contour loop in mm (normalized lower-left to 0,0) */
  outerLoop: Point2D[];
  /** Interior hole loops in mm */
  holes: Point2D[][];
  origWidth: number;
  origHeight: number;
}

export type KerfAssemblyMode = 'single' | 'hinge';
export type KerfHingeLayout = 'staggeredGrid' | 'chain' | 'ring' | 'customSnap';

export interface KerfConnectionPoint {
  id: string;
  /** Normalized coordinates on the flat sheet, bottom left origin. */
  x: number;
  y: number;
  label?: string;
}

export interface KerfHingedUnit {
  id: string;
  parentId: string;
  parentPointId: string;
  childPointId: string;
  pivotAngleDeg: number;
  flip?: boolean;
}

export interface KerfPivotPin3D {
  id: string;
  unitA: string;
  pointA: string;
  unitB: string;
  pointB: string;
  position: [number, number, number];
  axis: [number, number, number];
  angleDeg: number;
  /** Perpendicular misalignment, excluding intentional axial lap. */
  gapMm: number;
  childUnitId?: string;
}

export interface KerfPinAnchor3D {
  unitId: string;
  pointId: string;
  label: string;
  position: [number, number, number];
  normal: [number, number, number];
  occupied: boolean;
}

export interface KerfHingeAssemblyInfo {
  mode: KerfAssemblyMode;
  layout: KerfHingeLayout;
  unitCount: number;
  pinCount: number;
  rivetHoleMm: number;
  pivotMotionDeg: number;
  anchors: KerfPinAnchor3D[];
  pins: KerfPivotPin3D[];
  maxGapMm: number;
  warning?: string;
}

export interface KerfBendConfig {
  assemblyMode?: KerfAssemblyMode;
  connectionPoints?: KerfConnectionPoint[];
  rivetHoleMm?: number;
  hingeLayout?: KerfHingeLayout;
  gridRows?: number;
  gridCols?: number;
  chainCount?: number;
  pivotMotionDeg?: number;
  hingedUnits?: KerfHingedUnit[];
  /** Lattice hinge kerf pattern (6 patterns from Curved Laser Bent Wood) */
  pattern: KerfPattern;
  /** Built-in flat sheet shape or imported 2D vector outline */
  sheetShape: KerfSheetShape;
  /** Target flat sheet width in mm (100 - 560) */
  sheetWidth: number;
  /** Target flat sheet height in mm (60 - 380; scales proportionally for custom vector) */
  sheetHeight: number;
  /** Imported 2D SVG / DXF shape when sheetShape === 'custom' */
  customVector?: ImportedVector2D;
  /** Manual kerf bending zones (1 - 3 zones with position, direction, width, bend angle) */
  zones: KerfBendZone[];
  /** Number of kerf rows across each bending zone (8 - 48) */
  kerfRows: number;
  /** Number of lattice cells along the slit direction (2 - 12) */
  kerfCols: number;
  /** Cut coverage ratio (0.48 - 0.88): higher = longer bridges, tighter bend */
  slitRatio: number;
  /** Flat-to-bent preview progress (0 = flat laser sheet, 1 = full target bend) */
  bendProgress: number;
  /** Solid uncut perimeter margin in mm (1.5 - 12 mm) */
  edgeMarginMm: number;
}

export interface KerfCutSegment3D {
  p1: [number, number, number];
  p2: [number, number, number];
  offsets: [[number, number, number], [number, number, number]];
}

export interface KerfPhysicsMetrics {
  avgSpringLengthMm: number;
  avgSpringWidthMm: number;
  surfaceMinRadiusMm: number;
  achievableRadiusMm: number;
  flexibilityRating: 'high' | 'medium' | 'low';
  bendSafety: 'safe' | 'tight' | 'risk';
  summaryZh: string;
}

export type RibbonArchPattern = 'helicalTunnel' | 'concentricRosette' | 'archedCanopy' | 'spiralRibbon';
export type RibbonArchFastener = 'staple' | 'rivet' | 'cord';
export type RibbonArchTint = 'material' | 'neonLime' | 'cyanGlass' | 'amberFilm' | 'magentaFilm';

export interface RibbonArchConfig {
  pattern: RibbonArchPattern;
  layerCount: number;
  stripWidth: number;
  maxStripLength: number;
  waveCount: number;
  waveAmp: number;
  layerSpacing: number;
  innerRadius: number;
  axialStep: number;
  layerShiftY: number;
  layerTwistDeg: number;
  archSpanDeg: number;
  profileSwell: number;
  spliceOverlapMm: number;
  fastenerMode: RibbonArchFastener;
  fastenerSizeMm: number;
  tint: RibbonArchTint;
  showFasteners: boolean;
}

export interface RibbonArchMetrics {
  layerCount: number;
  stripCount: number;
  jointCount: number;
  spliceCount: number;
  totalLengthMm: number;
  minBendRadiusMm: number;
  minLocalBendRadiusMm: number;
  overlapWidthMm: number;
  maxJointGapMm: number;
}

export interface DesignState {
  ribbonArch: RibbonArchConfig;
  title: string;
  surface: SurfaceConfig;
  module: ModuleType;
  kirigami: KirigamiConfig;
  interlocking: InterlockingConfig;
  weaving: WeavingConfig;
  origami: OrigamiConfig;
  selfLock: SelfLockConfig;
  kerfBend: KerfBendConfig;
  pullCut: PullCutConfig;
  unitModel: UnitModelConfig;
  material: MaterialConfig;
}

export interface MaterialPreset {
  id: MaterialId;
  nameZh: string;
  nameEn: string;
  category: 'metal' | 'wood' | 'polymer';
  defaultThickness: number;
  minBendRadiusMm: number;
  densityKgM3: number;
  color: string;
  secondaryColor: string;
  metalness: number;
  roughness: number;
  opacity?: number;
  laserNotes: string;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface Line2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Circle2D {
  cx: number;
  cy: number;
  r: number;
}

export interface Text2D {
  x: number;
  y: number;
  text: string;
  size?: number;
}

export interface LaserPart2D {
  id: string;
  label: string;
  group: 'A' | 'B' | 'STRIP' | 'PANEL' | 'UNIT';
  stepIndex: number;
  /** Closed outer boundary polygon(s) in local mm coords (minX=0, minY=0) */
  cutPolygons: Point2D[][];
  /** Internal hole polygons (kirigami cutouts, etc.) */
  cutHoles: Point2D[][];
  /** Open laser-through cut polylines (e.g. kerf bending lattice slits, red CUT layer) */
  cutPaths?: Point2D[][];
  /** Circular cut holes (rivets, pins, lightening holes) */
  cutCircles: Circle2D[];
  /** Fold / score lines (blue layer) */
  scoreLines: Line2D[];
  /** Engraved text labels & fold angle markers (green layer) */
  engraveTexts: Text2D[];
  width: number;
  height: number;
  foldAngleSummary?: string;
}

export interface NestedPartPlacement {
  part: LaserPart2D;
  x: number;
  y: number;
  rotated: boolean;
  sheetIndex: number;
}

export interface NestedLayout2D {
  bedWidth: number;
  bedHeight: number;
  sheetCount: number;
  placements: NestedPartPlacement[];
  utilization: number; // 0..1
  overflowParts: string[];
}

export interface Part3DMeshData {
  id: string;
  label: string;
  group: 'A' | 'B' | 'STRIP' | 'PANEL' | 'UNIT' | 'RIVET';
  stepIndex: number;
  geometry: THREE.BufferGeometry;
  centroid: [number, number, number];
  explodeDir: [number, number, number];
  /** Shared local cut lines and per-unit pose for GPU rendering. */
  kerfPose?: { matrix: THREE.Matrix4; segments: KerfCutSegment3D[] };
  hardwareKind?: 'metal' | 'cord';
  accentTint?: string;
  sizeTier?: string;
  tierColor?: string;
}

export interface ControlHandle3D {
  id: string;
  label: string;
  position: [number, number, number];
  basePosition: [number, number, number];
  offset: [number, number, number];
}

export interface StabilityMetrics {
  boundingBoxMm: [number, number, number]; // width X, height Y, depth Z
  centerOfMass: [number, number, number];
  groundHull2D: [number, number][]; // [x, z] convex hull on y=0
  supportAreaCm2: number;
  estimatedWeightGrams: number;
  partCount: number;
  isStandingStable: boolean;
  stabilityLevel: 'stable' | 'marginal' | 'unstable';
  stabilityMarginMm: number; // positive = inside support polygon, negative = outside
  verdictZh: string;
  craftWarnings: string[];
}

export interface AssemblyStepInfo {
  step: number;
  title: string;
  description: string;
  partIds: string[];
}

export interface ModuleTierSummary {
  tier: string;
  diameterMm: number;
  widthMm: number;
  heightMm: number;
  count: number;
  color: string;
  /** Normalized 2D top-view contours (minX=0, minY=0) in mm for right-side legend preview */
  previewContours: Point2D[][];
  previewHoles: Point2D[][];
  previewCutPaths?: Point2D[][];
  previewCircles?: Circle2D[];
  previewScores: Line2D[];
}

export interface PipelineOutput {
  ribbonArchMetrics?: RibbonArchMetrics;
  unitModelAssembly?: UnitModelAssemblyInfo;
  pullCutAssembly?: UnitModelAssemblyInfo;
  origamiAssembly?: OrigamiAssemblyInfo;
  origamiCreases3D?: OrigamiCrease3D[];
  origamiSheetWidth?: number;
  kerfCuts3D?: Record<string, KerfCutSegment3D[]>;
  kerfAssembly?: KerfHingeAssemblyInfo;
  kerfPhysics?: KerfPhysicsMetrics;
  interlockingGrid?: { xRows: number; zRows: number };
  selfLockJointFit?: SelfLockJointFit;
  baseSurfaceGeometry: THREE.BufferGeometry;
  parts3D: Part3DMeshData[];
  parts2D: LaserPart2D[];
  nestedLayout: NestedLayout2D;
  stability: StabilityMetrics;
  assemblySteps: AssemblyStepInfo[];
  controlHandles: ControlHandle3D[];
  moduleTiers?: ModuleTierSummary[];
}

export interface SelfLockJointFit {
  jointCount: number;
  maxRootGapMm: number;
  /** Difference between the two mating root-pair spans, before any rigid placement. */
  maxSpanMismatchMm: number;
}

export interface DesignVariantProposal {
  name: string;
  tagline: string;
  patch: DeepPartial<DesignState>;
}

export type ImportCheckSeverity = 'pass' | 'warn' | 'error';

export interface ImportLayerSummary {
  name: string;
  role: string;
  count: number;
  color?: string;
  status: ImportCheckSeverity;
}

export interface ImportCheckItem {
  label: string;
  detail: string;
  status: ImportCheckSeverity;
}

export interface ImportCheckReport {
  id: string;
  timestamp: number;
  module: 'origami' | 'pullCut' | 'kerfBend' | 'unitModel';
  moduleLabel: string;
  fileName: string;
  fileKind: '2d' | '3d';
  format: string;
  status: ImportCheckSeverity;
  headline: string;
  summary: string;
  dimensionsMm?: string;
  layers: ImportLayerSummary[];
  checks: ImportCheckItem[];
  suggestions: string[];
}

export interface AgentMessage {
  deferredPatch?: DeepPartial<DesignState>;
  retryPrompt?: string;
  importReport?: ImportCheckReport;
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  craftAdvice?: string[];
  appliedSummary?: string;
  variants?: DesignVariantProposal[];
  engineSource?: 'deepseek' | 'local';
}

export interface DesignSnapshot {
  id: string;
  name: string;
  createdAt: number;
  state: DesignState;
  partCount: number;
  stabilityLevel: StabilityMetrics['stabilityLevel'];
}

export type DeepSeekAuthMode = 'passcode' | 'custom';

export interface DeepSeekSettings {
  mode: DeepSeekAuthMode;
  passcode: string;
  apiKey: string;
  baseUrl: string;
  model: 'deepseek-chat' | 'deepseek-reasoner';
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K];
};
