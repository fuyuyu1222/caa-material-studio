import { memo, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Line } from '@react-three/drei';
import { Box3, CanvasTexture, DoubleSide, Group, MathUtils, Mesh, MeshBasicMaterial, SRGBColorSpace, Vector3 } from 'three';
import type { SpatialInput } from './spatialInput';
import { computeDeskFromTwoCorners } from './deskPhysics';
import type { XRDeskPlacementReport, XRDeskPlacementStatus, XRDeskSurface } from './types';

type Point = XRDeskSurface['center'];
export interface DeskFramingPreview {
  cornerA: Point;
  cornerB: Point;
  yawDeg: number;
}

const colors: Record<XRDeskPlacementStatus, string> = {
  grounded: '#22C55E', floating: '#F59E0B', penetrating: '#EF4444',
  'out-of-bounds': '#F59E0B', 'no-desk': '#38BDF8',
};

const DeskBadge = memo(function DeskBadge({ label, color, front }: {
  label: string; color: string; front: number;
}) {
  // Repaint in place as the gap or preview dimensions change.
  const texture = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1152;
    canvas.height = 96;
    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    map.anisotropy = 8;
    return map;
  }, []);
  useEffect(() => () => texture.dispose(), [texture]);
  useLayoutEffect(() => {
    const ctx = texture.image.getContext('2d') as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 1152, 96);
    ctx.font = 'bold 42px system-ui, sans-serif';
    const width = Math.min(1140, ctx.measureText(label).width + 64);
    ctx.fillStyle = 'rgba(9,23,42,0.93)';
    ctx.strokeStyle = color;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(576 - width / 2, 5, width, 86, 22);
    ctx.fill();
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(label, 576, 48, width - 36);
    texture.needsUpdate = true;
  }, [texture, label, color]);
  return (
    <sprite position={[0, 0.022, front]} scale={[0.324, 0.027, 1]} renderOrder={12}>
      <spriteMaterial map={texture} transparent toneMapped={false} depthWrite={false} depthTest={false} />
    </sprite>
  );
});

const DeskFrame = memo(function DeskFrame({ width, depth, color, preview }: {
  width: number; depth: number; color: string; preview: boolean;
}) {
  const tint = useRef<MeshBasicMaterial>(null);
  useFrame(({ clock }) => {
    if (preview && tint.current) tint.current.opacity = 0.10 + 0.055 * Math.sin(clock.elapsedTime * 5);
  });
  const { outline, corners, grid } = useMemo(() => {
    const w = width / 2, d = depth / 2;
    const outline: Point[] = [[-w, 0, -d], [w, 0, -d], [w, 0, d], [-w, 0, d], [-w, 0, -d]];
    const corners: Point[] = [], grid: Point[] = [];
    for (const x of [-1, 1]) for (const z of [-1, 1]) {
      const corner: Point = [x * w, 0, z * d];
      corners.push([x * (w - 0.04), 0, z * d], corner, corner, [x * w, 0, z * (d - 0.04)]);
    }
    for (let x = 0; x < w - 0.001; x += 0.1) {
      grid.push([x, 0, -d], [x, 0, d]);
      if (x) grid.push([-x, 0, -d], [-x, 0, d]);
    }
    for (let z = 0; z < d - 0.001; z += 0.1) {
      grid.push([-w, 0, z], [w, 0, z]);
      if (z) grid.push([-w, 0, -z], [w, 0, -z]);
    }
    return { outline, corners, grid };
  }, [width, depth]);
  return (
    <group position-y={0.001}>
      <mesh rotation-x={-Math.PI / 2}>
        <planeGeometry args={[width, depth]} />
        <meshBasicMaterial ref={tint} color={color} transparent opacity={preview ? 0.10 : 0.055}
          depthWrite={false} toneMapped={false} side={DoubleSide} />
      </mesh>
      <Line points={grid} segments color={color} lineWidth={1} transparent opacity={0.18} depthWrite={false} toneMapped={false} />
      <Line points={outline} color={color} lineWidth={2} transparent opacity={0.85} depthWrite={false} toneMapped={false} />
      <Line points={corners} segments color={color} lineWidth={5} depthWrite={false} toneMapped={false} />
    </group>
  );
});

function CornerPin({ point }: { point: Point }) {
  return (
    <group position={point}>
      <mesh>
        <sphereGeometry args={[0.008, 16, 12]} />
        <meshBasicMaterial color="#BAF5FF" toneMapped={false} />
      </mesh>
      <mesh>
        <sphereGeometry args={[0.018, 16, 12]} />
        <meshBasicMaterial color="#38BDF8" transparent opacity={0.32} toneMapped={false} depthWrite={false} />
      </mesh>
    </group>
  );
}

function DropIndicator({ bounds, deskY, status }: {
  bounds: Box3; deskY: number; status: XRDeskPlacementStatus;
}) {
  const center = bounds.getCenter(new Vector3());
  const color = colors[status];
  const plumb = useMemo<[Point, Point]>(() => [[0, bounds.min.y - deskY, 0], [0, 0, 0]], [bounds.min.y, deskY]);
  return (
    <group position={[center.x, deskY, center.z]}>
      <mesh rotation-x={-Math.PI / 2} position-y={0.0015} renderOrder={6}>
        <ringGeometry args={[0.029, 0.032, 64]} />
        <meshBasicMaterial color={color} transparent opacity={0.84} toneMapped={false} side={DoubleSide} depthWrite={false} />
      </mesh>
      {(status === 'floating' || status === 'penetrating') && (
        <Line points={plumb} color={color} dashed dashSize={0.005} gapSize={0.003}
          lineWidth={2} transparent opacity={0.85} toneMapped={false} depthTest={false} depthWrite={false} />
      )}
    </group>
  );
}

export function DeskSurface3D({ desk, placementReport, selectedWorldBounds, framingPreview }: {
  desk: XRDeskSurface;
  placementReport: XRDeskPlacementReport;
  selectedWorldBounds: Box3;
  framingPreview?: DeskFramingPreview | null;
}) {
  if (!desk.enabled && !framingPreview) return null;
  const surface = framingPreview
    ? computeDeskFromTwoCorners(framingPreview.cornerA, framingPreview.cornerB, framingPreview.yawDeg)
    : desk;
  const { widthMeters: w, depthMeters: d, center, yawDeg } = surface;
  const color = colors[framingPreview ? 'no-desk' : placementReport.status];
  const size = `${Math.round(w * 1000)}×${Math.round(d * 1000)} mm`;
  return (
    <>
      <group position={center} rotation-y={MathUtils.degToRad(yawDeg)}>
        <mesh receiveShadow rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.0005, 0]}>
          <planeGeometry args={[w, d]} />
          <shadowMaterial transparent opacity={desk.showShadow ? 0.44 : 0} depthWrite={false} />
        </mesh>
        <DeskFrame width={w} depth={d} color={color} preview={!!framingPreview} />
        <DeskBadge label={framingPreview ? `框定桌面 · ${size}` : `桌面 ${size} · ${placementReport.labelZh}`}
          front={d / 2} color={color} />
      </group>
      {framingPreview ? (
        <>
          <CornerPin point={framingPreview.cornerA} />
          <CornerPin point={framingPreview.cornerB} />
        </>
      ) : desk.enabled && placementReport.status !== 'no-desk' && (
        <DropIndicator bounds={selectedWorldBounds} deskY={desk.center[1]} status={placementReport.status} />
      )}
    </>
  );
}

// The most recent twelve rings share a fixed draw pool, including during a scatter burst.
export function PhysicsRipples3D({ input }: { input: SpatialInput }) {
  const pool = useRef<Group>(null);
  useFrame(({ camera, gl }) => {
    if (!pool.current) return;
    const rings = input.physics.ripples;
    const view = gl.xr.isPresenting ? gl.xr.getCamera() : camera;
    const meshes = pool.current.children as Mesh[];
    for (let i = 0; i < meshes.length; i++) {
      const mesh = meshes[i], ring = rings[rings.length - 1 - i];
      mesh.visible = !!ring;
      if (!ring) continue;
      const t = ring.age / ring.duration;
      const snap = ring.kind === 'snap';
      mesh.position.fromArray(ring.position);
      if (snap) mesh.quaternion.copy(view.quaternion);
      else mesh.rotation.set(-Math.PI / 2, 0, 0);
      mesh.scale.setScalar(ring.maxRadius * (1 - 0.84 * (1 - t) ** 2));
      const mat = mesh.material as MeshBasicMaterial;
      mat.color.set(ring.color);
      mat.depthTest = !snap;
      mat.opacity = (snap ? 1 : 0.83) * (1 - t) ** 1.5;
    }
  });
  return <group ref={pool}>
    {Array.from({ length: 12 }, (_, i) => (
      <mesh key={i} visible={false} renderOrder={12}>
        <ringGeometry args={[0.945, 1, 64]} />
        <meshBasicMaterial side={DoubleSide} transparent depthWrite={false} toneMapped={false} />
      </mesh>
    ))}
  </group>;
}
