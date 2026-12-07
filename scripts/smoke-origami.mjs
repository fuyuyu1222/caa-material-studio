import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' });
const stats = { cases: 0, sheets: 0, panels: 0, commands: 0 };
const eps = 1e-8;
const length = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const cross = (a, b, p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
// Sweep in X. Collinear contacts and crossings both invalidate a simple contour.
function checkContours(loops) {
  const segments = [];
  for (const [ring, loop] of loops.entries()) {
    assert(loop.length >= 4 && loop.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
    assert.deepEqual(loop[0], loop.at(-1));
    const count = loop.length - 1;
    for (let i = 0; i < count; i++) {
      const a = loop[i], b = loop[i+1];
      assert(length(a,b) > eps, 'zero contour edge');
      segments.push({ a, b, ring, count, i, x0: Math.min(a.x,b.x), x1: Math.max(a.x,b.x),
        y0: Math.min(a.y,b.y), y1: Math.max(a.y,b.y) });
    }
  }
  segments.sort((a,b) => a.x0-b.x0);
  const side = (s, p) => {
    const det = cross(s.a, s.b, p);
    return Math.abs(det) <= eps * length(s.a, s.b) ? 0 : Math.sign(det);
  };
  for (let i = 0; i < segments.length; i++) {
    const a = segments[i];
    for (let j = i + 1; j < segments.length && segments[j].x0 <= a.x1 + eps; j++) {
      const b = segments[j], separation = Math.abs(a.i - b.i);
      if ((a.ring === b.ring && (separation === 1 || separation === a.count - 1)) || b.y0 > a.y1 + eps || a.y0 > b.y1 + eps) continue;
      assert(side(a, b.a) * side(a, b.b) > 0 || side(b, a.a) * side(b, a.b) > 0,
        'self-intersection between contour edges ' + a.i + ' and ' + b.i);
    }
  }
}

function checkLayout(layout, parts, dxfExport, svgExport) {
  assert.deepEqual(layout.overflowParts, []);
  assert(layout.sheetCount > 0 && layout.utilization > 0 && layout.utilization <= 1);
  assert.deepEqual(layout.placements.map(p => p.part.id).sort(), parts.map(p => p.id).sort());
  for (let n = 0; n < layout.sheetCount; n++) {
    const sheet = layout.placements.filter(p => p.sheetIndex === n);
    assert(sheet.length);
    const boxes = [];
    for (const { part, x, y, rotated } of sheet) {
      const right = x + (rotated ? part.height : part.width), top = y + (rotated ? part.width : part.height);
      assert(x >= 0 && y >= 0 && right <= layout.bedWidth + eps && top <= layout.bedHeight + eps);
      assert(boxes.every(b => x >= b.right || y >= b.top || right <= b.x || top <= b.y), 'overlapping placements');
      boxes.push({ x, y, right, top });
    }
    const dxf = dxfExport(layout, n), svg = svgExport(layout, n);
    assert(!/NaN|Infinity/.test(dxf + svg));
    assert(dxf.endsWith('0\r\nEOF\r\n') && dxf.includes('$INSUNITS\r\n70\r\n4'));
    assert(svg.includes('width="' + layout.bedWidth + 'mm"') && svg.endsWith('</svg>'));
    for (const [layer, tag, entity, count] of [
      ['CUT', 'polygon', 'POLYLINE', p => p.cutPolygons.length + p.cutHoles.length],
      ['CUT', 'circle', 'CIRCLE', p => p.cutCircles.length],
      ['SCORE', 'line', 'LINE', p => p.scoreLines.length],
      ['ENGRAVE', 'text', 'TEXT', p => p.engraveTexts.length],
    ]) {
      const expected = sheet.reduce((sum, p) => sum + count(p.part), 0);
      if (layer === 'ENGRAVE' || tag === 'polygon') assert(expected > 0);
      const group = svg.match(new RegExp('<g id="' + layer + '"[^>]*>([\\s\\S]*?)</g>'));
      assert(group);
      assert.equal(group[1].split('<' + tag + ' ').length - 1, expected);
      assert.equal(dxf.split('\r\n0\r\n' + entity + '\r\n8\r\n' + layer + '\r\n').length - 1, expected);
    }
  }
  stats.sheets += layout.sheetCount;
}

try {
  const { ORIGAMI_PATTERN_PRESETS: presets, ORIGAMI_KNIFE_VARIANTS: knives, DEFAULT_DESIGN_STATE: base } =
    await vite.ssrLoadModule('/src/data/presets.ts');
  const { runDesignPipeline } = await vite.ssrLoadModule('/src/engine/pipeline.ts');
  const { resolveOrigamiHingeMode } = await vite.ssrLoadModule('/src/types/design.ts');
  const { applyDesignPatch, askMaterialAgent } = await vite.ssrLoadModule('/src/ai/deepseek.ts');
  const { exportLayoutToDXF } = await vite.ssrLoadModule('/src/exporters/dxf.ts');
  const { exportLayoutToSVG } = await vite.ssrLoadModule('/src/exporters/svg.ts');
  const { LeftControlRack } = await vite.ssrLoadModule('/src/components/LeftControlRack.tsx');
  const variants = {
    vFoldSpan: [1, 2, 3].map(rows => ({ rows })),
    xFormSpan: [60, 90, 125].map(pleatAngle => ({ pleatAngle })),
    knifePleat: knives.map(v => ({ knifeVariant: v.id })),
  };
  assert.equal(presets.length, 8);
  assert.equal(knives.length, 4);
  assert.equal(resolveOrigamiHingeMode('auto', 1.5), 'scoreCrease');
  assert.equal(resolveOrigamiHingeMode('auto', 1.51), 'fingerJoint');
  let stability;
  for (const preset of presets) {
    for (const variant of variants[preset.id] ?? [{}]) {
      for (const foldProgress of [0, .5, 1]) {
        for (const thickness of [.7, 3]) {
          const state = applyDesignPatch(base, { module: 'origami', material: { thickness },
            origami: { ...preset.defaults, ...variant, pattern: preset.id, hingeMode: 'auto', foldProgress } });
          const out = runDesignPipeline(state);
          try {
            const { parts2D, parts3D, assemblySteps, origamiCreases3D } = out;
            assert.deepEqual(out.controlHandles, []);
            assert.equal(parts2D.length, parts3D.length);
            for (const { geometry } of parts3D) {
              const positions = geometry.getAttribute('position');
              assert(positions.count > 0 && positions.array.every(Number.isFinite));
            }
            for (const part of parts2D) checkContours([...part.cutPolygons, ...part.cutHoles]);
            const thin = thickness === .7;
            assert.equal(resolveOrigamiHingeMode(state.origami.hingeMode, thickness), thin ? 'scoreCrease' : 'fingerJoint');
            if (foldProgress === 0) {
              const rack = renderToStaticMarkup(createElement(LeftControlRack, { state, output: out, viewport: {} }));
              assert(!rack.includes('曲面构成与操控点'));
              assert(rack.includes('折展进度 Fold Progress'));
              assert.equal(rack.includes('榫齿数 Teeth'), !thin);
              assert.equal(rack.includes('刀折形态变体（4 种）'), preset.id === 'knifePleat');
              for (const p of presets) assert(rack.includes(p.nameEn));
            }
            if (thin) {
              assert.equal(parts2D.length, 1);
              assert(parts2D[0].scoreLines.length > 0);
              assert.equal(origamiCreases3D.length, parts2D[0].scoreLines.length);
              assert.deepEqual(new Set(origamiCreases3D.map(c => c.kind)), new Set(['M', 'V']));
              for (const c of origamiCreases3D) assert([...c.p1, ...c.p2, ...c.offsets.flat()].every(Number.isFinite));
              assert.deepEqual(assemblySteps.map(s => s.step), [1, 2]);
            } else {
              assert(parts2D.length > 1);
              assert(parts2D.every(p => p.cutPolygons[0].length - 1 > 4 && !p.scoreLines.length));
              assert.deepEqual(assemblySteps.map(s => s.step), [1, 2, 3, 4]);
              assert.deepEqual(assemblySteps.flatMap(s => s.partIds), parts2D.map(p => p.id));
              stats.panels += parts2D.length;
            }
            checkLayout(out.nestedLayout, parts2D, exportLayoutToDXF, exportLayoutToSVG);
            stability = out.stability;
            stats.cases++;
          } catch (cause) {
            throw new Error(JSON.stringify({ pattern: preset.id, ...variant, foldProgress, thickness }), { cause });
          } finally {
            out.parts3D.forEach(p => p.geometry.dispose());
            out.baseSurfaceGeometry.dispose();
          }
        }
      }
    }
  }
  const commands = {
    vFoldSpan: ['V折', 'V-fold', 'V 折拱跨'], xFormSpan: ['X折', 'Yoshimura'], cylindricalV: ['环形V折', '灯筒'],
    knifePleat: ['刀折', 'knife'], gatheredAccordion: ['风琴荚', '收束风琴'],
    spiralPleat: ['螺旋斜折', 'spiral'], glideChevron: ['滑移波纹', 'Glide Chevron'], waterbomb: ['水雷', 'waterbomb'],
  };
  const offline = { mode: 'passcode', passcode: '' };
  for (const [pattern, words] of Object.entries(commands)) {
    for (const word of words) {
      const res = await askMaterialAgent(word, base, stability, [], offline);
      assert.equal(res.engineSource, 'local');
      assert.equal(res.patch.module, 'origami', word);
      assert.deepEqual(res.patch.origami, { pattern, ...presets.find(p => p.id === pattern).defaults });
      stats.commands++;
    }
  }
  for (const [mode, words] of Object.entries({ scoreCrease: ['激光折痕', '压痕'], fingerJoint: ['齿状榫卯', '齿榫', 'finger joint'] })) {
    for (const word of words) {
      const res = await askMaterialAgent('水雷 ' + word, base, stability, [], offline);
      assert.equal(res.patch.module, 'origami');
      assert.equal(res.patch.origami.pattern, 'waterbomb');
      assert.equal(res.patch.origami.hingeMode, mode);
      stats.commands++;
    }
  }
  assert.equal(stats.cases, 90);
  console.log('PASS standalone origami', stats);
} finally {
  await vite.close();
}
