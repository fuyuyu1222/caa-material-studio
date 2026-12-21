import { useEffect, useState } from 'react';
import type { KerfBendConfig, KerfHingeAssemblyInfo, KerfPinAnchor3D } from '../types/design';

export function useKerfTools(config:KerfBendConfig, assembly:KerfHingeAssemblyInfo | undefined,
  update:(patch:Partial<KerfBendConfig>)=>void, animate:(angle:number)=>void) {
  const [playing,setPlaying] = useState(false);
  const [selectedId,select] = useState<string | null>(null);
  const [angle,setAngle] = useState(0);
  const [flip,setFlip] = useState(false);
  const [childPoint,setChildPoint] = useState('');
  const units = config.hingedUnits ?? [];
  useEffect(() => {
    if (selectedId && !config.hingedUnits?.some(u => u.id === selectedId)) select(null);
  }, [config.hingedUnits, selectedId]);

  function subtree(id: string) {
    const ids = new Set<string>();
    function visit(parent: string) {
      if (ids.has(parent)) return;
      ids.add(parent);
      for (const unit of units) if (unit.parentId === parent) visit(unit.id);
    }
    visit(id);
    return ids;
  }
  function countDescendants(id: string) {
    return subtree(id).size - 1;
  }
  function removeUnit(id: string) {
    const removed = subtree(id);
    const remaining = units.filter(u => !removed.has(u.id));
    update({ hingedUnits: remaining });
    select(remaining[remaining.length - 1]?.id ?? null);
  }
  const anchors = assembly?.anchors ?? [];
  const root = anchors.filter(p=>p.unitId==='KB1');
  const child = root.find(p=>p.pointId===childPoint) ?? root[0];
  const open = anchors.filter(p=>!p.occupied);
  const canAttach = !!child && open.length>0 && units.length<15;
  function attach(anchor?:KerfPinAnchor3D) {
    if (!canAttach) return;
    const last = units[units.length-1]?.id ?? 'KB1';
    const parent = anchor ?? open.find(a=>a.unitId===last && a.pointId!==child.pointId) ?? open[0];
    let n=2;
    while (units.some(u=>u.id==='KB'+n)) n++;
    const id = 'KB'+n;
    update({hingedUnits:[...units,{id,parentId:parent.unitId,parentPointId:parent.pointId,
      childPointId:child.pointId,pivotAngleDeg:angle,flip}]});
    select(id);
  }
  function stage(hinge:boolean) {
    if (!hinge) setPlaying(false);
    const n = config.connectionPoints?.length ?? 0;
    const useChain = hinge && n>=2 && n<4 && (config.hingeLayout ?? 'staggeredGrid')==='staggeredGrid';
    update({assemblyMode:hinge?'hinge':'single',...(useChain && {hingeLayout:'chain'})});
  }
  return {playing,setPlaying,animate,stage,countDescendants,removeUnit,update,selectedId,select,angle,setAngle,flip,setFlip,
    childPoint:child?.pointId,setChildPoint,root,canAttach,attach};
}
export type KerfTools = ReturnType<typeof useKerfTools>;

export function KerfStage({hinge,tools}:{hinge:boolean; tools:KerfTools}) {
  return <div className="grid grid-cols-2 gap-1 rounded border border-swiss-line bg-white p-1 text-[11px] shadow-sm" role="group" aria-label="切缝弯板阶段">
    {['① 单板与连接点','② 铰接成型与转动'].map((label,i)=>
      <button key={label} type="button" aria-pressed={hinge===!!i} onClick={()=>tools.stage(!!i)}
        className={'whitespace-nowrap rounded px-2 py-1.5 font-semibold '+(hinge===!!i?'bg-swiss-cobalt text-white':'text-swiss-muted hover:bg-swiss-subtle')}>
        {label}
      </button>)}
  </div>;
}
