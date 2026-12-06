import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { ContactShadows, Environment, Grid, Html, Lightformer, Line, OrbitControls } from '@react-three/drei';
import { Axis3D, Boxes, Layers, ListOrdered, Maximize2, Move3d, Pentagon, RotateCcw, Tag } from 'lucide-react';
import { Box3, Color, DoubleSide, Group, MathUtils, Plane, Raycaster, Shape, Vector2, Vector3 } from 'three';
import type { OrbitControls as OrbitController } from 'three-stdlib';
import { MATERIAL_PRESETS } from '../data/presets';
import type { ControlHandle3D, MaterialPreset, Part3DMeshData, StabilityMetrics, ViewportOptions } from '../types/design';
import type { Viewport3DProps } from '../types/ui';

const cobalt = '#2546F0';
const handleOrange = '#F97316';
const stabilityColors = { stable: '#15803D', marginal: '#B77908', unstable: '#DC2626' };
const panel = 'rounded border border-swiss-line bg-white/95';
const directions = { ISO: [1, 0.78, 1.12], FRONT: [0, 0, 1], TOP: [0, 1, 0.00001] } as const;
type CameraPreset = keyof typeof directions;

const Lighting = memo(function Lighting() {
  return <>
    <hemisphereLight args={['#ffffff', '#c5c2bb', 1.2]} />
    <directionalLight position={[400, 600, 300]} intensity={2.1} />
    <directionalLight position={[-260, 220, -350]} intensity={1.4} />
    <Environment resolution={128} frames={1}>
      <color attach="background" args={['#aaa9a5']} />
      <Lightformer position={[0, 5, 0]} rotation-x={Math.PI / 2} scale={[9, 5, 1]} intensity={3} />
      <Lightformer position={[-4, 1, 0]} rotation-y={Math.PI / 2} scale={[2, 8, 1]} intensity={4} />
      <Lightformer position={[4, 0, 0]} rotation-y={-Math.PI / 2} scale={[5, 9, 1]} color="#25282d" />
    </Environment>
  </>;
});

function CameraRig({
  bounds,
  preset,
  orbitEnabled,
  resetKey,
}: {
  bounds: Box3;
  preset: { name: CameraPreset; seq: number };
  orbitEnabled: boolean;
  resetKey: string;
}) {
  const controls = useRef<OrbitController>(null);
  const { camera, size, invalidate } = useThree();
  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;

  useLayoutEffect(() => {
    if (!controls.current) return;
    const box = boundsRef.current;
    const center = box.getCenter(new Vector3());
    const radius = Math.max(22, box.getSize(new Vector3()).length() / 2);
    const halfFov = MathUtils.degToRad(16);
    const angle = Math.atan(Math.tan(halfFov) * Math.min(1, size.width / Math.max(1, size.height)));
    const distance = (radius * 1.15) / Math.sin(angle);
    camera.position.copy(new Vector3(...directions[preset.name]).normalize().multiplyScalar(distance).add(center));
    controls.current.target.copy(center);
    controls.current.update();
    invalidate();
  }, [camera, size.width, size.height, preset, resetKey, invalidate]);

  return <OrbitControls ref={controls} makeDefault enabled={orbitEnabled} enableDamping minDistance={12} maxDistance={20000} />;
}

function StudioPart({ part, index, material, viewport, step }: {
  part: Part3DMeshData; index: number; material: MaterialPreset; viewport: ViewportOptions; step: number;
}) {
  const group = useRef<Group>(null);
  const { invalidate } = useThree();
  const target = useMemo(() => new Vector3(...part.explodeDir).multiplyScalar(viewport.explodedFactor * 70),
    [part.explodeDir, viewport.explodedFactor]);
  useFrame((_, dt) => {
    const pos = group.current!.position;
    if (pos.distanceToSquared(target) > 0.0001) {
      pos.lerp(target, 1 - Math.exp(-12 * Math.min(dt, 0.1)));
      invalidate();
    } else pos.copy(target);
  });
  const rivet = part.group === 'RIVET';
  const secondary =
    part.group === 'B' ||
    (part.group === 'STRIP' && part.stepIndex === 2) ||
    (part.group === 'UNIT' && index % 2 === 1);
  const tint = useMemo(() => {
    if (rivet) return new Color('#9da5ad');
    const mix = part.group === 'UNIT' ? (secondary ? 0.28 : 0) : secondary ? 0.48 : 0;
    return new Color(part.accentTint ?? material.color).lerp(new Color(material.secondaryColor), mix);
  }, [part.accentTint, part.group, material, secondary, rivet]);
  const current = viewport.assemblyStep > 0 && viewport.assemblyStep === step;
  const future = viewport.assemblyStep > 0 && step > viewport.assemblyStep;
  const alpha = future ? 0.12 : viewport.wireframeCompare ? 0.32 : current || rivet ? 1 : material.opacity ?? 1;
  return <group ref={group}>
    <mesh geometry={part.geometry}>
      <meshStandardMaterial color={tint} metalness={rivet ? 0.94 : material.metalness}
        roughness={rivet ? 0.23 : material.roughness} side={DoubleSide} opacity={alpha}
        emissive={current ? cobalt : '#000000'} emissiveIntensity={0.13}
        transparent={alpha < 1} depthWrite={alpha === 1} polygonOffset={viewport.wireframeCompare}
        polygonOffsetFactor={1} polygonOffsetUnits={1} />
    </mesh>
    {viewport.wireframeCompare && <mesh geometry={part.geometry} renderOrder={2}>
      <meshBasicMaterial wireframe color={cobalt} transparent opacity={future ? 0.12 : 0.76} depthWrite={false} />
    </mesh>}
    {viewport.showPartLabels && !rivet && !future && (
      <Html position={part.centroid} center style={{ pointerEvents: 'none' }}>
        <span className="whitespace-nowrap rounded border border-[#15803D]/40 bg-white/90 px-1 py-0.5 font-mono text-[9px] font-bold text-[#15803D] shadow-sm">
          {part.id}
        </span>
      </Html>
    )}
  </group>;
}

function Support({ metrics }: { metrics: StabilityMetrics }) {
  const { groundHull2D: hull, centerOfMass: center } = metrics;
  const color = stabilityColors[metrics.stabilityLevel];
  const shape = useMemo(() => {
    const polygon = new Shape();
    hull.forEach(([x, z], i) => i === 0 ? polygon.moveTo(x, -z) : polygon.lineTo(x, -z));
    return polygon;
  }, [hull]);
  const ring = useMemo(() => hull.length < 2 ? [] : [...hull, hull[0]].map(([x, z]) => new Vector3(x, 0.6, z)), [hull]);
  return <>
    {hull.length >= 3 && <mesh position-y={0.6} rotation-x={-Math.PI / 2}>
      <shapeGeometry args={[shape]} /><meshBasicMaterial color={color} side={DoubleSide} transparent opacity={0.055} depthWrite={false} />
    </mesh>}
    {ring.length > 0 && <Line points={ring} color={color} lineWidth={1.6} />}
    <Line points={[center, [center[0], 0, center[2]]]} color={color} lineWidth={1.25} depthTest={false} renderOrder={4} />
    <mesh position={center} renderOrder={5}><sphereGeometry args={[2.7, 16, 12]} />
      <meshBasicMaterial color={color} depthTest={false} />
    </mesh>
  </>;
}

interface DragState {
  id: string;
  plane: Plane;
  startHit: Vector3;
  startOffset: [number, number, number];
}

function ControlHandlesLayer({
  handles,
  scale,
  onDragChange,
  onUpdateControlPoint,
}: {
  handles: ControlHandle3D[];
  scale: number;
  onDragChange: (draggingId: string | null) => void;
  onUpdateControlPoint: (id: string, offset: { dx: number; dy: number; dz: number }) => void;
}) {
  const { camera, gl, invalidate } = useThree();
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const raycaster = useMemo(() => new Raycaster(), []);
  const ndc = useMemo(() => new Vector2(), []);
  const hit = useMemo(() => new Vector3(), []);

  useEffect(() => {
    const dom = gl.domElement;
    function onPointerMove(e: PointerEvent) {
      const drag = dragRef.current;
      if (!drag) return;
      const rect = dom.getBoundingClientRect();
      ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, camera);
      if (raycaster.ray.intersectPlane(drag.plane, hit)) {
        const delta = hit.clone().sub(drag.startHit);
        const inv = 1 / Math.max(50, scale);
        const clamp = (v: number) => Math.max(-0.35, Math.min(0.35, Number(v.toFixed(4))));
        onUpdateControlPoint(drag.id, {
          dx: clamp(drag.startOffset[0] + delta.x * inv),
          dy: clamp(drag.startOffset[1] + delta.y * inv),
          dz: clamp(drag.startOffset[2] + delta.z * inv),
        });
        invalidate();
      }
    }
    function onPointerUp() {
      if (!dragRef.current) return;
      dragRef.current = null;
      setDraggingId(null);
      onDragChange(null);
      dom.style.cursor = 'auto';
      invalidate();
    }
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
    };
  }, [camera, gl, hit, invalidate, ndc, onDragChange, onUpdateControlPoint, raycaster, scale]);

  function startDrag(handle: ControlHandle3D, e: ThreeEvent<PointerEvent>) {
    e.stopPropagation();
    const pos = new Vector3(...handle.position);
    const camNormal = new Vector3();
    camera.getWorldDirection(camNormal).negate();
    const plane = new Plane().setFromNormalAndCoplanarPoint(camNormal, pos);
    const startHit = new Vector3();
    if (!e.ray.intersectPlane(plane, startHit)) startHit.copy(pos);
    dragRef.current = {
      id: handle.id,
      plane,
      startHit,
      startOffset: [...handle.offset],
    };
    setDraggingId(handle.id);
    onDragChange(handle.id);
    gl.domElement.style.cursor = 'grabbing';
    invalidate();
  }

  const sphereRadius = Math.max(4.6, scale * 0.022);

  return (
    <group>
      {handles.map((h) => {
        const isDragging = draggingId === h.id;
        const isHovered = hoveredId === h.id;
        const moved = Math.abs(h.offset[0]) + Math.abs(h.offset[1]) + Math.abs(h.offset[2]) > 0.001;
        const activeColor = isDragging ? '#EA580C' : moved ? handleOrange : isHovered ? '#3B82F6' : cobalt;
        return (
          <group key={h.id}>
            {moved && (
              <>
                <Line points={[h.basePosition, h.position]} color={handleOrange} lineWidth={1.4} dashed dashSize={4} gapSize={3} depthTest={false} renderOrder={9} />
                <mesh position={h.basePosition} renderOrder={9}>
                  <sphereGeometry args={[sphereRadius * 0.42, 12, 10]} />
                  <meshBasicMaterial color={handleOrange} transparent opacity={0.55} depthTest={false} />
                </mesh>
              </>
            )}
            <mesh
              position={h.position}
              renderOrder={10}
              onPointerOver={(e) => {
                e.stopPropagation();
                setHoveredId(h.id);
                if (!dragRef.current) gl.domElement.style.cursor = 'grab';
                invalidate();
              }}
              onPointerOut={() => {
                setHoveredId((cur) => (cur === h.id ? null : cur));
                if (!dragRef.current) gl.domElement.style.cursor = 'auto';
                invalidate();
              }}
              onPointerDown={(e) => startDrag(h, e)}
            >
              <sphereGeometry args={[sphereRadius * (isDragging ? 1.32 : isHovered ? 1.18 : 1), 20, 16]} />
              <meshStandardMaterial
                color={activeColor}
                emissive={activeColor}
                emissiveIntensity={isDragging ? 0.55 : isHovered ? 0.35 : 0.2}
                roughness={0.25}
                metalness={0.1}
                depthTest={false}
              />
            </mesh>
            {/* Outer white halo ring for contrast against metal/wood */}
            <mesh position={h.position} renderOrder={9}>
              <sphereGeometry args={[sphereRadius * (isDragging ? 1.56 : 1.32), 18, 14]} />
              <meshBasicMaterial color="#ffffff" transparent opacity={isDragging || isHovered ? 0.5 : 0.28} depthTest={false} />
            </mesh>
            {(isHovered || isDragging) && (
              <Html position={[h.position[0], h.position[1] + sphereRadius * 2.1, h.position[2]]} center style={{ pointerEvents: 'none' }}>
                <div className="whitespace-nowrap rounded bg-[#111111]/90 px-2 py-0.5 font-mono text-[10px] text-white shadow">
                  {h.id} · {h.label} {isDragging ? '（拖动塑形中）' : '（按住拖动）'}
                </div>
              </Html>
            )}
          </group>
        );
      })}
    </group>
  );
}

export function Viewport3D({
  state,
  output,
  viewport,
  onPatchState,
  onChangeViewport,
  onUpdateControlPoint,
  onResetControlPoints,
}: Viewport3DProps) {
  const [preset, setPreset] = useState<{ name: CameraPreset; seq: number }>({ name: 'ISO', seq: 0 });
  const [expanded, setExpanded] = useState(false);
  const [draggingCp, setDraggingCp] = useState<string | null>(null);
  const { stability, assemblySteps, parts3D, controlHandles, moduleTiers } = output;
  const step = assemblySteps.find(s => s.step === viewport.assemblyStep);
  const partSteps = useMemo(() => new Map(assemblySteps.flatMap(s => s.partIds.map(id => [id, s.step] as const))), [assemblySteps]);
  const hasDeformation = state.surface.controlPoints.some(cp => cp.dx !== 0 || cp.dy !== 0 || cp.dz !== 0);
  const isSelfLock = state.module === 'selfLock';
  const isSelfLockUnit = isSelfLock && state.selfLock.viewMode === 'unit';

  const bounds = useMemo(() => {
    const box = new Box3();
    for (const { geometry } of parts3D) {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      if (geometry.boundingBox) box.union(geometry.boundingBox);
    }
    return box;
  }, [parts3D]);
  const stageSize = Math.max(isSelfLockUnit ? 180 : 300, ...stability.boundingBoxMm) * 3;
  const cameraResetKey = `${state.surface.type}:${state.module}:${state.selfLock.viewMode}`;

  const rail = [
    { icon: Tag, label: '零件编号标签（对应激光雕刻）', active: viewport.showPartLabels, click: () => onChangeViewport({ showPartLabels: !viewport.showPartLabels }) },
    { icon: Move3d, label: '自由塑形操控点', active: !isSelfLockUnit && viewport.showControlPoints, click: () => onChangeViewport({ showControlPoints: !viewport.showControlPoints }) },
    { icon: Layers, label: '母曲面线框', active: !isSelfLockUnit && viewport.showBaseSurface, click: () => onChangeViewport({ showBaseSurface: !viewport.showBaseSurface }) },
    { icon: Pentagon, label: '支撑范围与重心', active: !isSelfLockUnit && viewport.showStabilityOverlay, click: () => onChangeViewport({ showStabilityOverlay: !viewport.showStabilityOverlay }) },
    { icon: Boxes, label: '虚实线框对照', active: viewport.wireframeCompare, click: () => onChangeViewport({ wireframeCompare: !viewport.wireframeCompare }) },
    { icon: Maximize2, label: '爆炸视图', active: viewport.explodedFactor > 0, click: () => onChangeViewport({ explodedFactor: viewport.explodedFactor > 0 ? 0 : 1 }) },
    { icon: ListOrdered, label: '装配步骤', active: expanded || !!step, click: () => {
      if (step) onChangeViewport({ assemblyStep: 0 });
      setExpanded(!(expanded || step));
    } },
  ];

  return <section aria-label="三维材料工作台" className="relative h-full min-h-[320px] w-full overflow-hidden bg-[#F7F7F5] font-sans">
    <Canvas frameloop="demand" dpr={[1, 2]} camera={{ fov: 32, near: 0.5, far: 40000 }}>
      <color attach="background" args={['#F7F7F5']} />
      <Lighting />
      <CameraRig bounds={bounds} preset={preset} orbitEnabled={!draggingCp} resetKey={cameraResetKey} />
      <Grid args={[stageSize, stageSize]} position-y={-1.5} cellSize={10} sectionSize={50}
        cellThickness={0.45} sectionThickness={0.65} cellColor="#dadbd6" sectionColor="#c5c7c1" fadeDistance={stageSize} />
      <ContactShadows position-y={-0.8} scale={isSelfLockUnit ? 600 : 3200} far={850} blur={1.6} opacity={0.32} resolution={1024} />
      {parts3D.map((part, idx) => <StudioPart key={part.id} part={part} index={idx} step={partSteps.get(part.id) ?? part.stepIndex}
        material={MATERIAL_PRESETS[state.material.id]} viewport={viewport} />)}
      {!isSelfLockUnit && viewport.showBaseSurface && <mesh geometry={output.baseSurfaceGeometry} renderOrder={1}>
        <meshBasicMaterial wireframe color={cobalt} transparent opacity={0.18} depthWrite={false} />
      </mesh>}
      {!isSelfLockUnit && viewport.showStabilityOverlay && <Support metrics={stability} />}
      {!isSelfLockUnit && viewport.showControlPoints && (
        <ControlHandlesLayer
          handles={controlHandles}
          scale={state.surface.scale}
          onDragChange={setDraggingCp}
          onUpdateControlPoint={onUpdateControlPoint}
        />
      )}
    </Canvas>

    {/* Top-left quick stage switcher when in Self-Lock mode */}
    {isSelfLock && (
      <div className={panel + ' absolute left-3 top-3 flex items-center gap-1 p-1 text-[11px] shadow-sm'} role="group" aria-label="自锁视图阶段">
        <button type="button" aria-pressed={isSelfLockUnit}
          onClick={() => onPatchState({ selfLock: { viewMode: 'unit' } })}
          className={'rounded px-2.5 py-1 font-semibold transition-colors ' + (isSelfLockUnit ? 'bg-swiss-cobalt text-white' : 'text-swiss-muted hover:bg-swiss-subtle')}>
          ① 单模块造型
        </button>
        <button type="button" aria-pressed={!isSelfLockUnit}
          onClick={() => onPatchState({ selfLock: { viewMode: 'surface' } })}
          className={'rounded px-2.5 py-1 font-semibold transition-colors ' + (!isSelfLockUnit ? 'bg-swiss-cobalt text-white' : 'text-swiss-muted hover:bg-swiss-subtle')}>
          ② 曲面构成
        </button>
      </div>
    )}

    <div aria-label="视图工具" role="group" className={panel + ' absolute left-2 top-14 flex flex-col divide-y divide-swiss-line overflow-hidden'}>
      {rail.map(({ icon: Icon, label, active, click }) => <button key={label} aria-label={label} title={label}
        aria-pressed={active} onClick={click} className={'grid h-9 w-9 place-items-center ' +
          (active ? 'bg-swiss-cobaltSoft text-swiss-cobalt' : 'text-swiss-muted hover:bg-swiss-subtle')}>
        <Icon size={16} strokeWidth={1.5} />
      </button>)}
    </div>

    <div className="absolute right-3 top-3 flex items-center gap-2">
      {!isSelfLockUnit && viewport.showControlPoints && (
        <div className={panel + ' flex items-center gap-1.5 px-2.5 py-1 text-[11px]'}>
          <span className="h-2 w-2 rounded-full bg-swiss-cobalt" />
          <span className="text-swiss-muted">{draggingCp ? `拖动 ${draggingCp} 塑形中…` : '拖动 3D 球形操控点自由塑形'}</span>
          {hasDeformation && (
            <button type="button" onClick={onResetControlPoints}
              className="ml-1 inline-flex items-center gap-0.5 rounded bg-swiss-subtle px-1.5 py-0.5 text-[10px] font-semibold text-swiss-ink hover:bg-swiss-cobaltSoft hover:text-swiss-cobalt">
              <RotateCcw size={10} />复原
            </button>
          )}
        </div>
      )}
      <div role="group" aria-label="相机视角" className={panel + ' flex items-center divide-x divide-swiss-line text-[11px]'}>
        <Axis3D size={15} className="mx-2 text-swiss-muted" />
        {(['ISO', 'FRONT', 'TOP'] as const).map((name, i) => <button key={name} onClick={() => setPreset((p) => ({ name, seq: p.seq + 1 }))}
          className="px-2 py-1.5 hover:bg-swiss-cobaltSoft hover:text-swiss-cobalt">{['透视', '正视', '俯视'][i]} {name}</button>)}
      </div>
    </div>

    <div className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-col items-start gap-2">
      {(expanded || step) && <div className={panel + ' pointer-events-auto w-full max-w-sm self-center p-3 text-xs'}>
        <label className="flex items-center gap-3"><span className="min-w-20 font-mono">Step {step?.step ?? 0} / {assemblySteps.length}</span>
          <input aria-label="装配步骤" className="swiss-slider" type="range" min={0} max={assemblySteps.length}
            value={step?.step ?? 0} onChange={e => onChangeViewport({ assemblyStep: Number(e.target.value) })} /></label>
        <p className="my-2 leading-relaxed">{step?.description ?? '完整装配'}</p>
        <label className="flex items-center gap-3"><span className="min-w-20">爆炸间距</span>
          <input aria-label="爆炸间距" className="swiss-slider" type="range" min={0} max={1} step={0.01}
            value={viewport.explodedFactor} onChange={e => onChangeViewport({ explodedFactor: Number(e.target.value) })} /></label>
      </div>}
      <div className={panel + ' flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 px-2.5 py-1.5 text-[10px]'}>
        {isSelfLockUnit ? (
          <>
            <span className="h-2 w-2 rounded-full bg-swiss-cobalt" />
            <strong>单模块原型打样</strong>
            <span className="font-mono">{stability.boundingBoxMm.map(n => Math.round(n)).join(' × ')} mm</span>
            <span className="text-swiss-muted">调整单件臂宽 / 收弧 / 弧拱 / 卡槽后，点击「② 曲面构成」自动互锁成面</span>
          </>
        ) : (
          <>
            <span className="h-2 w-2 rounded-full" style={{ background: stabilityColors[stability.stabilityLevel] }} />
            <strong>{stability.verdictZh}</strong>
            <span className="font-mono">{stability.boundingBoxMm.map(n => Math.round(n)).join(' × ')} mm</span>
            <span className="font-mono">约 {stability.estimatedWeightGrams.toFixed(1)} g</span>
            <span className="font-mono">支撑 {stability.supportAreaCm2.toFixed(1)} cm²</span>
            {moduleTiers && moduleTiers.length > 0 && (
              <span className="inline-flex flex-wrap items-center gap-1 border-l border-swiss-line pl-2 font-mono">
                {moduleTiers.map(t => (
                  <span key={t.tier} className="inline-flex items-center gap-0.5 rounded bg-swiss-subtle px-1 py-0.5 text-[9px]">
                    <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: t.color }} />
                    {t.tier}:Ø{t.diameterMm}×{t.count}
                  </span>
                ))}
              </span>
            )}
          </>
        )}
      </div>
    </div>
  </section>;
}
