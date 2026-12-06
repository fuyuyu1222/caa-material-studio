import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { ContactShadows, Environment, Grid, Lightformer, Line, OrbitControls } from '@react-three/drei';
import { Axis3D, Boxes, Layers, ListOrdered, Maximize2, Pentagon } from 'lucide-react';
import { Box3, Color, DoubleSide, Group, MathUtils, Shape, Vector3 } from 'three';
import type { OrbitControls as OrbitController } from 'three-stdlib';
import { MATERIAL_PRESETS } from '../data/presets';
import type { MaterialPreset, Part3DMeshData, StabilityMetrics, ViewportOptions } from '../types/design';
import type { Viewport3DProps } from '../types/ui';

const cobalt = '#2546F0';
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

function CameraRig({ bounds, preset }: { bounds: Box3; preset: { name: CameraPreset } }) {
  const controls = useRef<OrbitController>(null);
  const { camera, size, invalidate } = useThree();
  useLayoutEffect(() => {
    if (!controls.current) return;
    const center = bounds.getCenter(new Vector3());
    const radius = Math.max(45, bounds.getSize(new Vector3()).length() / 2);
    const halfFov = MathUtils.degToRad(16);
    const angle = Math.atan(Math.tan(halfFov) * Math.min(1, size.width / Math.max(1, size.height)));
    const distance = radius * 1.08 / Math.sin(angle);
    camera.position.copy(new Vector3(...directions[preset.name]).normalize().multiplyScalar(distance).add(center));
    controls.current.target.copy(center);
    controls.current.update();
    invalidate();
  }, [bounds, camera, size.width, size.height, preset, invalidate]);
  return <OrbitControls ref={controls} makeDefault enableDamping minDistance={12} maxDistance={20000} />;
}

function StudioPart({ part, material, viewport, step }: {
  part: Part3DMeshData; material: MaterialPreset; viewport: ViewportOptions; step: number;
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
  const secondary = part.group === 'B' || (part.group === 'STRIP' && part.stepIndex === 2);
  const tint = useMemo(() => {
    if (rivet) return new Color('#9da5ad');
    return new Color(part.accentTint ?? material.color).lerp(new Color(material.secondaryColor), secondary ? 0.48 : 0);
  }, [part.accentTint, material, secondary, rivet]);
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

export function Viewport3D({ state, output, viewport, onChangeViewport }: Viewport3DProps) {
  const [preset, setPreset] = useState<{ name: CameraPreset }>({ name: 'ISO' });
  const [expanded, setExpanded] = useState(false);
  const { stability, assemblySteps, parts3D } = output;
  const step = assemblySteps.find(s => s.step === viewport.assemblyStep);
  const partSteps = useMemo(() => new Map(assemblySteps.flatMap(s => s.partIds.map(id => [id, s.step] as const))), [assemblySteps]);
  const bounds = useMemo(() => {
    const box = new Box3();
    for (const { geometry } of parts3D) {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      if (geometry.boundingBox) box.union(geometry.boundingBox);
    }
    return box;
  }, [parts3D]);
  const stageSize = Math.max(300, ...stability.boundingBoxMm) * 3;
  const rail = [
    { icon: Layers, label: '母曲面线框', active: viewport.showBaseSurface, click: () => onChangeViewport({ showBaseSurface: !viewport.showBaseSurface }) },
    { icon: Pentagon, label: '支撑范围与重心', active: viewport.showStabilityOverlay, click: () => onChangeViewport({ showStabilityOverlay: !viewport.showStabilityOverlay }) },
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
      <CameraRig bounds={bounds} preset={preset} />
      <Grid args={[stageSize, stageSize]} position-y={-1.5} cellSize={10} sectionSize={50}
        cellThickness={0.45} sectionThickness={0.65} cellColor="#dadbd6" sectionColor="#c5c7c1" fadeDistance={stageSize} />
      <ContactShadows position-y={-0.8} scale={3200} far={850} blur={1.6} opacity={0.32} resolution={1024} />
      {parts3D.map(part => <StudioPart key={part.id} part={part} step={partSteps.get(part.id) ?? part.stepIndex}
        material={MATERIAL_PRESETS[state.material.id]} viewport={viewport} />)}
      {viewport.showBaseSurface && <mesh geometry={output.baseSurfaceGeometry} renderOrder={1}>
        <meshBasicMaterial wireframe color={cobalt} transparent opacity={0.18} depthWrite={false} />
      </mesh>}
      {viewport.showStabilityOverlay && <Support metrics={stability} />}
    </Canvas>
    <div aria-label="视图工具" role="group" className={panel + ' absolute left-2 top-12 flex flex-col divide-y divide-swiss-line overflow-hidden'}>
      {rail.map(({ icon: Icon, label, active, click }) => <button key={label} aria-label={label} title={label}
        aria-pressed={active} onClick={click} className={'grid h-9 w-9 place-items-center ' +
          (active ? 'bg-swiss-cobaltSoft text-swiss-cobalt' : 'text-swiss-muted hover:bg-swiss-subtle')}>
        <Icon size={16} strokeWidth={1.5} />
      </button>)}
    </div>
    <div role="group" aria-label="相机视角" className={panel + ' absolute right-3 top-3 flex items-center divide-x divide-swiss-line text-[11px]'}>
      <Axis3D size={15} className="mx-2 text-swiss-muted" />
      {(['ISO','FRONT','TOP'] as const).map((name, i) => <button key={name} onClick={() => setPreset({ name })}
        className="px-2 py-1.5 hover:bg-swiss-cobaltSoft hover:text-swiss-cobalt">{['透视','正视','俯视'][i]} {name}</button>)}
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
        <span className="h-2 w-2 rounded-full" style={{ background: stabilityColors[stability.stabilityLevel] }} />
        <strong>{stability.verdictZh}</strong>
        <span className="font-mono">{stability.boundingBoxMm.map(n => Math.round(n)).join(' × ')} mm</span>
        <span className="font-mono">约 {stability.estimatedWeightGrams.toFixed(1)} g</span>
        <span className="font-mono">支撑 {stability.supportAreaCm2.toFixed(1)} cm²</span>
      </div>
    </div>
  </section>;
}
