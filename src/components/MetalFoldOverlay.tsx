import { useMemo } from 'react';
import { useThree } from '@react-three/fiber';
import { Color, Vector3 } from 'three';
import type { OrigamiCrease3D } from '../types/design';

// Keep the dots round and legible when zooming out. The diameter comes from the
// cut drawing and the projection accounts for the actual canvas pixel density.
const dotVertex = `
  uniform float diameter;
  uniform float pixelHeight;
  void main() {
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = max(1.8, diameter * pixelHeight * 0.5 * projectionMatrix[1][1] / gl_Position.w);
  }`;
const dotFragment = `
  uniform vec3 ink;
  void main() {
    if (distance(gl_PointCoord, vec2(0.5)) > 0.5) discard;
    gl_FragColor = vec4(ink, 1.0);
    #include <colorspace_fragment>
  }`;

export function MetalFoldOverlay({creases}:{creases:OrigamiCrease3D[]}) {
  const pixelHeight = useThree(s => s.size.height * s.viewport.dpr);
  const marks = useMemo(() => {
    const groups = {M:{dots:[] as number[],lines:[] as number[]},V:{dots:[] as number[],lines:[] as number[]}};
    const point = new Vector3();
    for (const {p1,p2,kind,offsets,perforation} of creases) {
      if (!offsets || !perforation) continue;
      for (const side of [-1.04,1.04]) {
        const from = new Vector3(...p1).addScaledVector(new Vector3(...offsets[0]),side);
        const to = new Vector3(...p2).addScaledVector(new Vector3(...offsets[1]),side);
        const append = (array:number[],t:number) => point.lerpVectors(from,to,t).toArray(array,array.length);
        for (const t of perforation.dots) append(groups[kind].dots,t);
        for (const [a,b] of perforation.dashes) {
          append(groups[kind].lines,a); append(groups[kind].lines,b);
        }
      }
    }
    return (['M','V'] as const).map(kind => ({
      color:new Color(kind === 'M' ? '#D84F09' : '#047E77'),
      dots:new Float32Array(groups[kind].dots), lines:new Float32Array(groups[kind].lines),
    }));
  },[creases]);
  const diameter = 2*(creases[0]?.perforation?.radius ?? 0);
  return <>{marks.map(({color,dots,lines},i) => dots.length>0 && <group key={i}>
    <lineSegments renderOrder={3}>
      <bufferGeometry><bufferAttribute attach="attributes-position" args={[lines,3]} /></bufferGeometry>
      <lineBasicMaterial color={color} toneMapped={false} depthWrite={false} />
    </lineSegments>
    <points renderOrder={3}>
      <bufferGeometry><bufferAttribute attach="attributes-position" args={[dots,3]} /></bufferGeometry>
      <shaderMaterial vertexShader={dotVertex} fragmentShader={dotFragment} depthWrite={false} toneMapped={false}
        uniforms={{ink:{value:color},diameter:{value:diameter},pixelHeight:{value:pixelHeight}}} />
    </points>
  </group>)}</>;
}
