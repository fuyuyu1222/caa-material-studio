import { resolveOrigamiHingeMode, resolveSelfLockJoinMode } from '../types/design';
import { UnitModelStage, unitModeName, type UnitModelTools } from './UnitModelStage';
import { DEFAULT_PULL_RADIUS, MAX_PULL_POINTS } from './PullCutSculptControls';
import { isPullCutRimHit, pickPullCutFace, pickPullCutOffset, pickPullCutPoint } from '../engine/pullCut';
import type { SheetHit } from '../engine/pullCutPorts';
import { UnitModelOverlay } from './UnitModelOverlay';
import { KerfStage } from './KerfStage';
import { KerfHingeOverlay } from './KerfHingeOverlay';
import { OrigamiAssemblyOverlay } from './OrigamiAssemblyOverlay';
import { MetalFoldOverlay } from './MetalFoldOverlay';
import { OrigamiModeSwitch } from './OrigamiModeSwitch';
import { hardwareMaterial } from '../data/hardwareMaterial';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { ContactShadows, Environment, Grid, Html, Lightformer, Line, OrbitControls } from '@react-three/drei';
import { Axis3D, Boxes, Layers, ListOrdered, Maximize2, Move3d, Pentagon, RotateCcw, Ruler, Tag, X } from 'lucide-react';
import { Box3, BufferAttribute, type Camera, Color, DoubleSide, FrontSide, Group, MathUtils, Mesh, Plane, Raycaster, Shape, Vector2, Vector3 } from 'three';
import type { OrbitControls as OrbitController } from 'three-stdlib';
import { isRibbonFilm, RIBBON_FILM_FINISH, ribbonArchName, pullCutName, KERF_HINGE_LAYOUT_PRESETS, KERF_PATTERN_PRESETS, ORIGAMI_PATTERN_PRESETS, ORIGAMI_SURFACE_NAMES, MATERIAL_PRESETS } from '../data/presets';
import type {
  OrigamiCrease3D,
  KerfCutSegment3D,
  ControlHandle3D,
  MaterialPreset,
  ModuleTierSummary,
  Part3DMeshData,
  PullCutControlPoint,
  StabilityMetrics,
  ViewportOptions,
} from '../types/design';
import type { Viewport3DProps } from '../types/ui';

const cobalt = '#2546F0';
const handleOrange = '#F97316';
const gripCursor = 'url("data:image/svg+xml,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="23" height="23" viewBox="0 0 23 23">' +
  '<circle cx="11.5" cy="11.5" r="8" stroke="white" stroke-width="4" fill="none"/>' +
  '<circle cx="11.5" cy="11.5" r="8" stroke="#2546F0" stroke-width="2" fill="none"/>' +
  '<path d="M11.5 7v9 M7 11.5h9" stroke="#2546F0" stroke-width="2"/></svg>') + '") 11 11, crosshair';
const stabilityColors = { stable: '#15803D', marginal: '#B77908', unstable: '#DC2626' };
const panel = 'rounded border border-swiss-line bg-white/95';
const directions = { ISO: [1, 0.78, 1.12], FRONT: [0, 0, 1], TOP: [0, 1, 0.00001], STITCH: [.27, .72, 1] } as const;
type CameraPreset = keyof typeof directions;
type GizmoAxis = 'free' | 'x' | 'y' | 'z';

const AXIS_SPECS: Array<{
  axis: 'x' | 'y' | 'z';
  label: string;
  color: string;
  hoverColor: string;
  dir: [number, number, number];
  rotation: [number, number, number];
}> = [
  { axis: 'x', label: 'X', color: '#EF4444', hoverColor: '#F87171', dir: [1, 0, 0], rotation: [0, 0, -Math.PI / 2] },
  { axis: 'y', label: 'Y', color: '#16A34A', hoverColor: '#4ADE80', dir: [0, 1, 0], rotation: [0, 0, 0] },
  { axis: 'z', label: 'Z', color: '#2563EB', hoverColor: '#60A5FA', dir: [0, 0, 1], rotation: [Math.PI / 2, 0, 0] },
];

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
  detail,
  preset,
  orbitEnabled,
  resetKey,
  dragBaseY,
}: {
  bounds: Box3;
  detail?: {x:number; y:number; z:number; radius:number};
  preset: { name: CameraPreset; seq: number };
  orbitEnabled: boolean;
  resetKey: string;
  dragBaseY?: number;
}) {
  const controls = useRef<OrbitController>(null);
  const { camera, size, invalidate } = useThree();
  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;

  // Grounding translates every part when a grip becomes the lowest point.
  // Track just that translation, keeping the seam still under the pointer.
  const previousBaseY = useRef<number>();
  useLayoutEffect(() => {
    const prior = previousBaseY.current;
    previousBaseY.current = dragBaseY;
    if (prior === undefined || dragBaseY === undefined || !controls.current) return;
    const shift = dragBaseY - prior;
    camera.position.y += shift;
    controls.current.target.y += shift;
    controls.current.update();
    invalidate();
  }, [camera, dragBaseY, invalidate]);

  useLayoutEffect(() => {
    if (!controls.current) return;
    const box = boundsRef.current;
    const center = detail ? new Vector3(detail.x, detail.y, detail.z) : box.getCenter(new Vector3());
    const radius = detail?.radius ?? Math.max(22, box.getSize(new Vector3()).length() / 2);
    const halfFov = MathUtils.degToRad(16);
    const angle = Math.atan(Math.tan(halfFov) * Math.min(1, size.width / Math.max(1, size.height)));
    const distance = (radius * 1.15) / Math.sin(angle);
    camera.position.copy(new Vector3(...directions[preset.name]).normalize().multiplyScalar(distance).add(center));
    controls.current.target.copy(center);
    controls.current.update();
    invalidate();
  }, [camera, size.width, size.height, preset, resetKey, detail?.x, detail?.y, detail?.z, detail?.radius, invalidate]);

  return <OrbitControls ref={controls} makeDefault enabled={orbitEnabled} enableDamping minDistance={12} maxDistance={20000} />;
}

function CreaseOverlay({ creases }: { creases: OrigamiCrease3D[] }) {
  const lines = useMemo(() => {
    const groups = { M: [] as number[], V: [] as number[] };
    for (const { p1, p2, kind, offsets } of creases) {
      if (!offsets) continue;
      // Follow both physical skins so an orbit can reveal either side of the sheet.
      for (const side of [-1.02, 1.02]) {
        for (const [i, endpoint] of [p1, p2].entries()) {
          groups[kind].push(...endpoint.map((value, axis) => value + side * offsets[i][axis]));
        }
      }
    }
    return { M: new Float32Array(groups.M), V: new Float32Array(groups.V) };
  }, [creases]);
  return <>{(['M', 'V'] as const).map(kind => <lineSegments key={kind} renderOrder={3}>
    <bufferGeometry><bufferAttribute attach="attributes-position" args={[lines[kind], 3]}/></bufferGeometry>
    <lineBasicMaterial color={kind === 'M' ? '#EA580C' : '#0D9488'} depthTest depthWrite={false} toneMapped={false}/>
  </lineSegments>)}</>;
}

function KerfCutOverlay({
  segments,
  material,
  opacity,
}: {
  segments: KerfCutSegment3D[];
  material: MaterialPreset;
  opacity: number;
}) {
  const positions = useMemo(() => {
    const coords: number[] = [];
    for (const { p1, p2, offsets } of segments) {
      // Draw laser-cut kerf line on both outer and inner skins of the bent sheet
      for (const side of [-1.04, 1.04]) {
        for (const [i, endpoint] of [p1, p2].entries()) {
          coords.push(
            endpoint[0] + side * offsets[i][0],
            endpoint[1] + side * offsets[i][1],
            endpoint[2] + side * offsets[i][2],
          );
        }
      }
    }
    return new Float32Array(coords);
  }, [segments]);
  const cutColor = material.category === 'wood' ? '#3B2314' : material.category === 'polymer' ? '#1E3A5F' : '#1F2937';
  return (
    <lineSegments renderOrder={3}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
      </bufferGeometry>
      <lineBasicMaterial
        color={cutColor}
        transparent={opacity < 1}
        opacity={opacity}
        depthTest
        depthWrite={false}
        toneMapped={false}
      />
    </lineSegments>
  );
}

const explodeTravel = 70;

// Use the actual animated panel lift, including when showing the thread midway
// through an explosion. Only the straight through-hole and return runs extend.
function RimThreadView({part, upper, seamY, viewport}: {
  part: Part3DMeshData; upper: RefObject<Group>; seamY: number; viewport: ViewportOptions;
}) {
  const group = useRef<Group>(null);
  const geometry = useMemo(() => {
    // View-only morph. Keep the assembled geometry intact for GLB and XR.
    const g = part.geometry.clone();
    const pos = g.getAttribute('position');
    const delta = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i) - seamY;
      delta[3*i+1] = Math.abs(y) < .0001 ? 0 : Math.sign(y)*explodeTravel;
    }
    g.morphTargetsRelative = true;
    g.morphAttributes.position = [new BufferAttribute(delta, 3)];
    g.computeBoundingSphere();
    return g;
  }, [part.geometry, seamY]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useFrame(() => {
    const lift = (upper.current?.position.y ?? 0) / explodeTravel;
    for (const mesh of group.current!.children) {
      if (mesh instanceof Mesh && mesh.morphTargetInfluences) mesh.morphTargetInfluences[0] = lift;
    }
  });
  return <group ref={group} visible={viewport.assemblyStep !== 1}>
    <mesh args={[geometry]}>
      <meshStandardMaterial {...hardwareMaterial(part)} />
    </mesh>
    {viewport.wireframeCompare && <mesh args={[geometry]} renderOrder={2}>
      <meshBasicMaterial wireframe color={cobalt} transparent opacity={.5} depthWrite={false} />
    </mesh>}
  </group>;
}

function StudioPart({
  part,
  upper,
  sculpting,
  creases,
  kerfCuts,
  pickUnit,
  index,
  material,
  viewport,
  step,
  activeTier,
}: {
  part: Part3DMeshData;
  upper?: RefObject<Group>;
  sculpting?: boolean;
  creases?: OrigamiCrease3D[];
  kerfCuts?: KerfCutSegment3D[];
  pickUnit?: UnitModelTools['addCustomPort'];
  index: number;
  material: MaterialPreset;
  viewport: ViewportOptions;
  step: number;
  activeTier: string | null;
}) {
  const localGroup = useRef<Group>(null);
  const group = upper ?? localGroup;
  const { invalidate, gl } = useThree();
  const target = useMemo(() => new Vector3(...part.explodeDir).multiplyScalar(viewport.explodedFactor * explodeTravel),
    [part.explodeDir, viewport.explodedFactor]);
  useFrame((_, dt) => {
    const pos = group.current!.position;
    if (!pickUnit && pos.distanceToSquared(target) > 0.0001) {
      pos.lerp(target, 1 - Math.exp(-12 * Math.min(dt, 0.1)));
      invalidate();
    } else pos.copy(target);
  });

  const hardware = hardwareMaterial(part);
  const rivet = part.group === 'RIVET';
  const colorBySize = viewport.showPartLabels && !rivet && Boolean(part.tierColor);
  const film = !colorBySize && isRibbonFilm(part);
  const isDimmedByTier = colorBySize && activeTier !== null && part.sizeTier !== activeTier;
  const isHighlightedTier = colorBySize && activeTier !== null && part.sizeTier === activeTier;

  const secondary =
    part.group === 'B' ||
    (part.group === 'STRIP' && part.stepIndex === 2) ||
    (part.group === 'UNIT' && index % 2 === 1);

  const kraftPaper = material.id === 'cardboard' && part.geometry.hasAttribute('color');
  const tint = useMemo(() => {
    if (hardware) return new Color(hardware.color);
    if (colorBySize && part.tierColor) {
      return new Color(part.tierColor);
    }
    const mix = film ? 0 : kraftPaper ? 0.54 : part.group === 'UNIT' ? (secondary ? 0.28 : 0) : secondary ? 0.48 : 0;
    return new Color(part.accentTint ?? material.color).lerp(new Color(material.secondaryColor), mix);
  }, [part.accentTint, part.tierColor, part.group, material, secondary, hardware?.color, colorBySize, kraftPaper, film]);

  const current = viewport.assemblyStep > 0 && viewport.assemblyStep === step;
  const future = viewport.assemblyStep > 0 && step > viewport.assemblyStep;
  const alpha = isDimmedByTier
    ? 0.16
    : future
      ? 0.12
      : viewport.wireframeCompare
        ? 0.32
        : current || rivet || colorBySize
          ? 1
          : film ? .48 : material.opacity ?? 1;

  // Lower metalness slightly during color-coded simulation so metallic materials show distinct colors clearly
  const finish = hardware ?? (film ? RIBBON_FILM_FINISH : null);
  const metalness = finish?.metalness ?? (colorBySize ? Math.min(material.metalness, 0.22) : material.metalness);
  const roughness = finish?.roughness ?? (colorBySize ? Math.max(material.roughness, 0.44) : material.roughness);

  return <group ref={group}>
    {creases && creases.length > 0 && (creases[0].perforation
      ? <MetalFoldOverlay creases={creases}/> : <CreaseOverlay creases={creases}/>)}
    {kerfCuts && kerfCuts.length > 0 && <group matrixAutoUpdate={false} matrix={part.kerfPose?.matrix}>
      <KerfCutOverlay segments={kerfCuts} material={material} opacity={future || isDimmedByTier ? 0.18 : 0.92} /></group>}
    <mesh geometry={part.geometry}
      onPointerMove={sculpting ? e => {
        if (!e.buttons && !e.intersections.some(i => i.object.userData.controlHandle)) gl.domElement.style.cursor = gripCursor;
      } : undefined}
      onPointerOut={sculpting ? () => {
        if (gl.domElement.style.cursor.includes('crosshair')) gl.domElement.style.cursor = 'auto';
      } : undefined}
      onClick={pickUnit ? e => {
        e.stopPropagation();
        if (e.delta > 4 || e.intersections.some(i => i.object.userData.controlHandle)) return;
        if (!e.face) return pickUnit(e.point.toArray(), [0, 0, 0]);
        const normal = e.face.normal.clone().transformDirection(e.object.matrixWorld);
        const {a,b,c} = e.face;
        pickUnit(e.point.toArray(), normal.toArray(), e.barycoord
          ? {vertices:[a,b,c],weights:e.barycoord.toArray()} : undefined);
      } : undefined}>
      {/* The closed strip already has two skins. Blend the film once per crossing. */}
      <meshStandardMaterial color={tint} metalness={metalness} vertexColors={kraftPaper} envMapIntensity={kraftPaper ? .23 : 1}
        roughness={roughness} side={film ? FrontSide : DoubleSide} opacity={alpha} toneMapped={!film}
        emissive={isHighlightedTier || film ? tint : current ? cobalt : '#000000'}
        emissiveIntensity={isHighlightedTier ? 0.2 : film ? 0.16 : 0.13}
        transparent={alpha < 1} depthWrite={alpha === 1} polygonOffset={viewport.wireframeCompare}
        polygonOffsetFactor={1} polygonOffsetUnits={1} />
    </mesh>
    {viewport.wireframeCompare && <mesh geometry={part.geometry} renderOrder={2}>
      <meshBasicMaterial wireframe color={cobalt} transparent opacity={future ? 0.12 : 0.76} depthWrite={false} />
    </mesh>}
    {viewport.showPartLabels && !rivet && !future && !isDimmedByTier && (
      <Html position={part.centroid} center style={{ pointerEvents: 'none' }}>
        <span
          className="whitespace-nowrap rounded border bg-white/95 px-1 py-0.5 font-mono text-[9px] font-bold shadow-sm"
          style={{
            borderColor: part.tierColor ?? '#15803D',
            color: part.tierColor ?? '#15803D',
          }}
        >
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

// Keep a paper control point easy to pick when the sheet is zoomed out, and
// small enough to see individual strips when zoomed in for detailed work.
function HandleAnchor({ position, fixedSize, children }: {
  position: ControlHandle3D['position']; fixedSize: boolean; children: React.ReactNode;
}) {
  const group = useRef<Group>(null);
  useFrame(({ camera, viewport }) => {
    if (fixedSize && group.current) {
      const { factor } = viewport.getCurrentViewport(camera, group.current.position);
      group.current.scale.setScalar(1 / factor);
    }
  }, -0.5); // After OrbitControls and before the text labels project onto the screen.
  return <group ref={group} position={position}>{children}</group>;
}

interface DragState {
  startCamera: Camera;
  pointerId: number;
  startX: number;
  startY: number;
  moved: boolean;
  id: string;
  axis: GizmoAxis;
  axisVec: Vector3;
  plane: Plane;
  startHit: Vector3;
  startOffset: [number, number, number];
}

function ControlHandlesLayer({
  cancelRef,
  handles,
  sculpt = false,
  scale,
  selectedId,
  onSelect,
  onDragChange,
  onUpdateControlPoint,
}: {
  handles: ControlHandle3D[];
  cancelRef: { current: (() => boolean) | null };
  sculpt?: boolean;
  scale: number;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onDragChange: (dragging: { id: string; axis: GizmoAxis } | null) => void;
  onUpdateControlPoint: (id: string, offset: { dx: number; dy: number; dz: number }) => void;
}) {
  const { camera, gl, invalidate, controls } = useThree();
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [hoveredAxis, setHoveredAxis] = useState<'x' | 'y' | 'z' | null>(null);
  const [dragging, setDragging] = useState<{ id: string; axis: GizmoAxis } | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const raycaster = useMemo(() => new Raycaster(), []);
  const ndc = useMemo(() => new Vector2(), []);
  const hit = useMemo(() => new Vector3(), []);
  // Looking directly along an axis projects it onto the free-drag sphere.
  // Keep that axis editable via the numerical fields and restore it on orbit.
  const [endOnAxis, setEndOnAxis] = useState<GizmoAxis>();
  const viewDirection = useMemo(() => new Vector3(), []);
  useFrame(() => {
    if (!sculpt || !selectedId || dragRef.current) return;
    camera.getWorldDirection(viewDirection);
    const endOn = AXIS_SPECS.find(({ axis }) => Math.abs(viewDirection[axis]) > .975)?.axis;
    if (endOn !== endOnAxis) setEndOnAxis(endOn);
  });
  // The parent supplies a fresh patch callback with every geometry rebuild.
  // Keep the drag listeners attached until the gesture finishes.
  const update = useRef(onUpdateControlPoint);
  useLayoutEffect(() => { update.current = onUpdateControlPoint; });

  useEffect(() => {
    const dom = gl.domElement;
    function onPointerMove(e: PointerEvent) {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) <= 4) return;
      drag.moved = true;
      const rect = dom.getBoundingClientRect();
      ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      // Screen travel is measured in the initial frame, even if grounding
      // the lower panel moves the live camera while dragging.
      raycaster.setFromCamera(ndc, drag.startCamera);
      if (raycaster.ray.intersectPlane(drag.plane, hit)) {
        const delta = hit.clone().sub(drag.startHit);
        const inv = 1 / Math.max(50, scale);
        const clamp = (v: number) => Math.max(-0.35, Math.min(0.35, Number(v.toFixed(4))));

        if (drag.axis === 'free') {
          update.current(drag.id, {
            dx: clamp(drag.startOffset[0] + delta.x * inv),
            dy: clamp(drag.startOffset[1] + delta.y * inv),
            dz: clamp(drag.startOffset[2] + delta.z * inv),
          });
        } else {
          // Project pointer movement strictly onto the active manipulation axis
          const travel = delta.dot(drag.axisVec) * inv;
          update.current(drag.id, {
            dx: drag.axis === 'x' ? clamp(drag.startOffset[0] + travel) : drag.startOffset[0],
            dy: drag.axis === 'y' ? clamp(drag.startOffset[1] + travel) : drag.startOffset[1],
            dz: drag.axis === 'z' ? clamp(drag.startOffset[2] + travel) : drag.startOffset[2],
          });
        }
        invalidate();
      }
    }
    function onPointerUp(e?: PointerEvent | FocusEvent) {
      if (!dragRef.current || (e && 'pointerId' in e && e.pointerId !== dragRef.current.pointerId)) return;
      const { pointerId } = dragRef.current;
      dragRef.current = null;
      try {
        if (dom.hasPointerCapture(pointerId)) dom.releasePointerCapture(pointerId);
      } catch { /* Capture may already have ended. */ }
      if (controls) (controls as OrbitController).enabled = true;
      setDragging(null);
      onDragChange(null);
      dom.style.cursor = 'auto';
      invalidate();
    }
    function cancelDrag() {
      const drag = dragRef.current;
      if (!drag) return false;
      const [dx, dy, dz] = drag.startOffset;
      try { update.current(drag.id, { dx, dy, dz }); }
      finally { onPointerUp(); }
      return true;
    }
    function visibilityChanged() { if (document.hidden) onPointerUp(); }
    cancelRef.current = cancelDrag;
    dom.addEventListener('lostpointercapture', onPointerUp);
    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('blur', onPointerUp);
    return () => {
      cancelRef.current = null;
      dom.removeEventListener('lostpointercapture', onPointerUp);
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerUp);
      window.removeEventListener('blur', onPointerUp);
      onPointerUp();
      dom.style.cursor = 'auto';
    };
  }, [cancelRef, camera, controls, gl, hit, invalidate, ndc, onDragChange, raycaster, scale]);

  function startDrag(handle: ControlHandle3D, axis: GizmoAxis, e: ThreeEvent<PointerEvent>) {
    e.stopPropagation();
    if (dragRef.current || e.button !== 0 || !e.isPrimary) return;
    if (controls) (controls as OrbitController).enabled = false;
    onSelect(handle.id);
    const pos = new Vector3(...handle.position);
    const camDir = new Vector3();
    camera.getWorldDirection(camDir);

    let axisVec = new Vector3(1, 0, 0);
    let plane: Plane;

    if (axis === 'free') {
      plane = new Plane().setFromNormalAndCoplanarPoint(camDir.clone().negate(), pos);
    } else {
      axisVec =
        axis === 'x' ? new Vector3(1, 0, 0) : axis === 'y' ? new Vector3(0, 1, 0) : new Vector3(0, 0, 1);
      // Build a drag plane containing `axisVec` and facing the camera as directly as possible
      const side = new Vector3().crossVectors(camDir, axisVec);
      let planeNormal = new Vector3().crossVectors(axisVec, side);
      if (planeNormal.lengthSq() < 1e-6) {
        planeNormal = camDir.clone().negate();
      } else {
        planeNormal.normalize();
      }
      plane = new Plane().setFromNormalAndCoplanarPoint(planeNormal, pos);
    }

    const startHit = new Vector3();
    if (!e.ray.intersectPlane(plane, startHit)) startHit.copy(pos);
    dragRef.current = {
      startCamera: sculpt ? camera.clone() : camera,
      pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, moved: false,
      id: handle.id,
      axis,
      axisVec,
      plane,
      startHit,
      startOffset: [...handle.offset],
    };
    try { gl.domElement.setPointerCapture(e.pointerId); }
    catch { /* Synthetic pointers still use the window listeners. */ }
    const nextDrag = { id: handle.id, axis };
    setDragging(nextDrag);
    onDragChange(nextDrag);
    gl.domElement.style.cursor = 'grabbing';
    invalidate();
  }

  const sphereRadius = sculpt ? 7 : Math.max(4.6, scale * 0.022);
  const axisLen = sculpt ? 53 : Math.max(36, scale * 0.19);
  const shaftRadius = Math.max(1.2, sphereRadius * 0.25);
  const coneRadius = Math.max(3.2, sphereRadius * 0.68);
  const coneHeight = Math.max(9.5, axisLen * 0.24);
  const hitRadius = sculpt ? 7 : Math.max(5.5, sphereRadius * 1.15);

  return (
    <group>
      {handles.map((h) => {
        const isSelected = selectedId === h.id;
        const isDragging = dragging?.id === h.id;
        const isHovered = hoveredId === h.id;
        const moved = Math.abs(h.offset[0]) + Math.abs(h.offset[1]) + Math.abs(h.offset[2]) > 0.001;
        const activeColor = sculpt && !isSelected ? cobalt : isDragging ? '#EA580C' : isSelected ? '#F97316' : moved ? handleOrange : isHovered ? '#3B82F6' : cobalt;

        return (
          <group key={h.id}>
            {moved && (
              <>
                <Line points={[h.basePosition, h.position]} color={handleOrange} lineWidth={1.4} dashed dashSize={4} gapSize={3} depthTest={false} renderOrder={9} />
                <mesh position={h.basePosition} scale={sculpt ? scale / 300 : 1} renderOrder={9}>
                  <sphereGeometry args={[sphereRadius * 0.42, 12, 10]} />
                  <meshBasicMaterial color={handleOrange} transparent opacity={0.55} depthTest={false} />
                </mesh>
              </>
            )}

            <HandleAnchor position={h.position} fixedSize={sculpt}>
            {/* Central clickable / free-draggable control point sphere */}
            <mesh
              userData={{ controlHandle: true, controlBall: true }}
              renderOrder={sculpt ? 15 : 11}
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
              onPointerDown={(e) => startDrag(h, 'free', e)}
            >
              <sphereGeometry args={[sphereRadius * (isDragging ? 1.32 : isSelected || isHovered ? 1.18 : 1), 20, 16]} />
              <meshStandardMaterial
                color={activeColor}
                emissive={activeColor}
                emissiveIntensity={isDragging ? 0.55 : isSelected || isHovered ? 0.38 : 0.2}
                roughness={0.25}
                metalness={0.1}
                transparent={sculpt}
                depthTest={false}
              />
            </mesh>

            {/* Outer halo ring for legibility */}
            <mesh renderOrder={sculpt ? 14 : 10}>
              <sphereGeometry args={[sphereRadius * (isSelected ? 1.55 : isHovered ? 1.35 : 1.26), 18, 14]} />
              <meshBasicMaterial color="#ffffff" transparent opacity={isSelected ? 0.55 : isHovered ? 0.45 : 0.25} depthTest={false} />
            </mesh>

            {/* 3D RGB XYZ Manipulation Axes shown when this control point is clicked/selected */}
            {isSelected && (
              <group>
                {AXIS_SPECS.map((spec) => {
                  if (spec.axis === endOnAxis) return null;
                  const axisActive =
                    (isDragging && dragging?.axis === spec.axis) || hoveredAxis === spec.axis;
                  const c = axisActive ? spec.hoverColor : spec.color;
                  const dir = new Vector3(...spec.dir);
                  const shaftCenter = dir.clone().multiplyScalar(axisLen * 0.5);
                  const conePos = dir.clone().multiplyScalar(axisLen + coneHeight * 0.45);
                  const labelPos = dir.clone().multiplyScalar(axisLen + coneHeight + 6);

                  return (
                    <group key={spec.axis}>
                      {/* Invisible wider hit cylinder for effortless axis grabbing */}
                      <mesh
                        userData={{ controlHandle: true }}
                        position={dir.clone().multiplyScalar(sculpt ? (axisLen + coneHeight + 18) / 2 : axisLen * 0.58)}
                        rotation={spec.rotation}
                        renderOrder={13}
                        onPointerOver={(e) => {
                          if (sculpt && e.intersections.some(i => i.object.userData.controlBall)) return;
                          e.stopPropagation();
                          setHoveredAxis(spec.axis);
                          if (!dragRef.current) gl.domElement.style.cursor = 'pointer';
                          invalidate();
                        }}
                        onPointerOut={() => {
                          setHoveredAxis((cur) => (cur === spec.axis ? null : cur));
                          if (!dragRef.current) gl.domElement.style.cursor = 'auto';
                          invalidate();
                        }}
                        onPointerDown={(e) => {
                          // An axis pointing at the camera can cover the central sphere.
                          if (sculpt && e.intersections.some(i => i.object.userData.controlBall)) return;
                          startDrag(h, spec.axis, e);
                        }}
                      >
                        <cylinderGeometry args={[hitRadius, hitRadius, axisLen + coneHeight - (sculpt ? 18 : 0), 10]} />
                        <meshBasicMaterial transparent opacity={0} depthWrite={false} depthTest={false} />
                      </mesh>

                      {/* Visible axis shaft */}
                      <mesh position={shaftCenter} rotation={spec.rotation} renderOrder={12}>
                        <cylinderGeometry args={[shaftRadius * (axisActive ? 1.45 : 1), shaftRadius * (axisActive ? 1.45 : 1), axisLen, 12]} />
                        <meshBasicMaterial color={c} transparent={sculpt} depthTest={false} />
                      </mesh>

                      {/* Visible arrowhead cone */}
                      <mesh position={conePos} rotation={spec.rotation} renderOrder={12}>
                        <coneGeometry args={[coneRadius * (axisActive ? 1.25 : 1), coneHeight, 14]} />
                        <meshBasicMaterial color={c} transparent={sculpt} depthTest={false} />
                      </mesh>

                      {/* Axis letter badge */}
                      <Html position={[labelPos.x, labelPos.y, labelPos.z]} center style={{ pointerEvents: 'none' }}>
                        <span
                          className="rounded px-1 py-0.2 font-mono text-[9px] font-bold text-white shadow"
                          style={{ backgroundColor: c }}
                        >
                          {spec.label}
                        </span>
                      </Html>
                    </group>
                  );
                })}
              </group>
            )}

            {sculpt && (isHovered || isDragging || isSelected) && (
              <Html center style={{ pointerEvents: 'none' }}>
                <span className="absolute right-3 bottom-1 whitespace-nowrap rounded bg-swiss-ink px-1 py-0.5 font-mono text-[10px] text-white">{h.id}</span>
              </Html>
            )}
            {!sculpt && (isHovered || isDragging || isSelected) && (
              <Html position={[0, sphereRadius * 2.4, 0]} center style={{ pointerEvents: 'none' }}>
                <div className="whitespace-nowrap rounded bg-[#111111]/90 px-2 py-0.5 font-mono text-[10px] text-white shadow">
                  {h.id} · {h.label}
                  {isDragging
                    ? dragging?.axis === 'free'
                      ? '（自由拖动中）'
                      : `（沿 ${dragging?.axis.toUpperCase()} 轴拖动）`
                    : isSelected
                      ? ` (${Math.round(h.offset[0] * scale)}, ${Math.round(h.offset[1] * scale)}, ${Math.round(h.offset[2] * scale)} mm)`
                      : '（点击展开操控轴）'}
                </div>
              </Html>
            )}
            </HandleAnchor>
          </group>
        );
      })}
    </group>
  );
}

/**
 * Architectural 3D bounding-box dimension guide (W × H × D mm) rendered around the model.
 */
function DimensionBox3D({ bounds, boundingBoxMm, backEdge }: { bounds: Box3; boundingBoxMm: [number, number, number]; backEdge?: boolean }) {
  if (bounds.isEmpty()) return null;
  const { min, max } = bounds;
  const [w, h, d] = boundingBoxMm.map(n => Math.round(n));
  const maxDim = Math.max(w, h, d, 40);
  const gap = Math.max(8, maxDim * 0.06);
  const tick = Math.max(3, maxDim * 0.022);
  const lineCol = '#2546F0';

  const yFloor = Math.max(0.4, min.y + 0.4);
  const zFront = max.z + gap;
  const xRight = max.x + gap;
  const heightZ = backEdge ? min.z : max.z;

  return (
    <group>
      {/* X Width line (front-bottom) */}
      <Line points={[[min.x, yFloor, zFront], [max.x, yFloor, zFront]]} color={lineCol} lineWidth={1.4} />
      <Line points={[[min.x, yFloor, zFront - tick], [min.x, yFloor, zFront + tick]]} color={lineCol} lineWidth={1.4} />
      <Line points={[[max.x, yFloor, zFront - tick], [max.x, yFloor, zFront + tick]]} color={lineCol} lineWidth={1.4} />
      <Html position={[(min.x + max.x) / 2, yFloor, zFront + tick * 1.4]} center style={{ pointerEvents: 'none' }}>
        <span className="whitespace-nowrap rounded border border-swiss-cobalt/40 bg-white/95 px-1.5 py-0.5 font-mono text-[10px] font-bold text-swiss-cobalt shadow-sm">
          宽 {w} mm
        </span>
      </Html>

      {/* Z Depth line (right-bottom) */}
      <Line points={[[xRight, yFloor, min.z], [xRight, yFloor, max.z]]} color={lineCol} lineWidth={1.4} />
      <Line points={[[xRight - tick, yFloor, min.z], [xRight + tick, yFloor, min.z]]} color={lineCol} lineWidth={1.4} />
      <Line points={[[xRight - tick, yFloor, max.z], [xRight + tick, yFloor, max.z]]} color={lineCol} lineWidth={1.4} />
      <Html position={[xRight + tick * 1.6, yFloor, (min.z + max.z) / 2]} center style={{ pointerEvents: 'none' }}>
        <span className="whitespace-nowrap rounded border border-swiss-cobalt/40 bg-white/95 px-1.5 py-0.5 font-mono text-[10px] font-bold text-swiss-cobalt shadow-sm">
          深 {d} mm
        </span>
      </Html>

      {/* Keep the vertical ruler clear of the strips in the default view. */}
      <Line points={[[xRight, min.y, heightZ], [xRight, max.y, heightZ]]} color="#111111" lineWidth={1.4} />
      <Line points={[[xRight - tick, min.y, heightZ], [xRight + tick, min.y, heightZ]]} color="#111111" lineWidth={1.4} />
      <Line points={[[xRight - tick, max.y, heightZ], [xRight + tick, max.y, heightZ]]} color="#111111" lineWidth={1.4} />
      <Html position={[xRight + tick * 1.6, (min.y + max.y) / 2, heightZ]} center style={{ pointerEvents: 'none' }}>
        <span className="whitespace-nowrap rounded border border-swiss-line bg-white/95 px-1.5 py-0.5 font-mono text-[10px] font-bold text-swiss-ink shadow-sm">
          高 {h} mm
        </span>
      </Html>
    </group>
  );
}

/**
 * Right-side vertical column displaying each size tier's color swatch, 2D top-view silhouette,
 * piece count, and exact dimensions when Part Labels / Size Color Simulation is active.
 */
function SizeLegendColumn({
  tiers,
  isSelfLock,
  boundingBoxMm,
  activeTier,
  onHoverTier,
  onToggleTier,
  onClose,
}: {
  tiers: ModuleTierSummary[];
  isSelfLock: boolean;
  boundingBoxMm: [number, number, number];
  activeTier: string | null;
  onHoverTier: (tier: string | null) => void;
  onToggleTier: (tier: string) => void;
  onClose: () => void;
}) {
  return (
    <aside
      aria-label="不同尺寸零件顶视图与尺寸"
      className={panel + ' pointer-events-auto min-h-0 flex-1 overflow-y-auto w-[176px] shadow-sm'}
    >
      <div className="flex items-center justify-between border-b border-swiss-line bg-swiss-paper px-2.5 py-1.5">
        <div>
          <p className="text-[11px] font-bold text-swiss-ink">尺寸分色顶视图</p>
          <p className="font-mono text-[9px] text-swiss-muted">共 {tiers.length} 种规格 · 点选高亮</p>
          <p className="mt-0.5 font-mono text-[9px] font-semibold text-swiss-cobalt">
            整体 {boundingBoxMm.map(n => Math.round(n)).join('×')} mm
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="关闭零件分色视图"
          className="grid h-6 w-6 place-items-center rounded text-swiss-muted hover:bg-swiss-subtle hover:text-swiss-ink"
        >
          <X size={13} />
        </button>
      </div>

      <div className="space-y-2 p-2">
        {tiers.map((tier) => {
          const w = Math.max(1, tier.widthMm);
          const h = Math.max(1, tier.heightMm);
          const pad = Math.max(w, h) * 0.08;
          const isSelected = activeTier === tier.tier;

          return (
            <button
              key={tier.tier}
              type="button"
              onMouseEnter={() => onHoverTier(tier.tier)}
              onMouseLeave={() => onHoverTier(null)}
              onClick={() => onToggleTier(tier.tier)}
              className={
                'block w-full rounded border bg-white p-1.5 text-left transition-all ' +
                (isSelected ? 'ring-2 ring-offset-1' : 'border-swiss-line hover:border-swiss-ink/40')
              }
              style={isSelected ? { borderColor: tier.color, boxShadow: `0 0 0 1px ${tier.color}` } : undefined}
            >
              <div className="mb-1 flex items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ backgroundColor: tier.color }} />
                  {tier.tier}
                </span>
                <span className="rounded bg-swiss-subtle px-1.5 py-0.5 font-mono text-[9px] font-semibold text-swiss-ink">
                  ×{tier.count} 件
                </span>
              </div>

              {/* 2D Top-View CAD Silhouette */}
              <div className="mb-1.5 grid h-[74px] w-full place-items-center rounded border border-swiss-line/70 bg-[#FAF9F6] p-1">
                <svg
                  viewBox={`${-pad} ${-pad} ${w + pad * 2} ${h + pad * 2}`}
                  className="h-full w-full"
                  preserveAspectRatio="xMidYMid meet"
                  role="img"
                  aria-label={`${tier.tier} 顶视图`}
                >
                  <g transform={`translate(0 ${h}) scale(1 -1)`}>
                    {tier.previewContours.map((poly, idx) => (
                      <polygon
                        key={`c-${idx}`}
                        points={poly.map((p) => `${p.x},${p.y}`).join(' ')}
                        fill={`${tier.color}28`}
                        stroke={tier.color}
                        strokeWidth={1.3}
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                    {tier.previewHoles.map((hole, idx) => (
                      <polygon
                        key={`h-${idx}`}
                        points={hole.map((p) => `${p.x},${p.y}`).join(' ')}
                        fill="#FAF9F6"
                        stroke={tier.color}
                        strokeWidth={1.0}
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                    {(tier.previewCutPaths ?? []).map((path, idx) => (
                      <polyline
                        key={`p-${idx}`}
                        points={path.map((p) => `${p.x},${p.y}`).join(' ')}
                        fill="none"
                        stroke={tier.color}
                        strokeWidth={0.8}
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                    {(tier.previewCircles ?? []).map((circle, idx) => (
                      <circle
                        key={`ci-${idx}`}
                        cx={circle.cx}
                        cy={circle.cy}
                        r={circle.r}
                        fill="#FAF9F6"
                        stroke={tier.color}
                        strokeWidth={0.9}
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                    {tier.previewScores.map((line, idx) => (
                      <line
                        key={`s-${idx}`}
                        x1={line.x1}
                        y1={line.y1}
                        x2={line.x2}
                        y2={line.y2}
                        stroke="#2563EB"
                        strokeWidth={0.75}
                        strokeDasharray="2 1.5"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                  </g>
                </svg>
              </div>

              <div className="flex flex-col gap-0.5 font-mono text-[9.5px] leading-tight">
                {isSelfLock ? (
                  <>
                    <div className="flex items-center justify-between">
                      <span className="text-swiss-muted">外径</span>
                      <strong style={{ color: tier.color }}>Ø {tier.diameterMm} mm</strong>
                    </div>
                    <div className="flex items-center justify-between text-swiss-muted">
                      <span>展开</span>
                      <span>{tier.widthMm} × {tier.heightMm} mm</span>
                    </div>
                  </>
                ) : (
                  <div className="flex items-center justify-between">
                    <span className="text-swiss-muted">尺寸</span>
                    <strong style={{ color: tier.color }}>{tier.widthMm} × {tier.heightMm} mm</strong>
                  </div>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </aside>
  );
}

export function Viewport3D({
  selectedCpId, onSelectCp: setSelectedCpId,
  origamiSnapOptions,
  state,
  output,
  viewport,
  onPatchState,
  onChangeViewport,
  onUpdateControlPoint,
  onResetControlPoints,
  kerfTools,
  unitTools,
}: Viewport3DProps) {
  const cancelDragRef = useRef<(() => boolean) | null>(null);
  const isPreviewMode = viewport.explodedFactor > 0 || viewport.assemblyStep > 0;
  const [origamiNotice, setOrigamiNotice] = useState<{ text: string } | null>(null);
  useEffect(() => {
    if (!origamiNotice) return;
    const timer = window.setTimeout(() => setOrigamiNotice(null), 3000);
    return () => window.clearTimeout(timer);
  }, [origamiNotice]);
  const [preset, setPreset] = useState<{ name: CameraPreset; seq: number }>({ name: 'ISO', seq: 0 });
  const bottomBar = useRef<HTMLDivElement>(null);
  const [hudBottom, setHudBottom] = useState(56);
  useLayoutEffect(() => {
    const bar = bottomBar.current;
    if (!bar) return;
    const observer = new ResizeObserver(() => setHudBottom(Math.max(56, bar.offsetHeight + 20)));
    observer.observe(bar);
    return () => observer.disconnect();
  }, []);
  const [expanded, setExpanded] = useState(false);
  const [showDimensions, setShowDimensions] = useState(true);
  const [draggingCp, setDraggingCp] = useState<{ id: string; axis: GizmoAxis } | null>(null);
  const [hoveredTier, setHoveredTier] = useState<string | null>(null);
  const [pinnedTier, setPinnedTier] = useState<string | null>(null);

  const { stability, assemblySteps, parts3D, controlHandles, moduleTiers } = output;
  const rimUpper = useRef<Group>(null);
  const [bbW, bbH, bbD] = stability.boundingBoxMm.map(n => Math.round(n));
  const step = assemblySteps.find(s => s.step === viewport.assemblyStep);
  const partSteps = useMemo(() => new Map(assemblySteps.flatMap(s => s.partIds.map(id => [id, s.step] as const))), [assemblySteps]);
  const hasDeformation = state.surface.controlPoints.some(cp => cp.dx !== 0 || cp.dy !== 0 || cp.dz !== 0);
  const isSelfLock = state.module === 'selfLock';
  const isSelfLockUnit = isSelfLock && state.selfLock.viewMode === 'unit';
  const isOrigami = state.module === 'origami';
  const isPullCut = state.module === 'pullCut';
  const pc = state.pullCut;
  const isUnitModel = state.module === 'unitModel';
  const unitInfo = output.unitModelAssembly ?? output.pullCutAssembly;
  const targetSizeMm = isPullCut ? pc.sheetDiameter : state.unitModel.targetSizeMm;
  const { rimPair, canSculpt, sculpting, setSculpting, selectedSculptId, selectSculptPoint } = unitTools;
  const frontHole = rimPair && unitInfo?.rimLace?.frontHole;
  const stitchView = preset.name === 'STITCH' && frontHole && unitInfo ? {
    x: frontHole.x, y: unitInfo.ports[0].position[1], z: -frontHole.y,
    radius: Math.max(15, Math.min(55, pc.rimPitchMm * 1.5), viewport.explodedFactor * explodeTravel + 10),
  } : undefined;
  useEffect(() => {
    if (preset.name === 'STITCH' && !frontHole) setPreset({ name: 'ISO', seq: preset.seq + 1 });
  }, [preset, frontHole]);
  const unitConnected = unitInfo?.mode === 'connect' && !rimPair;
  const unitMotionLimit = unitInfo?.connectLayout === 'hingeStrip' ? 120 : 65;
  const pendingPort = unitTools.pendingParentPort;
  const notice = isOrigami ? origamiNotice?.text : unitInfo ? unitTools.notice : undefined;
  const unitSingle = unitInfo?.mode === 'single';
  const [pickWarning, setPickWarning] = useState('');
  const points = pc.controlPoints ?? [];
  // Assembly offsets are preview-only. Always pick on the finished assembly.
  useEffect(() => {
    setPickWarning('');
    if (!sculpting) return;
    setExpanded(false);
    onChangeViewport({ explodedFactor: 0, assemblyStep: 0 });
  }, [sculpting, onChangeViewport]);
  const showSculpt = sculpting && !isPreviewMode;

  function pickSculptPoint(unitId: string, hit?: SheetHit) {
    if (!hit || (unitId !== 'PC1' && unitId !== 'PC2')) return setPickWarning('请点击有效模型表面');
    if (rimPair && isPullCutRimHit(pc, hit)) return setPickWarning('外圈已锁定，请往内选取纸带');
    const sheetPoint = pickPullCutPoint(pc, hit);
    const faceHint = pickPullCutFace(pc, hit);
    const existing = points.find(p => p.unitId === unitId &&
      (!p.faceHint || p.faceHint.every(i => faceHint.includes(i))) &&
      new Vector3(...p.sheetPoint).distanceToSquared(new Vector3(...sheetPoint)) < 1e-10);
    setPickWarning('');
    if (existing) return selectSculptPoint(existing.id);
    if (points.length >= MAX_PULL_POINTS) return setPickWarning('已达上限，删除一个控制点后可继续添加');
    let index = 1;
    while (points.some(p => p.id === 'C' + index)) index++;
    // Pin the paper where the user found it, including any pull from nearby points.
    const offset = new Vector3(...pickPullCutOffset(pc, hit, unitId)).clampScalar(-.35, .35).toArray();
    const point: PullCutControlPoint = { id: 'C' + index, unitId, sheetPoint, faceHint,
      offset, radius: DEFAULT_PULL_RADIUS };
    onPatchState({ pullCut: { controlPoints: [...points, point] } });
    selectSculptPoint(point.id);
  }
  function updateSculptPoint(id: string, { dx, dy, dz }: { dx: number; dy: number; dz: number }) {
    const offset: PullCutControlPoint['offset'] = [dx, dy, dz];
    onPatchState({ pullCut: { controlPoints: points.map(p => p.id === id ? { ...p, offset } : p) } });
  }

  const { playing: unitPlaying, animate: animateUnit } = unitTools;
  const unitAngle = useRef(0);
  unitAngle.current = unitInfo?.pivotMotionDeg ?? 0;
  useEffect(() => {
    if (!unitPlaying || !unitConnected) return;
    // Keep the grid moving above its inversion limit and ease in from the manual setting.
    const grid = unitInfo.connectLayout === 'staggeredGrid';
    const mid = grid ? 28 : 0, amplitude = grid ? 27 : unitInfo.connectLayout === 'hingeStrip' ? 55 : 60;
    const initial = MathUtils.clamp(unitAngle.current, -unitMotionLimit, unitMotionLimit);
    const phase = Math.asin(MathUtils.clamp((initial - mid) / amplitude, -1, 1));
    const start = performance.now();
    let frame: number;
    function tick(now: number) {
      const elapsed = (now - start) / 1000;
      const angle = mid + amplitude * Math.sin(phase + elapsed);
      animateUnit(Math.round(MathUtils.lerp(initial, angle, Math.min(1, elapsed * 2))));
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [unitPlaying, unitConnected, unitInfo?.connectLayout, unitMotionLimit, animateUnit]);

  const ribbon = output.ribbonArchMetrics;
  const isKerfBend = state.module === 'kerfBend';
  const kerf = output.kerfAssembly, hinged = kerf?.mode === 'hinge';
  const {playing,animate} = kerfTools;
  const angleRef = useRef(24);
  angleRef.current = kerf?.pivotMotionDeg ?? 24;
  useEffect(()=>{
    if (!playing || !hinged) return;
    const grid = kerf?.layout === 'staggeredGrid';
    const mid = grid ? 25 : 0, amplitude = grid ? 27 : 55;
    const phase = Math.asin(MathUtils.clamp((angleRef.current-mid)/amplitude,-1,1));
    const start = performance.now();
    let frame = 0, last = -Infinity;
    function tick(now:number) {
      if (now-last >= 32) {
        last = now;
        animate(Math.round(mid+amplitude*Math.sin(phase+(now-start)*.001)));
      }
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return ()=>cancelAnimationFrame(frame);
  },[playing,hinged,kerf?.layout,animate]);
  const isOrigamiSurface = isOrigami && state.origami.assemblyMode === 'surface';
  const isOrigamiSnap = isOrigami && state.origami.assemblyMode === 'snap';
  const isOrigamiSingle = isOrigami && !isOrigamiSurface && !isOrigamiSnap;
  const hideSurfaceGuides = (isUnitModel && state.unitModel.assemblyMode !== 'surface') || isSelfLockUnit || (isOrigami && !isOrigamiSurface) || isKerfBend || isPullCut || !!ribbon;
  const assembly = output.origamiAssembly;
  const kindLabel = assembly?.connectorKind === 'point' ? '点' : '面';
  const creasesByPart = useMemo(() => {
    const groups = new Map<string, OrigamiCrease3D[]>();
    for (const crease of output.origamiCreases3D ?? []) {
      if (!crease.partId) continue;
      const group = groups.get(crease.partId);
      if (group) group.push(crease);
      else groups.set(crease.partId, [crease]);
    }
    return groups;
  }, [output.origamiCreases3D]);
  const activeHinge = resolveOrigamiHingeMode(state.origami.hingeMode, state.material.thickness);
  const singleSheet = isOrigamiSingle && (activeHinge === 'scoreCrease' || activeHinge === 'metalFold');
  const activeTier = hoveredTier ?? pinnedTier;

  // Clear selected control point when switching surface or entering single-unit mode
  useEffect(() => {
    if (hideSurfaceGuides) setSelectedCpId(null);
    setDraggingCp(null);
  }, [state.surface.type, hideSurfaceGuides]);

  // Clear pinned tier when turning off part labels or changing module
  useEffect(() => {
    if (!viewport.showPartLabels) {
      setPinnedTier(null);
      setHoveredTier(null);
    }
  }, [viewport.showPartLabels, state.module]);

  const kerfUnits = state.kerfBend.hingedUnits ?? [];
  const snapUnits = (isPullCut ? pc : state.unitModel).snappedUnits;
  const kerfJoint = hinged && kerf.layout === 'customSnap'
    ? kerfUnits.find(u => u.id === kerfTools.selectedId) : undefined;
  const unitJoint = unitConnected && unitInfo.connectLayout === 'snap'
    ? snapUnits.find(u => u.id === unitTools.selectedId) : undefined;
  const joint = kerfJoint ?? unitJoint;

  function clearSelection() {
    setSelectedCpId(null);
    selectSculptPoint(null);
    kerfTools.select(null);
    unitTools.select('');
  }
  function removeJoint() {
    if (kerfJoint) kerfTools.removeUnit(kerfJoint.id);
    else if (unitJoint) unitTools.removeUnit(unitJoint.id);
  }
  function editJoint(angle: number, flip: boolean) {
    if (kerfJoint) {
      kerfTools.setPlaying(false);
      kerfTools.update({ hingedUnits: kerfUnits.map(u => u === kerfJoint ? { ...u, pivotAngleDeg: angle, flip } : u) });
    } else if (unitJoint) {
      unitTools.setPlaying(false);
      unitTools.setUnits(snapUnits.map(u => u === unitJoint ? { ...u, rollDeg: angle, flip } : u));
    }
  }
  const jointAngle = kerfJoint?.pivotAngleDeg ?? unitJoint?.rollDeg ?? 0;
  function fitView() {
    setPreset(p => ({ name: p.name === 'STITCH' ? 'ISO' : p.name, seq: p.seq + 1 }));
  }
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const focus = document.activeElement;
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey ||
          document.querySelector('dialog[open]') || focus?.matches('input,textarea,select') ||
          (focus instanceof HTMLElement && focus.isContentEditable)) return;
      if (e.key === 'Escape') {
        if (e.repeat) return;
        if (!cancelDragRef.current?.()) {
          if (pendingPort) unitTools.setPendingParentPort(null);
          else if (unitTools.pickSurface) unitTools.setPickSurface(false);
          else if (sculpting) setSculpting(false);
          else if (selectedCpId || selectedSculptId || kerfTools.selectedId || unitTools.selectedId) clearSelection();
          else return;
        }
        e.stopImmediatePropagation();
      } else if (draggingCp) return;
      else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (isPreviewMode || e.repeat) return;
        if (showSculpt && selectedSculptId) {
          onPatchState({ pullCut: { controlPoints: points.filter(p => p.id !== selectedSculptId) } });
          selectSculptPoint(null);
        } else if (joint) removeJoint();
        else return;
      } else if (/^[123]$/.test(e.key)) {
        const name = (['ISO', 'FRONT', 'TOP'] as const)[Number(e.key) - 1];
        setPreset(p => ({ name, seq: p.seq + 1 }));
      } else if (e.key.toLowerCase() === 'f') fitView();
      else if (e.code === 'Space' || e.key === ' ') {
        if (!hinged && !unitConnected) return;
        if (!e.repeat) {
          if (hinged) kerfTools.setPlaying(!playing);
          else unitTools.setPlaying(!unitPlaying);
        }
      } else return;
      e.preventDefault();
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  });

  const bounds = useMemo(() => {
    const box = new Box3();
    for (const { id, geometry } of parts3D) {
      if (id === 'PC-THREAD') continue;
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      if (geometry.boundingBox) box.union(geometry.boundingBox);
    }
    return box;
  }, [parts3D]);
  const stageSize = Math.max(isSelfLockUnit ? 180 : 300, ...stability.boundingBoxMm) * 3;
  const importedPattern = state.origami.sourceMode === 'custom' ? state.origami.customPattern : undefined;
  const cameraResetKey = isUnitModel
    ? ['unitModel', unitInfo?.mode, unitInfo?.connectLayout, state.unitModel.sourceMode, unitInfo?.sourceLabel,
      state.unitModel.orientation, state.surface.type].join(':')
    : isOrigami
    ? `origami:${isOrigamiSurface ? `surface:${state.surface.type}` : isOrigamiSnap ? 'snap' : 'single'}:${importedPattern?.name ?? state.origami.pattern}`
    : ribbon ? 'ribbonArch:'+state.ribbonArch.pattern
    : isPullCut ? ['pullCut',pc.sourceMode,pc.pattern,pc.customPattern?.name,unitInfo?.mode,
        unitInfo?.connectLayout,state.surface.type].join(':')
    : isKerfBend
      ? `kerfBend:${kerf?.mode}:${kerf?.layout}:${state.kerfBend.pattern}:${state.kerfBend.sheetShape}:${state.kerfBend.customVector?.name ?? ''}`
      : `${state.surface.type}:${state.module}:${state.selfLock.viewMode}`;

  const rail = [
    { icon: Tag, label: '零件标签与尺寸分色模拟', active: viewport.showPartLabels, click: () => onChangeViewport({ showPartLabels: !viewport.showPartLabels }) },
    { icon: Ruler, label: '3D 整体尺寸标尺', active: showDimensions, click: () => setShowDimensions(v => !v) },
    ...(canSculpt ? [{ icon: Move3d, label: '拉花局部塑形', active: sculpting,
      click: () => setSculpting(!sculpting) }] : []),
    ...(!hideSurfaceGuides ? [
      { icon: Move3d, label: '自由塑形操控点', active: !hideSurfaceGuides && viewport.showControlPoints, click: () => onChangeViewport({ showControlPoints: !viewport.showControlPoints }) },
      { icon: Layers, label: '母曲面线框', active: !hideSurfaceGuides && viewport.showBaseSurface, click: () => onChangeViewport({ showBaseSurface: !viewport.showBaseSurface }) },
    ] : []),
    ...(!hideSurfaceGuides || isPullCut ? [
      { icon: Pentagon, label: '支撑范围与重心', active: viewport.showStabilityOverlay, click: () => onChangeViewport({ showStabilityOverlay: !viewport.showStabilityOverlay }) },
    ] : []),
    { icon: Boxes, label: '虚实线框对照', active: viewport.wireframeCompare, click: () => onChangeViewport({ wireframeCompare: !viewport.wireframeCompare }) },
    ...(!unitSingle ? [{ icon: Maximize2, label: '爆炸视图', active: viewport.explodedFactor > 0, click: () => {
      if (sculpting) setSculpting(false);
      onChangeViewport({ explodedFactor: viewport.explodedFactor > 0 ? 0 : 1 });
    } }] : []),
    { icon: ListOrdered, label: '装配步骤', active: expanded || !!step, click: () => {
      if (sculpting) setSculpting(false);
      if (step) onChangeViewport({ assemblyStep: 0 });
      setExpanded(!(expanded || step));
    } },
  ];

  const showLegendColumn = viewport.showPartLabels && moduleTiers && moduleTiers.length > 0;

  return <section aria-label="三维材料工作台" className="relative h-full min-h-[320px] w-full overflow-hidden bg-[#F7F7F5] font-sans">
    <Canvas
      frameloop="demand"
      dpr={[1, 2]}
      camera={{ fov: 32, near: 0.5, far: 40000 }}
      onPointerMissed={() => {
        unitTools.setPendingParentPort(null);
        clearSelection();
        if (!isPreviewMode && unitTools.pickSurface) unitTools.notify('请点击有效模型表面');
        if (showSculpt) setPickWarning('点在空隙了，移到纸带上或滚轮放大再试');
      }}
    >
      <color attach="background" args={['#F7F7F5']} />
      <Lighting />
      <CameraRig bounds={bounds} detail={stitchView} preset={preset} orbitEnabled={!draggingCp} resetKey={cameraResetKey}
        dragBaseY={showSculpt && draggingCp ? controlHandles.find(h=>h.id===draggingCp.id)?.basePosition[1] : undefined} />
      <Grid args={[stageSize, stageSize]} position-y={-1.5} cellSize={10} sectionSize={50}
        cellThickness={0.45} sectionThickness={0.65} cellColor="#dadbd6" sectionColor="#c5c7c1" fadeDistance={stageSize} />
      <ContactShadows position-y={-0.8} scale={isSelfLockUnit ? 600 : 3200} far={850} blur={1.6} opacity={0.32} resolution={1024} />
      {parts3D.map((part, idx) => isOrigami && viewport.explodedFactor && part.hardwareKind === 'cord' ? null :
        part.id === 'PC-THREAD' && unitInfo ? <RimThreadView key={part.id} part={part} upper={rimUpper}
          seamY={unitInfo.ports[0].position[1]} viewport={viewport} /> : (
        <StudioPart
          key={part.id}
          part={part}
          upper={part.id === 'PC1' ? rimUpper : undefined}
          sculpting={showSculpt}
          pickUnit={showSculpt ? (_, __, hit) => pickSculptPoint(part.id, hit)
            : !isPreviewMode && unitSingle && unitTools.pickSurface && part.id === unitInfo.rootId ? unitTools.addCustomPort : undefined}
          creases={creasesByPart.size ? creasesByPart.get(part.id)
            : singleSheet ? output.origamiCreases3D : undefined}
          kerfCuts={part.kerfPose?.segments}
          index={idx}
          step={(isPullCut && unitSingle) || singleSheet ? step?.step ?? 1 : partSteps.get(part.id) ?? part.stepIndex}
          material={MATERIAL_PRESETS[state.material.id]}
          viewport={unitSingle && viewport.explodedFactor ? { ...viewport, explodedFactor: 0 } : viewport}
          activeTier={activeTier}
        />
      ))}
      {unitInfo && !rimPair && !sculpting && !isPreviewMode &&
        <UnitModelOverlay key={[
          unitInfo.mode, unitInfo.connectorKind, unitInfo.connectLayout, unitTools.pickSurface,
          unitInfo.sourceLabel, targetSizeMm, state.unitModel.orientation,
        ].join(':')}
          assembly={unitInfo} targetSizeMm={targetSizeMm} tools={unitTools} extent={Math.max(bbW, bbH, bbD)}/>}
      {kerf && !isPreviewMode &&
        <KerfHingeOverlay assembly={kerf} tools={kerfTools} extent={Math.max(bbW,bbH,bbD)}/>}
      {isOrigami && assembly && !isPreviewMode && <OrigamiAssemblyOverlay onNotice={text => setOrigamiNotice({ text })} key={assembly.mode + assembly.connectorKind} assembly={assembly} config={state.origami}
        radius={Math.max(2.2, Math.min(5.5, Math.max(...stability.boundingBoxMm) * 0.018))}
        thickness={state.material.thickness} origamiSnapOptions={origamiSnapOptions} onPatchState={onPatchState} />}
      {showDimensions && <DimensionBox3D bounds={bounds} boundingBoxMm={stability.boundingBoxMm} backEdge={isPullCut} />}
      {!hideSurfaceGuides && viewport.showBaseSurface && <mesh geometry={output.baseSurfaceGeometry} renderOrder={1}>
        <meshBasicMaterial wireframe color={cobalt} transparent opacity={0.18} depthWrite={false} />
      </mesh>}
      {(!hideSurfaceGuides || isPullCut) && viewport.showStabilityOverlay && <Support metrics={stability} />}
      {showSculpt && (
        <ControlHandlesLayer cancelRef={cancelDragRef} sculpt handles={controlHandles} scale={pc.sheetDiameter} selectedId={selectedSculptId}
          onSelect={id => { setPickWarning(''); selectSculptPoint(id); }} onDragChange={setDraggingCp}
          onUpdateControlPoint={updateSculptPoint}/>
      )}
      {!isPreviewMode && !hideSurfaceGuides && viewport.showControlPoints && (
        <ControlHandlesLayer cancelRef={cancelDragRef}
          handles={controlHandles}
          scale={state.surface.scale}
          selectedId={selectedCpId}
          onSelect={setSelectedCpId}
          onDragChange={setDraggingCp}
          onUpdateControlPoint={onUpdateControlPoint}
        />
      )}
    </Canvas>

    {isOrigami && <div className={panel + ' absolute left-3 top-3 p-1 shadow-sm'}>
      <OrigamiModeSwitch variant="toolbar" mode={state.origami.assemblyMode} change={assemblyMode => onPatchState({ origami: { assemblyMode } })} />
    </div>}
    {unitInfo && <div className="absolute left-3 top-3">
      <UnitModelStage composed={unitInfo?.mode !== 'single'} tools={unitTools}/>
    </div>}
    {ribbon && <div className={panel + ' pointer-events-none absolute left-3 top-3 flex flex-wrap items-center gap-x-2 px-3 py-2 text-[11px]'}>
      <strong>弯带叠拱 · {ribbonArchName(state.ribbonArch)}</strong>
      <span className="font-mono">{ribbon.layerCount} 层 · {ribbon.stripCount} 条 · {ribbon.jointCount} 接点</span>
    </div>}
    {isKerfBend && <div className="absolute left-3 top-3">
      <KerfStage hinge={hinged} tools={kerfTools}/>
    </div>}
    {/* Top-left quick stage switcher when in Self-Lock mode */}
    {isSelfLock && (
      <div className={panel + ' absolute left-3 top-3 flex items-center gap-1 p-1 text-[11px] shadow-sm'} role="group" aria-label="自锁视图阶段">
        <button type="button" aria-pressed={isSelfLockUnit}
          onClick={() => onPatchState({ selfLock: { viewMode: 'unit' } })}
          className={'rounded px-2.5 py-1 font-semibold transition-colors ' + (isSelfLockUnit ? 'bg-swiss-cobalt text-white' : 'text-swiss-muted hover:bg-swiss-subtle')}>
          ① 调单片
        </button>
        <button type="button" aria-pressed={!isSelfLockUnit}
          onClick={() => onPatchState({ selfLock: { viewMode: 'surface' } })}
          className={'rounded px-2.5 py-1 font-semibold transition-colors ' + (!isSelfLockUnit ? 'bg-swiss-cobalt text-white' : 'text-swiss-muted hover:bg-swiss-subtle')}>
          ② 拼曲面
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

    <div className="pointer-events-none absolute right-3 top-3 bottom-14 z-10 flex flex-col items-end gap-2 max-w-[calc(100%-4rem)]"
      style={{ bottom: hudBottom }}>
      <div className={'flex max-w-full flex-col items-end gap-1 overflow-y-auto [&>*]:pointer-events-auto [&>*]:shrink-0 ' +
        (ribbon || isOrigami || isKerfBend || unitInfo ? 'mt-11 min-[1340px]:mt-0' : '')}>
        {isPreviewMode ? <div className={panel + ' flex items-center gap-2 px-2 py-1 text-[11px]'}>
          预览模式中（爆炸/装配）
          <button className="font-semibold text-swiss-cobalt" onClick={() => {
            setExpanded(false);
            onChangeViewport({ explodedFactor: 0, assemblyStep: 0 });
          }}>退出预览</button>
        </div> : <>
          {notice &&
            <span role="status" className={panel + ' px-2 py-1 text-[11px] text-amber-800'}>
              {notice}
            </span>}
          {unitSingle && unitTools.pickSurface && <div className={panel + ' flex items-center gap-2 px-2 py-1 text-[11px]'}>
            表面自选连接位 · 已选 {unitTools.ports.length}/8 · Esc 退出
            <button className="font-semibold text-swiss-cobalt" onClick={() => unitTools.setPickSurface(false)}>完成</button>
          </div>}
          {sculpting && <div className={panel + ' flex items-center gap-2 px-2 py-1 text-[11px]'}>
            <span role="status" className={pickWarning ? 'text-amber-800' : 'text-swiss-cobalt'}>
              {pickWarning || (draggingCp ? draggingCp.id + (draggingCp.axis === 'free' ? ' · 自由拖动' : ' · 沿 ' + draggingCp.axis.toUpperCase() + ' 轴')
                : selectedSculptId ? '点纸带加点 · 拖球或箭头' : '点击纸带添加控制点')}
            </span>
            <button type="button" className="font-semibold" onClick={() => setSculpting(false)}>完成</button>
          </div>}
          {unitSingle && !unitTools.pickSurface && !sculpting && <span className={panel + ' px-2.5 py-1 text-[11px]'}>
            {unitTools.ports.length >= 8 ? '已选满 8 个连接位'
              : unitInfo.connectorKind === 'face' ? '点击蓝色面片设置连接面' : '点击蓝色圆点设置连接点'}
          </span>}
          {unitConnected && unitInfo.connectLayout === 'snap' && <span className={panel + ' px-2.5 py-1 text-[11px]'}>
            {unitTools.snapLinkMode === 'twoPoint'
              ? pendingPort ? `已选 ${pendingPort.unitId}·${pendingPort.portId}，请点同件第 2 点`
                : `双点铰接：依次点同件两点 · 点蓝轴调角（${unitInfo.unitCount}/48）`
              : `点橙色端口挂接 · 点蓝环调角（${unitInfo.unitCount}/48）`}
          </span>}
          {(isOrigamiSingle || isOrigamiSnap) && assembly && <span className={panel + ' px-2.5 py-1 text-[11px]'}>
            {isOrigamiSnap ? `点击高亮空端口吸附新模块（${assembly.unitCount}/24）`
              : `点击 3D ${assembly.connectorKind === 'point' ? '顶点' : '面片'}设置连接${kindLabel}`}
          </span>}
          {!hideSurfaceGuides && viewport.showControlPoints && (
            <div className={panel + ' flex items-center gap-1.5 px-2.5 py-1 text-[11px]'}>
              <span className="h-2 w-2 rounded-full bg-swiss-cobalt" />
              <span className="text-swiss-muted">
                {draggingCp
                  ? draggingCp.axis === 'free'
                    ? `拖动 ${draggingCp.id} 中…`
                    : `沿 ${draggingCp.axis.toUpperCase()} 轴调 ${draggingCp.id} 中…`
                  : selectedCpId
                    ? `已选 ${selectedCpId}：拖红 X / 绿 Y / 蓝 Z 轴微调`
                    : '点蓝球拖动调形'}
              </span>
              {hasDeformation && (
                <button type="button" onClick={onResetControlPoints}
                  className="ml-1 inline-flex items-center gap-0.5 rounded bg-swiss-subtle px-1.5 py-0.5 text-[10px] font-semibold text-swiss-ink hover:bg-swiss-cobaltSoft hover:text-swiss-cobalt">
                  <RotateCcw size={10} />复原
                </button>
              )}
            </div>
          )}
        </>}
        <div role="group" aria-label="相机视角" className={panel + ' flex max-w-full flex-wrap items-center divide-x divide-swiss-line text-[11px]'}>
          <Axis3D size={15} className="mx-2 text-swiss-muted" />
          {(['ISO', 'FRONT', 'TOP'] as const).map((name, i) => <button key={name} onClick={() => setPreset((p) => ({ name, seq: p.seq + 1 }))}
            className="px-2 py-1.5 hover:bg-swiss-cobaltSoft hover:text-swiss-cobalt">{['透视', '正视', '俯视'][i]} {name}</button>)}
          <button type="button" title="适配全景 (F)" onClick={fitView}
            className="px-2 py-1.5 font-semibold text-swiss-cobalt hover:bg-swiss-cobaltSoft">适配</button>
          {frontHole && <button type="button" aria-pressed={!!stitchView}
            onClick={() => setPreset(p => ({name: stitchView ? 'ISO' : 'STITCH', seq: p.seq + 1}))}
            className="whitespace-nowrap px-2 py-1.5 font-semibold text-swiss-cobalt hover:bg-swiss-cobaltSoft aria-pressed:bg-swiss-cobaltSoft">
            {stitchView ? '返回全景' : '针脚特写'}
          </button>}
        </div>
      </div>

      {/* Right vertical column: Color-coded Top-View & Dimensions per size tier */}
      {showLegendColumn && (
        <SizeLegendColumn
          tiers={moduleTiers!}
          isSelfLock={isSelfLock}
          boundingBoxMm={stability.boundingBoxMm}
          activeTier={pinnedTier}
          onHoverTier={setHoveredTier}
          onToggleTier={(t) => setPinnedTier((cur) => (cur === t ? null : t))}
          onClose={() => onChangeViewport({ showPartLabels: false })}
        />
      )}
    </div>

    <div ref={bottomBar} className="pointer-events-none absolute inset-x-3 bottom-3 flex flex-col items-start gap-2">
      {!isPreviewMode && joint && <div role="group" aria-label="选中铰链"
        className={panel + ' pointer-events-auto flex max-w-full flex-wrap items-center gap-2 px-2.5 py-1.5 text-[11px] shadow-sm'}>
        <strong className="text-swiss-cobalt">{joint.id}</strong>
        <label className="flex items-center gap-2">铰链角度
          <input type="range" aria-label="铰链角度" className="swiss-slider !w-28" min={-180} max={180}
            value={jointAngle} onChange={e => editJoint(e.currentTarget.valueAsNumber, !!joint.flip)}/>
          <span className="w-9 text-right font-mono">{jointAngle}°</span>
        </label>
        <button aria-pressed={!!joint.flip} className="rounded px-1 py-1 aria-pressed:bg-swiss-cobaltSoft"
          onClick={() => editJoint(jointAngle, !joint.flip)}>翻转方向</button>
        <button className="py-1 text-red-700" onClick={removeJoint} title="删除该件及其子件">
          删除{kerfJoint && '（含 ' + kerfTools.countDescendants(joint.id) + ' 个子件）'}
        </button>
        <button aria-label="取消选中铰链" className="p-1" onClick={() => kerfJoint ? kerfTools.select(null) : unitTools.select('')}><X size={14}/></button>
      </div>}
      {(expanded || step) && <div className={panel + ' pointer-events-auto w-full max-w-sm self-center p-3 text-xs'}>
        <label className="flex items-center gap-3"><span className="min-w-20 font-mono">Step {step?.step ?? 0} / {assemblySteps.length}</span>
          <input aria-label="装配步骤" className="swiss-slider" type="range" min={0} max={assemblySteps.length}
            value={step?.step ?? 0} onChange={e => onChangeViewport({ assemblyStep: Number(e.target.value) })} /></label>
        <p className="my-2 leading-relaxed">{step?.description ?? '完整装配'}</p>
        {!unitSingle && <label className="flex items-center gap-3"><span className="min-w-20">爆炸间距</span>
          <input aria-label="爆炸间距" className="swiss-slider" type="range" min={0} max={1} step={0.01}
            value={viewport.explodedFactor} onChange={e => onChangeViewport({ explodedFactor: Number(e.target.value) })} /></label>}
      </div>}

      <div className="flex max-w-full flex-wrap items-center gap-2">
        {/* Interactive Overall Dimension & Thickness Parameter Pill right inside the 3D Preview */}
        <div className={panel + ' pointer-events-auto flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-[10px] shadow-sm'}>
          {(isUnitModel || unitConnected) && <>
            <label className="flex shrink-0 items-center gap-1.5 font-semibold">
              <Ruler size={12} className="text-swiss-cobalt"/>
              {unitConnected ? '转动' : '单元尺寸'}
              <input type="range" className="swiss-slider !w-24" aria-label={unitConnected ? '转动' : '单元尺寸'}
                min={unitConnected ? -unitMotionLimit : 25} max={unitConnected ? unitMotionLimit : 220} step={unitConnected ? 1 : 5}
                value={unitConnected ? unitInfo.pivotMotionDeg : state.unitModel.targetSizeMm}
                onPointerDown={() => { if (unitConnected && unitPlaying) unitTools.setPlaying(false); }}
                onChange={e => {
                  const value = e.currentTarget.valueAsNumber;
                  if (!unitConnected) return onPatchState({ unitModel: { targetSizeMm: value } });
                  unitTools.setPlaying(false);
                  unitTools.update({ pivotMotionDeg: value });
                }}/>
              <span className="min-w-10 text-right font-mono tabular-nums text-swiss-cobalt">
                {unitConnected ? unitInfo.pivotMotionDeg + '°' : state.unitModel.targetSizeMm + ' mm'}
              </span>
            </label>
            {unitConnected && <button className="rounded bg-swiss-cobalt px-2 py-1 font-semibold text-white"
              aria-pressed={unitPlaying} onClick={() => unitTools.setPlaying(!unitPlaying)}>
              {unitPlaying ? '⏸ 暂停' : '▶ 演示'}
            </button>}
          </>}
          {!isUnitModel && !ribbon && <label className="flex shrink-0 items-center gap-1.5">
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-semibold text-swiss-ink">
              <Ruler size={12} className="shrink-0 text-swiss-cobalt" />
              {isPullCut ? '拉展' : isOrigami ? '折叠' : isKerfBend ? '弯曲' : '整体大小'}
            </span>
            <input
              type="range"
              aria-label={isPullCut ? '拉展' : isOrigami ? '折叠' : isKerfBend ? '弯曲' : '整体大小'}
              className="swiss-slider !w-20 shrink-0"
              min={isOrigami || isKerfBend || isPullCut ? 0 : 180}
              max={isOrigami || isKerfBend || isPullCut ? 100 : 450}
              step={1}
              value={isPullCut ? Math.round(pc.pullProgress*100) : isOrigami ? Math.round(state.origami.foldProgress * 100) : isKerfBend ? Math.round(state.kerfBend.bendProgress * 100) : state.surface.scale}
              onChange={(e) => onPatchState(
                isPullCut ? {pullCut:{pullProgress:e.currentTarget.valueAsNumber/100}} : isOrigami
                  ? { origami: { foldProgress: e.currentTarget.valueAsNumber / 100 } }
                  : isKerfBend
                    ? { kerfBend: { bendProgress: e.currentTarget.valueAsNumber / 100 } }
                    : { surface: { scale: e.currentTarget.valueAsNumber } },
              )}
            />
            <span className="min-w-[2.9rem] shrink-0 whitespace-nowrap text-right font-mono font-bold tabular-nums text-swiss-cobalt">
              {isPullCut ? Math.round(pc.pullProgress*100)+'%' : isOrigami ? Math.round(state.origami.foldProgress * 100) + '%' : isKerfBend ? Math.round(state.kerfBend.bendProgress * 100) + '%' : Math.round(state.surface.scale) + ' mm'}
            </span>
          </label>}
          {hinged && <>
            <label className="flex shrink-0 items-center gap-1.5 border-l border-swiss-line pl-2 font-semibold">
              转动
              <input type="range" className="swiss-slider !w-20" aria-label="转动" min={-65} max={65}
                value={kerf.pivotMotionDeg} onPointerDown={() => kerfTools.setPlaying(false)}
                onChange={e => {
                  kerfTools.setPlaying(false);
                  kerfTools.update({ pivotMotionDeg: e.currentTarget.valueAsNumber });
                }}/>
              <span className="w-7 text-right font-mono text-swiss-cobalt">{kerf.pivotMotionDeg}°</span>
            </label>
            <button className="rounded bg-swiss-cobalt px-2 py-1 font-semibold text-white" aria-pressed={playing}
              onClick={()=>kerfTools.setPlaying(!playing)}>{playing?'⏸ 暂停':'▶ 演示'}</button>
          </>}
          {(ribbon || isSelfLock || isOrigami || isKerfBend || isPullCut) && (
            <label className="flex shrink-0 items-center gap-1.5 border-l border-swiss-line pl-2">
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-semibold text-swiss-ink">
                <Layers size={12} className="shrink-0 text-swiss-cobalt" />
                板厚
              </span>
              <input
                type="range"
                aria-label="模块板厚"
                className="swiss-slider !w-20 shrink-0"
                min={0.3}
                max={5}
                step={0.1}
                value={state.material.thickness}
                onChange={(e) => onPatchState({ material: { thickness: e.currentTarget.valueAsNumber } })}
              />
              <span className="min-w-[2.8rem] shrink-0 whitespace-nowrap text-right font-mono font-bold tabular-nums text-swiss-cobalt">
                {state.material.thickness.toFixed(1)} mm
              </span>
            </label>
          )}
          <span className="shrink-0 whitespace-nowrap border-l border-swiss-line pl-2 font-mono text-swiss-ink">
            宽 {bbW} × 高 {bbH} × 深 {bbD} mm
          </span>
          <button
            type="button"
            aria-pressed={showDimensions}
            onClick={() => setShowDimensions(v => !v)}
            className={'shrink-0 whitespace-nowrap rounded border px-1.5 py-0.5 text-[9.5px] font-semibold transition-colors ' + (showDimensions ? 'border-swiss-cobalt bg-swiss-cobaltSoft text-swiss-cobalt' : 'border-swiss-line text-swiss-muted hover:border-swiss-cobalt')}
          >
            3D 标尺
          </button>
        </div>

        {/* Stability & Part Summary Bar */}
        <div className={panel + ' pointer-events-auto flex max-w-full flex-wrap items-center gap-x-2 gap-y-1 px-2.5 py-1.5 text-[10px]'}>
          {isSelfLockUnit ? (
            <>
              <span className="h-2 w-2 rounded-full bg-swiss-cobalt" />
              <strong>单片调形模式</strong>
              <span className="border-l border-swiss-line pl-2 font-mono">
                {{
                  slot: `槽宽 ${Math.max(0.01, state.material.thickness + state.selfLock.kerfTolerance).toFixed(2)} mm`,
                  pinch: '金属夹扣 · 折边对位', cord: '绳索绑扎 · 边缘穿孔', rivet: '铆钉固定 · 折边铆孔',
                }[resolveSelfLockJoinMode(state.selfLock.pattern, state.selfLock.joinMode)]}
              </span>
              <span className="text-swiss-muted">调好单片后点击「② 拼曲面」生成整体曲面</span>
            </>
          ) : (
            <>
              <span className="h-2 w-2 rounded-full" style={{ background: stabilityColors[stability.stabilityLevel] }} />
              {isUnitModel && unitInfo && <>
                <strong className="max-w-44 truncate">{unitSingle ? '单元与连接' : unitModeName(state.unitModel, state.surface.type)}</strong>
                <span>{unitInfo.unitCount} 件 · {unitInfo.jointCount} 处连接</span>
                {unitConnected && <span className="font-mono">最大偏差 {unitInfo.maxGapMm.toFixed(3)} mm</span>}
                <span>单元三角面数 {unitInfo.triangleCount.toLocaleString('zh-CN')}</span>
              </>}
              {isOrigami && <><strong>{importedPattern?.name ?? ORIGAMI_PATTERN_PRESETS.find(p => p.id === state.origami.pattern)?.nameZh}</strong>
                {isOrigamiSurface && assembly && <span>{ORIGAMI_SURFACE_NAMES[state.surface.type]} · {assembly.unitCount} 单元 · 均距 {assembly.meanGapMm.toFixed(1)}mm</span>}
                {isOrigamiSnap && assembly && <span>已吸附 {assembly.unitCount} 模块 · 均距 {assembly.meanGapMm.toFixed(1)}mm</span>}
                {isOrigamiSingle && <span>{activeHinge === 'metalFold' ? '金属点划折痕 · 整板'
                  : activeHinge === 'edgeLace' ? `打孔穿线 · ${output.parts2D.length} 块`
                  : activeHinge === 'scoreCrease' ? '薄材激光折痕 · 整板' : `厚材齿形拼插 · ${output.parts2D.length} 块`}</span>}
                {isOrigamiSingle && assembly && <span>已设 {assembly.ports.length} 个连接{kindLabel}</span>}</>}
              {isPullCut && <>
                <strong className="max-w-44 truncate" title={pullCutName(pc)}>{pullCutName(pc)}</strong>
                {pc.sourceMode==='preset' ? <span>{pc.ringCount}{pc.pattern==='linearGrid'?' 排':' 圈'}</span>
                  : pc.customPattern?.ringEstimate && <span>约 {pc.customPattern.ringEstimate} 圈</span>}
                {unitConnected && <span>{unitModeName(pc,state.surface.type)} · {unitInfo.unitCount} 片 · {unitInfo.jointCount} 处连接</span>}
                {rimPair && <span>{unitModeName(pc,state.surface.type)} · 2 片</span>}
                {rimPair && unitInfo?.rimLace && <span>每片 {unitInfo.rimLace.count} 个穿线孔</span>}
                <span>{(unitConnected || rimPair) && '每片 '}{output.parts2D[0]?.cutPaths?.length ?? 0} 条缝 · 提拉 {(pc.pullProgress*pc.pullHeight).toFixed(1)} mm</span>
              </>}
              {hinged && <>
                <strong>{KERF_HINGE_LAYOUT_PRESETS.find(p=>p.id===kerf.layout)?.nameZh}</strong>
                <span>{kerf.unitCount} 片 · {kerf.pinCount} 个铆钉铰点 · 转角 {kerf.pivotMotionDeg}°</span>
                <span className="font-mono">最大孔心偏差 {kerf.maxGapMm.toFixed(3)} mm</span>
              </>}
              {isKerfBend && !hinged && <><strong>{KERF_PATTERN_PRESETS.find(p => p.id === state.kerfBend.pattern)?.nameZh}</strong>
                <span>{Math.max(1, state.kerfBend.zones.length)} 处切缝</span>
                {!!kerf?.anchors.length && <span>{kerf.anchors.length} 个连接点</span>}
                {output.kerfPhysics && <span className="font-mono text-swiss-muted">R≥{Math.round(output.kerfPhysics.achievableRadiusMm)}mm</span>}</>}
              <strong>{stability.verdictZh}</strong>
              <span className="font-mono">约 {stability.estimatedWeightGrams.toFixed(1)} g</span>
              {!isUnitModel && <span className="font-mono">支撑 {stability.supportAreaCm2.toFixed(1)} cm²</span>}
              {!isUnitModel && moduleTiers && moduleTiers.length > 0 && (
                <span className="inline-flex flex-wrap items-center gap-1 border-l border-swiss-line pl-2 font-mono">
                  {moduleTiers.map(t => (
                    <span key={t.tier} className="inline-flex items-center gap-0.5 rounded bg-swiss-subtle px-1 py-0.5 text-[9px]">
                      <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: t.color }} />
                      {t.tier}:{isSelfLock ? `Ø${t.diameterMm}` : `${t.widthMm}×${t.heightMm}`}×{t.count}
                    </span>
                  ))}
                </span>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  </section>;
}
