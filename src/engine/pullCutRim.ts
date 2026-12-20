import { Vector3, type BufferGeometry } from 'three';
import { pullCutName } from '../data/presets';
import type {
  DesignState, LaserPart2D, Part3DMeshData, UnitModelAssemblyInfo, UnitModelPortAnchor3D as Anchor,
} from '../types/design';
import { meshPart } from './geometry';
import type { SheetMesh } from './pullCutMesh';

type RimSheet = SheetMesh & { rim: number[]; fixedRim?: number[]; walls: number[]; part: LaserPart2D };

// The imported mesh numbers vertices by triangle traversal, not by perimeter.
// Follow the original directed wall edges, excluding holes and the two slit lips.
function orderedRim({rim, walls}: RimSheet) {
  const outer = new Set(rim), next = new Map<number, number>();
  for (let k = 0; k < walls.length; k += 4) {
    const a = walls[k], b = walls[k + 3];
    if (outer.has(a) && outer.has(b)) next.set(a, b);
  }
  const loop: number[] = [];
  let i = rim[0];
  while (outer.delete(i)) {
    loop.push(i);
    const j = next.get(i);
    if (j === undefined) return;
    i = j;
  }
  if (!outer.size && i === loop[0] && loop.length >= 3) return loop;
}

export function assemblePullCutRim(state: DesignState, sheet: RimSheet, top: BufferGeometry, bottom: BufferGeometry): {
  parts3D: Part3DMeshData[]; parts2D: LaserPart2D[]; assembly: UnitModelAssemblyInfo;
} {
  const parts3D = [meshPart('PC1', 'PANEL', 1, top), meshPart('PC2', 'PANEL', 2, bottom)];
  parts3D[0].explodeDir = [0, 1, 0];
  parts3D[1].explodeDir = [0, -1, 0];
  const parts2D = parts3D.map(({id, label, stepIndex}) => ({...sheet.part, id, label, stepIndex}));

  // One continuous face joint. Inspect every corresponding inner-skin vertex.
  // The offsets vary linearly on each edge, so the maximum is at a vertex.
  const n = sheet.points.length, loop = orderedRim(sheet);
  const a = top.getAttribute('position'), b = bottom.getAttribute('position');
  const p = new Vector3(), q = new Vector3();
  let maxGapMm = -1, contact = 0;
  // Keep the face outline on the outer loop but include every thread hole in
  // the alignment measurement, even when just one panel has been sculpted.
  for (const i of sheet.fixedRim ?? sheet.rim) {
    const gap = p.fromBufferAttribute(a, i + n).distanceTo(q.fromBufferAttribute(b, i + n));
    if (gap > maxGapMm) { maxGapMm = gap; contact = i + n; }
  }
  if (maxGapMm < 0) throw new Error('未找到可对接的外圈，请检查外轮廓是否闭合。');
  const ports = parts3D.map(({id, geometry}, k): Anchor => {
    const positions = geometry.getAttribute('position');
    const point = (i: number) => p.fromBufferAttribute(positions, i).toArray();
    return {
      unitId: id, portId: 'RIM', label: '外圈贴合面', kind: 'face', targetIndex: 0, occupied: true,
      position: point(contact), normal: [0, k ? 1 : -1, 0], tangent: [1, 0, 0],
      faceOutline: loop?.map(i => point(i + n)),
    };
  });
  const warnings: string[] = [];
  if (!loop) warnings.push('外圈未连成一周，请检查切缝是否切到了外缘。');
  if (state.pullCut.sourceMode === 'custom' && state.pullCut.customPattern?.inferredOutline)
    warnings.push('外圈由导入切缝推算，请先核对原图外轮廓和留边。');
  if (maxGapMm > .01) warnings.push(`外圈最大错位 ${maxGapMm.toFixed(2)} mm，请核对两片的贴合位置。`);
  for (const {id, geometry} of parts3D) {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const {min, max} = geometry.boundingBox!;
    if ((id === 'PC1' ? -min.y : max.y) > .01)
      warnings.push(`${id} 局部越过外圈接合面，可能与另一片干涉。请减小捏拉幅度或向外调整控制点。`);
  }

  const [upper, lower] = ports;
  const assembly: UnitModelAssemblyInfo = {
    rootId: upper.unitId, mode: 'connect', connectLayout: 'rimPair', connectorKind: 'face',
    unitCount: 2, jointCount: 1, pivotMotionDeg: 0, candidates: [], ports, maxGapMm,
    joints: [{
      id: 'J1', unitA: upper.unitId, portA: upper.portId, unitB: lower.unitId, portB: lower.portId,
      from: [...upper.position], to: [...lower.position], axis: [0, 1, 0], angleDeg: 0, gapMm: maxGapMm,
    }],
    sourceLabel: pullCutName(state.pullCut), unitSizeMm: top.boundingBox!.getSize(p).toArray(),
    triangleCount: (top.index?.count ?? a.count) / 3,
    ...(warnings.length && {warning: warnings.join(' ')}),
  };
  return {parts3D, parts2D, assembly};
}
