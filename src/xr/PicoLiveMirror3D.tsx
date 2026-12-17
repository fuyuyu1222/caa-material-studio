import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { RoundedBox } from '@react-three/drei';
import { Group, MathUtils, MeshBasicMaterial, Quaternion, Vector3 } from 'three';
import type { XRLiveControllerPose, XRLiveTelemetry, XRLiveViewMirrorMode } from './liveBridgeTypes';

export interface PicoLiveMirror3DProps {
  telemetryRef: React.MutableRefObject<XRLiveTelemetry | null>;
  mirrorMode: XRLiveViewMirrorMode;
}

const corners = [[-0.18, -0.12], [0.18, -0.12], [0.18, 0.12], [-0.18, 0.12]];
const frustum = new Float32Array(corners.flatMap(([x, y], i) => [
  0, 0, -0.075, x, y, -0.31, x, y, -0.31, ...corners[(i + 1) % 4], -0.31,
]));

function Visor() {
  return <>
    <RoundedBox args={[0.187, 0.089, 0.085]} radius={0.03} smoothness={3} position-z={-0.027}>
      <meshStandardMaterial color="#e2ecf6" roughness={0.3} />
    </RoundedBox>
    <RoundedBox args={[0.176, 0.076, 0.037]} radius={0.018} smoothness={3} position-z={-0.059}>
      <meshStandardMaterial color="#13243a" metalness={0.36} roughness={0.2} />
    </RoundedBox>
    <mesh position-z={-0.079}>
      <boxGeometry args={[0.056, 0.004, 0.002]} />
      <meshBasicMaterial color="#22e6ff" toneMapped={false} />
    </mesh>
    <mesh rotation-x={Math.PI / 2} position-z={0.028} scale={[1, 1, 1.65]}>
      <torusGeometry args={[0.084, 0.009, 8, 40]} />
      <meshStandardMaterial color="#475569" />
    </mesh>
    <lineSegments>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[frustum, 3]} />
      </bufferGeometry>
      <lineBasicMaterial color="#189fce" transparent opacity={0.36} depthWrite={false} toneMapped={false} />
    </lineSegments>
  </>;
}

function Controller({ side, telemetryRef, mirrorMode }: PicoLiveMirror3DProps & { side: 'leftHand' | 'rightHand' }) {
  const root = useRef<Group>(null);
  const ray = useRef<Group>(null);
  const tip = useRef<Group>(null);
  // The tip and beam share the same two materials, with independent geometry scales.
  const materials = useMemo(() => ({
    core: new MeshBasicMaterial({ toneMapped: false }),
    glow: new MeshBasicMaterial({ transparent: true, opacity: 0.22, depthWrite: false, toneMapped: false }),
  }), []);
  useEffect(() => () => {
    materials.core.dispose();
    materials.glow.dispose();
  }, [materials]);
  useFrame(() => {
    const pose: XRLiveControllerPose | undefined = telemetryRef.current?.[side];
    const group = root.current!;
    group.visible = mirrorMode !== 'off' && !!pose?.connected;
    if (!group.visible || !pose) return;
    group.position.fromArray(pose.origin);
    group.quaternion.fromArray(pose.quaternion);
    const length = MathUtils.clamp(pose.rayLength, 0.08, 3);
    ray.current!.scale.z = length;
    tip.current!.position.z = -length;
    const tint = pose.triggerPressed || pose.grabbedPartId ? 0xff9800 : pose.gripPressed ? 0x10dd92 : 0x00dafa;
    materials.core.color.setHex(tint);
    materials.glow.color.setHex(tint);
  });
  return <group ref={root} visible={false}>
    <group rotation-x={-0.38} position={[0, -0.035, 0.015]}>
      <mesh>
        <capsuleGeometry args={[0.015, 0.075, 5, 12]} />
        <meshStandardMaterial color="#e2ecf6" />
      </mesh>
      <mesh position-y={0.04}>
        <cylinderGeometry args={[0.022, 0.018, 0.016, 20]} />
        <meshStandardMaterial color="#243550" />
      </mesh>
    </group>
    <group ref={ray}>
      <mesh material={materials.core} position-z={-0.5} rotation-x={Math.PI / 2}>
        <cylinderGeometry args={[0.001, 0.001, 1, 8]} />
      </mesh>
      <mesh material={materials.glow} position-z={-0.5} rotation-x={Math.PI / 2}>
        <cylinderGeometry args={[0.003, 0.003, 1, 8]} />
      </mesh>
    </group>
    <group ref={tip}>
      <mesh material={materials.core}><sphereGeometry args={[0.004, 12, 8]} /></mesh>
      <mesh material={materials.glow}><sphereGeometry args={[0.008, 12, 8]} /></mesh>
    </group>
  </group>;
}

export function PicoLiveMirror3D(props: PicoLiveMirror3DProps) {
  const root = useRef<Group>(null);
  const head = useRef<Group>(null);
  const position = useMemo(() => new Vector3(), []);
  const rotation = useMemo(() => new Quaternion(), []);
  useFrame(({ camera }, dt) => {
    const sample = props.telemetryRef.current;
    const visible = props.mirrorMode !== 'off' && !!sample;
    root.current!.visible = visible;
    if (!visible || !sample) return;
    position.fromArray(sample.headPosition);
    rotation.fromArray(sample.headQuaternion);
    head.current!.visible = props.mirrorMode === 'third-person';
    if (head.current!.visible) {
      head.current!.position.copy(position);
      head.current!.quaternion.copy(rotation);
    } else {
      const alpha = Math.min(1, dt * 16);
      camera.position.lerp(position, alpha);
      camera.quaternion.slerp(rotation, alpha);
    }
  });
  return <group ref={root} visible={false}>
    <group ref={head}><Visor /></group>
    <Controller {...props} side="leftHand" />
    <Controller {...props} side="rightHand" />
  </group>;
}
