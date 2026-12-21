import { useState } from 'react';
import { useThree } from '@react-three/fiber';
import { Html, useCursor } from '@react-three/drei';
import { Quaternion, Vector3 } from 'three';
import type { KerfHingeAssemblyInfo } from '../types/design';
import type { KerfTools } from './KerfStage';

const z = new Vector3(0,0,1);
type V3 = [number,number,number];

function Marker({position,axis,radius,kind,label,active,action}:{
  position:V3; axis:V3; radius:number; kind:'open'|'single'|'joint';
  label:string; active?:boolean; action?:()=>void;
}) {
  const [hover,setHover] = useState(false);
  const canvas = useThree(state => state.gl.domElement);
  useCursor(hover && !!action, 'pointer', 'auto', canvas);
  useCursor(hover && !action, 'not-allowed', 'auto', canvas);
  const color = kind==='single' ? '#059669' : kind==='open' ? '#f97316' : '#2546f0';
  const r = radius*(hover || active ? 1.25 : 1);
  return <group position={position} quaternion={new Quaternion().setFromUnitVectors(z,new Vector3(...axis))}>
    <mesh renderOrder={11}>
      <torusGeometry args={[r,r*(active || hover ? .12 : .065),8,40]}/>
      <meshBasicMaterial color={color} transparent opacity={kind==='joint' && !hover && !active ? .58 : .98}
        depthTest={false} depthWrite={false} toneMapped={false}/>
    </mesh>
    {kind!=='joint' && <mesh renderOrder={12}>
      <sphereGeometry args={[r*(kind==='open' ? .59 : .24),16,10]}/>
      <meshBasicMaterial color={color} transparent depthTest={false} depthWrite={false} toneMapped={false}/>
    </mesh>}
    {kind !== 'single' && <mesh onPointerOver={e=>{e.stopPropagation();setHover(true)}} onPointerOut={()=>setHover(false)}
      onClick={e=>{e.stopPropagation(); if (e.delta <= 4) action?.()}}>
      <sphereGeometry args={[r*1.4,12,8]}/>
      <meshBasicMaterial transparent opacity={0} depthWrite={false}/>
    </mesh>}
    {(hover || kind==='single') && <Html center style={{pointerEvents:'none'}}>
      <div className="pointer-events-none -translate-y-6 whitespace-nowrap rounded border border-white bg-white/95 px-1.5 py-0.5 text-[10px] font-semibold shadow-sm"
        style={{color}}>{label}</div>
    </Html>}
  </group>;
}

export function KerfHingeOverlay({assembly:a,tools,extent}:{assembly:KerfHingeAssemblyInfo; tools:KerfTools; extent:number}) {
  const single = a.mode==='single', custom = a.layout==='customSnap';
  const r = Math.max(a.rivetHoleMm*1.25,Math.min(10,extent*.014));
  return <>
    {a.pins.map(p=><Marker key={p.id} kind="joint" position={p.position} axis={p.axis} radius={r}
      active={p.childUnitId===tools.selectedId} action={p.childUnitId ? ()=>tools.select(p.childUnitId!) : undefined}
      label={p.pointA+' ↔ '+p.pointB+' · 转角 '+Math.round(p.angleDeg)+'°'}/>)}
    {(single || custom) && a.anchors.filter(p=>!p.occupied).map(p=>
      <Marker key={p.unitId+'-'+p.pointId} kind={single?'single':'open'} position={p.position} axis={p.normal}
        radius={r} label={single ? p.label : p.unitId+' · '+p.label+(tools.canAttach?' · 挂接一片':' · 已达上限')}
        action={!single && tools.canAttach ? ()=>tools.attach(p) : undefined}/>)}
  </>;
}
