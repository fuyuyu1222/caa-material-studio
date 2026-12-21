import { useEffect, useMemo, useState } from 'react';
import { Html, useCursor } from '@react-three/drei';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Quaternion, Vector3 } from 'three';
import { portBasis } from '../engine/origamiModular';
import { hingeEdgeKey } from '../engine/unitModel';
import type { UnitModelAssemblyInfo, UnitModelJoint3D, UnitModelPortAnchor3D as Anchor } from '../types/design';
import type { UnitModelTools } from './UnitModelStage';

const cobalt = '#2546F0', emerald = '#10B981', orange = '#F97316';
const z = new Vector3(0, 0, 1);
const y = new Vector3(0, 1, 0);
const align = (axis: Anchor['normal']) => new Quaternion().setFromUnitVectors(z, new Vector3(...axis));
const pinCenter = (j: UnitModelJoint3D) => new Vector3(...j.from).lerp(new Vector3(...j.to), .5);

function Badge({ text, color, offset = 0 }: { text: string; color: string; offset?: number }) {
  return <Html center position-z={offset} style={{ pointerEvents: 'none' }} zIndexRange={[2, 0]}>
    <div className="pointer-events-none -translate-y-4 whitespace-nowrap rounded border bg-white/95 px-1.5 py-0.5 text-[10px] font-semibold shadow-sm"
      style={{ color, borderColor: color + '44' }}>{text}</div>
  </Html>;
}

function FacePatch({ anchor, color, opacity }: { anchor: Anchor; color: string; opacity: number }) {
  const patch = anchor.localFaceTriangles;
  const vertices = useMemo(() => {
    if (patch) return patch;
    const center = new Vector3(...anchor.position);
    const outline = (anchor.faceOutline ?? []).map(p => new Vector3(...p).sub(center));
    const coords: number[] = [];
    for (let i = 1; i + 1 < outline.length; i++) {
      for (const p of [outline[0], outline[i], outline[i + 1]]) coords.push(p.x, p.y, p.z);
    }
    return new Float32Array(coords);
  }, [anchor, patch]);
  const geometry = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(vertices, 3));
    return g;
  }, [vertices]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const normal = new Vector3(...anchor.normal);
  const orientation = patch ? new Quaternion().setFromRotationMatrix(portBasis(normal, new Vector3(...anchor.tangent))) : undefined;
  return <mesh geometry={geometry} renderOrder={4} position={normal.multiplyScalar(.35)} quaternion={orientation}>
    <meshBasicMaterial color={color} transparent opacity={opacity} side={DoubleSide} depthWrite={false} toneMapped={false}/>
  </mesh>;
}

function NormalArrow({ radius, text }: { radius: number; text: string }) {
  return <>
    <group rotation-x={Math.PI / 2} scale={radius} renderOrder={8}>
      <mesh position-y={1.6}>
        <cylinderGeometry args={[.12, .12, 3.2, 8]}/>
        <meshBasicMaterial color={emerald} transparent depthTest={false} depthWrite={false} toneMapped={false}/>
      </mesh>
      <mesh position-y={3.6}>
        <coneGeometry args={[.52, 1.2, 12]}/>
        <meshBasicMaterial color={emerald} transparent depthTest={false} depthWrite={false} toneMapped={false}/>
      </mesh>
    </group>
    <Badge text={text} color="#047857" offset={radius * 4.5}/>
  </>;
}

function JointLinks({ joints }: { joints: UnitModelJoint3D[] }) {
  const geometry = useMemo(() => {
    const vertices = joints.flatMap(j => [...j.from, ...j.to]);
    return new BufferGeometry().setAttribute('position', new Float32BufferAttribute(vertices, 3));
  }, [joints]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return <lineSegments geometry={geometry} renderOrder={3}>
    <lineBasicMaterial color={emerald} transparent opacity={.48} depthWrite={false} toneMapped={false}/>
  </lineSegments>;
}

function HingeAxisLinks({ joints, radius, hover, selectedId, events }: {
  joints: UnitModelJoint3D[]; radius: number; hover: string; selectedId?: string;
  events: (joint: UnitModelJoint3D) => JSX.IntrinsicElements['group'];
}) {
  const groups = new Map<string, UnitModelJoint3D[]>();
  for (const j of joints) {
    if (!j.hingeGroupId) continue;
    if (!groups.has(j.hingeGroupId)) groups.set(j.hingeGroupId, []);
    groups.get(j.hingeGroupId)!.push(j);
  }
  return <>{[...groups].map(([key, pins]) => {
    if (pins.length !== 2) return null;
    const [a, b] = pins, p1 = pinCenter(a), p2 = pinCenter(b);
    const dir = p2.clone().sub(p1), length = dir.length();
    if (length < 1e-5) return null;
    const hot = hover === key, active = !!selectedId && selectedId === a.childUnitId;
    const r = radius * (active || hot ? .34 : .24);
    return <group key={key} position={p1.lerp(p2, .5)} {...events(a)}>
      <mesh quaternion={new Quaternion().setFromUnitVectors(y, dir.normalize())} scale={[r, length, r]} renderOrder={8}>
        <cylinderGeometry args={[1, 1, 1, 16]}/>
        <meshBasicMaterial color={cobalt} transparent opacity={active || hot ? 1 : .78}
          depthTest={false} depthWrite={false} toneMapped={false}/>
      </mesh>
      {hot && <Badge color={cobalt} text={`${a.portA}·${b.portA} ↔ ${a.portB}·${b.portB} · 铰角 ${Math.round(a.angleDeg)}°`}/>}
    </group>;
  })}</>;
}

export function UnitModelOverlay({ assembly, targetSizeMm, tools, extent }: {
  assembly: UnitModelAssemblyInfo; targetSizeMm: number; tools: UnitModelTools; extent: number;
}) {
  const [hover, setHover] = useState('');
  const canvas = useThree(state => state.gl.domElement);
  const single = assembly.mode === 'single';
  const snap = assembly.mode === 'connect' && assembly.connectLayout === 'snap';
  const twoPoint = snap && tools.snapLinkMode === 'twoPoint';
  const pending = twoPoint ? tools.pendingParentPort : null;
  const picking = single && tools.pickSurface;
  const radius = Math.min(targetSizeMm * .055, Math.max(targetSizeMm * .022, extent * .014));
  const unavailable = hover.startsWith('blocked:');
  useCursor(picking, 'crosshair', 'auto', canvas);
  useCursor(!!hover && !picking && !unavailable, 'pointer', 'auto', canvas);
  useCursor(unavailable && !picking, 'not-allowed', 'auto', canvas);

  // Shared pins coincide exactly. Inset just their handles toward each unit
  // so the user can pick either side of the blue joint independently.
  const handleOffsets = useMemo(() => {
    const offsets = new Map<Anchor, Vector3>();
    if (!twoPoint) return offsets;
    const centers = new Map<string, Vector3>();
    const countByUnit = new Map<string, number>();
    for (const p of assembly.ports) {
      if (!centers.has(p.unitId)) centers.set(p.unitId, new Vector3());
      centers.get(p.unitId)!.add(new Vector3(...p.position));
      countByUnit.set(p.unitId, (countByUnit.get(p.unitId) ?? 0) + 1);
    }
    for (const [id, center] of centers) center.divideScalar(countByUnit.get(id)!);
    for (const p of assembly.ports) if (p.occupied) {
      const offset = centers.get(p.unitId)!.clone().sub(new Vector3(...p.position));
      offsets.set(p, offset.setLength(Math.min(radius * 2.15, offset.length() * .3)));
    }
    return offsets;
  }, [assembly.ports, twoPoint, radius]);

  function events(key: string, action?: () => void) {
    if (picking || !action) return {};
    return {
      onPointerOver(e: ThreeEvent<PointerEvent>) { e.stopPropagation(); setHover(key); },
      onPointerOut() { setHover(current => current === key ? '' : current); },
      onClick(e: ThreeEvent<MouseEvent>) {
        e.stopPropagation();
        if (e.delta <= 4 && action) { setHover(''); action(); }
      },
    };
  }

  function jointEvents(j: UnitModelJoint3D) {
    const child = j.childUnitId;
    return events(j.hingeGroupId ?? j.id, snap && child ? () => tools.select(child) : undefined);
  }

  function portHint(p: Anchor, blocked: boolean) {
    if (!snap) return p.label;
    const label = p.portId + (p.isDerived ? '（自动对边）' : '');
    const name = p.unitId + ' · ' + label;
    if (!twoPoint) return name + (tools.canAttach ? ' · 点击挂接' : ' · 已达上限');
    if (blocked) return pending?.unitId === p.unitId ? '该双点边已连接' : '该点无可用双点边';
    if (!tools.canAttach) return name + ' · 已达上限';
    if (!pending) return name + ' · 点击选第 1 点';
    return pending.unitId === p.unitId ? '第 2 点 (' + label + ') · 同位双点复制' : '切换第 1 点到 ' + name;
  }

  function marker(p: Anchor, selected?: Anchor) {
    const key = p.unitId + ':' + p.portId;
    const hot = (hover === key || hover === 'blocked:' + key) && !picking;
    const face = p.kind === 'face';
    const first = pending?.unitId === p.unitId && pending.portId === p.portId;
    const blocked = twoPoint && !first && (pending?.unitId === p.unitId
      ? tools.blockedEdges.has(hingeEdgeKey(p.unitId, pending.portId, p.portId))
      : !tools.freeByUnit.get(p.unitId)?.includes(p));
    const alpha = blocked ? .35 : pending && pending.unitId !== p.unitId ? .42 : 1;
    const color = first || selected ? emerald : snap ? orange : cobalt;
    const opacity = snap ? (hot ? .32 : .1) : selected ? .45 : hot ? .38 : .14;
    const disabled = snap ? blocked || !tools.canAttach : !selected && tools.ports.length >= 8;
    const action = snap ? () => tools.attach(p)
      : p.isCustom ? () => tools.removePort(p.portId) : () => tools.toggleCandidate(p);
    return <group key={key} position={p.position} {...events(disabled ? 'blocked:' + key : key, action)}>
      {face && p.faceOutline && <FacePatch anchor={p} color={color} opacity={opacity * alpha}/>}
      <group position={handleOffsets.get(p)} quaternion={align(p.normal)}>
        {face && !p.faceOutline && <mesh position-z={.35} scale={radius * 1.65} renderOrder={5}>
          <circleGeometry args={[1, 32]}/>
          <meshBasicMaterial color={color} transparent opacity={snap ? .25 * alpha : .55} side={DoubleSide} depthWrite={false} toneMapped={false}/>
        </mesh>}
        {(snap || (face && !p.faceOutline)) && <mesh position-z={.35} scale={radius * (first || hot ? 1.9 : 1.65)} renderOrder={6}>
          <torusGeometry args={[1, .075, 8, 32]}/>
          <meshBasicMaterial color={color} toneMapped={false} transparent opacity={alpha} depthWrite={false} depthTest={!snap}/>
        </mesh>}
        {first && <mesh scale={radius * 2.45} renderOrder={6}>
          <torusGeometry args={[1, .055, 8, 32]}/>
          <meshBasicMaterial color={emerald} toneMapped={false} transparent depthWrite={false} depthTest={false}/>
        </mesh>}
        {(!face || snap) && <mesh scale={radius * (hot ? 1.18 : selected || snap ? 1 : .78)} renderOrder={7}>
          <sphereGeometry args={[1, 16, 12]}/>
          <meshBasicMaterial color={color} transparent opacity={selected || hot || snap ? alpha : .55}
            depthWrite={false} depthTest={!snap} toneMapped={false}/>
        </mesh>}
        {selected && <NormalArrow radius={radius} text={selected.portId + (face ? ' · 连接面' : '')}/>}
        {first ? <Badge color="#047857" text="第 1 点 · 请选同件第 2 点"/>
          : hot && !selected && <Badge color={snap ? '#C2410C' : cobalt} text={portHint(p, blocked)}/>}
      </group>
    </group>;
  }

  if (single) return <>
    {assembly.candidates.filter(p => p.kind === assembly.connectorKind).map(p =>
      marker(p, assembly.ports.find(port => port.targetIndex === p.targetIndex)))}
    {assembly.ports.filter(p => p.isCustom).map(p => marker(p, p))}
  </>;
  if (assembly.mode === 'surface') return <JointLinks joints={assembly.joints}/>;
  return <>
    <HingeAxisLinks joints={assembly.joints} radius={radius} hover={hover}
      selectedId={snap ? tools.selectedId : undefined} events={jointEvents}/>
    {assembly.joints.map(j => {
      const active = snap && j.childUnitId === tools.selectedId;
      const hot = hover === (j.hingeGroupId ?? j.id);
      return <group key={j.id} position={pinCenter(j)} quaternion={align(j.axis)} {...jointEvents(j)}>
        <mesh scale={radius * (active || hot ? 1.85 : 1.48)} renderOrder={9}>
          <torusGeometry args={[1, active || hot ? .13 : .085, 8, 36]}/>
          <meshBasicMaterial color={cobalt} transparent opacity={active || hot ? 1 : .73} depthTest={false} depthWrite={false} toneMapped={false}/>
        </mesh>
        {!twoPoint && <mesh scale={radius * 1.85}>
          <sphereGeometry args={[1, 12, 8]}/>
          <meshBasicMaterial colorWrite={false} depthWrite={false}/>
        </mesh>}
        {hot && !j.hingeGroupId && <Badge color={cobalt} text={j.portA + ' ↔ ' + j.portB + ' · 转角 ' + Math.round(j.angleDeg) + '°'}/>}
      </group>;
    })}
    {snap && assembly.ports.filter(p => twoPoint || (!p.occupied && !p.isDerived)).map(p => marker(p))}
  </>;
}
