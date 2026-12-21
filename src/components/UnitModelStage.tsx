import { useEffect, useMemo, useRef, useState } from 'react';
import { Vector3 } from 'three';
import { pullCutName, PULLCUT_CONNECT_LAYOUTS, UNIT_MODEL_CONNECT_LAYOUTS, UNIT_MODEL_PRESETS } from '../data/presets';
import { findHingePairs, findSameSideEdge, hingeEdgeKey, oppositeHingeIds, planUnitColumnCopy, requiredPortCount, selectedUnitPorts, SNAP_UNIT_LIMIT,
  snapEdgeAvailability, suggestHingePorts, unrotateUnitPort } from '../engine/unitModel';
import { pickPullCutPoint } from '../engine/pullCut';
import type { SheetHit } from '../engine/pullCutPorts';
import type { PullCutConfig, SurfaceType, UnitConnectionConfig, UnitModelAssemblyInfo, UnitModelConfig, UnitModelPortAnchor3D,
  UnitModelPortDef, UnitModelSnappedUnit } from '../types/design';

type ComposeMode = 'surface' | 'connect';
type SnapLinkMode = 'single' | 'twoPoint';
type PortRef = Pick<UnitModelPortAnchor3D, 'unitId' | 'portId'>;
type XYZ = UnitModelPortAnchor3D['position'];

export const unitSurfaceNames = { mobius: '莫比乌斯环', torus: '环形曲面', saddle: '马鞍面' };

export function unitModeName(config: UnitModelConfig | PullCutConfig, surface: SurfaceType) {
  if (config.assemblyMode === 'surface') return unitSurfaceNames[surface];
  if (config.assemblyMode === 'connect') {
    const layouts = 'sheetDiameter' in config ? PULLCUT_CONNECT_LAYOUTS : UNIT_MODEL_CONNECT_LAYOUTS;
    return layouts.find(layout => layout.id === config.connectLayout)?.nameZh ?? '自由连接组合';
  }
  if ('sheetDiameter' in config) return pullCutName(config);
  return (config.sourceMode === 'custom' && config.customMesh?.name) ||
    UNIT_MODEL_PRESETS.find(p => p.id === config.preset)?.nameZh || '单元与连接';
}

// Parents precede their children. Removing a port or a branch must also remove its descendants.
function validBranches(units: UnitModelSnappedUnit[], available: Set<string>, rootId: string) {
  const ids = new Set([rootId]);
  return units.filter(u => {
    if (!ids.has(u.parentId) || !available.has(u.parentPortId) || !available.has(u.childPortId)) return false;
    if ((u.parentPortId2 && !available.has(u.parentPortId2)) || (u.childPortId2 && !available.has(u.childPortId2))) return false;
    ids.add(u.id);
    return true;
  });
}

function autoHingeParent(assembly: UnitModelAssemblyInfo, units: UnitModelSnappedUnit[],
  portsByUnit: Map<string, UnitModelPortAnchor3D[]>, blockedEdges: Set<string>) {
  const latest = [...units].reverse();
  const baseId = latest.find(u => !u.colGroup)?.id ?? assembly.rootId;
  const candidates = new Set([baseId, ...latest.map(u => u.id), assembly.rootId]);
  for (const id of candidates) {
    const ports = portsByUnit.get(id);
    if (!ports || ports.length < 2) continue;
    const free = (a: number, b: number) => !blockedEdges.has(hingeEdgeKey(id, ports[a].portId, ports[b].portId));
    // The two incoming joints are already ordered along the parent's world axis.
    const pins = assembly.joints.filter(j => j.unitB === id && j.hingeGroupId);
    if (pins.length === 2) {
      const axis = new Vector3(...pins[0].axis);
      const mid = new Vector3(...pins[0].to).lerp(new Vector3(...pins[1].to), .5);
      const away = ports.reduce((sum, p) => sum.add(new Vector3(...p.position)), new Vector3())
        .divideScalar(ports.length).sub(mid).projectOnPlane(axis).normalize();
      const excluded = new Set(blockedEdges);
      if (ports.length >= 4) for (const pin of pins) for (const p of ports) {
        excluded.add(hingeEdgeKey(id, pin.portB, p.portId));
      }
      const opposite = findSameSideEdge(ports, excluded, axis, away);
      if (opposite) return opposite;
    }
    // Start at the preferred boundary on M1. Also handle mixed single-point
    // trees and units whose opposite edge already has another branch.
    for (const { a1, a2, b1, b2 } of findHingePairs(ports)) {
      if (free(a1, a2)) return [ports[a1], ports[a2]];
      if (free(b1, b2)) return [ports[b1], ports[b2]];
    }
    for (let i = 0; i < ports.length; i++) for (let j = i + 1; j < ports.length; j++) {
      if (free(i, j)) return [ports[i], ports[j]];
    }
  }
}

export function useUnitModelTools(config: UnitModelConfig | PullCutConfig, assembly: UnitModelAssemblyInfo | undefined,
  update: (patch: Partial<UnitConnectionConfig>) => void, animate: (angle: number) => void) {
  const pullCut = 'sheetDiameter' in config;
  const rootId = assembly?.rootId ?? (pullCut ? 'PC1' : 'M1');
  const unitPrefix = rootId.slice(0,-1);
  const [message, setMessage] = useState<{ text: string } | null>(null);
  function notify(text: string) { setMessage({ text }); }
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(null), 3000);
    return () => window.clearTimeout(timer);
  }, [message]);
  const [playing, setPlaying] = useState(false);
  const [selectedId, select] = useState('');
  const [pickSurface, setPickingPort] = useState(false);
  const [editingPoints, setEditingPoints] = useState(false);
  const [pointId, selectSculptPoint] = useState<string | null>(null);
  const rimPair = pullCut && config.assemblyMode === 'connect' && config.connectLayout === 'rimPair';
  const canSculpt = pullCut && !!assembly && (assembly.mode === 'single' || rimPair);
  const sculpting = canSculpt && editingPoints;
  const sculptPoints = pullCut ? (config.controlPoints ?? []).filter(p => rimPair || p.unitId === 'PC1') : [];
  const selectedSculptId = sculptPoints.find(p => p.id === pointId)?.id ?? null;
  function setSculpting(active: boolean) {
    if (active) setPickingPort(false);
    setEditingPoints(active);
  }
  function setPickSurface(active: boolean) {
    setEditingPoints(false);
    if (active && ports.length >= 8) return portLimit();
    setPickingPort(active);
  }
  const [rollDeg, setRollDeg] = useState(0);
  const [tiltDeg, setTiltDeg] = useState(0);
  const [flip, setFlip] = useState(false);
  const [childId, setChildPort] = useState('');
  const [colSide, setColSide] = useState<1 | -1>(1);
  const [colRollDeg, setColRollDeg] = useState(0);
  const [linkMode, setLinkMode] = useState<SnapLinkMode>('single');
  const [pendingParentPort, setPendingParentPort] = useState<PortRef | null>(null);
  const lastCompose = useRef<ComposeMode>('surface');
  const mode = assembly?.mode;
  useEffect(() => {
    if (mode !== 'connect' || rimPair) setPlaying(false);
    if (mode !== 'single') setPickingPort(false);
    if (!canSculpt) setEditingPoints(false);
    if (mode && mode !== 'single') lastCompose.current = mode;
  }, [mode, rimPair, canSculpt]);

  function setCompose(assemblyMode: ComposeMode) {
    lastCompose.current = assemblyMode;
    update({ assemblyMode });
  }
  function stage(composed: boolean) {
    if (composed === (config.assemblyMode !== 'single')) return;
    // Start from the user's selection if the previous layout needs more ports.
    if (composed && pullCut && ports.length && ports.length < requiredPortCount(config.connectLayout)) {
      return update({ assemblyMode: 'connect', connectLayout: 'snap' });
    }
    if (composed) setCompose(pullCut ? 'connect' : lastCompose.current);
    else update({ assemblyMode: 'single' });
  }

  const kind = config.connectorKind;
  const ports = selectedUnitPorts(config);
  const units = config.snappedUnits;
  const root = assembly?.ports.filter(p => p.unitId === rootId) ?? [];
  const realRoot = root.filter(p => !p.isDerived);
  const snapLinkMode = realRoot.length >= 2 ? linkMode : 'single';
  const twoPoint = snapLinkMode === 'twoPoint';
  const snapping = mode === 'connect' && config.connectLayout === 'snap';
  const childPort = realRoot.find(p => p.portId === childId)?.portId ?? realRoot[0]?.portId ?? '';
  const open = assembly?.ports.filter(p => !p.occupied && !p.isDerived) ?? [];
  const { portsByUnit, blockedEdges, freeByUnit } = useMemo(() => {
    const { portsByUnit, blockedEdges } = snapping && twoPoint && assembly ? snapEdgeAvailability(assembly)
      : { portsByUnit: new Map<string, UnitModelPortAnchor3D[]>(), blockedEdges: new Set<string>() };
    const freeByUnit = new Map<string, UnitModelPortAnchor3D[]>();
    for (const [id, anchors] of portsByUnit) {
      const free = anchors.filter(p => anchors.some(q => q !== p && !blockedEdges.has(hingeEdgeKey(id, p.portId, q.portId))));
      if (free.length) freeByUnit.set(id, free);
    }
    return { portsByUnit, blockedEdges, freeByUnit };
  }, [assembly, snapping, twoPoint]);
  const canAttach = snapping && units.length < SNAP_UNIT_LIMIT - 1
    && (twoPoint ? freeByUnit.size > 0 : !!childPort && open.length > 0);
  const columnPlan = useMemo(() => snapping && twoPoint && assembly
    ? planUnitColumnCopy(assembly, units, { side: colSide, rollDeg: colRollDeg, flip }) : null,
    [snapping, twoPoint, assembly, units, colSide, colRollDeg, flip]);
  const columnGroups = [...new Set(units.flatMap(u => u.colGroup ? [u.colGroup] : []))];
  useEffect(() => {
    setPendingParentPort(null);
  }, [mode, config.connectLayout, snapLinkMode, config.connectionPorts, units.length]);
  function setSnapLinkMode(next: SnapLinkMode) {
    if (next === 'twoPoint' && realRoot.length < 2) return;
    if (!pullCut && next === 'twoPoint' && !twoPoint && !units.length && !config.connectionPorts.length) {
      // The single-point defaults can have unequal spans. Use corner pairs for a fresh strip.
      update({ connectionPorts: suggestHingePorts(config) });
    }
    setLinkMode(next);
  }

  function setUnits(snappedUnits: UnitModelSnappedUnit[]) {
    if (!snappedUnits.some(u => u.id === selectedId)) select(snappedUnits[snappedUnits.length - 1]?.id ?? '');
    update({ snappedUnits });
  }
  function prune(remaining: UnitModelSnappedUnit[]) {
    setUnits(validBranches(remaining, new Set(root.map(p => p.portId)), rootId));
  }
  function removeUnit(id: string) {
    prune(units.filter(u => u.id !== id));
  }
  function copyColumn() {
    if (!columnPlan) return;
    update({ snappedUnits: [...units, ...columnPlan.units] });
    setPendingParentPort(null);
    select(columnPlan.units[0].id);
  }
  function undoColumn() {
    const last = columnGroups[columnGroups.length - 1];
    if (last) prune(units.filter(u => u.colGroup !== last));
  }
  function setColumnRoll(colGroup: string, rollDeg: number) {
    setUnits(units.map(u => u.colGroup === colGroup ? { ...u, rollDeg } : u));
  }
  function setColumnFlip(colGroup: string, flip: boolean) {
    setUnits(units.map(u => u.colGroup === colGroup ? { ...u, flip } : u));
  }
  function setPorts(connectionPorts: UnitModelPortDef[], reset = false) {
    setEditingPoints(false);
    const available = new Set(connectionPorts.map(p => p.id));
    // The editor has no derived markers. Reconstruct their IDs only while
    // both original picks still define the same two-point frame.
    if (connectionPorts.length === 2 && ports.length === 2 && ports.every(p => available.has(p.id))) {
      for (const id of oppositeHingeIds([...available])) available.add(id);
    }
    const snappedUnits = reset ? [] : validBranches(units, available, rootId);
    if (!snappedUnits.some(u => u.id === selectedId)) select('');
    if (reset) setChildPort('');
    update({ connectionPorts, snappedUnits });
  }
  function portLimit() {
    setPickingPort(false);
    notify('已达 8 个连接点上限');
  }
  useEffect(() => {
    if (pickSurface && ports.length >= 8) portLimit();
  }, [pickSurface, ports.length]);
  function nextPortId() {
    if (ports.length >= 8) return;
    for (let n = 1; n <= 8; n++) if (!ports.some(p => p.id === 'P' + n)) return 'P' + n;
  }
  function removePort(id: string) {
    setPorts(ports.filter(p => p.id !== id));
  }
  function toggleCandidate(candidate: UnitModelPortAnchor3D) {
    if (candidate.kind !== kind || candidate.targetIndex < 0) return;
    const { targetIndex, label } = candidate;
    const existing = ports.find(p => p.targetIndex === targetIndex);
    if (existing) return removePort(existing.id);
    const id = nextPortId();
    if (!id) return portLimit();
    setPorts([...ports, { id, kind, targetIndex, label }]);
  }
  function addCustomPort(position: XYZ, normal: XYZ, hit?: SheetHit) {
    const id = nextPortId();
    if (!id) return portLimit();
    if (![...position, ...normal].every(Number.isFinite) || !new Vector3(...normal).lengthSq())
      return notify('请点击有效模型表面');
    if (root.some(p => new Vector3(...p.position).distanceToSquared(new Vector3(...position)) < 1e-12)) return notify('该位置已有连接点');
    const prefix = kind === 'face' ? '自定义面 ' : '自定义点 ';
    let index = 1;
    while (ports.some(p => p.label === prefix + index)) index++;
    if (pullCut) {
      if (!hit) return notify('请点击有效模型表面');
      const sheetPoint = pickPullCutPoint(config,hit);
      if (ports.some(p => p.sheetPoint && new Vector3(...p.sheetPoint).distanceToSquared(new Vector3(...sheetPoint)) < 1e-10)) return notify('该位置已有连接点');
      return setPorts([...ports, { id, kind, targetIndex: -1, label: prefix + index, sheetPoint }]);
    }
    setPorts([...ports, { id, kind, targetIndex: -1, label: prefix + index,
      ...unrotateUnitPort(config,position,normal) }]);
  }
  function attach(anchor?: UnitModelPortAnchor3D) {
    if (units.length >= SNAP_UNIT_LIMIT - 1) return notify('已达 ' + SNAP_UNIT_LIMIT + ' 个单元上限');
    if (!canAttach) return notify(twoPoint ? '没有可用双点边' : '没有可用连接点');
    const last = units[units.length - 1]?.id ?? rootId;
    let parent: UnitModelPortAnchor3D | undefined, second: UnitModelPortAnchor3D | undefined;
    if (!twoPoint) {
      parent = anchor
        ? open.find(p => p.unitId === anchor.unitId && p.portId === anchor.portId)
        : open.find(p => p.unitId === last && p.portId !== childPort) ?? open.find(p => p.unitId === last)
          ?? open.find(p => p.unitId === rootId) ?? open[0];
    } else if (anchor) {
      const { unitId, portId } = anchor;
      const free = freeByUnit.get(unitId);
      if (!free || free.length < 2 || !free.some(p => p.portId === portId)) return notify('该点没有可用双点边');
      if (pendingParentPort?.unitId !== unitId) return setPendingParentPort({ unitId, portId });
      if (pendingParentPort.portId === portId) return setPendingParentPort(null);
      if (blockedEdges.has(hingeEdgeKey(unitId, pendingParentPort.portId, portId))) return notify('该双点边已被占用');
      parent = free.find(p => p.portId === pendingParentPort.portId);
      second = anchor;
    } else if (assembly) {
      const edge = autoHingeParent(assembly, units, portsByUnit, blockedEdges);
      if (!edge) return notify('没有可用双点边');
      [parent, second] = edge;
    }
    if (!parent || (twoPoint && !second)) return notify('连接位置不可用，请重新选择');
    let i = 2;
    while (units.some(u => u.id === unitPrefix + i)) i++;
    const id = unitPrefix + i;
    update({ snappedUnits: [...units, { id, parentId: parent.unitId, parentPortId: parent.portId,
      childPortId: second?.portId ?? childPort, rollDeg, tiltDeg: !twoPoint && kind === 'point' ? tiltDeg : 0, flip,
      ...(second && { parentPortId2: second.portId, childPortId2: parent.portId }) }] });
    setPendingParentPort(null);
    select(id);
  }

  return { notice: message?.text, notify, pullCut, playing, setPlaying, animate, update, selectedId, select, pickSurface, setPickSurface,
    canSculpt, sculpting, setSculpting, sculptPoints, selectedSculptId, selectSculptPoint, rimPair,
    snapLinkMode, setSnapLinkMode, pendingParentPort, setPendingParentPort, freeByUnit, blockedEdges,
    colSide, setColSide, colRollDeg, setColRollDeg, canCopyColumn: !!columnPlan,
    copyColumnCount: columnPlan?.units.length ?? 0, copyColumn, columnGroups, undoColumn, setColumnRoll, setColumnFlip,
    rollDeg, setRollDeg, tiltDeg, setTiltDeg, flip, setFlip, childPort, setChildPort, lastCompose,
    stage, setCompose, ports, root, realRoot, setPorts, removePort, toggleCandidate, addCustomPort,
    canAttach, attach, setUnits, removeUnit };
}
export type UnitModelTools = ReturnType<typeof useUnitModelTools>;

export function UnitModelStage({ composed, tools }: { composed: boolean; tools: UnitModelTools }) {
  const stages = tools.pullCut ? ['① 单片与连接', '② 自由连接组合'] : ['① 单元与连接', '② 构成与组合'];
  return <div className="grid grid-cols-2 gap-1 rounded border border-swiss-line bg-white p-1 text-[11px] shadow-sm" role="group" aria-label={tools.pullCut ? '拉花成型阶段' : '单元构成阶段'}>
    {stages.map((label, i) =>
      <button key={label} type="button" aria-pressed={composed === !!i} onClick={() => tools.stage(!!i)}
        className={'whitespace-nowrap rounded px-2 py-1.5 font-semibold ' + (composed === !!i ? 'bg-swiss-cobalt text-white' : 'text-swiss-muted hover:bg-swiss-subtle')}>
        {label}
      </button>)}
  </div>;
}
