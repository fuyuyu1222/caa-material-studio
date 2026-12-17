import { Vector2 } from 'three';
import type { LaserPart2D, OrigamiConfig, OrigamiCrease3D, Point2D } from '../types/design';
import type { FoldEdge } from './origamiKinematics';

type Span = [number, number];
type Perforation = NonNullable<OrigamiCrease3D['perforation']>;

/**
 * Subtract a conservative clearance strip around a segment in crease coordinates.
 * Reserve a bridge plus the possible radii of both dots at a fold intersection.
 * Clipping before projection also handles shallow crossings and concave outlines.
 */
function reserve(spans: Span[], a: Point2D, b: Point2D, origin: Vector2, axis: Vector2, gap: number) {
  const y0 = (a.y-origin.y)*axis.x - (a.x-origin.x)*axis.y;
  const y1 = (b.y-origin.y)*axis.x - (b.x-origin.x)*axis.y;
  if (Math.min(y0,y1) >= gap || Math.max(y0,y1) <= -gap) return spans;
  const x = (a.x-origin.x)*axis.x + (a.y-origin.y)*axis.y;
  const dx = (b.x-a.x)*axis.x + (b.y-a.y)*axis.y, dy = y1-y0;
  const lo = dy ? Math.max(0, (Math.sign(dy)*-gap-y0)/dy) : 0;
  const hi = dy ? Math.min(1, (Math.sign(dy)*gap-y0)/dy) : 1;
  const left = x + Math.min(lo*dx,hi*dx) - gap, right = x + Math.max(lo*dx,hi*dx) + gap;
  if (!spans.length || left >= spans[spans.length-1][1] || right <= spans[0][0]) return spans;
  const kept: Span[] = [];
  for (const [s,t] of spans) {
    if (s < left) kept.push([s,Math.min(t,left)]);
    if (t > right) kept.push([Math.max(s,right),t]);
  }
  return kept;
}

/** Generate true CUT entities once and use their fractional positions on the folded skins. */
export function perforateCreases(part: LaserPart2D, edges: Pick<FoldEdge, 'a'|'b'>[], flat: Vector2[], cfg: OrigamiConfig) {
  const { foldDotMm: diameter, foldDashMm: dash, foldBridgeMm: bridge } = cfg;
  const radius = diameter/2, pitch = diameter + 2*bridge + dash;
  const border = part.cutPolygons[0];
  const paths: Point2D[][] = part.cutPaths = [];
  let missed = 0;
  const patterns = edges.map((edge): Perforation => {
    const origin = flat[edge.a], axis = flat[edge.b].clone().sub(origin), length = axis.length();
    axis.normalize();
    // Bounds refer to the first/last dot centres, never to the middle of a slit.
    let spans: Span[] = [[bridge+radius, length-bridge-radius]];
    for (let k=0; k<border.length && spans.length; k++) {
      spans = reserve(spans,border[k],border[(k+1)%border.length],origin,axis,bridge+radius);
    }
    for (const other of edges) {
      if (!spans.length) break;
      if (other === edge) continue;
      const start = edge.a === other.a || edge.a === other.b;
      if (start || edge.b === other.a || edge.b === other.b) {
        // At a shared vertex both rows pull back equally. The unit-vector chord
        // gives the separation per mm, so even acute junctions retain the bridge.
        const tip = start ? edge.a : edge.b;
        const ray = flat[other.a === tip ? other.b : other.a].clone().sub(flat[tip]).normalize();
        const chord = ray.distanceTo(start ? axis : axis.clone().negate());
        const retreat = (bridge+diameter)/Math.max(1e-10,chord);
        if (start) spans = spans.map(([s,t]):Span => [Math.max(s,retreat),t]).filter(([s,t]) => t>s);
        else spans = spans.map(([s,t]):Span => [s,Math.min(t,length-retreat)]).filter(([s,t]) => t>s);
      } else {
        spans = reserve(spans,flat[other.a],flat[other.b],origin,axis,bridge+diameter);
      }
    }
    const dots: number[] = [], dashes: Span[] = [];
    const at = (s: number) => origin.clone().addScaledVector(axis,s);
    for (const [s,t] of spans) {
      const count = Math.floor((t-s+1e-8)/pitch);
      if (count < 1) continue; // Never erase a bridge or quietly change the requested slit length.
      const first = (s+t-count*pitch)/2;
      for (let k=0; k<=count; k++) {
        const distance = first+k*pitch, p = at(distance);
        part.cutCircles.push({cx:p.x,cy:p.y,r:radius});
        dots.push(distance/length);
        if (k === count) break;
        const start = distance+radius+bridge, end = start+dash;
        paths.push([at(start),at(end)]);
        dashes.push([start/length,end/length]);
      }
    }
    if (!dashes.length) missed++;
    return { dots,dashes,radius };
  });
  const warning = !paths.length ? '没有折痕能容纳完整点划段，当前图纸未生成折叠切缝。请放大板材或减小点划尺寸。'
    : missed ? `有 ${missed} 段折痕空间不足，已留空。可减小点划尺寸或放大展开图。` : undefined;
  return { patterns, warning };
}
