import { Box3, Euler, Group, MathUtils, Matrix4, Vector3 } from 'three';
import {
  DEFAULT_XR_DESK, type XRAnchorTransform, type XRAssemblyAsset,
  type XRDeskPlacementReport, type XRDeskSurface,
} from './types';

export function computeAssetLocalBounds(asset: XRAssemblyAsset): Box3 {
  const bounds = new Box3();
  for (const { geometry } of asset.parts) {
    if (!geometry.getAttribute('position')?.count) continue;
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    if (box && Number.isFinite(box.min.lengthSq() + box.max.lengthSq())) bounds.union(box);
  }
  if (bounds.isEmpty()) return bounds.set(new Vector3(-0.12, 0, -0.12), new Vector3(0.12, 0.2, 0.12));
  bounds.min.multiplyScalar(asset.unitScale);
  bounds.max.multiplyScalar(asset.unitScale);
  return bounds;
}

// Older anchors only contain yaw. Keep the same Euler order in React, the input rig and placement math.
export function anchorRotation(anchor: XRAnchorTransform, out = new Euler()): Euler {
  return out.set(
    MathUtils.degToRad(anchor.pitchDeg ?? 0), MathUtils.degToRad(anchor.yawDeg),
    MathUtils.degToRad(anchor.rollDeg ?? 0), 'YXZ',
  );
}

export function applyAnchor(group: Group, anchor: XRAnchorTransform) {
  group.position.set(anchor.xMm, anchor.yMm, anchor.zMm).multiplyScalar(0.001);
  anchorRotation(anchor, group.rotation);
  group.scale.setScalar(anchor.lockRealScale ? 1 : anchor.scale);
  group.updateMatrixWorld(true);
}

export function applyAnchorTransformToMatrix(anchor: XRAnchorTransform, outMatrix = new Matrix4()): Matrix4 {
  return outMatrix.makeRotationFromEuler(anchorRotation(anchor))
    .scale(new Vector3().setScalar(anchor.lockRealScale ? 1 : anchor.scale))
    .setPosition(anchor.xMm * 0.001, anchor.yMm * 0.001, anchor.zMm * 0.001);
}

export function evaluateDeskPlacement(
  localBounds: Box3, anchor: XRAnchorTransform, desk: XRDeskSurface,
): XRDeskPlacementReport {
  if (!desk.enabled) {
    return {
      status: 'no-desk', gapMm: 0, overhangMm: 0, centerInside: false, snapYMm: anchor.yMm,
      labelZh: '未框定桌面', detailZh: '使用「框定桌面」标定台面后即可实时检测着地与投射阴影',
    };
  }
  const world = applyAnchorTransformToMatrix(anchor);
  const [x, y, z] = desk.center;
  // Inverse desk yaw preserves world height. Project the oriented corners directly,
  // since re-projecting a world AABB would overestimate the footprint on a rotated desk.
  const toDesk = new Matrix4().makeRotationY(-MathUtils.degToRad(desk.yawDeg))
    .multiply(new Matrix4().makeTranslation(-x, 0, -z)).multiply(world);
  const halfW = desk.widthMeters / 2, halfD = desk.depthMeters / 2;
  const center = localBounds.getCenter(new Vector3()).applyMatrix4(toDesk);
  const centerInside = Math.abs(center.x) <= halfW + 1e-9 && Math.abs(center.z) <= halfD + 1e-9;
  const { min, max } = localBounds;
  const corner = new Vector3();
  let minWorldY = Infinity, overhang = 0;
  for (let i = 0; i < 8; i++) {
    corner.set(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(toDesk);
    minWorldY = Math.min(minWorldY, corner.y);
    overhang = Math.max(overhang, Math.abs(corner.x) - halfW, Math.abs(corner.z) - halfD);
  }
  const clearance = (minWorldY - y) * 1000;
  const gapMm = Math.round(clearance) || 0;
  const overhangMm = Math.round(overhang * 1000);
  const metrics = { gapMm, overhangMm, centerInside, snapYMm: Math.round(anchor.yMm - clearance) };
  const signedGap = `${gapMm >= 0 ? '+' : ''}${gapMm} mm`;
  if (!centerInside || overhangMm > 35) {
    return { ...metrics, status: 'out-of-bounds',
      labelZh: centerInside ? '⚠ 部分超出桌面' : '⚠ 未在桌面区域内',
      detailZh: `超出边界 ${overhangMm} mm · 高度差 ${signedGap}` };
  }
  if (gapMm < -12) {
    return { ...metrics, status: 'penetrating', labelZh: `↓ 穿入桌面 ${gapMm} mm`,
      detailZh: '模型底部低于已框定桌面，建议上移或一键吸附桌面' };
  }
  if (gapMm > 15) {
    return { ...metrics, status: 'floating', labelZh: `↑ 悬空 +${gapMm} mm`,
      detailZh: '模型底部尚未接触桌面，可下拉或点击「吸附到桌面」' };
  }
  return { ...metrics, status: 'grounded', labelZh: '✓ 已稳放桌面', detailZh: `底面贴合误差 ${signedGap}` };
}

export function computeDeskFromTwoCorners(
  c1: XRDeskSurface['center'], c2: XRDeskSurface['center'], alignYawDeg = 0,
): XRDeskSurface {
  const a = new Vector3(...c1), b = new Vector3(...c2);
  const diagonal = new Vector3().subVectors(b, a).applyAxisAngle(new Vector3(0, 1, 0), -MathUtils.degToRad(alignYawDeg));
  return {
    ...DEFAULT_XR_DESK, enabled: true, center: a.lerp(b, 0.5).toArray(), yawDeg: alignYawDeg,
    widthMeters: MathUtils.clamp(Math.abs(diagonal.x), 0.18, 2.5),
    depthMeters: MathUtils.clamp(Math.abs(diagonal.z), 0.18, 2.5),
  };
}
