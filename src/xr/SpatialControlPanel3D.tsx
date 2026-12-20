import { memo, useLayoutEffect, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { CanvasTexture, Group, LinearFilter, MathUtils, MeshBasicMaterial, SRGBColorSpace } from 'three';
import { MATERIAL_PRESETS } from '../data/presets';
import type { DesignState } from '../types/design';
import type { XRAssemblyOptions, XRDeskPlacementReport, XRDeskSurface, XRPlacedModel } from './types';
import type { SpatialInput } from './spatialInput';
import { activeSurface, modules, parameters, parameterValue, surfaces } from './workbench';

export type PanelTab = 'operate' | 'look' | 'params' | 'desk' | 'models';

const W = 420, H = 500;
const margin = 10, gap = 6, contentWidth = W - 2 * margin;
const cyan = '#67e8f9', amber = '#fcd34d', mint = '#5eead4';
const tabs = [['operate', '常用操作'], ['look', '外观材质'], ['params', '造型参数'], ['desk', '桌面对比']] as const;
const tools = [
  ['move-model', '移动模型'], ['grab-part', '拆装零件'], ['sculpt', '捏改曲面'], ['frame-desk', '框定桌面'],
] as const;
const guides = {
  'move-model': ['当前：移动与旋转模型', '握柄抓移旋转 · 左摇杆前后平移 · 右摇杆转向升降'],
  'grab-part': ['当前：拆装与抓取零件', '扳机抓起单个零件 · 放回虚影自动磁吸归位'],
  sculpt: ['当前：捏改曲面形态', '扳机拖拉青色控制点 · 模型实时联动电脑端'],
  'frame-desk': ['正在框桌面：请先点桌角 A', '用青色光标点两个桌角，或按住扳机拖过 8cm 松开'],
} as const;
const styles = [
  ['solid', '真实材质'], ['hologram', '全息投影'], ['blueprint', '工程蓝图'],
  ['xray', '透视 X 光'], ['wireframe', '结构线框'],
] as const;
const materialRows = [
  [['aluminum', '拉丝铝板'], ['brass', '黄铜'], ['stainless', '不锈钢']],
  [['birch', '桦木板'], ['basswood', '椴木板'], ['polypropylene', 'PP薄片']],
  [['walnut', '胡桃木'], ['cardboard', '牛皮卡纸'], ['acrylic', '亚克力']],
] as const;
const helpCards = [
  ['食指 · 扳机键 (Trigger)', '点击面板按钮 / 抓取零件 / 捏改蓝点 / 点选桌角'],
  ['中指 · 握柄键 (Grip)', '直接抓起并旋转模型 / 拖着顶部条移动本面板'],
  ['双手 · 同时按握柄', '双手捏合放大缩小（解锁 1:1 比例后可用）'],
  ['左手摇杆', '前后左右平移模型位置'],
  ['右手摇杆', '左右旋转模型方向 · 上下调整模型高度'],
  ['A / X 键 与 面板', '快速切换拼装步骤 · 随时点右上角「? 帮助」关闭'],
] as const;

type TileProps = {
  input: SpatialInput;
  x: number; y: number; w: number; h: number;
  variant?: 'glass' | 'section' | 'tip' | 'pill';
  action?: string; label: string; active?: boolean; disabled?: boolean; dot?: string;
  tint?: string; detail?: string; size?: number;
};
type Button = Pick<TileProps, 'label' | 'active' | 'disabled' | 'dot' | 'tint'> & { action: string; weight?: number };

function tileColors({ action, active, disabled, tint, variant }: TileProps) {
  if (disabled) return { fill: '#132035', border: '#30405a', text: '#889ab3' };
  if (action === 'xr:exit') return { fill: '#451a24', border: '#fca5a5', text: '#fca5a5' };
  if (active) return { fill: '#2563eb', border: '#7dd3fc', text: '#ffffff' };
  if (variant === 'tip') return { fill: '#0b293c', border: (tint ?? cyan) + '66', text: tint ?? cyan };
  if (tint) return { fill: tint + '21', border: tint + 'b3', text: tint };
  if (action === 'drag') return { fill: '#102a46', border: '#3974a9', text: '#d9f1ff' };
  if (!action) return { fill: '#101f34', border: '#293d58', text: '#d6e5f8' };
  return { fill: '#1b304c', border: '#486383', text: '#f1f6ff' };
}

const font = (size: number, weight = 600) =>
  `${weight} ${size}px "PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif`;

function paint(texture: CanvasTexture, props: TileProps, hover: boolean) {
  const { w, h, variant, label, active, disabled, dot, detail, size } = props;
  const canvas = texture.image as HTMLCanvasElement;
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(canvas.width / w, 0, 0, canvas.height / h, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  if (variant === 'section') {
    ctx.font = font(size ?? 12.5);
    ctx.fillStyle = '#96d9f6';
    ctx.fillText(label, 1, h / 2);
    const start = Math.ceil(ctx.measureText(label).width) + 12;
    ctx.fillStyle = '#30516f';
    ctx.fillRect(start, h / 2, w - start, 0.8);
  } else if (variant === 'glass') {
    const frame = ctx.createLinearGradient(0, 0, w, h);
    frame.addColorStop(0, '#38bdf8');
    frame.addColorStop(1, '#3b82f6');
    ctx.beginPath();
    ctx.roundRect(1, 1, w - 2, h - 2, 11);
    ctx.fillStyle = 'rgba(9, 18, 34, 0.96)';
    ctx.fill();
    ctx.strokeStyle = frame;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  } else {
    const colors = tileColors(props);
    const lit = hover && !disabled;
    ctx.beginPath();
    ctx.roundRect(1, 1, w - 2, h - 2, variant === 'pill' ? h / 2 : 6);
    ctx.fillStyle = colors.fill;
    ctx.fill();
    if (lit) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.fill();
    }
    ctx.strokeStyle = lit ? '#ffffff' : colors.border;
    ctx.lineWidth = lit ? 2 : active ? 1.4 : 0.9;
    ctx.stroke();

    if (variant === 'tip') {
      ctx.fillStyle = colors.text;
      ctx.beginPath();
      ctx.roundRect(6, 8, 3, h - 16, 1.5);
      ctx.fill();
      ctx.font = font(15, 700);
      ctx.fillText(label, 17, h / 2 - 10, w - 28);
      ctx.fillStyle = '#e6f4ff';
      ctx.font = font(13, 500);
      ctx.fillText(detail ?? '', 17, h / 2 + 10, w - 28);
    } else {
      if (dot) {
        ctx.beginPath();
        ctx.arc(16, h / 2, 7, 0, Math.PI * 2);
        ctx.fillStyle = dot;
        ctx.fill();
        ctx.strokeStyle = '#f1f5f9';
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }
      const inset = dot ? 22 : 0;
      ctx.fillStyle = colors.text;
      ctx.textAlign = 'center';
      ctx.font = font(size ?? 14, active ? 700 : 600);
      ctx.fillText(label, (w + inset) / 2, h / 2, w - inset - 10);
    }
  }
  texture.needsUpdate = true;
}
// Allocate only after commit. A changing label, selection or hover repaints the same
// canvas. The plain backing plate needs much less resolution than the text tiles.
const Tile = memo(function Tile(props: TileProps) {
  const { input, x, y, w, h, variant, action, label, active, disabled, dot, tint, detail, size } = props;
  const material = useRef<MeshBasicMaterial>(null);
  const hovered = useRef(false);
  const glass = props.variant === 'glass', bar = action === 'drag';
  const key = bar ? 'bar:drag' : 'button:' + action;
  useLayoutEffect(() => {
    const mat = material.current!;
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(w * (glass ? 1 : 2));
    canvas.height = Math.ceil(h * (glass ? 1 : 2));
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
    if (!action || disabled) hovered.current = false;
    paint(material.current!.map as CanvasTexture, props, hovered.current);
  }, [w, h, variant, action, label, active, disabled, dot, tint, detail, size]);
  useFrame(() => {
    if (!action || disabled) return;
    const next = input.hovered.has(key);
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

export const SpatialControlPanel3D = memo(function SpatialControlPanel3D({ input, options, material, total, moved, canScatter, immersive, canSculpt, collapsed, direct, foldPlaying,
  panelTab, designState, desk, placedModels, selectedModelId, placementReport, framingStarted, imported,
  showHelp = false, liveConnected = false, liveStatusLabel, lastActionHint }: {
  input: SpatialInput; options: XRAssemblyOptions; material: string; total: number; moved: number; canScatter: boolean;
  immersive: boolean; canSculpt: boolean; collapsed: boolean; panelTab: PanelTab; designState: DesignState;
  desk: XRDeskSurface; placedModels: XRPlacedModel[]; selectedModelId: string;
  placementReport: XRDeskPlacementReport; framingStarted: boolean; imported: boolean;
  direct: boolean; foldPlaying: boolean;
  showHelp?: boolean; liveConnected?: boolean; liveStatusLabel?: string; lastActionHint?: string;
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

  const liveDesign = !imported && selectedModelId === 'active';
  const origami = liveDesign && designState.module === 'origami';
  const folding = origami || (liveDesign && designState.module === 'kirigami');
  const percent = Math.round((origami ? designState.origami : designState.kirigami).foldProgress * 100);
  const surface = liveDesign ? activeSurface(designState) : null;
  const tab = panelTab === 'models' ? 'desk' : panelTab;
  const step = options.currentStep;
  const selected = placedModels.find(m => m.id === selectedModelId);
  const anchor = selected?.anchor ?? options.anchor;
  const style = selected?.overlayStyle ?? options.overlayStyle;
  const name = selected?.title.slice(0, 8) ?? (imported ? '导入模型' : '主模型');
  const progress = direct ? `待装 ${moved} 件` : step ? `第${step}/${total}步` : '全部总览';
  const { status, gapMm, labelZh, detailZh } = placementReport;
  const tint = status === 'grounded' ? '#86efac' : status === 'penetrating' ? '#fda4af'
    : status === 'no-desk' ? cyan : amber;
  const chip = {
    grounded: '✓ 已落桌', floating: `↑ 悬空+${gapMm}mm`, penetrating: '↓ 穿入桌面',
    'out-of-bounds': '⚠ 超出桌边', 'no-desk': '未定桌面',
  }[status];
  const framing = options.toolMode === 'frame-desk';
  const [guideTitle, guideDetail] = guides[options.toolMode];
  const footer = liveStatusLabel || (liveConnected ? '● 电脑实时联动中（操作画面已同步）'
    : lastActionHint || '提示：点顶部「? 帮助」查看手柄按键');

  // Keep the active copy visible even when more than three copies exist.
  const copies = placedModels.slice(0, 3);
  if (selected && !copies.includes(selected)) copies[2] = selected;

  function row(y: number, h: number, buttons: Button[]) {
    const units = buttons.reduce((sum, button) => sum + (button.weight ?? 1), 0);
    const unitWidth = (contentWidth - (buttons.length - 1) * gap) / units;
    let left = margin;
    return buttons.map(({ weight = 1, ...button }) => {
      const w = weight * unitWidth;
      const x = left + w / 2;
      left += w + gap;
      return <Tile key={button.action} input={input} x={x} y={y} w={w} h={h} {...button} />;
    });
  }
  const section = (y: number, label: string, size?: number) =>
    <Tile input={input} variant="section" x={W / 2} y={y} w={contentWidth} h={18} label={label} size={size} />;
  const foldRow = (y: number, h: number) => <>
    <Tile input={input} action="origami:fold:step-" label="展开 −" x={64} y={y} w={108} h={h} />
    <Tile input={input} label={`${origami ? '折纸' : '折切'}进度 ${percent}%`} tint={cyan} x={210} y={y} w={172} h={h} />
    <Tile input={input} action="origami:fold:step+" label="折拢 +" x={356} y={y} w={108} h={h} />
  </>;
  const snap = { action: 'desk:snap', disabled: !desk.enabled, tint: mint };
  const height = collapsed ? 48 : H;

  return (
    <group ref={root}>
      <group scale={0.001}>
        {/* Keep the top edge fixed when collapsing so the drag handle stays under the ray. */}
        <group position={[-W / 2, H / 2, 0]}>
          <Tile input={input} variant="glass" label="" x={W / 2} y={height / 2} w={W} h={height} />
          <Tile input={input} action="drag" label={`≡ 拖这里移动面板 · ${name}  ${progress}`}
            x={106} y={24} w={192} h={34} size={12} />
          <Tile input={input} action="drag" variant="pill" label={chip} tint={tint}
            x={254} y={24} w={92} h={34} size={12} />
          <Tile input={input} action="panel:help" label="? 帮助" tint={amber} active={showHelp}
            x={333} y={24} w={54} h={34} size={13} />
          <Tile input={input} action="panel:toggle" label={collapsed ? '展开' : '收起'}
            x={388} y={24} w={44} h={34} />
          {!collapsed && <>
            {row(66, 34, tabs.map(([id, label]) => ({
              action: 'tab:' + id, active: tab === id,
              label: id === 'desk' && placedModels.length ? `桌面对比(${placedModels.length + 1})` : label,
            })))}

            {showHelp && <>
              {section(98, 'PICO 手柄操作图解', 15)}
              {helpCards.map(([label, detail], i) => (
                <Tile key={label} input={input} variant="tip" label={direct && i === 5 ? '虚拟装配快捷键' : label}
                  detail={direct && i === 5 ? 'A / X 选件 · B 取下或装回 · Y 全部拆开' : detail}
                  x={W / 2} y={136 + i * 51} w={contentWidth} h={46} />
              ))}
              <Tile input={input} action="panel:help" label="✓ 我明白了，返回操作菜单" active
                x={W / 2} y={440} w={contentWidth} h={36} size={15} />
            </>}

            {!showHelp && tab === 'operate' && <>
              <Tile input={input} variant="tip" x={W / 2} y={120} w={contentWidth} h={54}
                label={framing && framingStarted ? '正在框桌面：请点对角 B' : guideTitle} detail={imported && !framing ? '导入的静态模型不支持参数操控点，请切回实时设计' : guideDetail} />
              {section(164, '① 选择操作工具')}
              {row(200, 40, tools.map(([id, label]) => ({
                action: 'mode:' + id, label, active: options.toolMode === id, disabled: id === 'sculpt' && imported,
              })))}
              {section(237, '② 快捷摆放')}
              {row(273, 40, [
                { action: 'rotate:yaw-', label: '左转45°' },
                { action: 'rotate:yaw+', label: '右转45°' },
                { action: 'rotate:level', label: '摆正放平' },
                { ...snap, label: '落到桌面' },
                { action: 'reset:anchor', label: '拉回眼前' },
              ])}
              {folding ? <>
                {section(310, origami ? '③ 折纸空间折展' : '③ 折切空间折展')}
                {row(345, 38, [
                  { action: 'origami:fold:unfold', label: '完全展开 0%' },
                  { action: 'origami:fold:play', label: foldPlaying ? '暂停折展' : '自动折展', active: foldPlaying, tint: mint },
                  { action: 'origami:fold:fold', label: '完全折拢 100%' },
                ])}
                {foldRow(389, 38)}
              </> : direct ? <>
                {section(310, '③ 虚拟装配')}
                {row(345, 38, [
                  { action: 'parts:separate', label: '全部拆开', disabled: !canScatter },
                  { action: 'reset:parts', label: `全部装回 · 待装 ${moved}` },
                ])}
                {row(389, 38, [
                  { action: 'part:toggle:' + options.focusedPartId, label: '取下 / 装回所选零件', disabled: !options.focusedPartId || !canScatter },
                ])}
              </> : <>
              {section(310, '③ 拼装演示')}
              {row(345, 38, [
                { action: 'step:prev', label: '◀ 上一步' },
                { action: 'step:overview', label: step ? `第 ${step}/${total} 步·切总览` : '总览模式·切单步', active: !step, weight: 1.6 },
                { action: 'step:next', label: '下一步 ▶' },
              ])}
              {row(389, 38, [
                { action: 'toggle:anim', label: options.animateInsertion ? '插接演示：开' : '插接演示：关', active: options.animateInsertion },
                { action: 'cycle:explode', label: `爆炸展开 ${Math.round(options.explodedFactor * 100)}%`, active: options.explodedFactor > 0 },
                { action: 'reset:parts', label: `零件归位(${moved})` },
              ])}
              </>}
              {row(434, 36, [
                { action: 'toggle:control-points', label: options.showControlPoints ? '操控点：开' : '操控点：关',
                  active: options.showControlPoints, disabled: imported, tint: cyan },
                { action: 'reset:sculpt', label: '重置变形', disabled: !canSculpt, tint: amber },
              ])}
            </>}

            {!showHelp && tab === 'look' && <>
              {section(100, '① 显示效果')}
              {row(137, 42, styles.map(([id, label]) => ({ action: 'style:' + id, label, active: id === style })))}
              {section(176, '② 切换材料质感')}
              {materialRows.map((items, i) => row(212 + i * 46, 40, items.map(([id, label]) => ({
                action: 'material:' + id, label, active: id === material, dot: MATERIAL_PRESETS[id].color,
              }))))}
              {section(342, '③ 操控自由度与比例')}
              {row(379, 42, [{
                action: 'rotate:free', active: anchor.freeRotate,
                label: anchor.freeRotate ? '3D自由翻滚：已开启' : '3D自由翻滚：已关闭（保持水平）',
              }])}
              {row(427, 42, [{
                action: 'model:scale-lock', active: anchor.lockRealScale,
                label: anchor.lockRealScale ? '1:1 真实尺寸锁定（点此解锁缩放）'
                  : `双手自由缩放 ${Math.round(anchor.scale * 100)}%（点此锁 1:1）`,
              }])}
            </>}

            {!showHelp && tab === 'params' && <>
              {section(98, '① 结构工艺')}
              {[0, 3].map((start, i) => row(126 + i * 34, 30, modules.slice(start, start + 3).map(([id, label]) => ({
                action: 'design:mod:' + id, label, active: liveDesign && id === designState.module,
              }))))}
              {section(189, '② 基础曲面')}
              {row(217, 30, surfaces.map(([id, label]) => ({
                action: 'design:surf:' + id, label, active: id === surface,
              })))}
              {section(246, '③ 尺寸与形态（修改实时同步电脑）')}
              {folding && <>
                {row(274, 29, [
                  ...(origami ? [{ action: 'origami:mode:toggle', label: surface ? '曲面折纸 → 单片折纸' : '单片折纸 → 曲面折纸',
                    tint: cyan, weight: 2 }] : []),
                  { action: 'origami:fold:half', label: '半折 50%' },
                ])}
                {foldRow(307, 29)}
              </>}
              {parameters.filter(p => !folding || (p.key !== 'twist' && p.key !== 'waveAmp')).map(({ key, label, unit, min, max }, i) => {
                const y = (folding ? 340 : 274) + i * 33;
                const value = parameterValue(designState, key);
                const integerTwist = key === 'twist' && designState.surface.type === 'mobius';
                return <group key={key}>
                  <Tile input={input} action={`design:param:${key}:-`} label="−" x={53} y={y} w={86} h={29}
                    size={20} disabled={value <= (integerTwist ? 1 : min)} />
                  <Tile input={input} label={`${label}  ${+value.toFixed(3)}${unit}`} x={W / 2} y={y} w={216} h={29} />
                  <Tile input={input} action={`design:param:${key}:+`} label="+" x={367} y={y} w={86} h={29}
                    size={20} disabled={value >= max} />
                </group>;
              })}
            </>}

            {!showHelp && tab === 'desk' && <>
              <Tile input={input} variant="tip" label={labelZh} detail={detailZh} tint={tint}
                x={W / 2} y={114} w={contentWidth} h={46} />
              {section(153, '① 标定真实桌面')}
              {row(184, 34, [
                { action: 'mode:frame-desk', label: '两点框桌面', active: framing, tint: mint },
                { action: 'desk:touch-height', label: '手柄贴桌定高' },
                { action: 'desk:preset', label: '一键默认桌' },
                { action: 'desk:clear', label: '清除桌面', disabled: !desk.enabled && !framing },
              ])}
              {section(217, '② 桌面微调与物理拼装')}
              {row(248, 34, [
                { action: 'desk:y-', label: '降5mm', disabled: !desk.enabled },
                { action: 'desk:y+', label: '升5mm', disabled: !desk.enabled },
                { action: 'desk:shadow', label: desk.showShadow ? '阴影开' : '阴影关', active: desk.enabled && desk.showShadow, disabled: !desk.enabled },
                { ...snap, label: '模型落桌' },
              ])}
              {row(288, 34, [
                { action: 'desk:w-', label: '窄-10cm', disabled: !desk.enabled },
                { action: 'desk:w+', label: '宽+10cm', disabled: !desk.enabled },
                { action: 'desk:d-', label: '浅-10cm', disabled: !desk.enabled },
                { action: 'desk:d+', label: '深+10cm', disabled: !desk.enabled },
              ])}
              {row(328, 34, [
                { action: 'desk:physics', label: options.enableDeskPhysics ? '桌面重力：开' : '桌面重力：关', active: options.enableDeskPhysics },
                { action: 'parts:scatter', label: '散落零件到桌面（体验磁吸回拼）', disabled: !canScatter, tint: mint, weight: 2 },
              ])}
              {section(361, '③ 多方案对比')}
              {row(392, 34, [
                { action: 'model:clone', label: '+ 复制当前模型' },
                { action: 'model:delete', label: '删除选中副本', disabled: !selected },
                { action: 'model:clear', label: '清空副本', disabled: !placedModels.length },
              ])}
              {row(432, 34, [
                { action: 'model:select:active', label: '主模型', active: !selected },
                ...copies.map(m => ({ action: 'model:select:' + m.id, label: m.title.slice(0, 8), active: selectedModelId === m.id })),
              ])}
            </>}

            <Tile input={input} variant="pill" label={footer} tint={liveConnected ? mint : undefined}
              x={150} y={H - 22} w={280} h={30} size={12.5} />
            <Tile input={input} action="xr:exit" label="退出沉浸 MR" disabled={!immersive}
              x={356} y={H - 22} w={108} h={30} />
          </>}
        </group>
      </group>
    </group>
  );
});
