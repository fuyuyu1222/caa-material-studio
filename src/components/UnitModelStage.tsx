import { useEffect, useRef, useState } from 'react';
import { Vector3 } from 'three';
import { UNIT_MODEL_CONNECT_LAYOUTS, UNIT_MODEL_PRESETS } from '../data/presets';
import { findHingePairs, suggestHingePorts } from '../engine/unitModel';
import { portTangent } from '../engine/unitModelPorts';
import type { SurfaceType, UnitModelAssemblyInfo, UnitModelConfig, UnitModelPortAnchor3D,
  UnitModelPortDef, UnitModelSnappedUnit } from '../types/design';

type ComposeMode = 'surface' | 'connect';
type SnapLinkMode = 'single' | 'twoPoint';
type PortRef = Pick<UnitModelPortAnchor3D, 'unitId' | 'portId'>;
type XYZ = UnitModelPortAnchor3D['position'];

export const unitSurfaceNames = { mobius: '莫比乌斯环', torus: '环形曲面', saddle: '马鞍面' };

export function unitModeName(config: UnitModelConfig, surface: SurfaceType) {
  if (config.assemblyMode === 'surface') return unitSurfaceNames[surface];
  if (config.assemblyMode === 'connect')
    return UNIT_MODEL_CONNECT_LAYOUTS.find(layout => layout.id === config.connectLayout)?.nameZh ?? '自由连接组合';
  return (config.sourceMode === 'custom' && config.customMesh?.name) ||
    UNIT_MODEL_PRESETS.find(p => p.id === config.preset)?.nameZh || '单元与连接';
}

// Parents precede their children. Removing a port or a branch must also remove its descendants.
function validBranches(units: UnitModelSnappedUnit[], ports: UnitModelPortDef[]) {
  const ids = new Set(['M1']);
  const available = new Set(ports.map(p => p.id));
  return units.filter(u => {
    if (!ids.has(u.parentId) || !available.has(u.parentPortId) || !available.has(u.childPortId)) return false;
    if ((u.parentPortId2 && !available.has(u.parentPortId2)) || (u.childPortId2 && !available.has(u.childPortId2))) return false;
    ids.add(u.id);
    return true;
  });
}

function autoHingeParent(root: UnitModelPortAnchor3D[], free: UnitModelPortAnchor3D[],
  pairs: ReturnType<typeof findHingePairs>, first: string, second: string) {
  const c1 = root.findIndex(p => p.portId === first), c2 = root.findIndex(p => p.portId === second);
  const available = (index: number) => free.find(p => p.portId === root[index].portId);
  // Match either side and preserve the user's endpoint order, including reversed selectors.
  for (const { a1, a2, b1, b2 } of pairs) {
    for (const [i, j, k, l] of [[a1, a2, b1, b2], [b1, b2, a1, a2]]) {
      if (!((k === c1 && l === c2) || (k === c2 && l === c1))) continue;
      const a = available(i), b = available(j);
      if (a && b) return k === c1 ? [a, b] : [b, a];
    }
  }
  const span = (a: UnitModelPortAnchor3D, b: UnitModelPortAnchor3D) => new Vector3(...b.position).sub(new Vector3(...a.position));
  const childAxis = span(root[c1], root[c2]);
  let best: UnitModelPortAnchor3D[] = [], error = Infinity;
  for (let i = 0; i < free.length; i++) for (const b of free.slice(i + 1)) {
    const a = free[i], delta = Math.abs(span(a, b).length() - childAxis.length());
    if (delta >= error) continue;
    const local = (p: UnitModelPortAnchor3D) => root.find(q => q.portId === p.portId)!;
    best = span(local(a), local(b)).dot(childAxis) < 0 ? [b, a] : [a, b];
    error = delta;
  }
  return best;
}

export function useUnitModelTools(config: UnitModelConfig, assembly: UnitModelAssemblyInfo | undefined,
  update: (patch: Partial<UnitModelConfig>) => void, animate: (angle: number) => void) {
  const [playing, setPlaying] = useState(false);
  const [selectedId, select] = useState('');
  const [pickSurface, setPickSurface] = useState(false);
  const [rollDeg, setRollDeg] = useState(0);
  const [tiltDeg, setTiltDeg] = useState(0);
  const [flip, setFlip] = useState(false);
  const [childId, setChildPort] = useState('');
  const [childId2, setChildPort2] = useState('');
  const [linkMode, setLinkMode] = useState<SnapLinkMode>('single');
  const [pendingParentPort, setPendingParentPort] = useState<PortRef | null>(null);
  const lastCompose = useRef<ComposeMode>('surface');
  const mode = assembly?.mode;
  useEffect(() => {
    if (mode !== 'connect') setPlaying(false);
    if (mode !== 'single') setPickSurface(false);
    if (mode && mode !== 'single') lastCompose.current = mode;
  }, [mode]);

  function setCompose(assemblyMode: ComposeMode) {
    lastCompose.current = assemblyMode;
    update({ assemblyMode });
  }
  function stage(composed: boolean) {
    if (composed === (config.assemblyMode !== 'single')) return;
    if (composed) setCompose(lastCompose.current);
    else update({ assemblyMode: 'single' });
  }

  const kind = config.connectorKind;
  const ports = config.connectionPorts.filter(p => p.kind === kind);
  const units = config.snappedUnits;
  const root = assembly?.ports.filter(p => p.unitId === 'M1') ?? [];
  const snapLinkMode = root.length >= 2 ? linkMode : 'single';
  const twoPoint = snapLinkMode === 'twoPoint';
  const snapping = mode === 'connect' && config.connectLayout === 'snap';
  const pairs = twoPoint && snapping ? findHingePairs(root) : [];
  const preferred = pairs[0];
  const childPort = root.find(p => p.portId === childId)?.portId ?? root[preferred?.b1 ?? 0]?.portId ?? '';
  const childPort2 = root.find(p => p.portId === childId2 && p.portId !== childPort)?.portId
    ?? [root[preferred?.b2 ?? 1], root[preferred?.b1 ?? 0], ...root].find(p => p && p.portId !== childPort)?.portId ?? '';
  const open = assembly?.ports.filter(p => !p.occupied) ?? [];
  const freeByUnit = new Map<string, UnitModelPortAnchor3D[]>();
  if (twoPoint && snapping) for (const p of open) {
    if (!freeByUnit.has(p.unitId)) freeByUnit.set(p.unitId, []);
    freeByUnit.get(p.unitId)!.push(p);
  }
  const canAttach = snapping && !!childPort && units.length < 23
    && (twoPoint ? [...freeByUnit.values()].some(group => group.length >= 2) : open.length > 0);
  useEffect(() => {
    setPendingParentPort(null);
  }, [mode, config.connectLayout, snapLinkMode, config.connectionPorts, units.length]);
  function setSnapLinkMode(next: SnapLinkMode) {
    if (next === 'twoPoint' && root.length < 2) return;
    if (next === 'twoPoint' && !twoPoint && !units.length && !config.connectionPorts.length) {
      // The single-point defaults can have unequal spans. Use corner pairs for a fresh strip.
      update({ connectionPorts: suggestHingePorts(config) });
    }
    setLinkMode(next);
  }

  function setUnits(snappedUnits: UnitModelSnappedUnit[]) {
    if (!snappedUnits.some(u => u.id === selectedId)) select(snappedUnits[snappedUnits.length - 1]?.id ?? '');
    update({ snappedUnits });
  }
  function removeUnit(id: string) {
    const remaining = units.filter(u => u.id !== id);
    setUnits(validBranches(remaining, root.map(p => ({ ...p, id: p.portId }))));
  }
  function setPorts(connectionPorts: UnitModelPortDef[], reset = false) {
    const snappedUnits = reset ? [] : validBranches(units, connectionPorts);
    if (!snappedUnits.some(u => u.id === selectedId)) select('');
    if (reset) { setChildPort(''); setChildPort2(''); }
    update({ connectionPorts, snappedUnits });
  }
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
    if (id) setPorts([...ports, { id, kind, targetIndex, label }]);
  }
  function addCustomPort(position: XYZ, normal: XYZ) {
    const id = nextPortId();
    if (!id || root.some(p => new Vector3(...p.position).distanceToSquared(new Vector3(...position)) < 1e-12)) return;
    const n = new Vector3(...normal).normalize();
    if (!n.lengthSq()) return;
    const prefix = kind === 'face' ? '自定义面 ' : '自定义点 ';
    let index = 1;
    while (ports.some(p => p.label === prefix + index)) index++;
    setPorts([...ports, { id, kind, targetIndex: -1, label: prefix + index,
      customPosition: new Vector3(...position).divideScalar(config.targetSizeMm).toArray(),
      customNormal: n.toArray(), customTangent: portTangent(n).toArray() }]);
  }
  function attach(anchor?: UnitModelPortAnchor3D) {
    if (!canAttach) return;
    const last = units[units.length - 1]?.id ?? 'M1';
    let parent: UnitModelPortAnchor3D | undefined, second: UnitModelPortAnchor3D | undefined;
    if (!twoPoint) {
      parent = anchor
        ? open.find(p => p.unitId === anchor.unitId && p.portId === anchor.portId)
        : open.find(p => p.unitId === last && p.portId !== childPort) ?? open.find(p => p.unitId === last)
          ?? open.find(p => p.unitId === 'M1') ?? open[0];
    } else if (anchor) {
      const { unitId, portId } = anchor;
      const free = freeByUnit.get(unitId);
      if (!free || free.length < 2 || !free.some(p => p.portId === portId)) return;
      if (pendingParentPort?.unitId !== unitId) return setPendingParentPort({ unitId, portId });
      if (pendingParentPort.portId === portId) return setPendingParentPort(null);
      parent = free.find(p => p.portId === pendingParentPort.portId);
      second = anchor;
    } else {
      const latest = freeByUnit.get(last);
      const free = latest && latest.length >= 2 ? latest : [...freeByUnit.values()].find(group => group.length >= 2);
      if (!free) return;
      [parent, second] = autoHingeParent(root, free, pairs, childPort, childPort2);
    }
    if (!parent || (twoPoint && !second)) return;
    let i = 2;
    while (units.some(u => u.id === 'M' + i)) i++;
    const id = 'M' + i;
    update({ snappedUnits: [...units, { id, parentId: parent.unitId, parentPortId: parent.portId,
      childPortId: childPort, rollDeg, tiltDeg: !twoPoint && kind === 'point' ? tiltDeg : 0, flip,
      ...(second && { parentPortId2: second.portId, childPortId2: childPort2 }) }] });
    setPendingParentPort(null);
    select(id);
  }

  return { playing, setPlaying, animate, update, selectedId, select, pickSurface, setPickSurface,
    snapLinkMode, setSnapLinkMode, pendingParentPort, setPendingParentPort, childPort2, setChildPort2, freeByUnit,
    rollDeg, setRollDeg, tiltDeg, setTiltDeg, flip, setFlip, childPort, setChildPort, lastCompose,
    stage, setCompose, ports, root, setPorts, removePort, toggleCandidate, addCustomPort,
    canAttach, attach, setUnits, removeUnit };
}
export type UnitModelTools = ReturnType<typeof useUnitModelTools>;

export function UnitModelStage({ composed, tools }: { composed: boolean; tools: UnitModelTools }) {
  return <div className="grid grid-cols-2 gap-1 rounded border border-swiss-line bg-white p-1 text-[11px] shadow-sm" role="group" aria-label="单元构成阶段">
    {['① 单元与连接', '② 构成与组合'].map((label, i) =>
      <button key={label} type="button" aria-pressed={composed === !!i} onClick={() => tools.stage(!!i)}
        className={'whitespace-nowrap rounded px-2 py-1.5 font-semibold ' + (composed === !!i ? 'bg-swiss-cobalt text-white' : 'text-swiss-muted hover:bg-swiss-subtle')}>
        {label}
      </button>)}
  </div>;
}
