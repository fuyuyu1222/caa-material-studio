import { useEffect, useRef, useState } from 'react';
import { Vector3 } from 'three';
import { UNIT_MODEL_CONNECT_LAYOUTS, UNIT_MODEL_PRESETS } from '../data/presets';
import { portTangent } from '../engine/unitModelPorts';
import type { SurfaceType, UnitModelAssemblyInfo, UnitModelConfig, UnitModelPortAnchor3D,
  UnitModelPortDef, UnitModelSnappedUnit } from '../types/design';

type ComposeMode = 'surface' | 'connect';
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
    ids.add(u.id);
    return true;
  });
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
  const childPort = root.find(p => p.portId === childId)?.portId ?? root[0]?.portId ?? '';
  const open = assembly?.ports.filter(p => !p.occupied) ?? [];
  const canAttach = mode === 'connect' && config.connectLayout === 'snap' && !!childPort && open.length > 0 && units.length < 23;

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
    if (reset) setChildPort('');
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
    const parent = anchor
      ? open.find(p => p.unitId === anchor.unitId && p.portId === anchor.portId)
      : open.find(p => p.unitId === last && p.portId !== childPort) ?? open.find(p => p.unitId === last)
        ?? open.find(p => p.unitId === 'M1') ?? open[0];
    if (!parent) return;
    let i = 2;
    while (units.some(u => u.id === 'M' + i)) i++;
    const id = 'M' + i;
    update({ snappedUnits: [...units, { id, parentId: parent.unitId, parentPortId: parent.portId,
      childPortId: childPort, rollDeg, tiltDeg: kind === 'point' ? tiltDeg : 0, flip }] });
    select(id);
  }

  return { playing, setPlaying, animate, update, selectedId, select, pickSurface, setPickSurface,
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
