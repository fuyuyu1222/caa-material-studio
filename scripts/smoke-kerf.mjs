import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' });
const stats = { cases: 0, sheets: 0, vectorImports: 0, totalSlits: 0, commands: 0 };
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

function checkKerfOutput(out, label, dxfExport, svgExport) {
  const { parts2D, parts3D, kerfCuts3D, kerfPhysics, assemblySteps } = out;
  assert.equal(parts2D.length, 1, `${label}: must produce exactly 1 single board`);
  assert.equal(parts3D.length, 1, `${label}: must produce exactly 1 3D mesh`);
  assert.equal(out.controlHandles.length, 0, `${label}: standalone kerfBend should have 0 surface control handles`);
  assert(kerfPhysics && Number.isFinite(kerfPhysics.achievableRadiusMm) && kerfPhysics.achievableRadiusMm > 0);
  assert(Number.isFinite(kerfPhysics.surfaceMinRadiusMm) && kerfPhysics.surfaceMinRadiusMm > 0);
  assert(Number.isFinite(kerfPhysics.avgSpringLengthMm) && kerfPhysics.avgSpringLengthMm > 0);
  assert(Number.isFinite(kerfPhysics.avgSpringWidthMm) && kerfPhysics.avgSpringWidthMm > 0);
  assert(['high', 'medium', 'low'].includes(kerfPhysics.flexibilityRating));
  assert(['safe', 'tight', 'risk'].includes(kerfPhysics.bendSafety));
  assert(typeof kerfPhysics.summaryZh === 'string' && kerfPhysics.summaryZh.length > 0);
  assert.equal(assemblySteps.length, 2, `${label}: whole-sheet mode should have 2 assembly steps`);

  let minY = Infinity;
  let maxY = -Infinity;
  for (const part3D of parts3D) {
    const positions = part3D.geometry.getAttribute('position');
    assert(positions && positions.count > 0 && positions.array.every(Number.isFinite), `${label}: invalid 3D positions`);
    for (let i = 1; i < positions.array.length; i += 3) {
      if (positions.array[i] < minY) minY = positions.array[i];
      if (positions.array[i] > maxY) maxY = positions.array[i];
    }
    const cuts = kerfCuts3D?.[part3D.id];
    assert(Array.isArray(cuts) && cuts.length > 0, `${label}: missing kerfCuts3D`);
    for (const seg of cuts) {
      assert(
        [...seg.p1, ...seg.p2, ...seg.offsets[0], ...seg.offsets[1]].every(Number.isFinite),
        `${label}: non-finite kerfCuts3D`,
      );
    }
    stats.totalSlits += cuts.length;
  }
  assert(minY >= -1e-2, `${label}: part3D below ground: ${minY}`);

  for (const part of parts2D) {
    checkContours([...part.cutPolygons, ...part.cutHoles]);
    const pathCount = part.cutPaths?.length ?? 0;
    assert(pathCount + part.cutHoles.length > 0, `${label}: no kerf cuts generated`);
    for (const path of part.cutPaths ?? []) {
      assert(path.length >= 2 && path.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
    }
  }
  checkLayout(out.nestedLayout, parts2D, dxfExport, svgExport);
  return { minY, maxY };
}

try {
  const {
    KERF_PATTERN_PRESETS: presets,
    KERF_SHEET_SHAPE_PRESETS: shapes,
    WORKSHOP_RECIPES: recipes,
    DEFAULT_DESIGN_STATE: base,
  } = await vite.ssrLoadModule('/src/data/presets.ts');
  const { runDesignPipeline } = await vite.ssrLoadModule('/src/engine/pipeline.ts');
  const { parseVectorFile } = await vite.ssrLoadModule('/src/engine/vectorImport.ts');
  const { applyDesignPatch, askMaterialAgent } = await vite.ssrLoadModule('/src/ai/deepseek.ts');
  const { exportLayoutToDXF } = await vite.ssrLoadModule('/src/exporters/dxf.ts');
  const { exportLayoutToSVG } = await vite.ssrLoadModule('/src/exporters/svg.ts');
  const { LeftControlRack } = await vite.ssrLoadModule('/src/components/LeftControlRack.tsx');

  assert.equal(presets.length, 6);
  assert.equal(shapes.length, 3);
  let lastStability;

  // 1. Matrix: 3 built-in sheet shapes × 6 kerf patterns × 3 directions (0°, 45°, 90°) × bendProgress (0, 1)
  for (const shape of shapes) {
    for (const preset of presets) {
      for (const angleDeg of [0, 45, 90]) {
        for (const bendProgress of [0, 1]) {
          const state = applyDesignPatch(base, {
            module: 'kerfBend',
            kerfBend: {
              ...preset.defaults,
              pattern: preset.id,
              sheetShape: shape.id,
              sheetWidth: 300,
              sheetHeight: 160,
              bendProgress,
              zones: [{ id: 'Z1', centerX: 0.5, centerY: 0.5, angleDeg, zoneWidth: 0.5, bendAngleDeg: 135 }],
            },
          });
          const out = runDesignPipeline(state);
          try {
            const { maxY } = checkKerfOutput(
              out,
              `${shape.id}/${preset.id}/${angleDeg}deg/p=${bendProgress}`,
              exportLayoutToDXF,
              exportLayoutToSVG,
            );
            if (bendProgress === 1) {
              assert(maxY > 25, `expected automatic 3D bending height > 25mm, got ${maxY}`);
            } else {
              assert(maxY < 10, `expected flat sheet height < 10mm at bendProgress=0, got ${maxY}`);
            }

            if (shape.id === 'rect' && angleDeg === 0 && bendProgress === 1) {
              const rack = renderToStaticMarkup(createElement(LeftControlRack, { state, output: out, viewport: {} }));
              assert(rack.includes('切缝弯板'));
              assert(rack.includes('导入 SVG / DXF'));
              assert(rack.includes('切缝方向'));
              assert(rack.includes('弯折角度'));
              assert(rack.includes('弯曲安全提示'));
              assert(!rack.includes('曲面形状与调形'), 'kerfBend must NOT show surface shape section');
              assert(!rack.includes('多片拼接'), 'kerfBend must NOT show multi-piece splitting');
              for (const p of presets) assert(rack.includes(p.nameZh), `missing ${p.nameZh} in LeftControlRack`);
            }

            lastStability = out.stability;
            stats.cases++;
          } finally {
            out.parts3D.forEach(p => p.geometry.dispose());
            out.baseSurfaceGeometry.dispose();
          }
        }
      }
    }
  }

  // 2. Multi-zone U-bend and S-bend tests (2 zones with positive/negative bend angles)
  for (const [label, zones] of [
    ['U-bend', [
      { id: 'Z1', centerX: 0.3, centerY: 0.5, angleDeg: 0, zoneWidth: 0.25, bendAngleDeg: 95 },
      { id: 'Z2', centerX: 0.7, centerY: 0.5, angleDeg: 0, zoneWidth: 0.25, bendAngleDeg: 95 },
    ]],
    ['S-bend', [
      { id: 'Z1', centerX: 0.3, centerY: 0.5, angleDeg: 10, zoneWidth: 0.24, bendAngleDeg: 85 },
      { id: 'Z2', centerX: 0.7, centerY: 0.5, angleDeg: -10, zoneWidth: 0.24, bendAngleDeg: -85 },
    ]],
  ]) {
    const state = applyDesignPatch(base, {
      module: 'kerfBend',
      kerfBend: { pattern: 'cross', sheetShape: 'rounded', sheetWidth: 320, sheetHeight: 160, bendProgress: 1, zones },
    });
    const out = runDesignPipeline(state);
    try {
      const { maxY } = checkKerfOutput(out, label, exportLayoutToDXF, exportLayoutToSVG);
      assert(maxY > 25, `${label}: expected bent 3D rise > 25mm, got ${maxY}`);
      stats.cases++;
    } finally {
      out.parts3D.forEach(p => p.geometry.dispose());
      out.baseSurfaceGeometry.dispose();
    }
  }

  // 3. Real SVG & DXF 2D vector import tests (with curves + interior holes + oblique kerf bending)
  const sampleSVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 180" width="300mm" height="180mm">
    <path d="M 30 0 L 270 0 Q 300 0 300 30 L 300 150 Q 300 180 270 180 L 30 180 Q 0 180 0 150 L 0 30 Q 0 0 30 0 Z" />
    <circle cx="52" cy="90" r="14" />
  </svg>`;
  const svgVec = parseVectorFile('custom-lamp.svg', sampleSVG);
  assert(svgVec.outerLoop.length >= 8 && svgVec.holes.length === 1, 'SVG should parse outer contour + 1 hole');
  {
    const state = applyDesignPatch(base, {
      module: 'kerfBend',
      kerfBend: {
        pattern: 'fillet',
        sheetShape: 'custom',
        sheetWidth: 300,
        sheetHeight: 180,
        customVector: svgVec,
        bendProgress: 1,
        zones: [{ id: 'Z1', centerX: 0.58, centerY: 0.5, angleDeg: 25, zoneWidth: 0.45, bendAngleDeg: 130 }],
      },
    });
    assert.equal(state.kerfBend.customVector?.name, 'custom-lamp.svg', 'applyDesignPatch must preserve customVector');
    const out = runDesignPipeline(state);
    try {
      const { maxY } = checkKerfOutput(out, 'SVG-import', exportLayoutToDXF, exportLayoutToSVG);
      assert(maxY > 25, `SVG-import: expected 3D bending > 25mm, got ${maxY}`);
      assert(out.parts2D[0].cutHoles.length >= 1, 'SVG-import: must preserve interior hole in 2D export');
      stats.vectorImports++;
    } finally {
      out.parts3D.forEach(p => p.geometry.dispose());
      out.baseSurfaceGeometry.dispose();
    }
  }

  const sampleDXF = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', '0', '90', '4', '70', '1',
    '10', '0', '20', '0',
    '10', '280', '20', '0',
    '10', '260', '20', '150',
    '10', '20', '20', '150',
    '0', 'CIRCLE', '8', '0', '10', '220', '20', '75', '40', '12',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\r\n');
  const dxfVec = parseVectorFile('trapezoid-tray.dxf', sampleDXF);
  assert(dxfVec.outerLoop.length >= 4 && dxfVec.holes.length === 1, 'DXF should parse outer trapezoid + 1 circle hole');
  {
    const state = applyDesignPatch(base, {
      module: 'kerfBend',
      kerfBend: {
        pattern: 'wave',
        sheetShape: 'custom',
        sheetWidth: 280,
        sheetHeight: 150,
        customVector: dxfVec,
        bendProgress: 1,
        zones: [{ id: 'Z1', centerX: 0.45, centerY: 0.5, angleDeg: -15, zoneWidth: 0.42, bendAngleDeg: -115 }],
      },
    });
    const out = runDesignPipeline(state);
    try {
      const { maxY } = checkKerfOutput(out, 'DXF-import', exportLayoutToDXF, exportLayoutToSVG);
      assert(maxY > 20, `DXF-import: expected upward cradle bending > 20mm, got ${maxY}`);
      stats.vectorImports++;
    } finally {
      out.parts3D.forEach(p => p.geometry.dispose());
      out.baseSurfaceGeometry.dispose();
    }
  }

  // 4. Test curated kerfBend recipes
  const kerfRecipes = recipes.filter(r => r.module === 'kerfBend');
  assert.equal(kerfRecipes.filter(r=>r.kerfBend.assemblyMode!=='hinge').length, 2);
  assert.equal(kerfRecipes.filter(r=>r.kerfBend.assemblyMode==='hinge').length, 1);
  for (const recipe of kerfRecipes) {
    const state = applyDesignPatch(base, recipe);
    const out = runDesignPipeline(state);
    try {
      if (recipe.kerfBend.assemblyMode === 'hinge') {
        assert.equal(out.kerfAssembly.unitCount, 6);
        assert.equal(out.kerfAssembly.pinCount, 7);
        assert(out.kerfAssembly.maxGapMm < 1e-6);
        assert.equal(out.parts3D.filter(p=>p.group==='RIVET').length, 1);
        assert(out.parts2D.every(part=>part.cutCircles.length===4));
        checkLayout(out.nestedLayout, out.parts2D, exportLayoutToDXF, exportLayoutToSVG);
      } else checkKerfOutput(out, recipe.title, exportLayoutToDXF, exportLayoutToSVG);
    } finally {
      out.parts3D.forEach(p => p.geometry.dispose());
      out.baseSurfaceGeometry.dispose();
    }
  }

  // 5. Test offline AI assistant routing for kerfBend + regression checks for existing modules
  const offline = { mode: 'passcode', passcode: '' };
  const kerfCommands = {
    straight: ['直线切缝弯板', '直线晶格切缝弯木', 'straight lattice'],
    wave: ['波浪切缝弯板', '波浪晶格弯木', 'wave lattice'],
    cross: ['十字切缝整板弯板', '十字晶格切缝弯木拱门', 'cross lattice'],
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

  // Test manual direction & double-bend AI routing
  const dirCmd = await askMaterialAgent('十字切缝弯板 45度斜缝 弯折120度', base, lastStability, [], offline);
  assert.equal(dirCmd.patch?.module, 'kerfBend');
  assert.equal(dirCmd.patch?.kerfBend?.zones?.[0]?.angleDeg, 45);
  assert.equal(dirCmd.patch?.kerfBend?.zones?.[0]?.bendAngleDeg, 120);

  const uBendCmd = await askMaterialAgent('圆角板 双弯折 切缝弯板', base, lastStability, [], offline);
  assert.equal(uBendCmd.patch?.module, 'kerfBend');
  assert.equal(uBendCmd.patch?.kerfBend?.sheetShape, 'rounded');
  assert.equal(uBendCmd.patch?.kerfBend?.zones?.length, 2);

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

  assert.equal(stats.cases, 3 * 6 * 3 * 2 + 2);
  assert.equal(stats.vectorImports, 2);
  console.log('PASS kerfBend smoke', stats);
} finally {
  await vite.close();
}
