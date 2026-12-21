import { hardwareMaterial } from '../data/hardwareMaterial';
import { memo, useCallback, useEffect, useLayoutEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Environment, Grid, Lightformer, Line, OrbitControls } from '@react-three/drei';
import {
  Camera,
  CameraOff,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Expand,
  Eye,
  EyeOff,
  Glasses,
  Maximize2,
  Minimize2,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Snowflake,
  Sparkles,
} from 'lucide-react';
import {
  ACESFilmicToneMapping,
  Box3,
  CanvasTexture,
  Color,
  DoubleSide,
  FrontSide,
  Euler,
  Float32BufferAttribute,
  LineSegments,
  LineBasicMaterial,
  LineDashedMaterial,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  Group,
  LinearFilter,
  LinearMipmapLinearFilter,
  MathUtils,
  Matrix4,
  Object3D,
  Quaternion,
  Shape,
  SRGBColorSpace,
  Vector3,
} from 'three';
import type { OrbitControls as OrbitController } from 'three-stdlib';
import { DesktopSpatialInput } from './DesktopSpatialInput';
import { PicoXRInteractionRig, type TelemetryCollectorRef } from './PicoXRInteractionRig';
import { PicoLiveMirror3D, type PicoLiveMirror3DProps } from './PicoLiveMirror3D';
import { liveToolLabels } from './PicoLiveConnectPanel';
import type { XRLiveRole, XRLiveViewMirrorMode } from './liveBridgeTypes';
import { SpatialControlPanel3D, type PanelTab } from './SpatialControlPanel3D';
import { useSpatialFold, type FoldTarget } from './useSpatialFold';
import { buildEnableControlPointsPatch, buildModuleSwitchPatch, buildSurfaceSwitchPatch, modules, surfaces, parameters, parameterValue, parameterPatch, rotationPatch } from './workbench';
import { normalizePartPose } from './physicsEngine';
import { SpatialInput, homeRotation, modelGroup, useRayTarget, type SpatialInputProps } from './spatialInput';
import { RokidStereoRenderer, SpatialHUD3D } from './HardwareRigs';
import type { ControlHandle3D, DesignState, MaterialId } from '../types/design';
import { isRibbonFilm, MATERIAL_PRESETS } from '../data/presets';
import { ensurePlanarBoxUVs, getFeatureEdgesGeometry, getProceduralMaterial, retainProceduralMaterials } from './proceduralMaterials';
import type {
  RokidConfig, XRAnchorTransform, XRAssemblyAsset, XRAssemblyOptions, XRDesignCallbacks,
  XRDeskPlacementReport, XRDeskSurface, XRPartItem, XRPartTransform, XRPlacedModel,
} from './types';
import { DEFAULT_XR_OPTIONS } from './types';
import { anchorRotation, applyAnchorTransformToMatrix, computeDeskFromTwoCorners, evaluateDeskPlacement } from './deskPhysics';
import { placedLocalBounds } from './multiModel';
import { assemblyViewBounds, disassemblySlots } from './disassembly';
import { DeskSurface3D, PhysicsRipples3D, type DeskFramingPreview } from './DeskSurface3D';
import { probeWebXRArSupport, requestImmersiveArSession, type WebXRCapability } from './webxrManager';

const COBALT = '#2546F0';
const CYAN_OST = '#38BDF8';
const AMBER = '#F59E0B';
const EMERALD = '#15803D';

type TelemetryRef = PicoLiveMirror3DProps['telemetryRef'];

export interface XRAssemblyViewportProps extends Required<XRDesignCallbacks> {
  liveRole: XRLiveRole;
  liveConnected: boolean;
  liveStatusLabel?: string;
  telemetryCollectorRef?: TelemetryCollectorRef;
  remoteTelemetryRef: TelemetryRef;
  remoteMotionRef: TelemetryRef;
  mirrorMode: XRLiveViewMirrorMode;
  designState: DesignState;
  foldTarget: FoldTarget;
  setFoldTarget: (target: FoldTarget) => void;
  boundsMeters: Box3;
  desk: XRDeskSurface;
  onChangeDesk: (desk: XRDeskSurface) => void;
  onPresetDesk: (height?: number) => XRDeskSurface;
  actionRef: React.Ref<(action: string) => void>;
  onPartSnapped: (partId: string) => void;
  onSwitchDesign: (patch: Parameters<Required<XRDesignCallbacks>['onPatchDesignState']>[0], label: string) => void;
  onChangeStyle: (style: XRAssemblyOptions['overlayStyle']) => void;
  placedModels: XRPlacedModel[];
  selectedModelId: string;
  onSelectModel: (id: string) => void;
  onUpdateModelAnchor: (id: string, patch: Partial<XRAnchorTransform>) => void;
  onCloneActiveToSpace: () => void;
  onDeletePlacedModel: (id: string) => void;
  onClearPlacedModels: () => void;
  onSnapSelectedToDesk: () => void;
  placementReport: XRDeskPlacementReport;
  selectedWorldBounds: Box3;
  controlHandles: ControlHandle3D[];
  selectedHandleId?: string;
  onSelectHandle: (id: string) => void;
  surfaceScale: number;
  partTransforms: Record<string, XRPartTransform>;
  onUpdatePartTransform: (id: string, transform: XRPartTransform) => void;
  onSetPartTransforms: (poses: Record<string, XRPartTransform>) => void;
  materialOverride: MaterialId | null;
  asset: XRAssemblyAsset;
  options: XRAssemblyOptions;
  onChangeOptions: (patch: Partial<XRAssemblyOptions>) => void;
  onChangeAnchor: (patch: Partial<XRAnchorTransform>) => void;
  onChangeRokid: (patch: Partial<RokidConfig>) => void;
  onSelectPart: (partId: string | null) => void;
  onNotify: (msg: string) => void;
}

const StageLighting = memo(function StageLighting({ shadows, shadowCenter = [0, 0, 0] }: {
  shadows: boolean;
  shadowCenter?: [number, number, number];
}) {
  const target = useMemo(() => new Object3D(), []);
  const [cx, cy, cz] = shadowCenter;
  return (
    <>
      <hemisphereLight args={['#f1f6ff', '#c7b9ac', 0.64]} />
      <primitive object={target} position={shadowCenter} />
      <directionalLight castShadow={shadows} target={target} position={[cx + 0.9, cy + 2.1, cz + 0.8]}
        onUpdate={light => light.shadow.camera.updateProjectionMatrix()}
        color="#fff2de" intensity={1.85} shadow-mapSize={[1024, 1024]}
        shadow-camera-near={0.1} shadow-camera-far={6}
        shadow-camera-left={-1.1} shadow-camera-right={1.1} shadow-camera-top={1.1} shadow-camera-bottom={-1.1}
        shadow-bias={-0.0004} shadow-normalBias={0.015} />
      <directionalLight position={[-2, 1.5, -2]} color="#b5d9ff" intensity={1.35} />
      <directionalLight position={[-1, 0.6, 2]} color="#f7faff" intensity={0.48} />
      <Environment resolution={256} frames={1}>
        <color attach="background" args={['#646c7b']} />
        <Lightformer position={[0, 4, 0]} rotation-x={Math.PI / 2} scale={[6, 4, 1]} intensity={3.1} />
        <Lightformer position={[-3, 1, 0]} rotation-y={Math.PI / 2} scale={[2, 5, 1]} color="#ffedd4" intensity={3.8} />
        <Lightformer position={[3, 1, -1]} rotation-y={-Math.PI / 2} scale={[1, 5, 1]} color="#b4dbff" intensity={4.5} />
        <Lightformer position={[0, 1, -4]} scale={[7, 0.65, 1]} color="#dbeaff" intensity={4} />
        <Lightformer position={[1, -1, 4]} rotation-y={Math.PI} scale={[4, 2, 1]} color="#ffdfbe" intensity={1.6} />
        <Lightformer position={[0, -3, 0]} rotation-x={-Math.PI / 2} scale={[5, 5, 1]} color="#949ba9" intensity={0.8} />
      </Environment>
    </>
  );
});

/** Crisp 3D CanvasTexture sprite badge (renders natively in Desktop, Camera AR, AND WebXR headsets) */
function PartSpriteBadge({
  text,
  position,
  bgColor,
  scale = 0.016,
}: {
  text: string;
  position: [number, number, number];
  bgColor: string;
  scale?: number;
}) {
  const { texture, aspect } = useMemo(() => {
    const label = text.length > 14 ? `${text.slice(0, 13)}…` : text;
    const canvas = document.createElement('canvas');
    const tmpCtx = canvas.getContext('2d');
    const font = '700 38px "JetBrains Mono", "Inter", sans-serif';
    let textW = 140;
    if (tmpCtx) {
      tmpCtx.font = font;
      textW = Math.ceil(tmpCtx.measureText(label).width);
    }
    canvas.width = Math.max(156, Math.min(420, textW + 64));
    canvas.height = 84;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const r = 20;
      const w = canvas.width - 12;
      const h = canvas.height - 16;
      const x = 6;
      const y = 8;
      ctx.fillStyle = bgColor;
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = 'rgba(255,255,255,0.92)';
      ctx.lineWidth = 4;
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, canvas.width / 2, canvas.height / 2 + 1, w - 20);
    }
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.anisotropy = 8;
    tex.minFilter = LinearMipmapLinearFilter;
    tex.magFilter = LinearFilter;
    return { texture: tex, aspect: canvas.width / canvas.height };
  }, [text, bgColor]);

  useEffect(() => {
    return () => texture.dispose();
  }, [texture]);

  return (
    <sprite position={position} scale={[scale * aspect, scale, 1]} renderOrder={12}>
      <spriteMaterial map={texture} toneMapped={false} transparent depthTest={false} depthWrite={false} />
    </sprite>
  );
}

function SpatialControlHandle({ handle, selected, surfaceScale, input }: {
  handle: ControlHandle3D; selected: boolean; surfaceScale: number; input: SpatialInput;
}) {
  const hitRef = useRayTarget(input.points);
  const point = useRef<Group>(null);
  const core = useRef<MeshBasicMaterial>(null);
  const halo = useRef<Mesh>(null);
  const tether = useRef<LineSegments>(null);
  const sphereRadius = Math.max(0.005, surfaceScale * 0.000025);
  const radius = Math.max(0.024, sphereRadius * 2.6);
  const base = useMemo(() => new Vector3(...handle.basePosition).multiplyScalar(0.001), [handle]);
  const current = useMemo(() => new Vector3(...handle.position).multiplyScalar(0.001), [handle]);
  const attributes = useMemo(() => ({
    position: new Float32BufferAttribute(new Float32Array(6), 3),
    lineDistance: new Float32BufferAttribute([0, 0], 1),
  }), []);
  const previous = useRef(new Vector3(Infinity, Infinity, Infinity));
  const previousBase = useRef<Vector3 | null>(null);

  useFrame(() => {
    if (!point.current || !core.current || !halo.current || !tether.current) return;
    const live = input.livePoints.get(handle.id);
    const active = live || input.hovered.has('point:' + handle.id);
    const pos = live ?? current;
    point.current.position.copy(pos);
    core.current.color.set(active ? '#ff79df' : selected ? AMBER : CYAN_OST);
    halo.current.scale.setScalar(active ? 1.32 : 1);
    const length = base.distanceTo(pos);
    tether.current.visible = length > 0.0001;
    if (length > 0.0001 && (base !== previousBase.current || !previous.current.equals(pos))) {
      previousBase.current = base;
      previous.current.copy(pos);
      const { position: positions, lineDistance: distances } = attributes;
      positions.setXYZ(0, base.x, base.y, base.z);
      positions.setXYZ(1, pos.x, pos.y, pos.z);
      distances.setX(1, length);
      positions.needsUpdate = distances.needsUpdate = true;
    }
  });

  return <>
    <lineSegments ref={tether} frustumCulled={false} renderOrder={10}>
      <bufferGeometry attributes={attributes} />
      <lineDashedMaterial color="#ff79df" dashSize={0.005} gapSize={0.003}
        transparent depthTest={false} depthWrite={false} toneMapped={false} />
    </lineSegments>
    <group ref={point} position={current}>
      <mesh ref={hitRef} userData={{ xrControlPointId: handle.id }}>
        <sphereGeometry args={[radius, 14, 10]} />
        <meshBasicMaterial visible={false} side={DoubleSide} />
      </mesh>
      <mesh renderOrder={13}>
        <sphereGeometry args={[sphereRadius, 18, 12]} />
        <meshBasicMaterial ref={core} transparent depthTest={false} depthWrite={false} toneMapped={false} />
      </mesh>
      <mesh ref={halo} renderOrder={14}>
        <sphereGeometry args={[sphereRadius * 1.55, 10, 7]} />
        <meshBasicMaterial color="#ffe4fa" wireframe transparent opacity={0.36}
          depthTest={false} depthWrite={false} toneMapped={false} />
      </mesh>
      <PartSpriteBadge text={handle.id} position={[0, sphereRadius * 2.1 + 0.009, 0]}
        bgColor={selected ? '#a21caf' : '#37457f'} scale={0.017} />
    </group>
  </>;
}

/** Insertion trajectory dashed line + directional arrowhead pointing into the joint */
function InsertionGuide({
  centroid,
  dir,
  color,
  lengthMeters = 0.056,
}: {
  centroid: [number, number, number];
  dir: [number, number, number];
  color: string;
  lengthMeters?: number;
}) {
  const { start, end, conePos, coneQuat } = useMemo(() => {
    const c = new Vector3(...centroid);
    const d = new Vector3(...dir);
    if (d.lengthSq() < 1e-6) d.set(0, 1, 0);
    else d.normalize();

    const s = c.clone().addScaledVector(d, lengthMeters);
    // Arrow points FROM start INTO centroid (-d)
    const intoDir = d.clone().negate();
    const quat = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), intoDir);
    const cPos = c.clone().addScaledVector(d, Math.min(0.012, lengthMeters * 0.25));
    return {
      start: [s.x, s.y, s.z] as [number, number, number],
      end: [c.x, c.y, c.z] as [number, number, number],
      conePos: [cPos.x, cPos.y, cPos.z] as [number, number, number],
      coneQuat: quat,
    };
  }, [centroid, dir, lengthMeters]);

  return (
    <group>
      <Line
        points={[start, end]}
        color={color}
        lineWidth={2}
        dashed
        dashSize={0.007}
        gapSize={0.005}
        transparent
        opacity={0.92}
      />
      <mesh position={conePos} quaternion={coneQuat} renderOrder={9}>
        <coneGeometry args={[0.0045, 0.012, 10]} />
        <meshBasicMaterial color={color} transparent opacity={0.95} depthTest={false} />
      </mesh>
      <mesh position={end} renderOrder={9}>
        <sphereGeometry args={[0.0032, 10, 10]} />
        <meshBasicMaterial color={color} transparent opacity={0.9} depthTest={false} />
      </mesh>
    </group>
  );
}

/** Single assembly part with smooth explode + guided insertion slide animation */
function PhysicsTicker({ input }: { input: SpatialInput }) {
  const getGroup = useCallback((id: string) => modelGroup(input, id), [input]);
  useFrame((_, dt) => input.physics.step(Math.min(dt, 0.05), getGroup), -1);
  return null;
}

function HomeSlot({ input, part, unitScale, show = false, focused = false }: {
  input: SpatialInput; part: XRPartItem; unitScale: number; show?: boolean; focused?: boolean;
}) {
  const root = useRef<Group>(null);
  const fill = useRef<MeshBasicMaterial>(null);
  const outline = useRef<LineBasicMaterial>(null);
  const line = useRef<LineDashedMaterial>(null);
  const attributes = useMemo(() => ({
    position: new Float32BufferAttribute(new Float32Array(6), 3),
    lineDistance: new Float32BufferAttribute([0, 0], 1),
  }), []);
  useFrame(() => {
    const live = input.activePartGrabRef.get(part.id);
    if (!root.current) return;
    root.current.visible = !!live || show;
    if (!root.current.visible || !fill.current || !outline.current || !line.current) return;
    const active = !!live || focused;
    const color = live?.snap ? 0x34d399 : live?.near ? 0x6ee7b7 : 0x38bdf8;
    fill.current.color.setHex(color);
    fill.current.opacity = live?.snap ? 0.34 : active ? 0.16 : 0.07;
    outline.current.color.setHex(color);
    outline.current.opacity = active ? 0.92 : 0.25;
    line.current.visible = active;
    if (!active) return;
    line.current.color.setHex(live?.snap || live?.near ? 0x34d399 : 0x38bdf8);
    const pivot = input.partPivots.get(part.id);
    if (!pivot) return;
    const end = pivot.position;
    attributes.position.setXYZ(1, end.x, end.y, end.z);
    attributes.lineDistance.setX(1, end.length());
    attributes.position.needsUpdate = attributes.lineDistance.needsUpdate = true;
  });
  const [x, y, z] = part.centroidMeters;
  return <group ref={root} visible={false}>
    <group position={[-x, -y, -z]} scale={unitScale}>
      <mesh geometry={part.geometry} frustumCulled={false} renderOrder={7}>
        <meshBasicMaterial ref={fill} side={DoubleSide} transparent depthWrite={false} toneMapped={false} />
      </mesh>
      <lineSegments frustumCulled={false} geometry={getFeatureEdgesGeometry(part.geometry)} renderOrder={8}>
        <lineBasicMaterial ref={outline} transparent opacity={0.9} depthWrite={false} depthTest={false} toneMapped={false} />
      </lineSegments>
    </group>
    <lineSegments frustumCulled={false} renderOrder={9}>
      <bufferGeometry attributes={attributes} />
      <lineDashedMaterial ref={line} dashSize={0.006} gapSize={0.004} transparent
        depthTest={false} depthWrite={false} toneMapped={false} />
    </lineSegments>
  </group>;
}

const XRPartMesh = memo(function XRPartMesh({
  modelId,
  part,
  index,
  unitScale,
  badgeScale,
  materialSummary,
  materialOverride,
  transform,
  remoteMotionRef,
  options,
  isChecked,
  shadows,
  input,
}: {
  modelId?: string;
  part: XRPartItem;
  index: number;
  unitScale: number;
  badgeScale: number;
  materialSummary: XRAssemblyAsset['material'];
  materialOverride: MaterialId | null;
  transform?: XRPartTransform;
  remoteMotionRef?: TelemetryRef;
  options: XRAssemblyOptions;
  isChecked: boolean;
  shadows: boolean;
  input: SpatialInput;
}) {
  const groupRef = useRef<Group | null>(null);
  const registerPivot = useCallback((group: Group | null) => {
    groupRef.current = group;
    if (modelId) return;
    if (group) input.partPivots.set(part.id, group);
    else {
      input.partPivots.delete(part.id);
      input.physics.cancelPart(part.id);
      input.activePartGrabRef.delete(part.id);
    }
  }, [input, modelId, part.id]);
  const pickRef = useRayTarget(modelId ? input.models : input.parts);
  const materialRef = useRef<MeshPhysicalMaterial>(null);
  const target = useMemo(() => new Vector3(), []);
  const mirrored = useRef(false);
  const targetRotation = useMemo(() => new Quaternion(), []);
  const grabbed = useRef(false);
  const holdUntil = useRef(0);
  const rotation = useMemo(() => transform
    ? new Quaternion().fromArray(transform.quaternion).normalize()
    : new Quaternion(), [transform]);

  const isOverview = options.currentStep === 0;
  const isCurrentStep = !isOverview && part.stepIndex === options.currentStep;
  const isCompletedStep = !isOverview && part.stepIndex < options.currentStep;
  const isFutureStep = !isOverview && part.stepIndex > options.currentStep;
  const isFocused = options.focusedPartId !== null && options.focusedPartId === part.id;
  const isDimmedByFocus = options.focusedPartId !== null && !isFocused;

  // Grabs and physics mutate maps outside React. Only mount the socket on transitions.
  const [inMotion, setInMotion] = useState(false);
  const detached = Boolean(transform) || inMotion;
  const shouldRender = !isFutureStep || options.showFutureGhost || detached || isChecked;
  const hoverKey = 'part:' + part.id;
  const lastPart = useRef<XRPartItem | null>(null);
  const movingToSlot = useRef(false);

  // Apply commits only when the saved transform changes. A previous React
  // snapshot must never overwrite the final physics pose on the settlement frame.
  useLayoutEffect(() => {
    const pivot = groupRef.current;
    if (!pivot || modelId) return;
    const samePart = lastPart.current === part;
    lastPart.current = part;
    movingToSlot.current = false;
    if (input.physics.hasPart(part.id) || input.activePartGrabRef.has(part.id)) return;
    // Only animate outbound parking. The physics engine owns the return trip.
    movingToSlot.current = !!transform && samePart && materialSummary.id === 'imported' &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (movingToSlot.current) return;
    if (transform) pivot.position.fromArray(transform.position);
    else pivot.position.setScalar(0);
    pivot.quaternion.copy(rotation);
  }, [input, modelId, part, transform, rotation, materialSummary.id]);

  const dirVec = useMemo(() => {
    const v = new Vector3(...part.explodeDir);
    return v.lengthSq() < 1e-6 ? new Vector3(0, 1, 0) : v.normalize();
  }, [part.explodeDir]);

  useFrame((state, dt) => {
    if (modelId || !groupRef.current) return;
    const live = input.activePartGrabRef.get(part.id);
    const phys = input.physics.livePartPoses.get(part.id);
    const poses = remoteMotionRef?.current?.partTransforms;
    const remote = poses && Object.prototype.hasOwnProperty.call(poses, part.id) ? poses[part.id] : undefined;
    const moving = !transform && !!(live || phys || (remote && isFutureStep && !options.explodedFactor));
    if (moving !== inMotion) setInMotion(moving);
    const hovered = input.hovered.has(hoverKey);
    const mat = materialRef.current;
    if (mat) {
      const flash = phys?.snapFlash ?? 0;
      if (live?.snap || flash) mat.emissive.setHex(0x34d399);
      else if (live || hovered) mat.emissive.setHex(0xf59e0b);
      else mat.emissive.set(emissiveColor);
      mat.emissiveIntensity = live ? live.snap ? 0.65 : 0.48 : flash ? 0.85 * flash : hovered ? 0.52 : emissiveIntensity;
    }
    if (live || phys) {
      const pose = live ?? phys!;
      movingToSlot.current = mirrored.current = false;
      normalizePartPose(pose);
      grabbed.current = true;
      groupRef.current.position.copy(pose.position);
      groupRef.current.quaternion.copy(pose.quaternion);
      if (live?.snap) {
        groupRef.current.position.multiplyScalar(0.25);
        groupRef.current.quaternion.slerp(homeRotation, 0.75);
      }
      return;
    }
    // A live sample already includes insertion, explosion and magnetic offsets.
    // Keep it out of the committed transform map so it can never be published back.
    if (poses) {
      movingToSlot.current = false;
      if (remote) {
        target.fromArray(remote.position);
        targetRotation.fromArray(remote.quaternion);
      } else {
        target.setScalar(0);
        targetRotation.identity();
      }
      const alpha = mirrored.current ? Math.min(1, dt * 24) : 1;
      groupRef.current.position.lerp(target, alpha);
      groupRef.current.quaternion.slerp(targetRotation, alpha);
      mirrored.current = true;
      return;
    }
    if (mirrored.current) {
      mirrored.current = false;
      if (transform) groupRef.current.position.fromArray(transform.position);
      else groupRef.current.position.setScalar(0);
      groupRef.current.quaternion.copy(rotation);
    }
    if (grabbed.current) {
      grabbed.current = false;
      holdUntil.current = state.clock.elapsedTime + 0.35;
    }
    if (movingToSlot.current && transform) {
      target.fromArray(transform.position);
      const pivot = groupRef.current;
      const weight = 1 - Math.exp(-18 * Math.min(dt, 0.1));
      pivot.position.lerp(target, weight);
      pivot.quaternion.slerp(rotation, weight);
      if (pivot.position.distanceToSquared(target) < 1e-10 && pivot.quaternion.angleTo(rotation) < 1e-4) {
        pivot.position.copy(target);
        pivot.quaternion.copy(rotation);
        movingToSlot.current = false;
      }
      return;
    }
    // User-placed pieces stay put. Never add an animated offset twice on release.
    if (state.clock.elapsedTime < holdUntil.current) return;
    if (transform) {
      // A layout effect skipped during a grab may never run again after release.
      groupRef.current.position.fromArray(transform.position);
      groupRef.current.quaternion.copy(rotation);
      return;
    }
    let offsetMeters = options.explodedFactor * 0.075;

    // Smooth guided slide-in motion for active step (or focused part)
    const shouldAnimate =
      options.animateInsertion && !isChecked &&
      ((options.focusedPartId !== null && isFocused) ||
        (options.focusedPartId === null && isCurrentStep));

    if (shouldAnimate) {
      const cycle = (state.clock.elapsedTime % 2.8) / 2.8;
      let slide = 0;
      if (cycle < 0.32) {
        slide = 0; // dwell seated
      } else if (cycle < 0.54) {
        const t = (cycle - 0.32) / 0.22;
        slide = t * t * (3 - 2 * t); // lift out smoothly
      } else if (cycle < 0.90) {
        const t = (cycle - 0.54) / 0.36;
        slide = 1 - t * t * (3 - 2 * t); // glide cleanly into joint
      } else {
        slide = 0;
      }
      offsetMeters += slide * 0.044;
    }

    const pivot = groupRef.current;
    if (!offsetMeters && (isChecked || (pivot.position.lengthSq() < 1e-10 && Math.abs(pivot.quaternion.w) > 1 - 1e-9))) {
      if (pivot.position.lengthSq() !== 0) pivot.position.setScalar(0);
      if (pivot.quaternion.w !== 1 || pivot.quaternion.x || pivot.quaternion.y || pivot.quaternion.z) pivot.quaternion.identity();
      return;
    }
    target.copy(dirVec).multiplyScalar(offsetMeters);
    const damping = 1 - Math.exp(-12 * Math.min(dt, 0.1));
    groupRef.current.position.lerp(target, damping);
    groupRef.current.quaternion.slerp(rotation, damping);
  });

  const hardware = hardwareMaterial(part);
  const film = !materialOverride && isRibbonFilm(part);
  const baseColor = useMemo(() => {
    if (hardware) return new Color(hardware.color);
    if (materialOverride) return new Color(MATERIAL_PRESETS[materialOverride].color);
    if (options.colorByTier && part.tierColor) return new Color(part.tierColor);
    if (film || (materialSummary.id === 'imported' && part.accentTint)) return new Color(part.accentTint);
    const secondary =
      part.group === 'B' ||
      (part.group === 'STRIP' && part.stepIndex === 2) ||
      (part.group === 'UNIT' && index % 2 === 1);
    const mix = part.group === 'UNIT' ? (secondary ? 0.24 : 0) : secondary ? 0.42 : 0;
    return new Color(part.accentTint ?? materialSummary.color).lerp(new Color(materialSummary.secondaryColor), mix);
  }, [part, index, materialSummary, materialOverride, options.colorByTier, hardware?.color, film]);

  // Hidden future steps keep their pivot mounted for scatter, without a pick mesh.

  const mode = options.overlayStyle;
  const solid = mode === 'solid';
  const xray = mode === 'xray';
  const blueprint = mode === 'blueprint';
  const glow = options.viewMode === 'rokid' && options.rokid.highContrastGlow;
  const highlighted = isFocused || (isCurrentStep && !isDimmedByFocus);
  const accent = isFocused ? AMBER : isChecked && isCurrentStep ? EMERALD : glow ? CYAN_OST : COBALT;
  const materialId = materialOverride ?? materialSummary.id;
  const finish = solid && !hardware && !film && Object.prototype.hasOwnProperty.call(MATERIAL_PRESETS, materialId)
    ? getProceduralMaterial(materialId as MaterialId) : null;
  const geometry = shouldRender && finish ? ensurePlanarBoxUVs(part.geometry, unitScale) : part.geometry;
  const edgesGeometry = shouldRender && (!solid || highlighted || (isChecked && isFutureStep)) ? getFeatureEdgesGeometry(part.geometry) : null;
  const dark = glow || options.viewMode === 'pico' || (options.viewMode === 'desktop' && options.darkStudioBackdrop);
  const tint = xray && hardware ? AMBER : '#43D9FF';
  const edgeColor = isFocused ? AMBER
    : solid ? accent
    : blueprint ? highlighted ? '#FFFFFF' : '#84E8FF'
    : xray ? tint
    : mode === 'hologram' ? highlighted || dark ? '#38DEFF' : '#2155D4'
    : highlighted ? accent : dark ? '#BDEFFF' : '#263D66';
  const edgeOpacity = detached || isChecked ? 0.88 : isFutureStep ? 0.16 : isDimmedByFocus ? 0.18
    : highlighted ? (solid && !isFocused ? 0.72 : 1) : isCompletedStep ? 0.52 : 0.9;
  const visibility = detached ? 1
    : isOverview ? (isDimmedByFocus ? 0.32 : 1)
    : isChecked ? (solid ? 1 : Math.max(options.completedOpacity, 0.5))
    : isFutureStep ? 0.055 : isDimmedByFocus ? 0.14
    : isCompletedStep ? options.completedOpacity : options.activeOpacity;
  const opacity = solid ? finish?.opacity ?? (hardware ? 1 : materialSummary.opacity ?? 1)
    : mode === 'wireframe' ? 0.06 : xray ? 0.13 : blueprint ? 0.68 : 0.4;
  const fillOpacity = visibility * opacity;
  const transparent = fillOpacity < 0.99;
  const shadow = shadows && solid && !transparent;
  useLayoutEffect(() => {
    if (materialRef.current) materialRef.current.needsUpdate = true;
  }, [transparent]);

  const displayColor = useMemo(() => solid ? baseColor
    : blueprint ? highlighted ? '#1D4ED8' : '#13296B'
    : xray ? tint
    : mode === 'hologram' ? baseColor.clone().lerp(new Color('#209AEF'), 0.65) : edgeColor,
    [solid, baseColor, blueprint, highlighted, xray, tint, mode, edgeColor]);
  const showFilm = solid && film && !options.colorByTier;
  const emissiveColor = xray ? tint : mode === 'hologram' ? '#1686F5'
    : highlighted ? accent : glow ? CYAN_OST : showFilm ? baseColor : '#000000';
  const emissiveIntensity = xray ? 0.68 : mode === 'hologram' ? (glow ? 0.72 : 0.36)
    : isFocused ? 0.2 : glow ? 0.18 : highlighted ? 0.045 : showFilm ? 0.16 : 0;

  const showBadge =
    options.showPartBadges &&
    part.group !== 'RIVET' &&
    !isFutureStep &&
    !isDimmedByFocus &&
    (isFocused || isCurrentStep || (isOverview && index < 24));

  const badgeBg = isFocused
    ? AMBER
    : isChecked
      ? EMERALD
      : options.colorByTier && part.tierColor
        ? part.tierColor
        : isCurrentStep
          ? glow
            ? '#0284C7'
            : COBALT
          : '#1E293B';

  const showGuide =
    !detached && options.showInsertionGuides &&
    !isFutureStep &&
    !isDimmedByFocus &&
    !isChecked &&
    ((options.focusedPartId !== null && isFocused) || (options.focusedPartId === null && isCurrentStep));

  const [cx, cy, cz] = part.centroidMeters;
  return (
    <group>
      {/* Geometry is baked in assembly coordinates. Rotate about the part's own center. */}
      <group position={part.centroidMeters}>
        <group ref={registerPivot}>
          {shouldRender && <>
          <group position={[-cx, -cy, -cz]} scale={unitScale}>
            <mesh
              ref={pickRef}
              frustumCulled={false}
              castShadow={shadow}
              receiveShadow={shadow}
              geometry={geometry}
              userData={modelId ? { xrModelId: modelId } : { xrPartId: part.id }}
            >
              <meshPhysicalMaterial
                ref={materialRef}
                key={finish ? 'textured' : geometry.attributes.color && solid ? 'colored' : 'plain'}
                color={displayColor}
                vertexColors={solid && !materialOverride && materialSummary.id === 'imported' && !!geometry.attributes.color}
                map={finish?.map ?? null}
                roughnessMap={finish?.roughnessMap ?? null}
                bumpMap={finish?.bumpMap ?? null}
                bumpScale={finish?.bumpScale ?? 0}
                metalness={solid ? hardware?.metalness ?? finish?.metalness ?? materialSummary.metalness : 0.06}
                roughness={solid ? hardware?.roughness ?? finish?.roughness ?? materialSummary.roughness : 0.32}
                clearcoat={finish?.clearcoat ?? (mode === 'hologram' ? 0.8 : 0)}
                clearcoatRoughness={finish?.clearcoatRoughness ?? 0.12}
                ior={finish?.ior ?? 1.5}
                specularIntensity={finish?.reflectivity ?? 1}
                sheen={finish?.sheen ?? 0}
                sheenColor="#e6f3ff"
                envMapIntensity={finish?.envMapIntensity ?? (solid ? 1.35 : 0.55)}
                side={showFilm ? FrontSide : DoubleSide}
                toneMapped={!showFilm}
                opacity={fillOpacity}
                transparent={transparent}
                forceSinglePass
                depthWrite={solid && fillOpacity >= 0.85}
                emissive={emissiveColor}
                emissiveIntensity={emissiveIntensity}
                polygonOffset={Boolean(edgesGeometry)}
                polygonOffsetFactor={1}
                polygonOffsetUnits={1}
              />
            </mesh>
            {edgesGeometry && (
              <lineSegments frustumCulled={false} geometry={edgesGeometry} renderOrder={4}>
                <lineBasicMaterial
                  color={edgeColor}
                  toneMapped={false}
                  transparent
                  opacity={edgeOpacity}
                  depthTest={!xray}
                  depthWrite={false}
                />
              </lineSegments>
            )}
          </group>

          {showBadge && (
            <PartSpriteBadge
              text={
                options.colorByTier && part.sizeTier && part.id !== part.sizeTier
                  ? `${part.id} · ${part.sizeTier}`
                  : part.id
              }
              position={[0, Math.max(0.012, badgeScale * 0.9), 0]}
              bgColor={badgeBg}
              scale={isFocused ? badgeScale * 1.2 : badgeScale}
            />
          )}
          </>}
        </group>
        {!modelId && detached && options.toolMode === 'grab-part' &&
          <HomeSlot input={input} part={part} unitScale={unitScale}
            show={materialSummary.id === 'imported' && Boolean(transform)} focused={isFocused} />}
      </group>

      {showGuide && (
        <InsertionGuide
          centroid={part.centroidMeters}
          dir={part.explodeDir}
          color={isFocused ? AMBER : COBALT}
        />
      )}
    </group>
  );
});

const XRPlacedModelGroup = memo(function XRPlacedModelGroup({ model, selected, input, viewMode, rokid, darkStudioBackdrop, shadows }: {
  shadows: boolean;
  model: XRPlacedModel; selected: boolean; input: SpatialInput;
  viewMode: XRAssemblyOptions['viewMode']; rokid: RokidConfig; darkStudioBackdrop: boolean;
}) {
  const { asset, anchor, id } = model;
  const register = useCallback((group: Group | null) => {
    if (group) input.modelGroups.set(id, group);
    else {
      input.physics.cancelModel(id);
      input.modelGroups.delete(id);
    }
  }, [id, input]);
  const bounds = useMemo(() => placedLocalBounds(asset), [asset]);
  const center = bounds.getCenter(new Vector3());
  const size = bounds.getSize(new Vector3());
  const radius = Math.max(0.035, Math.hypot(size.x, size.z) / 2 + 0.01);
  // A snapshot always shows the assembled model, independent of the active step, grabs and focus.
  const display = useMemo(() => ({
    ...DEFAULT_XR_OPTIONS, viewMode, rokid, darkStudioBackdrop, currentStep: 0, overlayStyle: model.overlayStyle,
    showPartBadges: false, showInsertionGuides: false, animateInsertion: false,
  }), [viewMode, rokid, darkStudioBackdrop, model.overlayStyle]);
  return (
    <group ref={register} name={id} position={[anchor.xMm * 0.001, anchor.yMm * 0.001, anchor.zMm * 0.001]}
      rotation={anchorRotation(anchor)} scale={anchor.lockRealScale ? 1 : anchor.scale}>
      {asset.parts.map((part, index) => (
        <XRPartMesh key={part.id} modelId={id} part={part} index={index} unitScale={asset.unitScale}
          badgeScale={0.016} materialSummary={asset.material} materialOverride={model.materialId}
          options={display} shadows={shadows} isChecked={false} input={input} />
      ))}
      {selected && <>
        <mesh position={[center.x, bounds.min.y + 0.002, center.z]} rotation-x={-Math.PI / 2}>
          <ringGeometry args={[radius, radius + 0.003, 96]} />
          <meshBasicMaterial color={CYAN_OST} side={DoubleSide} toneMapped={false} depthWrite={false} />
        </mesh>
        <PartSpriteBadge text={model.title} position={[center.x, bounds.max.y + 0.028, center.z]}
          bgColor="#075985" scale={0.022} />
      </>}
    </group>
  );
});

/** 1:1 Base footprint contour + millimeter scale dimension ticks on table plane (y = 0) */
function FootprintRuler({
  asset,
  showStabilityMarker,
}: {
  asset: XRAssemblyAsset;
  showStabilityMarker: boolean;
}) {
  const stability = asset.stability;

  const { hullPoints, hullShape, bboxW, bboxD, centerX, centerZ } = useMemo(() => {
    const rawHull = stability?.groundHull2D ?? [];
    if (rawHull.length >= 3) {
      const pts: [number, number, number][] = rawHull.map(([x, z]) => [x * 0.001, 0.0008, z * 0.001]);
      pts.push(pts[0]);
      const shape = new Shape();
      rawHull.forEach(([x, z], i) => {
        if (i === 0) shape.moveTo(x * 0.001, -z * 0.001);
        else shape.lineTo(x * 0.001, -z * 0.001);
      });
      shape.closePath();

      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const [x, z] of rawHull) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
      }
      return {
        hullPoints: pts,
        hullShape: shape,
        bboxW: stability?.boundingBoxMm[0] ?? Math.round(maxX - minX),
        bboxD: stability?.boundingBoxMm[2] ?? Math.round(maxZ - minZ),
        centerX: ((minX + maxX) * 0.5) * 0.001,
        centerZ: ((minZ + maxZ) * 0.5) * 0.001,
      };
    }

    const wMm = stability?.boundingBoxMm[0] ?? 220;
    const dMm = stability?.boundingBoxMm[2] ?? 220;
    const hw = (wMm * 0.001) / 2;
    const hd = (dMm * 0.001) / 2;
    const pts: [number, number, number][] = [
      [-hw, 0.0008, -hd],
      [hw, 0.0008, -hd],
      [hw, 0.0008, hd],
      [-hw, 0.0008, hd],
      [-hw, 0.0008, -hd],
    ];
    return { hullPoints: pts, hullShape: null, bboxW: wMm, bboxD: dMm, centerX: 0, centerZ: 0 };
  }, [stability]);

  const halfW = (bboxW * 0.001) / 2 + 0.015;
  const halfD = (bboxD * 0.001) / 2 + 0.015;
  const com = stability?.centerOfMassMeters;

  return (
    <group>
      {/* 1:1 Ground contact convex hull */}
      <Line points={hullPoints} color={COBALT} lineWidth={2.2} transparent opacity={0.9} />
      {hullShape && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.0003, 0]}>
          <shapeGeometry args={[hullShape]} />
          <meshBasicMaterial color={COBALT} transparent opacity={0.11} side={DoubleSide} depthWrite={false} />
        </mesh>
      )}

      {/* Millimeter reference baseline along front X & right Z */}
      <Line
        points={[
          [centerX - halfW, 0.0007, centerZ + halfD],
          [centerX + halfW, 0.0007, centerZ + halfD],
        ]}
        color={COBALT}
        lineWidth={1.3}
        dashed
        dashSize={0.008}
        gapSize={0.005}
      />
      <Line
        points={[
          [centerX + halfW, 0.0007, centerZ - halfD],
          [centerX + halfW, 0.0007, centerZ + halfD],
        ]}
        color={COBALT}
        lineWidth={1.3}
        dashed
        dashSize={0.008}
        gapSize={0.005}
      />

      {/* Origin calibration crosshair */}
      <Line
        points={[
          [-0.014, 0.001, 0],
          [0.014, 0.001, 0],
        ]}
        color="#EF4444"
        lineWidth={1.6}
      />
      <Line
        points={[
          [0, 0.001, -0.014],
          [0, 0.001, 0.014],
        ]}
        color="#16A34A"
        lineWidth={1.6}
      />

      <PartSpriteBadge
        text={`W ${Math.round(bboxW)}mm`}
        position={[centerX, Math.max(0.006, Math.min(0.014, (halfW + halfD) * 0.06)), centerZ + halfD + Math.max(0.012, halfD * 0.16)]}
        bgColor="#1E293B"
        scale={Math.max(0.009, Math.min(0.017, (halfW + halfD) * 0.11))}
      />
      <PartSpriteBadge
        text={`D ${Math.round(bboxD)}mm`}
        position={[centerX + halfW + Math.max(0.016, halfW * 0.2), Math.max(0.006, Math.min(0.014, (halfW + halfD) * 0.06)), centerZ]}
        bgColor="#1E293B"
        scale={Math.max(0.009, Math.min(0.017, (halfW + halfD) * 0.11))}
      />

      {showStabilityMarker && com && (
        <group>
          <Line
            points={[
              [com[0], com[1], com[2]],
              [com[0], 0.001, com[2]],
            ]}
            color={EMERALD}
            lineWidth={1.6}
            dashed
            dashSize={0.006}
            gapSize={0.004}
          />
          <mesh position={[com[0], com[1], com[2]]}>
            <sphereGeometry args={[0.006, 14, 14]} />
            <meshBasicMaterial color={EMERALD} />
          </mesh>
          <mesh position={[com[0], 0.0012, com[2]]} rotation={[-Math.PI / 2, 0, 0]}>
            <ringGeometry args={[0.008, 0.012, 24]} />
            <meshBasicMaterial color={EMERALD} side={DoubleSide} />
          </mesh>
        </group>
      )}
    </group>
  );
}

/** Auto-fitting OrbitControls for Desktop, Camera AR & Rokid modes (disabled while in WebXR) */
function LiveAnchor({ input, motion, saved }: { input: SpatialInput; motion: TelemetryRef; saved: XRAnchorTransform }) {
  const scratch = useMemo(() => ({ p: new Vector3(), q: new Quaternion(), e: new Euler() }), []);
  const following = useRef(false);
  useFrame(({ controls }, dt) => {
    const group = input.anchor;
    const anchor = motion.current?.anchor;
    if (!group || (!anchor && !following.current)) return;
    if ((controls as OrbitController | null)?.enabled === false && input.hovered.size || input.physics.modelBodies.has('active')) return;
    const pose = anchor ?? saved;
    const alpha = following.current && anchor ? Math.min(1, dt * 24) : 1;
    group.position.lerp(scratch.p.set(pose.xMm, pose.yMm, pose.zMm).multiplyScalar(0.001), alpha);
    group.quaternion.slerp(scratch.q.setFromEuler(anchorRotation(pose, scratch.e)), alpha);
    group.scale.setScalar(pose.lockRealScale ? 1 : pose.scale);
    following.current = !!anchor;
  });
  return null;
}

function PreviewTelemetry({ collector, options, desk, partTransforms, panelTab, lastAction }: {
  collector: TelemetryCollectorRef; panelTab: PanelTab; lastAction: string;
} & Pick<XRAssemblyViewportProps, 'options' | 'desk' | 'partTransforms'>) {
  const camera = useThree(state => state.camera);
  const latest = useRef({ options, desk, partTransforms, panelTab, lastAction });
  latest.current = { options, desk, partTransforms, panelTab, lastAction };
  useEffect(() => {
    const timer = window.setInterval(() => {
      const { options, desk, partTransforms, panelTab, lastAction } = latest.current;
      const { anchor, toolMode, showControlPoints, currentStep, explodedFactor, overlayStyle } = options;
      collector.current?.({
        immersive: false, headPosition: camera.position.toArray(), headQuaternion: camera.quaternion.toArray(),
        anchor, desk, partTransforms, panelTab, lastAction, toolMode, showControlPoints, currentStep, explodedFactor, overlayStyle,
      });
    }, 333);
    return () => window.clearInterval(timer);
  }, [camera, collector]);
  return null;
}

function XRCameraRig({
  boundsMeters,
  assetKey,
  resetSeq,
  disabled,
  isRokidMode,
}: {
  boundsMeters: Box3;
  assetKey: string;
  resetSeq: number;
  disabled: boolean;
  isRokidMode: boolean;
}) {
  const controls = useRef<OrbitController>(null);
  const { camera, size } = useThree();
  const boundsRef = useRef(boundsMeters);
  boundsRef.current = boundsMeters;

  useEffect(() => {
    if ('isPerspectiveCamera' in camera && camera.isPerspectiveCamera) {
      const targetFov = isRokidMode ? 36 : 42;
      if (Math.abs(camera.fov - targetFov) > 0.1) {
        camera.fov = targetFov;
        camera.updateProjectionMatrix();
      }
    }
  }, [camera, isRokidMode]);

  useLayoutEffect(() => {
    if (disabled || !controls.current) return;
    if (size.width < 10 || size.height < 10) return;
    const box = boundsRef.current;
    const center = box.getCenter(new Vector3());
    const radius = Math.max(0.002, box.getSize(new Vector3()).length() / 2);
    const halfFov = MathUtils.degToRad(isRokidMode ? 18 : 21);
    const aspectClamp = Math.max(0.25, Math.min(1, size.width / Math.max(1, size.height)));
    const angle = Math.atan(Math.tan(halfFov) * aspectClamp);
    const dist = (radius * 1.22) / Math.max(0.08, Math.sin(angle));
    controls.current.minDistance = Math.min(0.06, radius * 0.4);
    controls.current.maxDistance = Math.max(4.5, dist * 4);
    if ('isPerspectiveCamera' in camera && camera.isPerspectiveCamera) {
      camera.near = Math.min(0.005, radius / 20);
      camera.far = Math.max(40, dist * 6);
      camera.updateProjectionMatrix();
    }
    camera.position.copy(new Vector3(0.95, 0.72, 1.15).normalize().multiplyScalar(dist).add(center));
    controls.current.target.copy(center);
    controls.current.update();
  }, [camera, size.width, size.height, assetKey, resetSeq, disabled, isRokidMode]);

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      enabled={!disabled}
      enableDamping
    />
  );
}

/** Manages transparent/pure-black clear color & native PICO 4 Ultra WebXR immersive-ar session + hit-test reticle */
function WebXRBridge({
  input,
  toolMode,
  xrResolutionScale,
  transparentBg,
  pureBlackOst,
  darkStudioBackdrop,
  xrSession,
  hasHitTest,
  onAnchorHitPlace,
}: {
  input: SpatialInput;
  toolMode: XRAssemblyOptions['toolMode'];
  xrResolutionScale: number;
  transparentBg: boolean;
  pureBlackOst: boolean;
  darkStudioBackdrop: boolean;
  xrSession: XRSession | null;
  hasHitTest: boolean;
  onAnchorHitPlace: (posMeters: [number, number, number], yawDeg: number) => void;
}) {
  const { gl } = useThree();
  const reticleRef = useRef<Group>(null);
  const hitTestSourceRef = useRef<XRHitTestSource | null>(null);
  const hitMatrixRef = useRef(new Matrix4());
  const hasHitRef = useRef(false);

  // Resolution is a session creation option. Changes must never reattach the current session.
  const placement = useRef({ toolMode, onAnchorHitPlace });
  placement.current = { toolMode, onAnchorHitPlace };
  const scaleRef = useRef(xrResolutionScale);
  scaleRef.current = xrResolutionScale;
  useLayoutEffect(() => {
    gl.toneMapping = ACESFilmicToneMapping;
    gl.toneMappingExposure = 1.08;
    gl.outputColorSpace = SRGBColorSpace;
  }, [gl]);

  // Sync clear color & alpha for seamless passthrough (Camera AR / PICO WebXR) or pure-black optical see-through (Rokid Max 2)
  useEffect(() => {
    if (transparentBg || xrSession) {
      gl.setClearColor(0x000000, 0);
      gl.setClearAlpha(0);
    } else if (pureBlackOst) {
      gl.setClearColor(0x000000, 1);
      gl.setClearAlpha(1);
    } else {
      gl.setClearColor(darkStudioBackdrop ? 0x14161a : 0xf7f7f5, 1);
      gl.setClearAlpha(1);
    }
  }, [gl, transparentBg, pureBlackOst, darkStudioBackdrop, xrSession]);

  // Attach/detach active WebXRSession onto Three's WebXRManager
  useEffect(() => {
    gl.xr.enabled = true;
    if (!xrSession) {
      hitTestSourceRef.current = null;
      hasHitRef.current = false;
      return;
    }

    let cancelled = false;
    const requested = MathUtils.clamp(Number.isFinite(scaleRef.current) ? scaleRef.current : DEFAULT_XR_OPTIONS.xrResolutionScale, 1, 1.5);
    let nativeFactor = requested;
    try {
      if (typeof XRWebGLLayer !== 'undefined' && typeof XRWebGLLayer.getNativeFramebufferScaleFactor === 'function') {
        const factor = XRWebGLLayer.getNativeFramebufferScaleFactor(xrSession);
        if (Number.isFinite(factor) && factor >= 1) nativeFactor = factor;
      }
    } catch { /* Some runtimes expose the query but reject it. */ }
    try {
      const maxAllowed = Math.max(1.5, nativeFactor);
      const scale = Math.min(requested, maxAllowed);
      gl.xr.setFramebufferScaleFactor(scale);
    } catch { /* Keep the runtime default if scaling is unavailable. */ }
    try {
      gl.xr.setFoveation?.(0.35);
    } catch { /* Fixed foveation is optional. */ }

    gl.xr.setReferenceSpaceType('local-floor');
    void gl.xr.setSession(xrSession).catch(() => {
      if (cancelled) return;
      gl.xr.setReferenceSpaceType('local');
      return gl.xr.setSession(xrSession);
    }).catch(() => {
      if (!cancelled) void xrSession.end().catch(() => {});
    });
    return () => { cancelled = true; };
  }, [gl, xrSession]);

  useEffect(() => {
    if (!xrSession) return;
    let cancelled = false;
    // Request viewer hit-test source only if PICO Browser enabled hit-test
    if (hasHitTest && typeof xrSession.requestHitTestSource === 'function') {
      xrSession
        .requestReferenceSpace('viewer')
        .then((viewerSpace) => xrSession.requestHitTestSource!({ space: viewerSpace }))
        .then((source) => {
          if (cancelled) source?.cancel();
          else if (source) hitTestSourceRef.current = source;
        })
        .catch(() => {
          // hit-test optional; 6DoF controller stick & squeeze grab remain active
        });
    }

    const onSelect = (event: XRInputSourceEvent) => {
      if (placement.current.toolMode !== 'move-model' || !hasHitRef.current || !input.canPlace?.(event)) return;
      const pos = new Vector3();
      const quat = new Quaternion();
      const scl = new Vector3();
      hitMatrixRef.current.decompose(pos, quat, scl);
      const forward = new Vector3(0, 0, 1).applyQuaternion(quat);
      const yawDeg = Math.round(MathUtils.radToDeg(Math.atan2(forward.x, forward.z)));
      placement.current.onAnchorHitPlace([pos.x, pos.y, pos.z], yawDeg);
    };
    xrSession.addEventListener('select', onSelect);

    return () => {
      cancelled = true;
      xrSession.removeEventListener('select', onSelect);
      hasHitRef.current = false;
      input.deskHit = null;
      try { hitTestSourceRef.current?.cancel?.(); } catch { /* Session already ended. */ }
      hitTestSourceRef.current = null;
    };
  }, [xrSession, hasHitTest, input]);

  useFrame((state) => {
    if (!xrSession || !reticleRef.current) return;
    const frame = state.gl.xr.getFrame?.();
    const refSpace = state.gl.xr.getReferenceSpace?.();
    const source = hitTestSourceRef.current;
    input.deskHit = null;
    if ((toolMode !== 'move-model' && toolMode !== 'frame-desk') || !frame || !refSpace || !source) {
      reticleRef.current.visible = false;
      hasHitRef.current = false;
      return;
    }
    const results = frame.getHitTestResults(source);
    if (results.length > 0) {
      const pose = results[0].getPose(refSpace);
      if (pose) {
        hitMatrixRef.current.fromArray(pose.transform.matrix);
        const { position, quaternion, scale } = reticleRef.current;
        hitMatrixRef.current.decompose(position, quaternion, scale);
        if (toolMode === 'frame-desk') input.deskHit = position;
        reticleRef.current.visible = true;
        hasHitRef.current = true;
        return;
      }
    }
    reticleRef.current.visible = false;
    hasHitRef.current = false;
  }, -3);

  if (!xrSession) return null;

  return (
    <group ref={reticleRef} visible={false}>
      <mesh rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.042, 0.052, 32]} />
        <meshBasicMaterial color={CYAN_OST} side={DoubleSide} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} renderOrder={27}>
        <sphereGeometry args={[0.008, 16, 12]} />
        <meshBasicMaterial color="#39edff" toneMapped={false} transparent depthTest={false} depthWrite={false} />
      </mesh>
    </group>
  );
}

export const XRAssemblyViewport = memo(function XRAssemblyViewport({
  liveRole, liveConnected, liveStatusLabel, telemetryCollectorRef, remoteTelemetryRef, remoteMotionRef, mirrorMode,
  designState, foldTarget, setFoldTarget,
  onPatchDesignState,
  onSwitchDesign,
  onClearPlacedModels,
  onPresetDesk,
  actionRef,
  onPartSnapped,
  onChangeStyle,
  asset,
  boundsMeters,
  desk,
  onChangeDesk,
  placedModels,
  selectedModelId,
  onSelectModel,
  onCloneActiveToSpace,
  onDeletePlacedModel,
  onUpdateModelAnchor,
  onSnapSelectedToDesk,
  placementReport,
  selectedWorldBounds,
  materialOverride,
  partTransforms,
  onUpdatePartTransform,
  onSetPartTransforms,
  onUpdateControlPoint,
  onResetControlPoints,
  onChangeMaterial,
  controlHandles,
  surfaceScale,
  selectedHandleId,
  onSelectHandle,
  options,
  onChangeOptions,
  onChangeAnchor,
  onChangeRokid,
  onSelectPart,
  onNotify,
}: XRAssemblyViewportProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(retainProceduralMaterials, []);
  const input = useMemo(() => new SpatialInput(), []);
  const setAnchorRoot = useCallback((group: Group | null) => { input.anchor = group; }, [input]);
  const selected = placedModels.find(model => model.id === selectedModelId);
  const selectedAnchor = selected?.anchor ?? options.anchor;
  const [panelTab, setPanelTab] = useState<PanelTab>('operate');
  // Phase 1 rounds Möbius twist to whole half-turns. Accumulate fractional taps
  // until the controlled value changes, without ever displaying an unaccepted value.
  const twistTarget = useRef<number | null>(null);
  useLayoutEffect(() => { twistTarget.current = null; }, [designState.surface.type, designState.surface.twist, panelTab]);
  const [showHelp, setShowHelp] = useState(false);
  const [lastActionHint, setLastActionHint] = useState('');
  const [entryDismissed, setEntryDismissed] = useState(false);
  const [previewPanel, setPreviewPanel] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const desktopAnchor = useRef(options.anchor);

  const [resetSeq, setResetSeq] = useState(0);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraFrozen, setCameraFrozen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const [xrCap, setXrCap] = useState<WebXRCapability>({
    checked: false,
    supported: false,
    isSecureContext: true,
    isPicoBrowser: false,
    reasonZh: '正在检测 PICO 4 Ultra WebXR 透视能力…',
  });
  const [xrSession, setXrSession] = useState<XRSession | null>(null);
  const foldAction = useSpatialFold(xrSession, designState, asset.source !== 'live', foldTarget, setFoldTarget, onPatchDesignState);
  const lastAssetKeyRef = useRef(`${asset.source}:${asset.title}`);
  useEffect(() => {
    const key = `${asset.source}:${asset.title}`;
    const changed = key !== lastAssetKeyRef.current;
    lastAssetKeyRef.current = key;
    if (changed && xrSession && asset.source !== 'live') {
      input.centerAnchor?.();
    }
  }, [asset.source, asset.title, xrSession, input]);
  useLayoutEffect(() => () => {
    input.activePartGrabRef.clear();
    input.physics.clearAll();
  }, [input, asset, xrSession]);
  const [xrHasHitTest, setXrHasHitTest] = useState(false);
  const [xrLaunching, setXrLaunching] = useState(false);
  if (!xrSession) desktopAnchor.current = options.anchor;

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Probe WebXR support once on mount
  useEffect(() => {
    let alive = true;
    probeWebXRArSupport().then((cap) => {
      if (alive) setXrCap(cap);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Sync browser fullscreen state (essential for Rokid Max 2 RA301 SBS 3D projection)
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await containerRef.current?.requestFullscreen?.();
      } else {
        await document.exitFullscreen?.();
      }
    } catch {
      onNotify('当前浏览器限制自动全屏，可手动按 F11 进入全屏投影');
    }
  }, [onNotify]);

  const shortcut = useRef<SpatialInputProps['onAction']>(() => {});
  const dispatchAction = useCallback<SpatialInputProps['onAction']>((...args) => shortcut.current(...args), []);
  // Keyboard / Bluetooth clicker / Rokid Station 2 shortcuts for hands-free assembly
  useEffect(() => {
    const total = Math.max(1, asset.assemblySteps.length);
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.querySelector('dialog[open]')) return;
      if (asset.modelImport && ['ArrowRight', 'ArrowLeft', ' '].includes(e.key)) {
        if (e.key === ' ' && tag === 'BUTTON') return;
        e.preventDefault();
        if (e.key !== ' ' || !e.repeat) shortcut.current(e.key === ' ' ? 'toggle:anim' : e.key === 'ArrowRight' ? 'step:next' : 'step:prev');
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        onChangeOptions({
          currentStep: options.currentStep >= total ? 0 : options.currentStep + 1,
          focusedPartId: null,
        });
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onChangeOptions({
          currentStep: options.currentStep <= 0 ? total : options.currentStep - 1,
          focusedPartId: null,
        });
      } else if (e.key === ' ') {
        e.preventDefault();
        onChangeOptions({ animateInsertion: !options.animateInsertion });
      } else if ((e.key === 'h' || e.key === 'H') && options.viewMode === 'rokid') {
        e.preventDefault();
        onChangeRokid({ cleanProjection: !options.rokid.cleanProjection });
      } else if ((e.key === 'f' || e.key === 'F') && options.viewMode === 'rokid') {
        e.preventDefault();
        void toggleFullscreen();
      } else if (options.viewMode === 'rokid') {
        const stepMm = e.shiftKey ? 20 : 5;
        if (e.key === 'a' || e.key === 'A') onChangeAnchor({ xMm: selectedAnchor.xMm - stepMm });
        else if (e.key === 'd' || e.key === 'D') onChangeAnchor({ xMm: selectedAnchor.xMm + stepMm });
        else if (e.key === 'w' || e.key === 'W') onChangeAnchor({ zMm: selectedAnchor.zMm - stepMm });
        else if (e.key === 's' || e.key === 'S') onChangeAnchor({ zMm: selectedAnchor.zMm + stepMm });
        else if (e.key === 'q' || e.key === 'Q') onChangeAnchor({ yawDeg: Math.max(-180, selectedAnchor.yawDeg - 5) });
        else if (e.key === 'e' || e.key === 'E') onChangeAnchor({ yawDeg: Math.min(180, selectedAnchor.yawDeg + 5) });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [asset.assemblySteps.length, asset.modelImport, options, selectedAnchor, onChangeOptions, onChangeAnchor, onChangeRokid, toggleFullscreen]);

  // Manage rear/front camera stream when in 'camera' viewMode
  useEffect(() => {
    if (options.viewMode !== 'camera') {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      setCameraError(null);
      setCameraFrozen(false);
      return;
    }

    let cancelled = false;
    async function startCamera() {
      setCameraError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError('当前浏览器不支持摄像头访问（局域网非 HTTPS 环境下浏览器会禁用摄像头，请使用 HTTPS 域名或 localhost）。');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facingMode }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : '摄像头权限被拒绝或未找到设备';
          setCameraError(`无法打开摄像头：${msg}。你仍可在透明背景上继续预览，或切换回「桌面 MR 模拟」。`);
        }
      }
    }
    void startCamera();

    return () => {
      cancelled = true;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [options.viewMode, facingMode]);

  // Pause / resume video for freeze-frame alignment check
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || options.viewMode !== 'camera') return;
    if (cameraFrozen) vid.pause();
    else void vid.play().catch(() => {});
  }, [cameraFrozen, options.viewMode]);

  useEffect(() => {
    if (!xrSession) return;
    let ended = false;
    const onEnd = () => {
      ended = true;
      setXrSession(null);
      setXrHasHitTest(false);
      onChangeOptions({ viewMode: 'desktop', anchor: desktopAnchor.current });
    };
    xrSession.addEventListener('end', onEnd);
    return () => {
      xrSession.removeEventListener('end', onEnd);
      if (!ended) void xrSession.end().catch(() => {});
    };
  }, [xrSession, onChangeOptions]);

  const handleStartPicoWebXR = useCallback(async () => {
    if (xrLaunching || xrSession) return;
    setXrLaunching(true);
    try {
      const { session, hasHitTest } = await requestImmersiveArSession(containerRef.current);
      if (!mounted.current) {
        void session.end().catch(() => {});
        return;
      }
      setCollapsed(false);
      setEntryDismissed(false);
      setLastActionHint('已进入沉浸体验');
      setXrSession(session);
      setXrHasHitTest(hasHitTest);
      onChangeOptions({ viewMode: 'pico' });
      onNotify('PICO 4 Ultra 1:1 透视 MR 已启动：左摇杆平移 · 右摇杆旋转/升降 · 握柄抓取 · A/X 切步');
    } catch (err) {
      if (!mounted.current) return;
      const msg = err instanceof Error ? err.message : '无法启动 WebXR 会话';
      onNotify(`PICO 4 Ultra WebXR 启动失败：${msg}`);
    } finally {
      if (mounted.current) setXrLaunching(false);
    }
  }, [xrLaunching, xrSession, onChangeOptions, onNotify]);

  const handleExitWebXR = useCallback(async () => {
    if (!xrSession) return;
    try {
      await xrSession.end();
    } catch {
      setXrSession(null);
      setXrHasHitTest(false);
      onChangeOptions({ viewMode: 'desktop', anchor: desktopAnchor.current });
    }
  }, [xrSession, onChangeOptions]);

  const handleAnchorHitPlace = useCallback(
    (posMeters: [number, number, number], yawDeg: number) => {
      input.physics.cancelModel('active');
      onChangeAnchor({
        xMm: Math.round(posMeters[0] * 1000),
        yMm: Math.round(posMeters[1] * 1000),
        zMm: Math.round(posMeters[2] * 1000),
        yawDeg,
      });
      onNotify('已按桌面命中点更新 1:1 模型锚点');
    },
    [input, onChangeAnchor, onNotify],
  );

  const direct = !!asset.modelImport;
  // Fold poses can change generated part counts. Fit only on a layout change.
  const fitKey = asset.source === 'live' && designState.module === 'origami'
    ? designState.origami.assemblyMode ?? 'single'
    : asset.source === 'live' && designState.module === 'kirigami' ? 'kirigami'
    : direct ? asset.parts[0].geometry.uuid : asset.parts.length;
  const activeWorldBounds = useMemo(() =>
    (direct ? assemblyViewBounds(asset, boundsMeters, partTransforms) : boundsMeters.clone())
      .applyMatrix4(applyAnchorTransformToMatrix(options.anchor)), [direct, asset, boundsMeters, partTransforms, options.anchor]);
  const sceneBounds = useMemo(() => {
    if (options.viewMode !== 'desktop' && mirrorMode === 'off' && !direct) return boundsMeters;
    const scene = activeWorldBounds.clone();
    for (const model of placedModels) {
      scene.union(placedLocalBounds(model.asset).applyMatrix4(applyAnchorTransformToMatrix(model.anchor)));
    }
    if (desk.enabled) {
      const half = new Vector3(desk.widthMeters / 2, 0, desk.depthMeters / 2);
      scene.union(new Box3(half.clone().negate(), half).applyMatrix4(
        new Matrix4().makeRotationY(MathUtils.degToRad(desk.yawDeg)).setPosition(...desk.center)));
    }
    return scene;
  }, [options.viewMode, boundsMeters, activeWorldBounds, placedModels, desk, mirrorMode, direct]);
  const watchingXR = mirrorMode === 'third-person' && !!remoteTelemetryRef.current?.immersive;
  // Fit once on entry, leaving subsequent orbiting in the teacher's hands.
  const spectatorBounds = () => {
    const sample = remoteTelemetryRef.current;
    if (!watchingXR || !sample) return sceneBounds;
    const box = sample.anchor ? boundsMeters.clone().applyMatrix4(applyAnchorTransformToMatrix(sample.anchor))
      : sceneBounds.clone();
    return box.expandByPoint(new Vector3(...sample.headPosition)).expandByScalar(0.09);
  };
  const shadowCenter = useMemo(() => desk.enabled ? desk.center
    : selectedWorldBounds.getCenter(new Vector3()).toArray(), [desk, selectedWorldBounds]);
  const [framingPreview, setFramingPreview] = useState<DeskFramingPreview | null>(null);
  const firstCorner = useRef<{ point: XRDeskSurface['center']; yaw: number; dragged: boolean } | null>(null);
  const lastPreview = useRef(0);
  const framing = options.toolMode === 'frame-desk';
  const cancelFrame = useCallback(() => {
    firstCorner.current = null;
    input.framingSource = null;
    setFramingPreview(null);
  }, [input]);
  useLayoutEffect(cancelFrame, [cancelFrame, framing, xrSession, options.viewMode]);
  const onDeskPoint = useCallback<SpatialInputProps['onDeskPoint']>((phase, point, source, yaw = 0) => {
    if (!framing) return;
    const first = firstCorner.current;
    if (phase === 'cancel') return cancelFrame();
    if (!first) {
      if (phase !== 'press') return;
      input.framingSource = source ?? null;
      firstCorner.current = { point, yaw, dragged: false };
      lastPreview.current = performance.now();
      setFramingPreview({ cornerA: point, cornerB: point, yawDeg: yaw });
      return;
    }
    if ((source ?? null) !== input.framingSource) return;
    const [x, y, z] = first.point;
    if (Math.hypot(point[0] - x, point[1] - y, point[2] - z) > 0.08) first.dragged = true;
    if (phase === 'preview') {
      const now = performance.now();
      if (now - lastPreview.current < 50) return;
      if (framingPreview && point.every((v, i) => Math.abs(v - framingPreview.cornerB[i]) < 0.001)) return;
      lastPreview.current = now;
      setFramingPreview({ cornerA: first.point, cornerB: point, yawDeg: first.yaw });
      return;
    }
    // A short first trigger tap leaves A locked for a second press. Desktop uses drag only.
    if (phase === 'release' && source && !first.dragged) return;
    const surface = computeDeskFromTwoCorners(first.point, point, first.yaw);
    onChangeDesk({ ...surface, showShadow: desk.showShadow });
    setLastActionHint('已框定桌面');
    cancelFrame();
    onChangeOptions({ toolMode: 'move-model' });
  }, [framing, input, cancelFrame, framingPreview, desk.showShadow, onChangeDesk, onChangeOptions]);

  const checkedSet = useMemo(() => new Set(options.checkedPartIds), [options.checkedPartIds]);
  const totalSteps = Math.max(1, asset.assemblySteps.length);
  const activeStepInfo =
    options.currentStep > 0
      ? asset.assemblySteps.find((s) => s.step === options.currentStep) ?? asset.assemblySteps[0]
      : null;

  const canSculpt = controlHandles.length > 0;
  const looseCount = Object.keys(partTransforms).length;
  const lastLooseCount = useRef(looseCount);
  useLayoutEffect(() => {
    // On the receiving screen there is no button click to trigger a fit.
    if (direct && looseCount !== lastLooseCount.current && (looseCount === asset.parts.length || !looseCount)) {
      setResetSeq(s => s + 1);
    }
    lastLooseCount.current = looseCount;
  }, [direct, looseCount, asset.parts.length]);
  const focusedId = options.focusedPartId;
  const selectedPart = focusedId ? asset.parts.find(p => p.id === focusedId) : null;
  const focusedLoose = !!focusedId && Object.prototype.hasOwnProperty.call(partTransforms, focusedId);
  const onAction = (action: string, tipY?: number, gamepad?: XRInputSource['gamepad']) => {
    const step = options.currentStep;
    const go = (currentStep: number) => {
      setLastActionHint(currentStep ? `已切换到第 ${currentStep} 步` : '已切换到总览');
      onChangeOptions({ currentStep, focusedPartId: null });
    };
    if (action.startsWith('origami:fold:')) {
      foldAction(action);
      return;
    }
    if (direct && (action === 'step:prev' || action === 'step:next')) {
      const index = asset.parts.findIndex(p => p.id === focusedId);
      const count = asset.parts.length;
      const next = action === 'step:next' ? (index + 1) % count : ((index < 0 ? 0 : index) + count - 1) % count;
      onSelectModel('active');
      onChangeOptions({ toolMode: 'grab-part', focusedPartId: asset.parts[next].id });
      setLastActionHint(asset.parts[next].label);
      return;
    }
    if (direct && action === 'cycle:explode') action = 'parts:separate';
    if (direct && action === 'toggle:anim') {
      if (!focusedId) { setLastActionHint('请先点选一件零件'); return; }
      if (asset.parts.length === 1 && !focusedLoose) return;
      action = 'part:toggle:' + focusedId;
    }
    if (direct && (action === 'parts:separate' || action.startsWith('part:toggle:'))) {
      const all = action === 'parts:separate';
      const id = action.slice('part:toggle:'.length);
      const returning = !all && Object.prototype.hasOwnProperty.call(partTransforms, id);
      if ((all && asset.parts.length < 2) || (!all && !asset.parts.some(p => p.id === id))) return;
      onSelectModel('active');
      onChangeOptions({ toolMode: 'grab-part', currentStep: 0,
        explodedFactor: 0, animateInsertion: false, focusedPartId: all || returning ? null : id });
      for (const [key] of input.partPivots) {
        if (!all && key !== id) continue;
        input.activePartGrabRef.delete(key);
        input.physics.cancelPart(key);
      }
      if (returning) {
        const pivot = input.partPivots.get(id);
        const onCommit = (partId: string, pose: XRPartTransform) => {
          onUpdatePartTransform(partId, pose);
          onPartSnapped(partId);
        };
        if (pivot) input.physics.snapPartHome({ partId: id, pivot, startPos: pivot.position,
          startQuat: pivot.quaternion, onCommit, gamepad });
        else onCommit(id, { position: [0, 0, 0], quaternion: [0, 0, 0, 1] });
        setLastActionHint('零件已装回');
      } else {
        const slots = disassemblySlots(asset, boundsMeters);
        onSetPartTransforms(all ? slots : { ...partTransforms, [id]: slots[id] });
        if (!all || looseCount === asset.parts.length) setResetSeq(s => s + 1);
        setLastActionHint(all ? '已拆开全部零件' : '已取下零件');
      }
      return;
    }
    switch (action) {
      case 'panel:toggle': setCollapsed(v => !v); break;
      case 'panel:help': setCollapsed(false); setShowHelp(v => !v); break;
      case 'tab:look':
      case 'tab:operate':
      case 'tab:params':
      case 'tab:models':
      case 'tab:desk':
        setPanelTab(action.slice(4) as PanelTab);
        setShowHelp(false);
        break;
      case 'desk:snap':
        input.physics.cancelModel(selectedModelId);
        onSnapSelectedToDesk();
        setLastActionHint('已落到桌面');
        break;
      case 'desk:physics':
        setLastActionHint(options.enableDeskPhysics ? '已关闭桌面重力' : '已开启桌面重力');
        onChangeOptions({ enableDeskPhysics: !options.enableDeskPhysics });
        break;
      case 'parts:scatter': {
        if (!input.anchor || asset.parts.length < 2) break;
        const surface = desk.enabled ? desk : onPresetDesk();
        input.activePartGrabRef.clear();
        onSelectModel('active');
        onChangeOptions({ toolMode: 'grab-part', focusedPartId: null,
          explodedFactor: 0, animateInsertion: false });
        const count = input.physics.scatterPartsToDesk({
          parts: asset.parts, unitScale: asset.unitScale, anchorGroup: input.anchor, anchorScale: input.anchor.scale.x,
          surface, partPivots: input.partPivots, onCommit: onUpdatePartTransform, currentStep: step, gamepad,
        });
        setLastActionHint(count ? '零件已散落到桌面' : '没有可散落的零件');
        onNotify(count ? '零件已散落到桌面：抓起靠近虚影即可磁吸拼接' : '当前模型没有可散落的零件');
        break;
      }
      case 'desk:preset': onPresetDesk(); setLastActionHint('已设置默认桌面'); break;
      case 'desk:clear':
        onChangeDesk({ ...desk, enabled: false });
        if (framing) onChangeOptions({ toolMode: 'move-model' });
        break;
      case 'desk:touch-height': {
        const y = tipY ?? options.anchor.yMm * 0.001;
        const nextDesk = !desk.enabled
          ? onPresetDesk(y)
          : { ...desk, center: [desk.center[0], y, desk.center[2]] as XRDeskSurface['center'] };
        if (desk.enabled) {
          onChangeDesk(nextDesk);
          if (framing) onChangeOptions({ toolMode: 'move-model' });
        }
        input.physics.cancelModel(selectedModelId);
        const local = selected ? placedLocalBounds(selected.asset) : boundsMeters;
        const report = evaluateDeskPlacement(local, selectedAnchor, nextDesk);
        onUpdateModelAnchor(selectedModelId, { yMm: report.snapYMm });
        setLastActionHint('已按手柄定高并落桌');
        break;
      }
      case 'desk:shadow': onChangeDesk({ ...desk, showShadow: !desk.showShadow }); break;
      case 'desk:y-':
      case 'desk:y+': {
        const [x, y, z] = desk.center;
        onChangeDesk({ ...desk, center: [x, y + (action.endsWith('+') ? 0.005 : -0.005), z] });
        break;
      }
      case 'desk:w-':
      case 'desk:w+':
      case 'desk:d-':
      case 'desk:d+': {
        const key = action[5] === 'w' ? 'widthMeters' : 'depthMeters';
        onChangeDesk({ ...desk, [key]: MathUtils.clamp(desk[key] + (action.endsWith('+') ? 0.1 : -0.1), 0.18, 2.5) });
        break;
      }
      case 'model:scale-lock':
        onUpdateModelAnchor(selectedModelId, { lockRealScale: !selectedAnchor.lockRealScale, scale: 1 });
        break;
      case 'model:clone': onCloneActiveToSpace(); break;
      case 'model:delete': if (selected) onDeletePlacedModel(selectedModelId); break;
      case 'model:clear': onClearPlacedModels(); break;
      case 'rotate:yaw-':
      case 'rotate:yaw+':
      case 'rotate:level':
      case 'rotate:free': onUpdateModelAnchor(selectedModelId, rotationPatch(selectedAnchor, action.slice(7))); break;
      case 'origami:mode:single':
      case 'origami:mode:surface':
      case 'origami:mode:toggle': {
        if (designState.module !== 'origami' || asset.source !== 'live') break;
        const surface = action === 'origami:mode:toggle'
          ? designState.origami.assemblyMode !== 'surface' : action === 'origami:mode:surface';
        const label = surface ? '曲面折纸' : '单片折纸';
        onSwitchDesign({ origami: { assemblyMode: surface ? 'surface' : 'single' } }, label);
        setLastActionHint('已切换：' + label);
        break;
      }
      case 'toggle:control-points':
      case 'mode:sculpt': {
        if (asset.source !== 'live') {
          const hint = '导入的静态模型不支持参数操控点，请切回实时设计';
          setLastActionHint(hint);
          onNotify(hint);
          break;
        }
        if (action === 'toggle:control-points' && options.showControlPoints) {
          input.livePoints.clear();
          onChangeOptions({ showControlPoints: false, ...(options.toolMode === 'sculpt' && { toolMode: 'move-model' }) });
          setLastActionHint('操控点已关闭');
          break;
        }
        onSelectModel('active');
        if (!canSculpt) {
          const patch = buildEnableControlPointsPatch(designState);
          const label = patch.module === 'selfLock' ? '自锁曲面' : '曲面形态';
          onSwitchDesign(patch, label + '，已开启操控点，拖拉青色球体即可变形');
        }
        onChangeOptions({ showControlPoints: true, toolMode: action === 'mode:sculpt' ? 'sculpt'
          : framing ? 'move-model' : options.toolMode });
        setLastActionHint(canSculpt ? '拖拉青色球体即可变形' : '已切换至曲面，拖拉青色球体即可变形');
        break;
      }
      case 'mode:grab-part':
      case 'mode:frame-desk':
      case 'mode:move-model': {
        const toolMode = action.slice(5) as XRAssemblyOptions['toolMode'];
        onChangeOptions({ toolMode, ...(toolMode === 'frame-desk' && { showControlPoints: false }) });
        setLastActionHint('已切换：' + liveToolLabels[toolMode]);
        break;
      }
      case 'step:prev': go(step <= 0 ? totalSteps : step - 1); break;
      case 'step:next': go(step >= totalSteps ? 0 : step + 1); break;
      case 'step:overview': go(step ? 0 : 1); break;
      case 'toggle:anim':
        setLastActionHint(options.animateInsertion ? '已关闭插接演示' : '已开启插接演示');
        onChangeOptions({ animateInsertion: !options.animateInsertion });
        break;
      case 'cycle:explode': {
        const f = options.explodedFactor;
        const explodedFactor = f < 0.2 ? 0.45 : f < 0.7 ? 0.9 : 0;
        setLastActionHint(`爆炸展开 ${Math.round(explodedFactor * 100)}%`);
        onChangeOptions({ explodedFactor });
        break;
      }
      case 'reset:parts':
        input.activePartGrabRef.clear();
        for (const [id, pivot] of input.partPivots) {
          input.physics.cancelPart(id);
          pivot.position.setScalar(0);
          pivot.quaternion.identity();
        }
        onSetPartTransforms({});
        onChangeOptions({ explodedFactor: 0, animateInsertion: false, focusedPartId: null, currentStep: 0 });
        if (direct && !looseCount) setResetSeq(s => s + 1);
        setLastActionHint('零件已归位');
        break;
      case 'reset:sculpt':
        input.livePoints.clear();
        if (canSculpt) onResetControlPoints();
        break;
      case 'reset:anchor':
        setLastActionHint('已将模型拉回眼前');
        input.physics.cancelModel(selectedModelId);
        if (xrSession) input.centerAnchor?.();
        else {
          onChangeAnchor({ xMm: 0, yMm: 0, zMm: 0, yawDeg: 0, pitchDeg: 0, rollDeg: 0 });
          setResetSeq(v => v + 1);
        }
        break;
      case 'xr:exit': void handleExitWebXR(); break;
      default:
        if (action.startsWith('model:select:')) onSelectModel(action.slice(13));
        if (action.startsWith('style:')) onChangeStyle(action.slice(6) as XRAssemblyOptions['overlayStyle']);
        if (action.startsWith('design:')) {
          setLastActionHint('已调整造型参数');
          const [, kind, key, direction] = action.split(':');
          const mod = modules.find(([id]) => id === key);
          const surface = surfaces.find(([id]) => id === key);
          const param = parameters.find(p => p.key === key);
          if (kind === 'mod' && mod) {
            const label = mod[0] === 'origami' ? '折纸成型' : mod[1];
            onSwitchDesign(buildModuleSwitchPatch(designState, mod[0]), label);
            setLastActionHint('已切换：' + label);
          }
          if (kind === 'surf' && surface) {
            onSwitchDesign(buildSurfaceSwitchPatch(designState, surface[0]), surface[1]);
            setLastActionHint('已切换：' + surface[1]);
          }
          if (kind === 'param' && param) {
            const value = parameterValue(designState, param.key);
            const delta = direction === '+' ? param.step : -param.step;
            const integerTwist = param.key === 'twist' && designState.surface.type === 'mobius';
            const next = (integerTwist ? twistTarget.current ?? value : value) + delta;
            if (integerTwist) twistTarget.current = next;
            onPatchDesignState(parameterPatch(param, next));
          }
        }
        if (action.startsWith('material:')) {
          const id = action.slice(9) as MaterialId;
          onChangeMaterial(id);
          setLastActionHint('材质：' + MATERIAL_PRESETS[id].nameZh);
        }
    }
  };
  useLayoutEffect(() => { shortcut.current = onAction; });
  useImperativeHandle(actionRef, () => dispatchAction, [dispatchAction]);
  const interaction = useMemo<SpatialInputProps>(() => ({ input, options, isImmersive: !!xrSession,
    snapRadius: direct ? Math.min(xrSession ? 0.045 : Infinity, boundsMeters.getSize(new Vector3()).length()
      * (options.anchor.lockRealScale ? 1 : options.anchor.scale) * 0.065) : undefined,
    assetParts: asset.parts, unitScale: asset.unitScale, onPartSnapped, controlHandles, surfaceScale, onAction: dispatchAction, onSelectPart, onSelectModel,
    desk, boundsMeters, placedModels, selectedModelId, onUpdateModelAnchor, onDeskPoint,
    onSelectHandle, onUpdatePartTransform, onUpdateControlPoint,
  }), [input, options, xrSession, direct, boundsMeters, asset, onPartSnapped, controlHandles, surfaceScale,
    dispatchAction, onSelectPart, onSelectModel, desk, placedModels, selectedModelId, onUpdateModelAnchor,
    onDeskPoint, onSelectHandle, onUpdatePartTransform, onUpdateControlPoint]);

  const selectedStability = (selected?.asset ?? asset).stability;
  const effectiveScale = options.anchor.lockRealScale ? 1 : options.anchor.scale;
  const isRokidMode = options.viewMode === 'rokid';
  const isRokidStereo = isRokidMode && options.rokid.displayMode !== 'ost-2d';
  const isCleanRokid = isRokidMode && options.rokid.cleanProjection;
  const isTransparentMode = options.viewMode === 'camera' || Boolean(xrSession);
  const shadows = (desk.enabled ? desk.showShadow : options.viewMode === 'desktop' && !xrSession)
    && (options.overlayStyle === 'solid' || placedModels.some(model => model.overlayStyle === 'solid'));

  const badgeScale = useMemo(() => {
    const diag = boundsMeters.getSize(new Vector3()).length();
    return Math.max(0.01, Math.min(0.02, diag * 0.068));
  }, [boundsMeters]);

  const hudPosition = useMemo<[number, number, number]>(() => {
    const center = boundsMeters.getCenter(new Vector3());
    const topY = boundsMeters.max.y;
    return [center.x, topY + 0.12, boundsMeters.min.z - 0.04];
  }, [boundsMeters]);

  return (
    <div
      ref={containerRef}
      className="relative flex h-full w-full flex-1 flex-col overflow-hidden select-none"
      style={{
        backgroundColor: isTransparentMode
          ? 'transparent'
          : isRokidMode
            ? '#000000'
            : options.darkStudioBackdrop
              ? '#14161A'
              : '#F7F7F5',
      }}
    >
      {/* Live Camera AR Passthrough Video Layer */}
      {options.viewMode === 'camera' && (
        <video
          ref={videoRef}
          playsInline
          autoPlay
          muted
          className="pointer-events-none absolute inset-0 h-full w-full object-cover"
        />
      )}

      {/* Main 1:1 Meter-Scale 3D / AR / WebXR / Rokid SBS Canvas */}
      <div className="absolute inset-0">
        <Canvas
          shadows={shadows}
          camera={{ fov: 42, near: 0.005, far: 40, position: [0.35, 0.28, 0.42] }}
          dpr={[1, 1.5]}
          gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
        >
          <PhysicsTicker input={input} />
          <PhysicsRipples3D input={input} />
          <WebXRBridge
            input={input}
            toolMode={options.toolMode}
            xrResolutionScale={options.xrResolutionScale}
            transparentBg={isTransparentMode}
            pureBlackOst={isRokidMode}
            darkStudioBackdrop={options.darkStudioBackdrop}
            xrSession={xrSession}
            hasHitTest={xrHasHitTest}
            onAnchorHitPlace={handleAnchorHitPlace}
          />

          {!xrSession && mirrorMode !== 'first-person' && <DesktopSpatialInput {...interaction} />}
          {!xrSession && liveRole === 'host' && <>
            <PicoLiveMirror3D telemetryRef={remoteTelemetryRef} mirrorMode={mirrorMode} />
            <LiveAnchor input={input} motion={remoteMotionRef} saved={options.anchor} />
          </>}

          {(xrSession || (previewPanel && options.viewMode === 'desktop')) && (
            <SpatialControlPanel3D key={xrSession ? 'immersive' : 'preview'} input={input}
              options={options} material={selected ? selected.materialId ?? selected.asset.material.id : materialOverride ?? asset.material.id}
              foldPlaying={foldTarget === 'play' || foldTarget === 'remote'}
              showHelp={showHelp} liveConnected={liveConnected} lastActionHint={lastActionHint}
              liveStatusLabel={lastActionHint && liveConnected ? '● 实时同步 · ' + lastActionHint : liveStatusLabel}
              total={totalSteps} panelTab={panelTab} designState={designState} imported={asset.source !== 'live'}
              desk={desk} placementReport={placementReport} placedModels={placedModels}
              selectedModelId={selectedModelId} framingStarted={!!framingPreview}
              direct={direct} canScatter={asset.parts.length > 1} moved={looseCount} immersive={!!xrSession}
              canSculpt={canSculpt} collapsed={collapsed} />
          )}

          {/* Rokid Max 2 (RA301) Side-by-Side 3D Stereo Renderer (Half-SBS 2s / Full-SBS 8s) */}
          {isRokidStereo && (
            <RokidStereoRenderer
              displayMode={options.rokid.displayMode as 'sbs-half' | 'sbs-full'}
              ipdMm={options.rokid.ipdMm}
              convergenceMeters={options.rokid.convergenceMeters}
            />
          )}

          <StageLighting shadows={shadows} shadowCenter={shadowCenter} />
          <DeskSurface3D desk={desk} placementReport={placementReport} selectedWorldBounds={selectedWorldBounds}
            framingPreview={framingPreview} />
          {placedModels.map(model => (
            <XRPlacedModelGroup shadows={shadows} key={model.id} model={model} selected={selectedModelId === model.id}
              viewMode={options.viewMode} rokid={options.rokid} darkStudioBackdrop={options.darkStudioBackdrop} input={input} />
          ))}
          <XRCameraRig
            boundsMeters={spectatorBounds()}
            assetKey={`${asset.source}:${asset.designState?.module ?? 'glb'}:${fitKey}:${placedModels.length}:${desk.enabled}:${watchingXR}`}
            resetSeq={resetSeq}
            disabled={Boolean(xrSession) || mirrorMode === 'first-person'}
            isRokidMode={isRokidMode}
          />

        {/* Desktop Metric Cutting-Mat Studio Grid (Hidden in Camera AR, PICO WebXR, and Rokid pure-black OST) */}
        {!isTransparentMode && !isRokidMode && (
          <>
            <Grid
              position={[0, -0.0004, 0]}
              args={[2.4, 2.4]}
              cellSize={0.01}
              cellThickness={0.5}
              cellColor={options.darkStudioBackdrop ? '#262A33' : '#DCDCD6'}
              sectionSize={0.05}
              sectionThickness={1}
              sectionColor={options.darkStudioBackdrop ? '#384052' : '#BEBEB7'}
              fadeDistance={1.6}
              fadeStrength={1.2}
            />
            {shadows && !desk.enabled && !framingPreview && (
              <mesh receiveShadow rotation-x={-Math.PI / 2} position-y={-0.0002}>
                <planeGeometry args={[2.4, 2.4]} />
                <shadowMaterial transparent depthWrite={false} opacity={options.darkStudioBackdrop ? 0.35 : 0.24} />
              </mesh>
            )}
          </>
        )}

        {/* 1:1 Real-World Anchor Root */}
        <group
          ref={setAnchorRoot}
          name="xr-anchor-root"
          position={[
            options.anchor.xMm * 0.001,
            options.anchor.yMm * 0.001,
            options.anchor.zMm * 0.001,
          ]}
          rotation={anchorRotation(options.anchor)}
          scale={effectiveScale}
        >
          {options.showFootprintRuler && (
            <FootprintRuler asset={asset} showStabilityMarker={options.showStabilityMarker} />
          )}

          {/* Native 3D Floating Spatial HUD inside PICO 4 Ultra immersive-ar */}
          {xrSession && (
            <SpatialHUD3D
              input={input}
              stepNumber={options.currentStep}
              totalSteps={totalSteps}
              stepInfo={direct ? { step: 0, title: selectedPart?.label ?? `已就位 ${asset.parts.length - looseCount} / ${asset.parts.length} 件`,
                partIds: [], description: '' } : activeStepInfo}
              position={hudPosition}
            />
          )}

          {options.showControlPoints && controlHandles.map(handle => (
            <SpatialControlHandle key={handle.id} handle={handle} input={input}
              surfaceScale={surfaceScale} selected={selectedHandleId === handle.id} />
          ))}

          {asset.parts.map((part, idx) => (
            <XRPartMesh
              key={part.id}
              part={part}
              index={idx}
              unitScale={asset.unitScale}
              badgeScale={badgeScale}
              materialSummary={asset.material}
              materialOverride={materialOverride}
              remoteMotionRef={xrSession ? undefined : remoteMotionRef}
              transform={Object.prototype.hasOwnProperty.call(partTransforms, part.id) ? partTransforms[part.id] : undefined}
              options={options}
              shadows={shadows}
              isChecked={checkedSet.has(part.id)}
              input={input}
            />
          ))}
        </group>
        {xrSession
          ? <PicoXRInteractionRig {...interaction} xrSession={xrSession} telemetryCollectorRef={telemetryCollectorRef}
              panelTab={panelTab} lastAction={lastActionHint} />
          : telemetryCollectorRef && <PreviewTelemetry collector={telemetryCollectorRef} options={options}
              desk={desk} partTransforms={partTransforms} panelTab={panelTab} lastAction={lastActionHint} />}
        </Canvas>
      </div>

      {/* Subtle center divider cue while configuring Rokid SBS (hidden in Clean Projection) */}
      {isRokidStereo && !isCleanRokid && (
        <div className="pointer-events-none absolute inset-y-0 left-1/2 z-10 w-px -translate-x-1/2 border-l border-dashed border-sky-400/35" />
      )}

      {/* Clean Projection Minimal Exit Chip for Rokid Max 2 */}
      {isCleanRokid && (
        <div className="pointer-events-auto absolute right-3 top-3 z-30 flex items-center gap-2 opacity-40 transition hover:opacity-100">
          <span className="rounded bg-black/80 px-2 py-1 font-mono text-[10px] text-sky-300">
            STEP {options.currentStep || 'ALL'}/{totalSteps} · ←/→切步 · 空格动效
          </span>
          <button
            type="button"
            onClick={() => onChangeRokid({ cleanProjection: false })}
            className="inline-flex items-center gap-1 rounded border border-sky-400/50 bg-black/85 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-950"
          >
            <Eye className="h-3.5 w-3.5" />
            显示界面 (H)
          </button>
        </div>
      )}

      {/* Top Mode Switcher Pill Bar */}
      {!isCleanRokid && (
        <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex flex-wrap items-center justify-between gap-2">
          <div className="pointer-events-auto inline-flex flex-wrap items-center rounded-md border border-swiss-line bg-white/95 p-0.5 shadow-sm backdrop-blur">
            <button
              type="button"
              onClick={() => {
                if (xrSession) void handleExitWebXR();
                onChangeOptions({ viewMode: 'desktop' });
              }}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-semibold transition ${
                options.viewMode === 'desktop'
                  ? 'bg-swiss-cobalt text-white'
                  : 'text-swiss-ink hover:bg-swiss-subtle'
              }`}
            >
              <Monitor className="h-3.5 w-3.5" />
              桌面模拟
            </button>
            <button
              type="button"
              onClick={() => {
                if (xrSession) void handleExitWebXR();
                onChangeOptions({ viewMode: 'camera' });
              }}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-semibold transition ${
                options.viewMode === 'camera'
                  ? 'bg-swiss-cobalt text-white'
                  : 'text-swiss-ink hover:bg-swiss-subtle'
              }`}
            >
              <Camera className="h-3.5 w-3.5" />
              摄像头 AR
            </button>
            <button
              type="button"
              onClick={() => {
                if (xrSession) void handleExitWebXR();
                else if (xrCap.supported) void handleStartPicoWebXR();
                else onChangeOptions({ viewMode: 'pico' });
              }}
              disabled={xrLaunching}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-semibold transition ${
                options.viewMode === 'pico' || xrSession
                  ? 'bg-swiss-cobalt text-white'
                  : 'text-swiss-ink hover:bg-swiss-subtle'
              }`}
              title="PICO 4 Ultra 原生 WebXR 彩色透视 + 6DoF 手柄操控"
            >
              <Glasses className="h-3.5 w-3.5" />
              {xrSession ? '退出 PICO MR' : xrLaunching ? '启动中…' : 'PICO 4 Ultra'}
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  xrSession ? 'bg-emerald-400' : xrCap.supported ? 'bg-emerald-500' : 'bg-amber-400'
                }`}
              />
            </button>
            <button
              type="button"
              onClick={() => {
                if (xrSession) void handleExitWebXR();
                onChangeOptions({ viewMode: 'rokid', overlayStyle: 'hologram' });
                onNotify('已切换 Rokid Max 2 (RA301) 光学透视纯黑底模式：纯黑透明，长按亮度键 2s/8s 可切 3D SBS');
              }}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-semibold transition ${
                isRokidMode
                  ? 'bg-[#0284C7] text-white'
                  : 'text-swiss-ink hover:bg-swiss-subtle'
              }`}
              title="Rokid Max 2 (RA301) Birdbath Micro-OLED 纯黑透明全息 + 3D SBS 立体分屏"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Rokid Max 2
            </button>
          </div>

          {/* Right Quick Actions & Dimensions */}
          <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
            {desk.enabled && (
              <button type="button" onClick={onSnapSelectedToDesk}
                title={`${placementReport.detailZh} · 点击吸附到桌面`}
                className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold shadow-sm ${
                  placementReport.status === 'grounded' ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                  : placementReport.status === 'penetrating' ? 'border-red-300 bg-red-50 text-red-800'
                  : 'border-amber-300 bg-amber-50 text-amber-900'}`}>
                {placementReport.labelZh}
              </button>
            )}
            {framing && (
              <span className="rounded bg-sky-950 px-2 py-1 text-[11px] font-semibold text-sky-100">
                {framingPreview ? '选取对角 B' : '选取桌角 A'}
              </span>
            )}
            {isRokidMode && (
              <div className="inline-flex items-center rounded-md border border-sky-500/40 bg-black/85 p-0.5 text-[11px] text-white shadow-sm backdrop-blur">
                {(
                  [
                    { id: 'ost-2d', label: '2D 透视' },
                    { id: 'sbs-half', label: 'Half-SBS (2s)' },
                    { id: 'sbs-full', label: 'Full-SBS (8s)' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onChangeRokid({ displayMode: m.id })}
                    className={`rounded px-2 py-1 font-semibold transition ${
                      options.rokid.displayMode === m.id
                        ? 'bg-sky-500 text-black'
                        : 'text-sky-200 hover:bg-white/10'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => void toggleFullscreen()}
                  className="ml-1 inline-flex items-center gap-1 rounded px-2 py-1 font-semibold text-sky-200 hover:bg-white/10"
                  title="全屏投影到 Rokid Max 2（快捷键 F）"
                >
                  {isFullscreen ? <Minimize2 className="h-3 w-3" /> : <Maximize2 className="h-3 w-3" />}
                  {isFullscreen ? '退全屏' : '全屏'}
                </button>
                <button
                  type="button"
                  onClick={() => onChangeRokid({ cleanProjection: true })}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 font-semibold text-sky-200 hover:bg-white/10"
                  title="隐藏全部按钮，仅留纯黑底全息零件（快捷键 H）"
                >
                  <EyeOff className="h-3 w-3" />
                  纯净
                </button>
              </div>
            )}

            {!xrSession && options.viewMode === 'desktop' && (
              <button type="button" aria-pressed={previewPanel}
                onClick={() => { setPreviewPanel(v => !v); setCollapsed(false); }}
                className={`rounded border px-2.5 py-1.5 text-xs font-semibold shadow-sm ${previewPanel
                  ? 'border-swiss-cobalt bg-swiss-cobalt text-white'
                  : 'border-swiss-line bg-white text-swiss-ink hover:border-swiss-cobalt'}`}>
                空间面板
              </button>
            )}
            {!isRokidMode && (
              <span className="rounded border border-swiss-line bg-white/95 px-2.5 py-1.5 font-mono text-[11px] font-semibold text-swiss-ink shadow-sm backdrop-blur">
                {selectedAnchor.lockRealScale ? '1:1 实尺' : `${Math.round(selectedAnchor.scale * 100)}% 比例`}
                {selectedStability
                  ? ` · ${Math.round(selectedStability.boundingBoxMm[0])}×${Math.round(selectedStability.boundingBoxMm[1])}×${Math.round(selectedStability.boundingBoxMm[2])} mm`
                  : ''}
              </span>
            )}

            {options.viewMode === 'camera' && (
              <>
                <button
                  type="button"
                  onClick={() => setCameraFrozen((v) => !v)}
                  className={`inline-flex h-8 items-center gap-1 rounded border px-2.5 text-xs font-semibold shadow-sm backdrop-blur ${
                    cameraFrozen
                      ? 'border-swiss-cobalt bg-swiss-cobalt text-white'
                      : 'border-swiss-line bg-white/95 text-swiss-ink hover:border-swiss-cobalt'
                  }`}
                  title="冻结背景画面便于精确比对"
                >
                  <Snowflake className="h-3.5 w-3.5" />
                  {cameraFrozen ? '已冻结' : '冻结画面'}
                </button>
                <button
                  type="button"
                  onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
                  className="inline-flex h-8 items-center gap-1 rounded border border-swiss-line bg-white/95 px-2.5 text-xs font-semibold text-swiss-ink shadow-sm backdrop-blur hover:border-swiss-cobalt"
                  title="切换前后摄像头"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  切换镜头
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Camera Error Banner */}
      {options.viewMode === 'camera' && cameraError && (
        <div className="pointer-events-auto absolute left-1/2 top-16 z-20 w-[92%] max-w-md -translate-x-1/2 rounded border border-amber-300 bg-white/95 p-3 text-xs shadow-lg backdrop-blur">
          <div className="flex items-start gap-2 text-amber-900">
            <CameraOff className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div className="space-y-1.5">
              <p className="font-semibold">摄像头 AR 未就绪</p>
              <p className="leading-relaxed text-swiss-muted">{cameraError}</p>
            </div>
          </div>
        </div>
      )}

      {liveRole === 'headset' && !xrSession && !entryDismissed && (
        <div className="fixed inset-0 z-50 grid place-items-center overflow-auto bg-slate-950/75 p-4 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-label="进入 PICO 沉浸体验"
            className="w-full max-w-2xl rounded-3xl border border-sky-300/40 bg-slate-950 p-6 text-center text-white shadow-2xl sm:p-10">
            <Glasses className="mx-auto mb-5 h-14 w-14 text-sky-300" />
            <div className={`inline-block rounded-full px-4 py-2 font-bold ${liveConnected
              ? 'bg-emerald-400/15 text-emerald-300' : 'bg-amber-400/15 text-amber-200'}`}>
              {liveConnected ? '● 与电脑实时同步中' : liveStatusLabel || '正在连接电脑工作台…'}
            </div>
            <h2 className="my-6 break-words text-xl font-bold leading-relaxed">
              {liveConnected && '已连接电脑工作台 · '}当前模型：{asset.title}
            </h2>
            <button type="button" disabled={xrLaunching} onClick={() => void handleStartPicoWebXR()}
              className="w-full rounded-2xl bg-sky-300 px-4 py-6 text-xl font-bold text-slate-950 hover:bg-sky-200 sm:text-2xl">
              {xrLaunching ? '正在启动…' : '进入 PICO 沉浸体验 (1:1 彩色透视)'}
            </button>
            <button type="button" onClick={() => { setEntryDismissed(true); onChangeOptions({ viewMode: 'desktop' }); }}
              className="my-4 rounded-xl border border-white/35 px-10 py-4 text-lg font-semibold hover:bg-white/10">
              先在平面预览
            </button>
            <p className="text-slate-300">进入后点击菜单右上角「? 帮助」可随时查看手柄按键</p>
            {!xrCap.isSecureContext && <p className="mt-3 text-amber-200">沉浸体验需要 USB 直连或 HTTPS 安全网址。</p>}
          </div>
        </div>
      )}

      {/* PICO 4 Ultra Readiness Info Card */}
      {options.viewMode === 'pico' && !xrSession && (liveRole !== 'headset' || entryDismissed) && (
        <div className="pointer-events-auto absolute left-1/2 top-16 z-20 w-[92%] max-w-md -translate-x-1/2 rounded border border-swiss-cobalt/35 bg-white/95 p-4 text-xs shadow-xl backdrop-blur">
          <div className="flex items-start gap-2.5">
            <Glasses className="mt-0.5 h-5 w-5 shrink-0 text-swiss-cobalt" />
            <div className="space-y-2">
              <p className="font-bold text-swiss-ink">PICO 4 Ultra · WebXR 1:1 彩色透视</p>
              <p className="leading-relaxed text-swiss-muted">{xrCap.reasonZh}</p>
              <div className="rounded border border-swiss-line bg-swiss-paper p-2 text-[11px] leading-relaxed text-swiss-ink">
                <strong>手柄快捷键（已内置 3D 空间 HUD）：</strong>
                左摇杆平移 · 右摇杆旋转/升降 · 握柄抓取定位 · {direct ? 'A / X 选件 · B 取下或装回 · Y 全部拆开' : '右手 A 下一步 · 左手 X 上一步 · B 动效 · Y 爆炸'}
              </div>
              <div className="flex flex-wrap gap-2 pt-1">
                {xrCap.supported && (
                  <button
                    type="button"
                    onClick={() => void handleStartPicoWebXR()}
                    className="rounded bg-swiss-cobalt px-3 py-1.5 text-xs font-semibold text-white hover:bg-swiss-cobaltHover"
                  >
                    启动 PICO 4 Ultra 透视 MR
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onChangeOptions({ viewMode: 'rokid', overlayStyle: 'hologram' })}
                  className="rounded border border-sky-400 bg-sky-50 px-2.5 py-1.5 text-xs font-semibold text-sky-900 hover:bg-sky-100"
                >
                  切至 Rokid Max 2 (RA301)
                </button>
                <button
                  type="button"
                  onClick={() => onChangeOptions({ viewMode: 'desktop' })}
                  className="rounded border border-swiss-line bg-white px-2.5 py-1.5 text-xs font-semibold text-swiss-ink hover:border-swiss-cobalt"
                >
                  返回桌面模拟
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Floating Step & Assembly Playback HUD */}
      {direct && !isCleanRokid && (
        <div className="pointer-events-none absolute inset-x-2 bottom-3 z-20 flex justify-center">
          <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-1.5 rounded-lg border border-swiss-line bg-white/95 p-2 text-xs font-semibold text-swiss-ink shadow-lg backdrop-blur">
            <span className="max-w-36 truncate px-1 text-[11px]" title={selectedPart?.label}>
              {selectedPart ? selectedPart.label : `已就位 ${asset.parts.length - looseCount} / ${asset.parts.length}`}
            </span>
            {selectedPart && (asset.parts.length > 1 || focusedLoose) &&
              <button type="button" onClick={() => onAction('part:toggle:' + selectedPart.id)}
                className="rounded border border-amber-400 bg-amber-50 px-2 py-1.5 text-amber-900">
                {focusedLoose ? '装回所选' : '取下所选'}
              </button>}
            {asset.parts.length > 1 && (
              <button type="button" className="inline-flex items-center gap-1 rounded border border-swiss-cobalt bg-swiss-cobalt px-2.5 py-1.5 text-white hover:bg-swiss-cobaltHover"
                onClick={() => onAction('parts:separate')}>
                <Expand className="h-3.5 w-3.5" />全部拆开
              </button>
            )}
            <button type="button" className="rounded border border-swiss-line px-2.5 py-1.5 hover:border-swiss-cobalt hover:text-swiss-cobalt"
              onClick={() => onAction('reset:parts')}>{asset.parts.length > 1 ? '全部装回' : '模型归位'}</button>
            <button type="button" title="重置视角" aria-label="重置视角"
              className="rounded border border-swiss-line p-2 hover:border-swiss-cobalt hover:text-swiss-cobalt"
              onClick={() => setResetSeq(v => v + 1)}><RotateCcw className="h-3.5 w-3.5" /></button>
          </div>
        </div>
      )}
      {!direct && !isCleanRokid && (
        <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex flex-wrap items-center justify-center gap-2">
          <div
            className={`pointer-events-auto flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 shadow-lg backdrop-blur ${
              isRokidMode
                ? 'border-sky-500/40 bg-black/85 text-white'
                : 'border-swiss-line bg-white/95 text-swiss-ink'
            }`}
          >
            <button
              type="button"
              onClick={() =>
                onChangeOptions({
                  currentStep: options.currentStep <= 0 ? totalSteps : options.currentStep - 1,
                  focusedPartId: null,
                })
              }
              className={`inline-flex h-7 w-7 items-center justify-center rounded border ${
                isRokidMode
                  ? 'border-sky-500/40 bg-black text-sky-200 hover:border-sky-400'
                  : 'border-swiss-line bg-white text-swiss-ink hover:border-swiss-cobalt hover:text-swiss-cobalt'
              }`}
              title="上一步（键盘 ←）"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>

            <div className="min-w-[96px] text-center font-mono text-xs font-bold">
              {options.currentStep === 0 ? `总览 (${totalSteps} 步)` : `STEP ${options.currentStep} / ${totalSteps}`}
            </div>

            <button
              type="button"
              onClick={() =>
                onChangeOptions({
                  currentStep: options.currentStep >= totalSteps ? 0 : options.currentStep + 1,
                  focusedPartId: null,
                })
              }
              className={`inline-flex h-7 w-7 items-center justify-center rounded border ${
                isRokidMode
                  ? 'border-sky-500/40 bg-black text-sky-200 hover:border-sky-400'
                  : 'border-swiss-line bg-white text-swiss-ink hover:border-swiss-cobalt hover:text-swiss-cobalt'
              }`}
              title="下一步（键盘 →）"
            >
              <ChevronRight className="h-4 w-4" />
            </button>

            <div className={`mx-1 h-4 w-px ${isRokidMode ? 'bg-sky-500/30' : 'bg-swiss-line'}`} />

            <button
              type="button"
              onClick={() => onChangeOptions({ animateInsertion: !options.animateInsertion })}
              className={`inline-flex h-7 items-center gap-1 rounded border px-2 text-[11px] font-semibold ${
                options.animateInsertion
                  ? isRokidMode
                    ? 'border-sky-400 bg-sky-500/20 text-sky-300'
                    : 'border-swiss-cobalt bg-swiss-cobaltSoft text-swiss-cobalt'
                  : isRokidMode
                    ? 'border-sky-500/30 bg-black text-sky-200/70'
                    : 'border-swiss-line bg-white text-swiss-muted hover:text-swiss-ink'
              }`}
              title="开关当前步骤插接路径动效（空格键）"
            >
              {options.animateInsertion ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
              插接演示
            </button>

            <label
              className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[11px] font-semibold ${
                isRokidMode ? 'text-sky-200' : 'text-swiss-muted'
              }`}
            >
              <Expand className="h-3.5 w-3.5 shrink-0" />
              <span className="whitespace-nowrap">爆炸</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={options.explodedFactor}
                onChange={(e) => onChangeOptions({ explodedFactor: parseFloat(e.target.value) })}
                className="swiss-slider w-20"
              />
              <span className="w-7 text-right font-mono text-[10px]">
                {Math.round(options.explodedFactor * 100)}%
              </span>
            </label>

            {!xrSession && (
              <button
                type="button"
                onClick={() => setResetSeq((s) => s + 1)}
                className={`inline-flex h-7 items-center gap-1 rounded border px-2 text-[11px] font-semibold ${
                  isRokidMode
                    ? 'border-sky-500/40 bg-black text-sky-200 hover:border-sky-400'
                    : 'border-swiss-line bg-white text-swiss-ink hover:border-swiss-cobalt hover:text-swiss-cobalt'
                }`}
                title="重置视角"
              >
                <RotateCcw className="h-3 w-3" />
                复位
              </button>
            )}

            {xrSession && (
              <button
                type="button"
                onClick={() => onAction('reset:anchor')}
                className="inline-flex h-7 items-center gap-1 rounded border border-swiss-cobalt bg-swiss-cobalt px-2 text-[11px] font-semibold text-white"
              >
                <Crosshair className="h-3 w-3" />
                居中复位
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
