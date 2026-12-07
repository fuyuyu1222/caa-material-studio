import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import {
  BufferGeometry,
  CanvasTexture,
  Float32BufferAttribute,
  Group,
  LineBasicMaterial,
  Line as ThreeLine,
  PerspectiveCamera,
  SRGBColorSpace,
  StereoCamera,
  Vector3,
} from 'three';
import type { AssemblyStepInfo } from '../types/design';
import type { RokidDisplayMode, XRAnchorTransform, XRAssemblyOptions } from './types';

interface PicoXRControllerRigProps {
  xrSession: XRSession | null;
  anchor: XRAnchorTransform;
  options: XRAssemblyOptions;
  totalSteps: number;
  onChangeAnchor: (patch: Partial<XRAnchorTransform>) => void;
  onChangeOptions: (patch: Partial<XRAssemblyOptions>) => void;
}

/**
 * Native PICO 4 Ultra 6DoF WebXR Controller Interaction Rig:
 * - Renders subtle laser rays from both controllers
 * - Left thumbstick: pan model X / Z on desk
 * - Right thumbstick: rotate Yaw / raise & lower height Y
 * - Grip / Squeeze: grab & move the 1:1 model directly in 3D space
 * - Right A: next step | Left X: previous step | Right B: toggle insertion anim | Left Y: cycle explode
 */
export function PicoXRControllerRig({
  xrSession,
  anchor,
  options,
  totalSteps,
  onChangeAnchor,
  onChangeOptions,
}: PicoXRControllerRigProps) {
  const { gl, scene } = useThree();

  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  // Track previous button pressed states for edge triggers
  const prevButtonsRef = useRef<Map<string, boolean[]>>(new Map());
  // Track controller grab state for 6DoF squeeze-drag placement
  const grabRef = useRef<{
    handedness: string | null;
    startCtrlPos: Vector3;
    startAnchorMm: [number, number, number];
  }>({
    handedness: null,
    startCtrlPos: new Vector3(),
    startAnchorMm: [0, 0, 0],
  });

  // Attach clean visual pointer rays to WebXR controller 0 & 1
  useEffect(() => {
    if (!xrSession) return;
    const rays: Array<{ ctrl: Group; line: ThreeLine; geom: BufferGeometry; mat: LineBasicMaterial }> = [];

    for (let i = 0; i < 2; i++) {
      const ctrl = gl.xr.getController(i);
      const geom = new BufferGeometry();
      geom.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 0, 0, -0.75], 3));
      const mat = new LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.72 });
      const line = new ThreeLine(geom, mat);
      ctrl.add(line);
      scene.add(ctrl);
      rays.push({ ctrl, line, geom, mat });
    }

    return () => {
      for (const item of rays) {
        item.ctrl.remove(item.line);
        scene.remove(item.ctrl);
        item.geom.dispose();
        item.mat.dispose();
      }
      prevButtonsRef.current.clear();
      grabRef.current.handedness = null;
    };
  }, [gl, scene, xrSession]);

  useFrame((state, dt) => {
    if (!xrSession) return;
    const frame = state.gl.xr.getFrame?.();
    const refSpace = state.gl.xr.getReferenceSpace?.();
    const clampedDt = Math.min(dt, 0.08);
    const deadzone = 0.16;

    let dxMm = 0;
    let dyMm = 0;
    let dzMm = 0;
    let dYawDeg = 0;

    let grabbingActive = false;

    for (const source of xrSession.inputSources) {
      const gp = source.gamepad;
      const hand = source.handedness || 'none';

      // 6DoF Grip / Squeeze drag placement
      const squeezePressed = Boolean(gp?.buttons?.[1]?.pressed);
      if (squeezePressed && frame && refSpace && source.gripSpace) {
        const pose = frame.getPose(source.gripSpace, refSpace);
        if (pose) {
          grabbingActive = true;
          const p = pose.transform.position;
          const curCtrlPos = new Vector3(p.x, p.y, p.z);
          if (grabRef.current.handedness !== hand) {
            grabRef.current = {
              handedness: hand,
              startCtrlPos: curCtrlPos,
              startAnchorMm: [anchorRef.current.xMm, anchorRef.current.yMm, anchorRef.current.zMm],
            };
          } else {
            const delta = curCtrlPos.clone().sub(grabRef.current.startCtrlPos);
            onChangeAnchor({
              xMm: Math.round(grabRef.current.startAnchorMm[0] + delta.x * 1000),
              yMm: Math.round(grabRef.current.startAnchorMm[1] + delta.y * 1000),
              zMm: Math.round(grabRef.current.startAnchorMm[2] + delta.z * 1000),
            });
          }
        }
      }

      if (!gp) continue;

      // Thumbsticks: standard xr-standard mapping uses axes[2] (X) and axes[3] (Y)
      const axX = Math.abs(gp.axes[2] ?? 0) > deadzone ? gp.axes[2] : 0;
      const axY = Math.abs(gp.axes[3] ?? 0) > deadzone ? gp.axes[3] : 0;

      if (hand === 'left') {
        dxMm += axX * 190 * clampedDt;
        dzMm += axY * 190 * clampedDt;
      } else if (hand === 'right') {
        dYawDeg += axX * 68 * clampedDt;
        dyMm += -axY * 160 * clampedDt;
      }

      // Edge-triggered button actions (A/X = button 4, B/Y = button 5)
      const prev = prevButtonsRef.current.get(hand) ?? [];
      const cur = gp.buttons.map((b) => Boolean(b.pressed));
      const justPressed = (idx: number) => Boolean(cur[idx] && !prev[idx]);

      if (hand === 'right' && justPressed(4)) {
        // Right A: Next Step
        const nextStep = optionsRef.current.currentStep >= totalSteps ? 0 : optionsRef.current.currentStep + 1;
        onChangeOptions({ currentStep: nextStep, focusedPartId: null });
      }
      if (hand === 'left' && justPressed(4)) {
        // Left X: Previous Step
        const prevStep = optionsRef.current.currentStep <= 0 ? totalSteps : optionsRef.current.currentStep - 1;
        onChangeOptions({ currentStep: prevStep, focusedPartId: null });
      }
      if (hand === 'right' && justPressed(5)) {
        // Right B: Toggle insertion slide animation
        onChangeOptions({ animateInsertion: !optionsRef.current.animateInsertion });
      }
      if (hand === 'left' && justPressed(5)) {
        // Left Y: Cycle explode factor
        const f = optionsRef.current.explodedFactor;
        const nextF = f < 0.2 ? 0.45 : f < 0.7 ? 0.9 : 0;
        onChangeOptions({ explodedFactor: nextF });
      }

      prevButtonsRef.current.set(hand, cur);
    }

    if (!grabbingActive) {
      grabRef.current.handedness = null;
    }

    if (!grabbingActive && (Math.abs(dxMm) > 0.1 || Math.abs(dyMm) > 0.1 || Math.abs(dzMm) > 0.1 || Math.abs(dYawDeg) > 0.1)) {
      const a = anchorRef.current;
      let nextYaw = a.yawDeg + dYawDeg;
      if (nextYaw > 180) nextYaw -= 360;
      if (nextYaw < -180) nextYaw += 360;
      onChangeAnchor({
        xMm: Math.round(a.xMm + dxMm),
        yMm: Math.round(a.yMm + dyMm),
        zMm: Math.round(a.zMm + dzMm),
        yawDeg: Math.round(nextYaw),
      });
    }
  });

  return null;
}

/**
 * In-scene 3D Floating Spatial HUD for PICO 4 Ultra `immersive-ar`
 * (Crucial because PICO Browser does not display HTML `dom-overlay` inside stereo MR sessions.)
 */
export function SpatialHUD3D({
  stepNumber,
  totalSteps,
  stepInfo,
  position,
}: {
  stepNumber: number;
  totalSteps: number;
  stepInfo: AssemblyStepInfo | null;
  position: [number, number, number];
}) {
  const groupRef = useRef<Group>(null);

  const texture = useMemo(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 768;
    canvas.height = 280;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      // Glass dark card with cobalt accent border
      const r = 24;
      ctx.fillStyle = 'rgba(12, 16, 28, 0.88)';
      ctx.beginPath();
      ctx.roundRect(8, 8, canvas.width - 16, canvas.height - 16, r);
      ctx.fill();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
      ctx.lineWidth = 4;
      ctx.stroke();

      // Header badge
      ctx.fillStyle = '#2546F0';
      ctx.beginPath();
      ctx.roundRect(28, 28, 224, 42, 10);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 22px "JetBrains Mono", "Inter", sans-serif';
      ctx.fillText('PICO 4 ULTRA · MR', 44, 57);

      // Step counter on right
      ctx.fillStyle = '#38BDF8';
      ctx.font = '700 32px "JetBrains Mono", "Inter", sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(stepNumber === 0 ? `总览 (${totalSteps} 步)` : `STEP ${stepNumber} / ${totalSteps}`, canvas.width - 32, 58);

      // Step title
      ctx.textAlign = 'left';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '700 28px "PingFang SC", "Inter", sans-serif';
      const title = stepInfo?.title ?? '全景 1:1 实尺总装叠影';
      ctx.fillText(title.length > 24 ? `${title.slice(0, 23)}…` : title, 28, 120);

      // Short description line
      ctx.fillStyle = '#CBD5E1';
      ctx.font = '500 20px "PingFang SC", "Inter", sans-serif';
      const desc = stepInfo?.description ?? '对准桌面扣动扳机锚定，或使用手柄摇杆与握柄微调位置。';
      ctx.fillText(desc.length > 34 ? `${desc.slice(0, 33)}…` : desc, 28, 164);

      // Divider
      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(28, 196);
      ctx.lineTo(canvas.width - 28, 196);
      ctx.stroke();

      // PICO 4 Ultra controller cheat sheet
      ctx.fillStyle = '#93C5FD';
      ctx.font = '600 19px "PingFang SC", "JetBrains Mono", sans-serif';
      ctx.fillText('左摇杆: 平移   右摇杆: 旋转/升降   握柄: 抓取移动', 28, 228);
      ctx.fillText('A / X: 下一步 / 上一步   B: 插接动效   Y: 爆炸视图', 28, 256);
    }

    const tex = new CanvasTexture(canvas);
    tex.colorSpace = SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }, [stepNumber, totalSteps, stepInfo]);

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
      <mesh renderOrder={15}>
        <planeGeometry args={[0.29, 0.106]} />
        <meshBasicMaterial map={texture} transparent depthTest={false} depthWrite={false} />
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
