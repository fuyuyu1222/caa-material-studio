import { memo, useLayoutEffect, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { CanvasTexture, Group, LinearFilter, MathUtils, MeshBasicMaterial, SRGBColorSpace } from 'three';
import { MATERIAL_PRESETS } from '../data/presets';
import type { DesignState, MaterialId } from '../types/design';
import type { XRAssemblyOptions, XRDeskPlacementReport, XRDeskSurface, XRPlacedModel } from './types';
import type { SpatialInput } from './spatialInput';
import { modules, parameters, parameterValue, surfaces, toolModes } from './workbench';

const tabs = [['operate', '操控'], ['params', '参数'], ['models', '多模型'], ['desk', '桌面']] as const;
export type PanelTab = typeof tabs[number][0];
const styles = { solid: '实体', hologram: '全息', blueprint: '蓝图', xray: 'X光', wireframe: '线框' };
const materials: Record<MaterialId, string> = {
  aluminum: '铝', brass: '黄铜', stainless: '钢', birch: '桦木', basswood: '椴木',
  polypropylene: 'PP', walnut: '胡桃', cardboard: '卡纸', acrylic: '亚克力',
};
const W = 340, H = 414;
const cyan = '#67e8f9', amber = '#fbbf24';
type Button = [action: string, label: string, active?: boolean, disabled?: boolean, dot?: string];
type TileProps = {
  input: SpatialInput;
  x: number; y: number; w: number; h?: number;
  action?: string; label: string; active?: boolean; disabled?: boolean; dot?: string;
  tint?: string; detail?: string; size?: number;
};

function paint(texture: CanvasTexture, props: TileProps, hover: boolean) {
  const { action, w, h = 29, label, active, disabled, dot, tint, detail, size } = props;
  const canvas = texture.image as HTMLCanvasElement;
  const ctx = canvas.getContext('2d')!;
  const glass = action === 'glass', bar = action === 'drag', exit = action === 'xr:exit';
  const accent = tint ?? (exit || dot ? amber : cyan);
  ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.beginPath();
  ctx.roundRect(0.7, 0.7, w - 1.4, h - 1.4, glass ? 10 : 5);
  ctx.fillStyle = glass ? 'rgba(8,17,35,.96)' : hover ? '#18557b' : active ? '#2348c9'
    : tint ? tint + '18' : bar ? '#102744' : exit ? '#382939' : !action ? '#101f36' : '#1b2c46';
  ctx.fill();
  ctx.lineWidth = hover ? 1.3 : 0.7;
  ctx.strokeStyle = hover ? '#fff' : active || exit || tint ? accent : glass ? '#538bad' : '#354b67';
  ctx.stroke();
  if (dot) {
    ctx.beginPath();
    ctx.arc(10, h / 2, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = dot;
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 0.5;
    ctx.stroke();
  }
  if (bar && !tint) {
    ctx.fillStyle = cyan;
    for (let i = -1; i <= 1; i++) ctx.fillRect(8, h / 2 + i * 3, 10, 1);
  }
  const font = (n: number) => `600 ${n}px "PingFang SC","Microsoft YaHei",sans-serif`;
  const inset = bar && !tint ? 21 : dot ? 16 : 0;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = font(size ?? (dot ? 10 : 11));
  ctx.fillStyle = disabled ? '#74839a' : tint ?? (exit ? amber : '#f3f8ff');
  ctx.fillText(label, (w + inset) / 2, h / 2 + (detail ? -10 : 0.5), w - inset - 7);
  if (detail) {
    ctx.font = font(9.5);
    ctx.fillStyle = '#cbdff2';
    ctx.fillText(detail, w / 2, h / 2 + 12, w - 12);
  }
  texture.needsUpdate = true;
}

// Allocate only after commit. A changing label, selection or hover repaints the same
// canvas. The plain backing plate needs much less resolution than the text tiles.
const Tile = memo(function Tile(props: TileProps) {
  const { input, x, y, w, h = 29, action, disabled } = props;
  const material = useRef<MeshBasicMaterial>(null);
  const hovered = useRef(false);
  const glass = action === 'glass', bar = action === 'drag';
  const key = bar ? 'bar:drag' : 'button:' + action;
  useLayoutEffect(() => {
    const mat = material.current!;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(w * (glass ? 1 : 4));
    canvas.height = Math.ceil(h * (glass ? 1 : 4));
    const texture = new CanvasTexture(canvas);
    texture.colorSpace = SRGBColorSpace;
    texture.magFilter = LinearFilter;
    texture.anisotropy = 4;
    mat.map = texture;
    mat.needsUpdate = true;
    return () => {
      mat.map = null;
      texture.dispose();
    };
  }, [w, h, glass]);
  useLayoutEffect(() => {
    paint(material.current!.map as CanvasTexture, props, hovered.current);
  }, [props]);
  useFrame(() => {
    const next = !!action && !disabled && input.hovered.has(key);
    if (next !== hovered.current && material.current?.map) {
      hovered.current = next;
      paint(material.current.map as CanvasTexture, props, next);
    }
  });
  return (
    <mesh position={[x, -y, glass ? 0 : 1]} scale={[w, h, 1]} renderOrder={glass ? 20 : 21}
      userData={glass || !action ? { xrPanel: true } : bar ? { xrPanelDrag: true } : { xrUiAction: action, disabled }}>
      <planeGeometry />
      <meshBasicMaterial ref={material} toneMapped={false} transparent depthTest={false} depthWrite={false} />
    </mesh>
  );
});

export function SpatialControlPanel3D({ input, options, material, total, moved, immersive, canSculpt, collapsed,
  panelTab, designState, desk, placedModels, selectedModelId, placementReport, framingStarted, imported }: {
  input: SpatialInput; options: XRAssemblyOptions; material: string; total: number; moved: number;
  immersive: boolean; canSculpt: boolean; collapsed: boolean; panelTab: PanelTab; designState: DesignState;
  desk: XRDeskSurface; placedModels: XRPlacedModel[]; selectedModelId: string;
  placementReport: XRDeskPlacementReport; framingStarted: boolean; imported: boolean;
}) {
  const root = useRef<Group>(null);
  useLayoutEffect(() => {
    input.panel = root.current;
    return () => { input.panel = null; };
  }, [input]);

  useFrame(({ camera }) => {
    if (immersive || !root.current || !('fov' in camera)) return;
    const height = 2 * Math.tan(camera.fov * Math.PI / 360) * 0.3;
    const width = height * camera.aspect;
    const scale = Math.min(height * 0.68 / H, width * 0.46 / W);
    const panel = root.current;
    const limit = 0.47 - scale * W / (2 * width);
    const x = MathUtils.clamp(input.panelOffset.x - limit, -limit, limit);
    const y = MathUtils.clamp(input.panelOffset.y, -0.14, 0.14);
    panel.position.set(width * x, height * y, -0.3).applyMatrix4(camera.matrixWorld);
    panel.quaternion.copy(camera.quaternion);
    panel.scale.setScalar(scale / 0.001);
  });

  const step = options.currentStep;
  const selected = placedModels.find(m => m.id === selectedModelId);
  const anchor = selected?.anchor ?? options.anchor;
  const style = selected?.overlayStyle ?? options.overlayStyle;
  const name = selected?.title.slice(0, 8) ?? (imported ? '导入模型' : '主模型');
  const { status, gapMm, labelZh, detailZh } = placementReport;
  const tint = status === 'grounded' ? '#4ade80' : status === 'penetrating' ? '#ff727c'
    : status === 'no-desk' ? cyan : amber;
  const chip = { grounded: '✓ 已上桌', floating: `↑ 悬空+${gapMm}mm`, penetrating: '↓ 穿入',
    'out-of-bounds': '⚠ 超界', 'no-desk': '未框桌面' }[status];
  const framing = options.toolMode === 'frame-desk';
  const frameHint = framingStarted ? '选对角 B' : '选桌角 A';
  function row(y: number, buttons: Button[], h = 29) {
    const w = (W - 20 - (buttons.length - 1) * 4) / buttons.length;
    return buttons.map(([action, label, active, disabled, dot], i) => (
      <Tile key={action} input={input} action={action} label={label} w={w} x={10 + w / 2 + i * (w + 4)}
        y={y} h={h} active={active} disabled={disabled} dot={dot} />
    ));
  }
  const display = (y: number) => row(y, Object.entries(styles).map(([id, label]) => ['style:' + id, label, id === style]));
  const rotate = (y: number) => row(y, [['rotate:yaw-', '左转45°'], ['rotate:yaw+', '右转45°'],
    ['rotate:free', '3D自由转', anchor.freeRotate], ['rotate:level', '摆正水平']]);
  const swatches = (Object.keys(materials) as MaterialId[]).map((id): Button =>
    ['material:' + id, materials[id], id === material, false, MATERIAL_PRESETS[id].color]);
  const snap: Button = ['desk:snap', '吸附桌面', false, !desk.enabled];
  const selectors: Button[] = [['model:select:active', imported ? '主模型 (导入)' : '主模型 (实时)', !selected],
    ...placedModels.slice(0, 5).map((m): Button => ['model:select:' + m.id, m.title.slice(0, 14), selectedModelId === m.id])];
  const note = (y: number, label: string, detail?: string) =>
    <Tile input={input} x={W / 2} y={y} w={W - 20} h={detail ? 56 : 28} label={label} detail={detail} tint={cyan} />;
  const height = collapsed ? 44 : H;
  return (
    <group ref={root}>
      <group scale={0.001}>
        <group position={[-W / 2, H / 2, 0]}>
          <Tile input={input} action="glass" label="" x={W / 2} y={height / 2} w={W} h={height} />
          <Tile input={input} action="drag" label={`STEP ${step || 'ALL'}/${total}  ·  ${name}`}
            x={92} y={22} w={164} size={10} />
          <Tile input={input} action="drag" label={chip} tint={tint} x={226} y={22} w={96} size={10} />
          <Tile input={input} action="panel:toggle" label={collapsed ? '展开' : '收起'} x={304} y={22} w={52} />
          {!collapsed && <>
            {row(60, tabs.map(([id, label]) => ['tab:' + id,
              id === 'models' ? `多模型(${placedModels.length + 1})` : label, panelTab === id]), 32)}
            {panelTab === 'operate' && <>
              {row(101, toolModes.map(({ id, label }) =>
                ['mode:' + id, label, id === options.toolMode, id === 'sculpt' && !canSculpt]))}
              {rotate(136)}
              {display(177)}
              {row(212, swatches.slice(0, 5))}
              {row(246, swatches.slice(5))}
              {row(287, [['step:prev', '上一步'], ['step:next', '下一步'], ['step:overview', step ? '总览' : '单步', !step],
                ['toggle:anim', '插接动效', options.animateInsertion],
                ['cycle:explode', `爆炸 ${Math.round(options.explodedFactor * 100)}%`, options.explodedFactor > 0]])}
              {row(322, [['reset:parts', `复位零件 ${moved}`], snap, ['reset:anchor', '居中'], ['xr:exit', '退出 MR', false, !immersive]])}
              {options.toolMode === 'sculpt'
                ? row(372, [['reset:sculpt', '重置曲面变形', false, !canSculpt]])
                : note(372, framing ? frameHint : '握柄移动 · 转腕旋转 · 双手转向',
                  framing ? '扳机点两次，或按住拖过 8 cm 后松开' : '左摇杆平移，右摇杆旋转与升降')}
            </>}
            {panelTab === 'params' && <>
              {row(100, modules.map(([id, label]) => ['design:mod:' + id, label, id === designState.module]))}
              {row(135, surfaces.map(([id, label]) => ['design:surf:' + id, label, id === designState.surface.type]))}
              {parameters.map(({ key, label, unit, min, max }, i) => {
                const y = 173 + i * 35;
                const value = parameterValue(designState, key);
                const integerTwist = key === 'twist' && designState.surface.type === 'mobius';
                return <group key={key}>
                  <Tile input={input} action={`design:param:${key}:-`} label="−" x={38} w={56} y={y} size={17} disabled={value <= (integerTwist ? 1 : min)} />
                  <Tile input={input} label={`${label}  ·  ${+value.toFixed(3)}${unit}${integerTwist ? '（连按取整）' : ''}`} x={170} w={200} y={y} />
                  <Tile input={input} action={`design:param:${key}:+`} label="+" x={302} w={56} y={y} size={17} disabled={value >= max} />
                </group>;
              })}
              {display(388)}
            </>}
            {panelTab === 'models' && <>
              {row(103, [['model:clone', '+ 克隆当前'], snap, ['model:delete', '删除选中', false, !selected],
                ['model:clear', '清空副模型', false, !placedModels.length]])}
              {[0, 2, 4].map(i => i < selectors.length &&
                <group key={i}>{row(149 + i * 21, selectors.slice(i, i + 2), 37)}</group>)}
              {rotate(283)}
              {display(321)}
              {row(370, [['model:scale-lock', anchor.lockRealScale
                ? '1:1 实尺锁定 · 点击解锁双手缩放'
                : `双手缩放 ${Math.round(anchor.scale * 100)}% · 点击锁定 1:1`, anchor.lockRealScale]], 36)}
            </>}
            {panelTab === 'desk' && <>
              <Tile input={input} label={labelZh} detail={detailZh} tint={tint} x={170} y={123} w={320} h={70} size={15} />
              {row(186, [['mode:frame-desk', '两点框定', framing], ['desk:touch-height', '手柄定高'],
                ['desk:preset', '默认桌面'], ['desk:clear', '清除桌面', false, !desk.enabled && !framing]], 34)}
              {row(228, [['desk:y-', '高度 -5mm', false, !desk.enabled], ['desk:y+', '高度 +5mm', false, !desk.enabled],
                ['desk:shadow', desk.showShadow ? '阴影开' : '阴影关', desk.enabled && desk.showShadow, !desk.enabled], snap], 34)}
              {row(270, [['desk:w+', '加宽 +10cm', false, !desk.enabled], ['desk:w-', '缩窄 -10cm', false, !desk.enabled],
                ['desk:d+', '加深 +10cm', false, !desk.enabled], ['desk:d-', '减浅 -10cm', false, !desk.enabled]], 34)}
              {note(316, desk.enabled
                ? `${Math.round(desk.widthMeters * 1000)} × ${Math.round(desk.depthMeters * 1000)} mm  ·  Y ${Math.round(desk.center[1] * 1000)} mm`
                : '默认桌面 720 × 480 mm')}
              {note(372, framing ? frameHint : '面对桌边，选取两个对角', immersive
                ? '用青色光标点两次，或按住扳机拖过 8 cm 后松开' : '按住鼠标左键，从一个桌角拖到对角后松开')}
            </>}
          </>}
        </group>
      </group>
    </group>
  );
}
