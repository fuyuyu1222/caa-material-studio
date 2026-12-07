import { hardwareMaterial } from '../data/hardwareMaterial';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { ContactShadows, Environment, Grid, Lightformer, Line, OrbitControls } from '@react-three/drei';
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
  Box3,
  CanvasTexture,
  Color,
  DoubleSide,
  Group,
  MathUtils,
  Matrix4,
  Quaternion,
  Shape,
  SRGBColorSpace,
  Vector3,
} from 'three';
import type { OrbitControls as OrbitController } from 'three-stdlib';
import { PicoXRControllerRig, RokidStereoRenderer, SpatialHUD3D } from './HardwareRigs';
import type { RokidConfig, XRAnchorTransform, XRAssemblyAsset, XRAssemblyOptions, XRPartItem } from './types';
import { probeWebXRArSupport, requestImmersiveArSession, type WebXRCapability } from './webxrManager';

const COBALT = '#2546F0';
const CYAN_OST = '#38BDF8';
const AMBER = '#F59E0B';
const EMERALD = '#15803D';

interface XRAssemblyViewportProps {
  asset: XRAssemblyAsset;
  options: XRAssemblyOptions;
  onChangeOptions: (patch: Partial<XRAssemblyOptions>) => void;
  onChangeAnchor: (patch: Partial<XRAnchorTransform>) => void;
  onChangeRokid: (patch: Partial<RokidConfig>) => void;
  onSelectPart: (partId: string | null) => void;
  onNotify: (msg: string) => void;
}

const StageLighting = memo(function StageLighting() {
  return (
    <>
      <hemisphereLight args={['#ffffff', '#b8b6b0', 1.25]} />
      <directionalLight position={[1.2, 2.2, 1.4]} intensity={2.0} />
      <directionalLight position={[-1.0, 1.1, -1.2]} intensity={1.1} />
      <Environment resolution={128} frames={1}>
        <color attach="background" args={['#b0afa9']} />
        <Lightformer position={[0, 4, 0]} rotation-x={Math.PI / 2} scale={[6, 4, 1]} intensity={2.8} />
        <Lightformer position={[-3, 1, 0]} rotation-y={Math.PI / 2} scale={[2, 5, 1]} intensity={3.2} />
        <Lightformer position={[3, 0.5, 0]} rotation-y={-Math.PI / 2} scale={[4, 6, 1]} color="#283044" />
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
      ctx.fillText(label, canvas.width / 2, canvas.height / 2 + 1);
    }
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.needsUpdate = true;
    return { texture: tex, aspect: canvas.width / canvas.height };
  }, [text, bgColor]);

  useEffect(() => {
    return () => texture.dispose();
  }, [texture]);

  return (
    <sprite position={position} scale={[scale * aspect, scale, 1]} renderOrder={12}>
      <spriteMaterial map={texture} transparent depthTest={false} depthWrite={false} />
    </sprite>
  );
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
function XRPartMesh({
  part,
  index,
  unitScale,
  badgeScale,
  materialSummary,
  options,
  isChecked,
  onSelectPart,
}: {
  part: XRPartItem;
  index: number;
  unitScale: number;
  badgeScale: number;
  materialSummary: XRAssemblyAsset['material'];
  options: XRAssemblyOptions;
  isChecked: boolean;
  onSelectPart: (partId: string) => void;
}) {
  const groupRef = useRef<Group>(null);
  const pulseRef = useRef(0);

  const isOverview = options.currentStep === 0;
  const isCurrentStep = !isOverview && part.stepIndex === options.currentStep;
  const isCompletedStep = !isOverview && part.stepIndex < options.currentStep;
  const isFutureStep = !isOverview && part.stepIndex > options.currentStep;
  const isFocused = options.focusedPartId !== null && options.focusedPartId === part.id;
  const isDimmedByFocus = options.focusedPartId !== null && !isFocused;

  const shouldRender = !isFutureStep || options.showFutureGhost;

  const dirVec = useMemo(() => {
    const v = new Vector3(...part.explodeDir);
    return v.lengthSq() < 1e-6 ? new Vector3(0, 1, 0) : v.normalize();
  }, [part.explodeDir]);

  useFrame((state, dt) => {
    if (!groupRef.current) return;
    let offsetMeters = options.explodedFactor * 0.075;

    // Smooth guided slide-in motion for active step (or focused part)
    const shouldAnimate =
      options.animateInsertion &&
      ((options.focusedPartId !== null && isFocused) ||
        (options.focusedPartId === null && isCurrentStep && !isChecked));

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

    const target = dirVec.clone().multiplyScalar(offsetMeters);
    groupRef.current.position.lerp(target, 1 - Math.exp(-12 * Math.min(dt, 0.1)));
    pulseRef.current = 0.5 + 0.5 * Math.sin(state.clock.elapsedTime * 3.4);
  });

  const hardware = hardwareMaterial(part);
  const baseColor = useMemo(() => {
    if (hardware) return new Color(hardware.color);
    if (options.colorByTier && part.tierColor) return new Color(part.tierColor);
    const secondary =
      part.group === 'B' ||
      (part.group === 'STRIP' && part.stepIndex === 2) ||
      (part.group === 'UNIT' && index % 2 === 1);
    const mix = part.group === 'UNIT' ? (secondary ? 0.24 : 0) : secondary ? 0.42 : 0;
    return new Color(part.accentTint ?? materialSummary.color).lerp(new Color(materialSummary.secondaryColor), mix);
  }, [part, index, materialSummary, options.colorByTier, hardware?.color]);

  if (!shouldRender) return null;

  // Compute opacity & visual styling per state & overlay mode
  const isWireMode = options.overlayStyle === 'wireframe';
  const isHoloMode = options.overlayStyle === 'hologram';

  let fillOpacity = options.activeOpacity;
  if (isFutureStep) {
    fillOpacity = 0.05;
  } else if (isDimmedByFocus) {
    fillOpacity = 0.14;
  } else if (isCompletedStep) {
    fillOpacity = Math.min(options.completedOpacity, isWireMode ? 0.1 : 1);
  } else if (isChecked && isCurrentStep) {
    fillOpacity = Math.max(0.45, options.completedOpacity + 0.15);
  } else if (isWireMode) {
    fillOpacity = isFocused || isCurrentStep ? 0.22 : 0.12;
  } else if (isHoloMode) {
    fillOpacity = Math.min(options.activeOpacity, isOverview ? 0.68 : 0.84);
  } else {
    fillOpacity = materialSummary.opacity ?? 1;
  }

  const isRokidGlow = options.viewMode === 'rokid' && options.rokid.highContrastGlow;
  const activeAccent = isRokidGlow ? CYAN_OST : COBALT;

  const displayColor = isFocused
    ? new Color(AMBER)
    : isChecked && isCurrentStep
      ? new Color(EMERALD)
      : isHoloMode && isCurrentStep && !options.colorByTier
        ? baseColor.clone().lerp(new Color(activeAccent), isRokidGlow ? 0.55 : 0.32)
        : baseColor;

  const emissiveColor = isFocused
    ? AMBER
    : isChecked && isCurrentStep
      ? EMERALD
      : isCurrentStep
        ? activeAccent
        : isRokidGlow
          ? '#1E3A5F'
          : '#000000';

  const emissiveIntensity = isFocused
    ? isRokidGlow
      ? 0.55
      : 0.34
    : isCurrentStep
      ? isChecked
        ? 0.22
        : isRokidGlow
          ? 0.45
          : 0.22
      : isRokidGlow
        ? 0.16
        : 0;

  const showWireOverlay =
    isFutureStep || isWireMode || isHoloMode || isFocused || isCurrentStep;

  const wireColor = isFocused
    ? AMBER
    : isChecked && isCurrentStep
      ? EMERALD
      : isCurrentStep
        ? activeAccent
        : isFutureStep
          ? isRokidGlow
            ? '#64748B'
            : '#94A3B8'
          : isRokidGlow
            ? '#38BDF8'
            : '#334155';

  const wireOpacity = isFutureStep
    ? 0.24
    : isDimmedByFocus
      ? 0.14
      : isFocused
        ? 0.96
        : isCurrentStep
          ? isRokidGlow
            ? 0.92
            : 0.72
          : isWireMode
            ? 0.48
            : isRokidGlow
              ? 0.36
              : 0.22;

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
          ? isRokidGlow
            ? '#0284C7'
            : COBALT
          : '#1E293B';

  const showGuide =
    options.showInsertionGuides &&
    !isFutureStep &&
    !isDimmedByFocus &&
    !isChecked &&
    ((options.focusedPartId !== null && isFocused) || (options.focusedPartId === null && isCurrentStep));

  const badgePos: [number, number, number] = [
    part.centroidMeters[0],
    part.centroidMeters[1] + Math.max(0.012, badgeScale * 0.9),
    part.centroidMeters[2],
  ];

  return (
    <group>
      <group ref={groupRef}>
        <group scale={unitScale}>
          <mesh
            geometry={part.geometry}
            onClick={(e) => {
              e.stopPropagation();
              onSelectPart(part.id);
            }}
          >
            <meshStandardMaterial
              color={displayColor}
              metalness={isHoloMode || isWireMode ? 0.15 : hardware?.metalness ?? materialSummary.metalness}
              roughness={isHoloMode || isWireMode ? 0.42 : hardware?.roughness ?? materialSummary.roughness}
              side={DoubleSide}
              opacity={fillOpacity}
              transparent={fillOpacity < 0.99}
              depthWrite={fillOpacity >= 0.95}
              emissive={emissiveColor}
              emissiveIntensity={emissiveIntensity}
              polygonOffset={showWireOverlay}
              polygonOffsetFactor={1}
              polygonOffsetUnits={1}
            />
          </mesh>
          {showWireOverlay && (
            <mesh geometry={part.geometry} renderOrder={4}>
              <meshBasicMaterial
                wireframe
                color={wireColor}
                transparent
                opacity={wireOpacity}
                depthWrite={false}
              />
            </mesh>
          )}
        </group>

        {showBadge && (
          <PartSpriteBadge
            text={
              options.colorByTier && part.sizeTier && part.id !== part.sizeTier
                ? `${part.id} · ${part.sizeTier}`
                : part.id
            }
            position={badgePos}
            bgColor={badgeBg}
            scale={isFocused ? badgeScale * 1.2 : badgeScale}
          />
        )}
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
}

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
    const radius = Math.max(0.08, box.getSize(new Vector3()).length() / 2);
    const halfFov = MathUtils.degToRad(isRokidMode ? 18 : 21);
    const aspectClamp = Math.max(0.25, Math.min(1, size.width / Math.max(1, size.height)));
    const angle = Math.atan(Math.tan(halfFov) * aspectClamp);
    const dist = Math.max(0.18, (radius * 1.38) / Math.max(0.08, Math.sin(angle)));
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
      minDistance={0.06}
      maxDistance={4.5}
    />
  );
}

/** Manages transparent/pure-black clear color & native PICO 4 Ultra WebXR immersive-ar session + hit-test reticle */
function WebXRBridge({
  transparentBg,
  pureBlackOst,
  darkStudioBackdrop,
  xrSession,
  hasHitTest,
  onAnchorHitPlace,
}: {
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
    gl.xr.setReferenceSpaceType('local-floor');
    void gl.xr.setSession(xrSession).catch(() => {
      gl.xr.setReferenceSpaceType('local');
      void gl.xr.setSession(xrSession);
    });

    // Request viewer hit-test source only if PICO Browser enabled hit-test
    if (hasHitTest && typeof xrSession.requestHitTestSource === 'function') {
      xrSession
        .requestReferenceSpace('viewer')
        .then((viewerSpace) => xrSession.requestHitTestSource!({ space: viewerSpace }))
        .then((source) => {
          if (!cancelled && source) hitTestSourceRef.current = source;
        })
        .catch(() => {
          // hit-test optional; 6DoF controller stick & squeeze grab remain active
        });
    }

    const onSelect = () => {
      if (!hasHitRef.current) return;
      const pos = new Vector3();
      const quat = new Quaternion();
      const scl = new Vector3();
      hitMatrixRef.current.decompose(pos, quat, scl);
      const forward = new Vector3(0, 0, 1).applyQuaternion(quat);
      const yawDeg = Math.round(MathUtils.radToDeg(Math.atan2(forward.x, forward.z)));
      onAnchorHitPlace([pos.x, pos.y, pos.z], yawDeg);
    };
    xrSession.addEventListener('select', onSelect);

    return () => {
      cancelled = true;
      xrSession.removeEventListener('select', onSelect);
      hitTestSourceRef.current?.cancel?.();
      hitTestSourceRef.current = null;
    };
  }, [gl, xrSession, hasHitTest, onAnchorHitPlace]);

  useFrame((state) => {
    if (!xrSession || !reticleRef.current) return;
    const frame = state.gl.xr.getFrame?.();
    const refSpace = state.gl.xr.getReferenceSpace?.();
    const source = hitTestSourceRef.current;
    if (!frame || !refSpace || !source) {
      reticleRef.current.visible = false;
      hasHitRef.current = false;
      return;
    }
    const results = frame.getHitTestResults(source);
    if (results.length > 0) {
      const pose = results[0].getPose(refSpace);
      if (pose) {
        hitMatrixRef.current.fromArray(pose.transform.matrix);
        const pos = new Vector3();
        const quat = new Quaternion();
        const scl = new Vector3();
        hitMatrixRef.current.decompose(pos, quat, scl);
        reticleRef.current.position.copy(pos);
        reticleRef.current.quaternion.copy(quat);
        reticleRef.current.visible = true;
        hasHitRef.current = true;
        return;
      }
    }
    reticleRef.current.visible = false;
    hasHitRef.current = false;
  });

  if (!xrSession) return null;

  return (
    <group ref={reticleRef} visible={false}>
      <mesh rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.042, 0.052, 32]} />
        <meshBasicMaterial color={CYAN_OST} side={DoubleSide} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[0.008, 16]} />
        <meshBasicMaterial color={CYAN_OST} side={DoubleSide} />
      </mesh>
    </group>
  );
}

export function XRAssemblyViewport({
  asset,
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
  const [xrHasHitTest, setXrHasHitTest] = useState(false);
  const [xrLaunching, setXrLaunching] = useState(false);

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

  // Keyboard / Bluetooth clicker / Rokid Station 2 shortcuts for hands-free assembly
  useEffect(() => {
    const total = Math.max(1, asset.assemblySteps.length);
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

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
        if (e.key === 'a' || e.key === 'A') onChangeAnchor({ xMm: options.anchor.xMm - stepMm });
        else if (e.key === 'd' || e.key === 'D') onChangeAnchor({ xMm: options.anchor.xMm + stepMm });
        else if (e.key === 'w' || e.key === 'W') onChangeAnchor({ zMm: options.anchor.zMm - stepMm });
        else if (e.key === 's' || e.key === 'S') onChangeAnchor({ zMm: options.anchor.zMm + stepMm });
        else if (e.key === 'q' || e.key === 'Q') onChangeAnchor({ yawDeg: Math.max(-180, options.anchor.yawDeg - 5) });
        else if (e.key === 'e' || e.key === 'E') onChangeAnchor({ yawDeg: Math.min(180, options.anchor.yawDeg + 5) });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [asset.assemblySteps.length, options, onChangeOptions, onChangeAnchor, onChangeRokid, toggleFullscreen]);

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

  // Clean up WebXR session on unmount
  useEffect(() => {
    return () => {
      void xrSession?.end?.().catch(() => {});
    };
  }, [xrSession]);

  const handleStartPicoWebXR = useCallback(async () => {
    if (xrLaunching || xrSession) return;
    setXrLaunching(true);
    try {
      const { session, hasHitTest } = await requestImmersiveArSession(containerRef.current);
      const onEnd = () => {
        setXrSession(null);
        setXrHasHitTest(false);
        onChangeOptions({ viewMode: 'desktop' });
      };
      session.addEventListener('end', onEnd, { once: true });
      setXrSession(session);
      setXrHasHitTest(hasHitTest);
      onChangeOptions({ viewMode: 'pico' });
      // Place 1:1 model comfortably 55 cm ahead on tabletop
      onChangeAnchor({ xMm: 0, yMm: -150, zMm: -550 });
      onNotify('PICO 4 Ultra 1:1 透视 MR 已启动：左摇杆平移 · 右摇杆旋转/升降 · 握柄抓取 · A/X 切步');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '无法启动 WebXR 会话';
      onNotify(`PICO 4 Ultra WebXR 启动失败：${msg}`);
    } finally {
      setXrLaunching(false);
    }
  }, [xrLaunching, xrSession, onChangeOptions, onChangeAnchor, onNotify]);

  const handleExitWebXR = useCallback(async () => {
    if (!xrSession) return;
    try {
      await xrSession.end();
    } catch {
      setXrSession(null);
      setXrHasHitTest(false);
    }
  }, [xrSession]);

  const handleAnchorHitPlace = useCallback(
    (posMeters: [number, number, number], yawDeg: number) => {
      onChangeAnchor({
        xMm: Math.round(posMeters[0] * 1000),
        yMm: Math.round(posMeters[1] * 1000),
        zMm: Math.round(posMeters[2] * 1000),
        yawDeg,
      });
      onNotify('已按桌面命中点更新 1:1 模型锚点');
    },
    [onChangeAnchor, onNotify],
  );

  // Compute real-world meter bounds for initial desktop camera framing & 3D HUD placement
  const boundsMeters = useMemo(() => {
    const box = new Box3();
    for (const part of asset.parts) {
      part.geometry.computeBoundingBox();
      if (part.geometry.boundingBox) {
        const b = part.geometry.boundingBox.clone();
        b.min.multiplyScalar(asset.unitScale);
        b.max.multiplyScalar(asset.unitScale);
        box.union(b);
      }
    }
    if (box.isEmpty()) {
      box.set(new Vector3(-0.14, 0, -0.14), new Vector3(0.14, 0.22, 0.14));
    }
    return box;
  }, [asset]);

  const checkedSet = useMemo(() => new Set(options.checkedPartIds), [options.checkedPartIds]);
  const totalSteps = Math.max(1, asset.assemblySteps.length);
  const activeStepInfo =
    options.currentStep > 0
      ? asset.assemblySteps.find((s) => s.step === options.currentStep) ?? asset.assemblySteps[0]
      : null;

  const effectiveScale = options.anchor.lockRealScale ? 1 : options.anchor.scale;
  const isRokidMode = options.viewMode === 'rokid';
  const isRokidStereo = isRokidMode && options.rokid.displayMode !== 'ost-2d';
  const isCleanRokid = isRokidMode && options.rokid.cleanProjection;
  const isTransparentMode = options.viewMode === 'camera' || Boolean(xrSession);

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
          camera={{ fov: 42, near: 0.005, far: 40, position: [0.35, 0.28, 0.42] }}
          dpr={[1, 2]}
          gl={{ antialias: true, alpha: true, preserveDrawingBuffer: true }}
          onPointerMissed={() => onSelectPart(null)}
        >
          <WebXRBridge
            transparentBg={isTransparentMode}
            pureBlackOst={isRokidMode}
            darkStudioBackdrop={options.darkStudioBackdrop}
            xrSession={xrSession}
            hasHitTest={xrHasHitTest}
            onAnchorHitPlace={handleAnchorHitPlace}
          />

          {/* PICO 4 Ultra 6DoF WebXR Controller Rig */}
          {xrSession && (
            <PicoXRControllerRig
              xrSession={xrSession}
              anchor={options.anchor}
              options={options}
              totalSteps={totalSteps}
              onChangeAnchor={onChangeAnchor}
              onChangeOptions={onChangeOptions}
            />
          )}

          {/* Rokid Max 2 (RA301) Side-by-Side 3D Stereo Renderer (Half-SBS 2s / Full-SBS 8s) */}
          {isRokidStereo && (
            <RokidStereoRenderer
              displayMode={options.rokid.displayMode as 'sbs-half' | 'sbs-full'}
              ipdMm={options.rokid.ipdMm}
              convergenceMeters={options.rokid.convergenceMeters}
            />
          )}

          <StageLighting />
          <XRCameraRig
            boundsMeters={boundsMeters}
            assetKey={`${asset.source}:${asset.title}:${asset.parts.length}`}
            resetSeq={resetSeq}
            disabled={Boolean(xrSession)}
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
            <ContactShadows
              position={[0, -0.0002, 0]}
              opacity={options.darkStudioBackdrop ? 0.35 : 0.24}
              scale={1.1}
              blur={2.2}
              far={0.6}
            />
          </>
        )}

        {/* 1:1 Real-World Anchor Root */}
        <group
          name="xr-anchor-root"
          position={[
            options.anchor.xMm * 0.001,
            options.anchor.yMm * 0.001,
            options.anchor.zMm * 0.001,
          ]}
          rotation={[0, MathUtils.degToRad(options.anchor.yawDeg), 0]}
          scale={effectiveScale}
        >
          {options.showFootprintRuler && (
            <FootprintRuler asset={asset} showStabilityMarker={options.showStabilityMarker} />
          )}

          {/* Native 3D Floating Spatial HUD inside PICO 4 Ultra immersive-ar */}
          {xrSession && (
            <SpatialHUD3D
              stepNumber={options.currentStep}
              totalSteps={totalSteps}
              stepInfo={activeStepInfo}
              position={hudPosition}
            />
          )}

          {asset.parts.map((part, idx) => (
            <XRPartMesh
              key={part.id}
              part={part}
              index={idx}
              unitScale={asset.unitScale}
              badgeScale={badgeScale}
              materialSummary={asset.material}
              options={options}
              isChecked={checkedSet.has(part.id)}
              onSelectPart={(id) => onSelectPart(options.focusedPartId === id ? null : id)}
            />
          ))}
        </group>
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

            {!isRokidMode && (
              <span className="rounded border border-swiss-line bg-white/95 px-2.5 py-1.5 font-mono text-[11px] font-semibold text-swiss-ink shadow-sm backdrop-blur">
                {options.anchor.lockRealScale ? '1:1 实尺' : `${Math.round(effectiveScale * 100)}% 比例`}
                {asset.stability
                  ? ` · ${Math.round(asset.stability.boundingBoxMm[0])}×${Math.round(asset.stability.boundingBoxMm[1])}×${Math.round(asset.stability.boundingBoxMm[2])} mm`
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

      {/* PICO 4 Ultra Readiness Info Card */}
      {options.viewMode === 'pico' && !xrSession && (
        <div className="pointer-events-auto absolute left-1/2 top-16 z-20 w-[92%] max-w-md -translate-x-1/2 rounded border border-swiss-cobalt/35 bg-white/95 p-4 text-xs shadow-xl backdrop-blur">
          <div className="flex items-start gap-2.5">
            <Glasses className="mt-0.5 h-5 w-5 shrink-0 text-swiss-cobalt" />
            <div className="space-y-2">
              <p className="font-bold text-swiss-ink">PICO 4 Ultra · WebXR 1:1 彩色透视</p>
              <p className="leading-relaxed text-swiss-muted">{xrCap.reasonZh}</p>
              <div className="rounded border border-swiss-line bg-swiss-paper p-2 text-[11px] leading-relaxed text-swiss-ink">
                <strong>手柄快捷键（已内置 3D 空间 HUD）：</strong>
                左摇杆平移 · 右摇杆旋转/升降 · 握柄抓取定位 · 右手 A 下一步 · 左手 X 上一步 · B 动效 · Y 爆炸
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
      {!isCleanRokid && (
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
                onClick={() => onChangeAnchor({ xMm: 0, yMm: -150, zMm: -550, yawDeg: 0 })}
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
}
