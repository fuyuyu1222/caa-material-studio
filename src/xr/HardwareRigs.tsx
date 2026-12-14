import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import {
  CanvasTexture,
  Group,
  LinearFilter,
  LinearMipmapLinearFilter,
  PerspectiveCamera,
  SRGBColorSpace,
  StereoCamera,
} from 'three';
import type { AssemblyStepInfo } from '../types/design';
import { useRayTarget, type SpatialInput } from './spatialInput';
import type { RokidDisplayMode } from './types';

/**
 * In-scene 3D Floating Spatial HUD for PICO 4 Ultra `immersive-ar`
 * (Crucial because PICO Browser does not display HTML `dom-overlay` inside stereo MR sessions.)
 */
export function SpatialHUD3D({
  input,
  stepNumber,
  totalSteps,
  stepInfo,
  position,
}: {
  input: SpatialInput;
  stepNumber: number;
  totalSteps: number;
  stepInfo: AssemblyStepInfo | null;
  position: [number, number, number];
}) {
  const groupRef = useRef<Group>(null);
  const pickRef = useRayTarget(input.hud);

  const texture = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 168;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.scale(2, 2);
      ctx.fillStyle = 'rgba(12, 20, 38, 0.9)';
      ctx.beginPath();
      ctx.roundRect(2, 2, 636, 80, 18);
      ctx.fill();
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#67E8F9';
      ctx.font = '700 26px monospace';
      ctx.fillText(stepNumber ? `${stepNumber}/${totalSteps}` : '总览', 24, 42, 94);
      ctx.fillStyle = '#fff';
      ctx.font = '600 26px "PingFang SC", sans-serif';
      const title = stepInfo?.title ?? '总装预览';
      ctx.fillText(title.length > 20 ? title.slice(0, 19) + '…' : title, 132, 42, 480);
    }
    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.anisotropy = 8;
    tex.minFilter = LinearMipmapLinearFilter;
    tex.magFilter = LinearFilter;
    return tex;
  }, [stepNumber, totalSteps, stepInfo?.title]);

  useEffect(() => {
    return () => texture.dispose();
  }, [texture]);

  useFrame(({ camera }) => {
    if (groupRef.current) {
      groupRef.current.lookAt(camera.position);
    }
  });

  return (
    <group ref={groupRef} position={position}>
      <mesh ref={pickRef} renderOrder={15}>
        <planeGeometry args={[0.26, 0.034]} />
        <meshBasicMaterial map={texture} toneMapped={false} transparent depthTest={false} depthWrite={false} />
      </mesh>
    </group>
  );
}

/**
 * Rokid Max 2 (RA301) Side-by-Side (SBS) Stereoscopic 3D Renderer:
 * - Mounted ONLY when `viewMode === 'rokid'` and `displayMode` is `'sbs-half'` or `'sbs-full'`.
 * - Renders pure-black (#000000) background so Rokid's Birdbath Micro-OLED optics remain 100% see-through.
 * - Half-SBS (hold Brightness 2s, 1920x1080 input stretched 2x horizontally per eye): uses full 16:9 eye aspect.
 * - Full-SBS (hold Brightness 8s, 3840x1080 native dual-1080p): uses native half-width aspect.
 */
export function RokidStereoRenderer({
  displayMode,
  ipdMm,
  convergenceMeters,
}: {
  displayMode: Exclude<RokidDisplayMode, 'ost-2d'>;
  ipdMm: number;
  convergenceMeters: number;
}) {
  const { gl, scene, camera, size } = useThree();
  const stereoRef = useRef<StereoCamera>(new StereoCamera());

  useEffect(() => {
    return () => {
      // Restore full viewport & disable scissor cleanly when leaving SBS mode
      gl.setScissorTest(false);
      gl.setViewport(0, 0, size.width, size.height);
    };
  }, [gl, size.width, size.height]);

  useFrame(() => {
    if (gl.xr.isPresenting) return;
    const persp = camera as PerspectiveCamera;
    if (!persp.isPerspectiveCamera) return;

    const stereo = stereoRef.current;
    stereo.eyeSep = ipdMm * 0.001;
    // Half-SBS stretches each 960px half horizontally by 2x -> aspect=1.0 maintains exact 16:9 eye projection!
    // Full-SBS maps 1920px per eye natively -> aspect=0.5 splits the 32:9 canvas into two 16:9 eyes.
    stereo.aspect = displayMode === 'sbs-half' ? 1.0 : 0.5;

    const prevFocus = persp.focus;
    persp.focus = convergenceMeters;
    persp.updateMatrixWorld();
    stereo.update(persp);
    persp.focus = prevFocus;

    const halfW = Math.floor(size.width / 2);
    const fullH = size.height;

    const prevAutoClear = gl.autoClear;
    gl.autoClear = false;
    gl.setClearColor(0x000000, 1);
    gl.setScissorTest(false);
    gl.clear(true, true, true);

    gl.setScissorTest(true);

    // Left eye
    gl.setScissor(0, 0, halfW, fullH);
    gl.setViewport(0, 0, halfW, fullH);
    gl.render(scene, stereo.cameraL);

    // Right eye
    gl.setScissor(halfW, 0, size.width - halfW, fullH);
    gl.setViewport(halfW, 0, size.width - halfW, fullH);
    gl.render(scene, stereo.cameraR);

    gl.setScissorTest(false);
    gl.setViewport(0, 0, size.width, fullH);
    gl.autoClear = prevAutoClear;
  }, 1);

  return null;
}
