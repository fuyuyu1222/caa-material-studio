import { placedLaserGeometry } from '../engine/nesting';
import type { NestedLayout2D } from '../types/design';

function xmlText(text: string) {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function exportLayoutToSVG(layout: NestedLayout2D, sheetIndex = 0): string {
  const cut: string[] = [], score: string[] = [], engrave: string[] = [];
  for (const placement of layout.placements) {
    if (placement.sheetIndex !== sheetIndex) continue;
    const { contours, cutPaths, scores, circles, labels } = placedLaserGeometry(placement);
    for (const loop of contours) {
      cut.push(`<polygon points="${loop.map(p => p.x + ',' + p.y).join(' ')}"/>`);
    }
    for (const path of cutPaths) {
      cut.push(`<polyline points="${path.map(p => p.x + ',' + p.y).join(' ')}"/>`);
    }
    for (const c of circles) cut.push(`<circle cx="${c.x}" cy="${c.y}" r="${c.r}"/>`);
    for (const { start, end } of scores) {
      score.push(`<line x1="${start.x}" y1="${start.y}" x2="${end.x}" y2="${end.y}"/>`);
    }
    for (const t of labels) {
      // Restore the upright font baseline within the reflected, Y-up drawing frame.
      engrave.push(`<text transform="translate(${t.x} ${t.y}) rotate(${t.angle}) scale(1 -1)" font-size="${t.size}">${xmlText(t.text)}</text>`);
    }
  }
  const { bedWidth: w, bedHeight: h } = layout;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}" fill="none" stroke-width="0.2">`,
    `<rect id="BED" width="${w}" height="${h}" stroke="#9CA3AF" shape-rendering="crispEdges"/>`,
    `<g transform="translate(0 ${h}) scale(1 -1)">`,
    '<g id="CUT" stroke="#DC2626">', ...cut, '</g>',
    '<g id="SCORE" stroke="#2563EB">', ...score, '</g>',
    '<g id="ENGRAVE" stroke="#15803D" fill="#15803D" font-family="monospace">', ...engrave, '</g>',
    '</g>', '</svg>',
  ].join('\n');
}
