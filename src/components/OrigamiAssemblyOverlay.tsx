import { useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { Html, useCursor } from '@react-three/drei';
import { BufferGeometry, DoubleSide, Float32BufferAttribute, Mesh, Quaternion, Vector3 } from 'three';
import { findNextSnapAttachment } from '../engine/origamiModular';
import type { OrigamiAssemblyInfo, OrigamiConfig, OrigamiPortAnchor3D } from '../types/design';
import type { Viewport3DProps } from '../types/ui';
import { portDefinition, portTargetKey, toggleOrigamiPort } from './origamiPorts';

const emerald = '#10B981';
const amber = '#F59E0B';
const cobalt = '#2546F0';
const up = new Vector3(0, 1, 0);

function FaceTarget({ port, thickness, color, opacity }: {
  port: OrigamiPortAnchor3D; thickness: number; color: string; opacity: number;
}) {
  const mesh = useRef<Mesh>(null);
  const normal = useMemo(() => new Vector3(...port.normal), [port]);
  const center = useMemo(() => new Vector3(...port.position), [port]);
  const geometry = useMemo(() => {
    const outline = (port.faceOutline ?? []).map(p => new Vector3(...p).sub(center).addScaledVector(normal, 0.35));
    const coords: number[] = [];
    for (let i = 1; i + 1 < outline.length; i++) {
      for (const p of [outline[0], outline[i], outline[i + 1]]) coords.push(p.x, p.y, p.z);
    }
    return new BufferGeometry().setAttribute('position', new Float32BufferAttribute(coords, 3));
  }, [port.faceOutline, normal, center]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  // Anchors lie on the mid-plane. Place the highlight on the visible skin of the physical panel.
  useFrame(({ camera }) => {
    const front = normal.dot(camera.position) >= normal.dot(center);
    mesh.current?.position.copy(normal).multiplyScalar(front ? thickness / 2 : -thickness / 2 - 0.7);
  });
  return <mesh ref={mesh} geometry={geometry} renderOrder={4}>
    <meshBasicMaterial color={color} transparent opacity={opacity} side={DoubleSide} depthWrite={false} toneMapped={false} />
  </mesh>;
}

function PortTarget({ port, selected, snap, radius, thickness, hovered, onHover, onLeave, onPick }: {
  port: OrigamiPortAnchor3D; selected?: OrigamiPortAnchor3D; snap: boolean; radius: number; thickness: number;
  hovered: boolean; onHover: () => void; onLeave: () => void; onPick: () => void;
}) {
  const rotation = useMemo(() => new Quaternion().setFromUnitVectors(up, new Vector3(...port.normal)), [port.normal]);
  const color = snap ? (hovered ? emerald : amber) : selected ? emerald : cobalt;
  const point = port.kind === 'point';
  const showArrow = snap || !!selected;
  const opacity = snap ? (hovered ? 0.5 : 0.24) : selected ? (hovered ? 0.56 : 0.38) : (hovered ? 0.34 : 0.07);
  const badge = snap ? (hovered ? '点击吸附到此' + (point ? '连接点' : '连接面') : '') : selected && selected.portId + ' · ' + selected.label;
  return <group position={port.position}
    onPointerOver={e => { e.stopPropagation(); onHover(); }} onPointerOut={onLeave}
    onClick={e => { e.stopPropagation(); if (e.delta <= 4) onPick(); }}>
    {!point && (port.faceOutline?.length ?? 0) >= 3 && <FaceTarget port={port} thickness={thickness} color={color} opacity={opacity} />}
    {(point || snap) && <mesh renderOrder={5} scale={(hovered ? 1.16 : 1) * (snap || selected ? 1 : 0.72)}>
      <sphereGeometry args={[radius, 14, 10]} />
      <meshBasicMaterial color={color} transparent opacity={point && !snap && !selected ? hovered ? 0.9 : 0.48 : 1} toneMapped={false} />
    </mesh>}
    {showArrow && <group quaternion={rotation}>
      {point && snap && <mesh rotation-x={Math.PI / 2}><torusGeometry args={[radius * 1.45, radius * 0.12, 6, 24]} />
        <meshBasicMaterial color={color} toneMapped={false} /></mesh>}
      <mesh position-y={radius * 1.6}><cylinderGeometry args={[radius * 0.15, radius * 0.15, radius * 3.2, 8]} />
        <meshBasicMaterial color={color} toneMapped={false} /></mesh>
      <mesh position-y={radius * 3.6}><coneGeometry args={[radius * 0.55, radius * 1.2, 12]} />
        <meshBasicMaterial color={color} toneMapped={false} /></mesh>
      {badge && <Html center position={[0, radius * 5, 0]} style={{ pointerEvents: 'none' }} zIndexRange={[2, 0]}>
        <span className="whitespace-nowrap rounded border border-emerald-200 bg-white/95 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-800">{badge}</span>
      </Html>}
    </group>}
  </group>;
}

function JointLinks({ assembly, radius }: { assembly: OrigamiAssemblyInfo; radius: number }) {
  const vertices = useMemo(() => new Float32Array(assembly.joints.flatMap(j => [...j.from, ...j.to])), [assembly.joints]);
  const snap = assembly.mode === 'snap';
  return <>
    <lineSegments renderOrder={3}>
      <bufferGeometry><bufferAttribute attach="attributes-position" args={[vertices, 3]} /></bufferGeometry>
      <lineBasicMaterial color={snap ? amber : emerald} transparent opacity={snap ? 0.9 : 0.48} depthWrite={false} toneMapped={false} />
    </lineSegments>
    {snap && assembly.joints.map((joint, i) => <mesh key={i} position={joint.from.map((v, k) => (v + joint.to[k]) / 2) as [number, number, number]}>
      <sphereGeometry args={[radius * 0.48, 10, 8]} /><meshBasicMaterial color={emerald} toneMapped={false} />
    </mesh>)}
  </>;
}

export function OrigamiAssemblyOverlay({ assembly, config, radius, thickness, origamiSnapOptions, onPatchState, onNotice }: {
  onNotice: (message: string) => void;
  assembly: OrigamiAssemblyInfo; config: OrigamiConfig; radius: number; thickness: number;
} & Pick<Viewport3DProps, 'onPatchState' | 'origamiSnapOptions'>) {
  const [hovered, setHovered] = useState<string | null>(null);
  const { gl } = useThree();
  const full = assembly.mode === 'snap' && assembly.unitCount >= 24;
  const blocked = full || hovered?.startsWith('occupied:');
  useCursor(!!hovered && !blocked, 'pointer', 'auto', gl.domElement);
  useCursor(!!hovered && !!blocked, 'not-allowed', 'auto', gl.domElement);
  const snap = assembly.mode === 'snap';
  const activePorts = useMemo(() => assembly.ports.filter(p => p.unitId === 'U1'), [assembly.ports]);
  const selectedByTarget = useMemo(() => new Map(activePorts.map(p => [portTargetKey(p), p])), [activePorts]);

  function pick(port: OrigamiPortAnchor3D) {
    if (!snap) {
      onPatchState({ origami: { connectorKind: port.kind, connectionPorts: toggleOrigamiPort(config, activePorts, port) } });
      return;
    }
    if (full) return onNotice('已达 24 个单元上限');
    if (port.occupied) return onNotice('该端口已被占用');
    const units = config.snappedUnits ?? [];
    const next = findNextSnapAttachment(assembly.ports, activePorts.map(portDefinition), units, port);
    if (!next) return onNotice('没有兼容端口，请检查单元连接位');
    setHovered(null);
    onPatchState({ origami: { assemblyMode: 'snap', snappedUnits: [...units, { ...next, ...origamiSnapOptions }] } });
  }

  if (assembly.mode === 'surface') return <JointLinks assembly={assembly} radius={radius} />;
  const ports = snap ? assembly.ports : assembly.candidates.filter(c => c.kind === assembly.connectorKind);
  return <>
    {snap && <JointLinks assembly={assembly} radius={radius} />}
    {ports.map(port => {
      const key = port.unitId + ':' + portTargetKey(port);
      if (snap && port.occupied) return <mesh key={key} position={port.position}
        onPointerOver={e => { e.stopPropagation(); setHovered('occupied:' + key); }}
        onPointerOut={() => setHovered(prev => prev === 'occupied:' + key ? null : prev)}
        onClick={e => { e.stopPropagation(); if (e.delta <= 4) pick(port); }}>
        <sphereGeometry args={[radius * 0.38, 10, 8]} /><meshBasicMaterial color="#64748B" /></mesh>;
      return <PortTarget key={key} port={port} selected={selectedByTarget.get(portTargetKey(port))} snap={snap}
        radius={radius} thickness={thickness} hovered={!full && hovered === key}
        onHover={() => setHovered(key)} onLeave={() => setHovered(previous => previous === key ? null : previous)}
        onPick={() => pick(port)} />;
    })}
  </>;
}
