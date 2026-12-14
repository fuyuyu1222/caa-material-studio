import { useEffect, useMemo, useState } from 'react';
import { Html, useCursor } from '@react-three/drei';
import { useThree, type ThreeEvent } from '@react-three/fiber';
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Quaternion, Vector3 } from 'three';
import { portBasis } from '../engine/origamiModular';
import type { UnitModelAssemblyInfo, UnitModelConfig, UnitModelJoint3D, UnitModelPortAnchor3D as Anchor } from '../types/design';
import type { UnitModelTools } from './UnitModelStage';

const cobalt = '#2546F0', emerald = '#10B981', orange = '#F97316';
const z = new Vector3(0, 0, 1);
const align = (axis: Anchor['normal']) => new Quaternion().setFromUnitVectors(z, new Vector3(...axis));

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

export function UnitModelOverlay({ assembly, config, tools, extent }: {
  assembly: UnitModelAssemblyInfo; config: UnitModelConfig; tools: UnitModelTools; extent: number;
}) {
  const [hover, setHover] = useState('');
  const canvas = useThree(state => state.gl.domElement);
  const single = assembly.mode === 'single';
  const snap = assembly.mode === 'connect' && assembly.connectLayout === 'snap';
  const picking = single && tools.pickSurface;
  const radius = Math.min(config.targetSizeMm * .055, Math.max(config.targetSizeMm * .022, extent * .014));
  useCursor(picking || !!hover, picking ? 'crosshair' : 'pointer', 'auto', canvas);

  function events(key: string, action?: () => void) {
    if (picking) return {};
    return {
      onPointerOver(e: ThreeEvent<PointerEvent>) { e.stopPropagation(); setHover(key); },
      onPointerOut() { setHover(current => current === key ? '' : current); },
      onClick(e: ThreeEvent<MouseEvent>) {
        e.stopPropagation();
        if (e.delta <= 4 && action) { setHover(''); action(); }
      },
    };
  }

  function marker(p: Anchor, selected?: Anchor) {
    const key = p.unitId + ':' + p.portId;
    const hot = hover === key && !picking;
    const face = p.kind === 'face';
    const color = snap ? orange : selected ? emerald : cobalt;
    const opacity = snap ? (hot ? .32 : .1) : selected ? .45 : hot ? .38 : .14;
    const action = snap ? () => tools.attach(p) : p.isCustom ? () => tools.removePort(p.portId) : () => tools.toggleCandidate(p);
    return <group key={key} position={p.position} {...events(key, action)}>
      {face && p.faceOutline && <FacePatch anchor={p} color={color} opacity={opacity}/>}
      <group quaternion={align(p.normal)}>
        {face && p.isCustom && <mesh position-z={.35} scale={radius * 1.65} renderOrder={5}>
          <circleGeometry args={[1, 32]}/>
          <meshBasicMaterial color={color} transparent opacity={snap ? .25 : .55} side={DoubleSide} depthWrite={false} toneMapped={false}/>
        </mesh>}
        {(snap || (face && p.isCustom)) && <mesh position-z={.35} scale={radius * (hot ? 1.9 : 1.65)} renderOrder={6}>
          <torusGeometry args={[1, .075, 8, 32]}/>
          <meshBasicMaterial color={color} toneMapped={false} transparent depthWrite={false} depthTest={!snap}/>
        </mesh>}
        {(!face || snap) && <mesh scale={radius * (hot ? 1.18 : selected || snap ? 1 : .78)} renderOrder={7}>
          <sphereGeometry args={[1, 16, 12]}/>
          <meshBasicMaterial color={color} transparent opacity={selected || hot || snap ? 1 : .55}
            depthWrite={false} depthTest={!snap} toneMapped={false}/>
        </mesh>}
        {selected && <NormalArrow radius={radius} text={selected.portId + (face ? ' · 连接面' : '')}/>}
        {hot && !selected && <Badge color={snap ? '#C2410C' : cobalt}
          text={snap ? p.unitId + ' · ' + p.portId + (tools.canAttach ? ' · 点击挂接' : ' · 已达上限') : p.label}/>}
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
    {assembly.joints.map(j => {
      const active = snap && j.childUnitId === tools.selectedId;
      const hot = hover === j.id;
      const center = new Vector3(...j.from).lerp(new Vector3(...j.to), .5);
      return <group key={j.id} position={center} quaternion={align(j.axis)}
        {...events(j.id, snap && j.childUnitId ? () => tools.select(j.childUnitId!) : undefined)}>
        <mesh scale={radius * (active || hot ? 1.85 : 1.48)} renderOrder={9}>
          <torusGeometry args={[1, active || hot ? .13 : .085, 8, 36]}/>
          <meshBasicMaterial color={cobalt} transparent opacity={active || hot ? 1 : .73} depthTest={false} depthWrite={false} toneMapped={false}/>
        </mesh>
        <mesh scale={radius * 1.85}>
          <sphereGeometry args={[1, 12, 8]}/>
          <meshBasicMaterial colorWrite={false} depthWrite={false}/>
        </mesh>
        {hot && <Badge color={cobalt} text={j.portA + ' ↔ ' + j.portB + ' · 转角 ' + Math.round(j.angleDeg) + '°'}/>}
      </group>;
    })}
    {snap && assembly.ports.filter(p => !p.occupied).map(p => marker(p))}
  </>;
}
