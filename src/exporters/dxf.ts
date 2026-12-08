import { placedLaserGeometry } from '../engine/nesting';
import type { NestedLayout2D, Point2D } from '../types/design';

function asciiLabel(text: string) {
  // Keep group values on one ASCII line, including fold angles and Chinese IDs.
  return text.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(/[^\x20-\x7e]|\\/g, ch =>
    ch === '°' ? '%%d' : '\\U+' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));
}

export function exportLayoutToDXF(layout: NestedLayout2D, sheetIndex = 0): string {
  const lines: string[] = [];
  function record(...codesAndValues: (string | number)[]) {
    for (const value of codesAndValues) lines.push(String(value));
  }
  function polyline(layer: string, loop: Point2D[], closed = true) {
    record(0, 'POLYLINE', 8, layer, 66, 1, 10, 0, 20, 0, 30, 0, 70, closed ? 1 : 0);
    for (const p of loop) record(0, 'VERTEX', 8, layer, 10, p.x, 20, p.y, 30, 0);
    record(0, 'SEQEND', 8, layer);
  }
  const { bedWidth: w, bedHeight: h } = layout;
  record(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$INSUNITS', 70, 4,
    9, '$LUNITS', 70, 2, 9, '$EXTMIN', 10, 0, 20, 0, 30, 0,
    9, '$EXTMAX', 10, w, 20, h, 30, 0, 0, 'ENDSEC');
  record(0, 'SECTION', 2, 'TABLES', 0, 'TABLE', 2, 'LTYPE', 70, 1,
    0, 'LTYPE', 2, 'CONTINUOUS', 70, 0, 3, 'Solid line', 72, 65, 73, 0, 40, 0, 0, 'ENDTAB');
  const layers = { '0': 7, CUT: 1, SCORE: 5, ENGRAVE: 3, BED: 8 };
  record(0, 'TABLE', 2, 'LAYER', 70, Object.keys(layers).length);
  for (const [name, color] of Object.entries(layers)) {
    record(0, 'LAYER', 2, name, 70, 0, 62, color, 6, 'CONTINUOUS');
  }
  record(0, 'ENDTAB', 0, 'TABLE', 2, 'STYLE', 70, 1, 0, 'STYLE', 2, 'STANDARD',
    70, 0, 40, 0, 41, 1, 50, 0, 71, 0, 42, 3, 3, 'txt', 4, '', 0, 'ENDTAB', 0, 'ENDSEC');
  record(0, 'SECTION', 2, 'ENTITIES');
  if (w > 0 && h > 0) polyline('BED', [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }]);
  for (const placement of layout.placements) {
    if (placement.sheetIndex !== sheetIndex) continue;
    const { contours, cutPaths, scores, circles, labels } = placedLaserGeometry(placement);
    for (const loop of contours) polyline('CUT', loop, true);
    for (const path of cutPaths) polyline('CUT', path, false);
    for (const c of circles) record(0, 'CIRCLE', 8, 'CUT', 10, c.x, 20, c.y, 30, 0, 40, c.r);
    for (const { start, end } of scores) {
      record(0, 'LINE', 8, 'SCORE', 10, start.x, 20, start.y, 30, 0, 11, end.x, 21, end.y, 31, 0);
    }
    for (const t of labels) {
      record(0, 'TEXT', 8, 'ENGRAVE', 10, t.x, 20, t.y, 30, 0, 40, t.size,
        1, asciiLabel(t.text), 50, t.angle, 7, 'STANDARD');
    }
  }
  record(0, 'ENDSEC', 0, 'EOF');
  return lines.join('\r\n') + '\r\n';
}
