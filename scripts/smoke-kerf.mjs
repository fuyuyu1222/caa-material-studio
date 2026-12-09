import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' });
const stats = { cases: 0, sheets: 0, strips: 0, totalSlits: 0, commands: 0 };
const eps = 1e-6;
const length = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const cross = (a, b, p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);

function checkContours(loops) {
  const segments = [];
  for (const [ring, loop] of loops.entries()) {
    assert(loop.length >= 4 && loop.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)), 'invalid loop points');
    assert(length(loop[0], loop.at(-1)) <= 1e-5, 'unclosed contour loop');
    const count = loop.length - 1;
    for (let i = 0; i < count; i++) {
      const a = loop[i], b = loop[i + 1];
      assert(length(a, b) > eps, 'zero contour edge');
      segments.push({
        a, b, ring, count, i,
        x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x),
        y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y),
      });
    }
  }
  segments.sort((a, b) => a.x0 - b.x0);
  const side = (s, p) => {
    const det = cross(s.a, s.b, p);
    return Math.abs(det) <= 1e-7 * length(s.a, s.b) ? 0 : Math.sign(det);
  };
  for (let i = 0; i < segments.length; i++) {
    const a = segments[i];
    for (let j = i + 1; j < segments.length && segments[j].x0 <= a.x1 + 1e-7; j++) {
      const b = segments[j];
      const separation = Math.abs(a.i - b.i);
      if (
        (a.ring === b.ring && (separation === 1 || separation === a.count - 1)) ||
        b.y0 > a.y1 + 1e-7 ||
        a.y0 > b.y1 + 1e-7
      ) {
        continue;
      }
      assert(
        side(a, b.a) * side(a, b.b) > 0 || side(b, a.a) * side(b, a.b) > 0,
        `self-intersection between ring ${a.ring}[${a.i}] and ring ${b.ring}[${b.i}]`,
      );
    }
  }
}

function checkLayout(layout, parts, dxfExport, svgExport) {
  assert.deepEqual(layout.overflowParts, [], `overflow parts: ${layout.overflowParts.join(',')}`);
  assert(layout.sheetCount > 0 && layout.utilization > 0 && layout.utilization <= 1);
  assert.deepEqual(layout.placements.map(p => p.part.id).sort(), parts.map(p => p.id).sort());
  for (let n = 0; n < layout.sheetCount; n++) {
    const sheet = layout.placements.filter(p => p.sheetIndex === n);
    assert(sheet.length > 0);
    const boxes = [];
    for (const { part, x, y, rotated } of sheet) {
      const right = x + (rotated ? part.height : part.width);
      const top = y + (rotated ? part.width : part.height);
      assert(x >= -1e-6 && y >= -1e-6 && right <= layout.bedWidth + 1e-4 && top <= layout.bedHeight + 1e-4);
      assert(boxes.every(b => x >= b.right - 1e-4 || y >= b.top - 1e-4 || right <= b.x + 1e-4 || top <= b.y + 1e-4), 'overlapping placements');
      boxes.push({ x, y, right, top });
    }
    const dxf = dxfExport(layout, n);
    const svg = svgExport(layout, n);
    assert(!/NaN|Infinity/.test(dxf + svg), 'NaN/Infinity in export');
    assert(dxf.endsWith('0\r\nEOF\r\n') && dxf.includes('$INSUNITS\r\n70\r\n4'));
    assert(svg.includes(`width="${layout.bedWidth}mm"`) && svg.endsWith('</svg>'));

    const cutGroup = svg.match(/<g id="CUT"[^>]*>([\s\S]*?)<\/g>/);
    const scoreGroup = svg.match(/<g id="SCORE"[^>]*>([\s\S]*?)<\/g>/);
    const engraveGroup = svg.match(/<g id="ENGRAVE"[^>]*>([\s\S]*?)<\/g>/);
    assert(cutGroup && scoreGroup && engraveGroup);

    const expectedClosed = sheet.reduce((sum, p) => sum + p.part.cutPolygons.length + p.part.cutHoles.length, 0);
    const expectedOpen = sheet.reduce((sum, p) => sum + (p.part.cutPaths?.length ?? 0), 0);
    const expectedCircles = sheet.reduce((sum, p) => sum + p.part.cutCircles.length, 0);
    const expectedScores = sheet.reduce((sum, p) => sum + p.part.scoreLines.length, 0);
    const expectedTexts = sheet.reduce((sum, p) => sum + p.part.engraveTexts.length, 0);

    assert.equal(cutGroup[1].split('<polygon ').length - 1, expectedClosed);
    assert.equal(cutGroup[1].split('<polyline ').length - 1, expectedOpen);
    assert.equal(cutGroup[1].split('<circle ').length - 1, expectedCircles);
    assert.equal(scoreGroup[1].split('<line ').length - 1, expectedScores);
    assert.equal(engraveGroup[1].split('<text ').length - 1, expectedTexts);

    assert.equal(
      dxf.split('\r\n0\r\nPOLYLINE\r\n8\r\nCUT\r\n').length - 1,
      expectedClosed + expectedOpen,
    );
    assert.equal(dxf.split('\r\n0\r\nCIRCLE\r\n8\r\nCUT\r\n').length - 1, expectedCircles);
    assert.equal(dxf.split('\r\n0\r\nLINE\r\n8\r\nSCORE\r\n').length - 1, expectedScores);
    assert.equal(dxf.split('\r\n0\r\nTEXT\r\n8\r\nENGRAVE\r\n').length - 1, expectedTexts);
  }
  stats.sheets += layout.sheetCount;
}

try {
  const {
    KERF_PATTERN_PRESETS: presets,
    SURFACE_PRESETS: surfaces,
    WORKSHOP_RECIPES: recipes,
    DEFAULT_DESIGN_STATE: base,
    createDefaultControlPoints,
  } = await vite.ssrLoadModule('/src/data/presets.ts');
  const { runDesignPipeline } = await vite.ssrLoadModule('/src/engine/pipeline.ts');
  const { applyDesignPatch, askMaterialAgent } = await vite.ssrLoadModule('/src/ai/deepseek.ts');
  const { exportLayoutToDXF } = await vite.ssrLoadModule('/src/exporters/dxf.ts');
  const { exportLayoutToSVG } = await vite.ssrLoadModule('/src/exporters/svg.ts');
  const { LeftControlRack } = await vite.ssrLoadModule('/src/components/LeftControlRack.tsx');

  assert.equal(presets.length, 6);
  let lastStability;

  for (const surface of surfaces) {
    for (const preset of presets) {
      for (const bendProgress of [0, 0.5, 1]) {
        for (const curvatureAdaptive of [0, 0.7]) {
          // Single-piece Möbius (with baseFlare=1.16 + waveAmp=0.42) at scale=195 (~555mm) fits 600x400 desktop bed cleanly
          const scale = surface.type === 'mobius' ? 195 : 240;
          const state = applyDesignPatch(base, {
            module: 'kerfBend',
            surface: {
              ...surface.config,
              scale,
              controlPoints: createDefaultControlPoints(surface.type),
            },
            kerfBend: {
              ...preset.defaults,
              pattern: preset.id,
              stripCount: 1,
              bendProgress,
              curvatureAdaptive,
            },
          });
          const out = runDesignPipeline(state);
          try {
            const { parts2D, parts3D, kerfCuts3D, kerfPhysics, assemblySteps } = out;
            assert.equal(parts2D.length, 1, 'whole-sheet mode must produce exactly 1 single board');
            assert.equal(parts3D.length, 1);
            assert(out.controlHandles.length > 0, 'kerfBend should retain parent surface control handles');
            assert(kerfPhysics && Number.isFinite(kerfPhysics.achievableRadiusMm) && kerfPhysics.achievableRadiusMm > 0);
            assert(Number.isFinite(kerfPhysics.surfaceMinRadiusMm) && kerfPhysics.surfaceMinRadiusMm > 0);
            assert(Number.isFinite(kerfPhysics.avgSpringLengthMm) && kerfPhysics.avgSpringLengthMm > 0);
            assert(Number.isFinite(kerfPhysics.avgSpringWidthMm) && kerfPhysics.avgSpringWidthMm > 0);
            assert(['high', 'medium', 'low'].includes(kerfPhysics.flexibilityRating));
            assert(['safe', 'tight', 'risk'].includes(kerfPhysics.bendSafety));
            assert(typeof kerfPhysics.summaryZh === 'string' && kerfPhysics.summaryZh.length > 0);
            assert.equal(assemblySteps.length, 2, 'whole-sheet mode should have 2 assembly steps');

            let minY = Infinity;
            for (const part3D of parts3D) {
              const positions = part3D.geometry.getAttribute('position');
              assert(positions && positions.count > 0 && positions.array.every(Number.isFinite));
              for (let i = 1; i < positions.array.length; i += 3) {
                if (positions.array[i] < minY) minY = positions.array[i];
              }
              const cuts = kerfCuts3D?.[part3D.id];
              assert(Array.isArray(cuts) && cuts.length > 0, `missing kerfCuts3D for ${part3D.id}`);
              for (const seg of cuts) {
                assert(
                  [...seg.p1, ...seg.p2, ...seg.offsets[0], ...seg.offsets[1]].every(Number.isFinite),
                  'non-finite kerfCuts3D',
                );
              }
              stats.totalSlits += cuts.length;
            }
            assert(minY >= -1e-2, `part3D below ground: ${minY}`);

            for (const part of parts2D) {
              checkContours([...part.cutPolygons, ...part.cutHoles]);
              const pathCount = part.cutPaths?.length ?? 0;
              assert(
                pathCount + part.cutHoles.length > 0,
                `no kerf cuts generated on ${part.id} for ${preset.id}`,
              );
              for (const path of part.cutPaths ?? []) {
                assert(path.length >= 2 && path.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
              }
            }

            if (surface.type === 'torus' && bendProgress === 1 && curvatureAdaptive === 0) {
              const rack = renderToStaticMarkup(createElement(LeftControlRack, { state, output: out, viewport: {} }));
              assert(rack.includes('切缝弯板'));
              assert(rack.includes('一整块板'));
              assert(rack.includes('弯处加密'));
              assert(rack.includes('弯曲安全提示'));
              for (const p of presets) assert(rack.includes(p.nameZh), `missing ${p.nameZh} in LeftControlRack`);
            }

            checkLayout(out.nestedLayout, parts2D, exportLayoutToDXF, exportLayoutToSVG);
            lastStability = out.stability;
            stats.cases++;
            stats.strips += parts2D.length;
          } catch (cause) {
            throw new Error(
              JSON.stringify({ surface: surface.type, pattern: preset.id, bendProgress, curvatureAdaptive }),
              { cause },
            );
          } finally {
            out.parts3D.forEach(p => p.geometry.dispose());
            out.baseSurfaceGeometry.dispose();
          }
        }
      }
    }
  }

  // Also verify multi-strip split mode works cleanly on all 3 surfaces
  for (const surface of surfaces) {
    const state = applyDesignPatch(base, {
      module: 'kerfBend',
      surface: { ...surface.config, scale: 240, controlPoints: createDefaultControlPoints(surface.type) },
      kerfBend: { pattern: 'cross', stripCount: 4, bendProgress: 1, curvatureAdaptive: 0.5 },
    });
    const out = runDesignPipeline(state);
    try {
      assert.equal(out.parts2D.length, 4);
      for (const part of out.parts2D) checkContours([...part.cutPolygons, ...part.cutHoles]);
      checkLayout(out.nestedLayout, out.parts2D, exportLayoutToDXF, exportLayoutToSVG);
    } finally {
      out.parts3D.forEach(p => p.geometry.dispose());
      out.baseSurfaceGeometry.dispose();
    }
  }

  // Test curated kerfBend recipes (all whole-sheet single boards)
  const kerfRecipes = recipes.filter(r => r.module === 'kerfBend');
  assert(kerfRecipes.length >= 2, 'expected at least 2 kerfBend curated recipes');
  for (const recipe of kerfRecipes) {
    const state = applyDesignPatch(base, recipe);
    const out = runDesignPipeline(state);
    try {
      assert.equal(out.parts2D.length, 1, `expected whole-sheet recipe: ${recipe.title}`);
      checkLayout(out.nestedLayout, out.parts2D, exportLayoutToDXF, exportLayoutToSVG);
    } finally {
      out.parts3D.forEach(p => p.geometry.dispose());
      out.baseSurfaceGeometry.dispose();
    }
  }

  // Test offline AI assistant routing for kerfBend + regression checks for existing modules
  const offline = { mode: 'passcode', passcode: '' };
  const kerfCommands = {
    straight: ['直线切缝弯板', '直线晶格切缝弯木', 'straight lattice'],
    wave: ['波浪切缝弯板', '波浪晶格弯木', 'wave lattice'],
    cross: ['十字切缝整板弯木拱门', '十字晶格切缝弯木拱门', 'cross lattice'],
    fillet: ['圆角水滴弯板', '圆角晶格弯木', 'fillet lattice'],
    beehive: ['蜂巢切缝弯板', '蜂巢晶格弯木', 'beehive lattice'],
    bastian: ['三角切缝弯板', '巴斯蒂安弯木', 'bastian'],
  };
  for (const [pattern, prompts] of Object.entries(kerfCommands)) {
    for (const prompt of prompts) {
      const res = await askMaterialAgent(prompt, base, lastStability, [], offline);
      assert.equal(res.engineSource, 'local');
      assert.equal(res.patch?.module, 'kerfBend', prompt);
      assert.equal(res.patch?.kerfBend?.pattern, pattern, prompt);
      stats.commands++;
    }
  }

  // Regression guards: existing keywords must NOT be hijacked by kerfBend
  const regHex = await askMaterialAgent('莫比乌斯蜂巢切折', base, lastStability, [], offline);
  assert.equal(regHex.patch?.module, 'kirigami');
  assert.equal(regHex.patch?.kirigami?.cutoutPattern, 'hexCell');

  const regWave = await askMaterialAgent('波浪编织穿榫亚克力双曲面', base, lastStability, [], offline);
  assert.equal(regWave.patch?.module, 'interlocking');
  assert.equal(regWave.patch?.interlocking?.pattern, 'waveTenon');

  const regCross = await askMaterialAgent('十字星自锁环面', base, lastStability, [], offline);
  assert.equal(regCross.patch?.module, 'selfLock');
  assert.equal(regCross.patch?.selfLock?.pattern, 'crossLattice');

  assert.equal(stats.cases, 3 * 6 * 3 * 2);
  console.log('PASS kerfBend smoke', stats);
} finally {
  await vite.close();
}
