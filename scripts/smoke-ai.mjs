import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, watch: null } });
try {
  const { exportLayoutToAI } = await vite.ssrLoadModule('/src/exporters/ai.ts');
  const { newLaserPart } = await vite.ssrLoadModule('/src/engine/geometry.ts');
  const point = (x, y) => ({ x, y });
  const part = Object.assign(newLaserPart('A', 'PANEL', 1), {
    width: 60, height: 40,
    cutPolygons: [[point(0, 0), point(60, 0), point(60, 40), point(0, 40), point(0, 0)]],
    cutHoles: [[point(5, 5), point(10, 5), point(5, 10)]],
    cutPaths: [[point(4, 8), point(10, 14), point(16, 8)]],
    cutCircles: [{ cx: 20, cy: 10, r: 3 }], scoreLines: [{ x1: 2, y1: 3, x2: 5, y2: 6 }],
  });
  const layout = { bedWidth: 600.25, bedHeight: 400.5, sheetCount: 2, overflowParts: [], utilization: .01,
    placements: [{ part, x: 0, y: 0, rotated: false, sheetIndex: 0 },
      { part, x: 120, y: 10, rotated: true, sheetIndex: 1 }] };
  const ai = exportLayoutToAI(layout, 1);
  const layer = name => ai.split(`(${name}) Ln\n`)[1].split('\nLB\n')[0];
  const pt = mm => Number((mm * 72 / 25.4).toFixed(5));
  const op = (x, y, operator) => `${pt(x)} ${pt(y)} ${operator}`;

  assert(ai.startsWith('%!PS-Adobe-3.0\n') && ai.endsWith('%%EOF\n'));
  assert(ai.includes('%AI3_Cropmarks: 0 0 ' + pt(600.25) + ' ' + pt(400.5)));
  assert(ai.includes('%AI5_RulerUnits: 1'));
  assert.equal(ai.match(/^%AI5_BeginLayer$/gm).length, 3);
  assert(!ai.includes('(BED) Ln') && !/NaN|Infinity/.test(ai));
  const cut = layer('CUT');
  // Illustrator 8 consumes the repeated first anchor when it closes a contour.
  assert(cut.includes([op(160, 10, 'm'), op(160, 70, 'L'), op(120, 70, 'L'), op(120, 10, 'L'), op(160, 10, 'L'), 's'].join('\n')));
  assert(cut.includes([op(152, 14, 'm'), op(146, 20, 'L'), op(152, 26, 'L'), 'S'].join('\n')));
  assert.equal(cut.match(/^s$/gm).length, 3); // outer loop, polygonal hole, round hole
  assert.equal(cut.match(/^S$/gm).length, 1);
  assert.equal(cut.match(/ c$/gm).length, 4);
  assert(layer('SCORE').includes([op(157, 12, 'm'), op(154, 15, 'L'), 'S'].join('\n')));
  assert(!layer('ENGRAVE').includes('*u'));
  assert(exportLayoutToAI(layout).includes('0 0 m\n') && !cut.includes('0 0 m\n'));
  console.log('AI sheet filtering, millimeter artboard, rotated contours, open slits, circular holes and score lines passed.');
} finally {
  await vite.close();
}
