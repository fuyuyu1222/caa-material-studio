// Run from material-studio with Node 20+: node scripts/smoke-ribbon-arch.mjs
import assert from 'node:assert/strict';
import { Box3, Vector3 } from 'three';
import { createServer } from 'vite';

function stubCanvas() {
  const canvas = { width: 1, height: 1, getContext() { return ctx; } };
  const ctx = {
    font: '', globalCompositeOperation: 'source-over',
    measureText: text => ({ width: text.length * 10, actualBoundingBoxLeft: 0, actualBoundingBoxRight: Math.max(8, text.length * 10), actualBoundingBoxAscent: 12, actualBoundingBoxDescent: 2 }),
    fillText() {}, fillRect() {},
    getImageData: (_x, _y, w, h) => {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) data[(y * w + x) * 4 + 3] = 255;
      return { width: w, height: h, data };
    },
  };
  return canvas;
}

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' });
const ids = parts => parts.map(p => p.id).sort();
const sum = (items, value) => items.reduce((total, item) => total + value(item), 0);
const count = (text, pattern) => text.match(pattern)?.length ?? 0;
let cases = 0, sheets = 0, maxError = 0, maxGap = 0, minOverlap = Infinity;

function checkMesh({ geometry, id, centroid, explodeDir }) {
  const { position, normal } = geometry.attributes;
  assert(position.count >= 3 && normal.count === position.count, id);
  for (const attr of Object.values(geometry.attributes)) assert(attr.array.every(Number.isFinite), id);
  assert([...centroid, ...explodeDir].every(Number.isFinite), id);
  const indices = geometry.index.array;
  assert(indices.length && indices.length % 3 === 0 && indices.every(i => i < position.count), id);
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  for (let i = 0; i < indices.length; i += 3) {
    a.fromBufferAttribute(position, indices[i]);
    b.fromBufferAttribute(position, indices[i+1]);
    c.fromBufferAttribute(position, indices[i+2]);
    if (!(b.sub(a).cross(c.sub(a)).lengthSq() > 1e-16)) assert.fail(id + ' degenerate triangle ' + i/3);
  }
  return new Box3().setFromBufferAttribute(position);
}

function checkFasteners(config, out) {
  const { jointCount, spliceCount } = out.ribbonArchMetrics;
  const seats = 2 * (jointCount + spliceCount);
  const { fastenerMode: mode, fastenerSizeMm: size, showFasteners } = config;
  const hardware = out.parts3D.filter(p => p.group === 'RIVET');
  assert.equal(hardware.length > 0, showFasteners);
  for (const part of hardware) assert.equal(part.hardwareKind, mode === 'cord' ? 'cord' : 'metal');
  const holes = out.parts2D.flatMap(p => p.cutCircles);
  const lines = out.parts2D.flatMap(p => p.scoreLines);
  assert.equal(holes.length, seats * { staple: 0, rivet: 1, cord: 2 }[mode]);
  assert.equal(lines.length, 2 * spliceCount + seats * { staple: 3, rivet: 2, cord: 4 }[mode]);
  if (mode === 'staple') {
    const crowns = lines.filter(l => l.y1 === l.y2 && Math.abs(l.x2 - l.x1 - size) < 1e-6);
    assert.equal(crowns.length, seats);
  }
  for (const part of out.parts2D) {
    const inside = (x, y) => x >= 0 && x <= part.width && y >= 0 && y <= part.height;
    assert(part.scoreLines.every(l => inside(l.x1, l.y1) && inside(l.x2, l.y2)), part.id);
    for (const { cx, cy, r } of part.cutCircles) {
      assert.equal(2*r, size);
      assert(inside(cx-r, cy-r) && inside(cx+r, cy+r), part.id);
      assert(part.scoreLines.some(l => l.x1 === cx && l.x2 === cx && l.y1 < cy && l.y2 > cy), part.id);
    }
  }
}

try {
  const { DEFAULT_DESIGN_STATE: base, MATERIAL_PRESETS, RIBBON_ARCH_PATTERN_PRESETS: patterns,
    RIBBON_ARCH_TUNNEL_EXAMPLE: tunnel, RIBBON_ARCH_ROSETTE_EXAMPLE: rosette,
    RIBBON_ARCH_CANOPY_EXAMPLE: canopy } = await vite.ssrLoadModule('/src/data/presets.ts');
  const { runDesignPipeline } = await vite.ssrLoadModule('/src/engine/pipeline.ts');
  const { signedArea, sheetMoments } = await vite.ssrLoadModule('/src/engine/geometry.ts');
  const { applyDesignPatch, askMaterialAgent, DEFAULT_DEEPSEEK_SETTINGS } = await vite.ssrLoadModule('/src/ai/deepseek.ts');
  const { exportLayoutToSVG } = await vite.ssrLoadModule('/src/exporters/svg.ts');
  const { exportLayoutToDXF } = await vite.ssrLoadModule('/src/exporters/dxf.ts');
  const { exportLayoutToAI } = await vite.ssrLoadModule('/src/exporters/ai.ts');
  const { buildLiveXRAsset, importXRAssetFiles, disposeXRAsset } = await vite.ssrLoadModule('/src/xr/assetAdapter.ts');
  const { buildXRManifest } = await vite.ssrLoadModule('/src/exporters/xrExport.ts');

  function checkExports(layout) {
    for (let i = 0; i < layout.sheetCount; i++) {
      const parts = layout.placements.filter(p => p.sheetIndex === i).map(p => p.part);
      const holes = sum(parts, p => p.cutCircles.length), marks = sum(parts, p => p.scoreLines.length);
      assert(parts.length);
      const svg = exportLayoutToSVG(layout, i), dxf = exportLayoutToDXF(layout, i);
      // Use a real 2D canvas so the AI exporter traces the original engraved labels.
      globalThis.document = { createElement(tag) { assert.equal(tag, 'canvas'); return stubCanvas(); } };
      let ai;
      try { ai = exportLayoutToAI(layout, i); } finally { delete globalThis.document; }
      for (const file of [svg, dxf, ai]) assert.doesNotMatch(file, /NaN|Infinity|undefined/);
      assert(svg.includes('width="600mm" height="400mm" viewBox="0 0 600 400"'));
      assert.equal(count(svg, /<polygon /g), parts.length);
      assert.equal(count(svg, /<circle /g), holes);
      assert.equal(count(svg, /<line /g), marks);
      assert.equal(count(svg, /<text /g), parts.length);
      assert(dxf.includes('$INSUNITS\r\n70\r\n4') && dxf.endsWith('EOF\r\n'));
      assert.equal(count(dxf, /\r\nPOLYLINE\r\n8\r\nCUT\r\n/g), parts.length);
      assert.equal(count(dxf, /\r\nCIRCLE\r\n/g), holes);
      assert.equal(count(dxf, /\r\nLINE\r\n8\r\nSCORE\r\n/g), marks);
      assert(ai.startsWith('%!PS-Adobe-3.0') && ai.endsWith('%%EOF\n'));
      assert(ai.includes('%AI5_ArtSize: 1700.7874 1133.85827') && ai.includes('%AI5_RulerUnits: 1'));
      assert.equal(count(ai, /^s$/gm), parts.length + holes);
      assert.equal(count(ai, /^S$/gm), marks);
      assert.equal(count(ai, /^\*u$/gm), parts.length);
      sheets++;
    }
  }

  function checkXR(state, out) {
    const live = buildLiveXRAsset(state, out);
    const manifest = JSON.parse(buildXRManifest(state, out));
    assert.equal(live.unitScale, .001);
    assert.equal(manifest.scaleToMeters, live.unitScale);
    assert.equal(manifest.units, 'meters');
    assert.deepEqual(manifest.designState.ribbonArch, state.ribbonArch);
    assert.deepEqual(ids(live.parts), ids(out.parts3D));
    assert.deepEqual(ids(manifest.partMeta), ids(out.parts3D));
    assert.equal(live.assemblySteps.length, state.ribbonArch.layerCount);
    assert.deepEqual(manifest.assemblySteps.flatMap(s => s.partIds).sort(), ids(out.parts3D));
    assert.equal(live.stability.stabilityLevel, out.stability.stabilityLevel);
    assert(live.parts.every(p => p.craftHint && p.centroidMeters.every(Number.isFinite)));
    const opacity = state.ribbonArch.tint === 'material' ? MATERIAL_PRESETS[state.material.id].opacity : .5;
    assert.equal(live.material.opacity, opacity);
    assert.equal(manifest.material.opacity, opacity);
    if (state.ribbonArch.tint === 'neonLime') {
      assert(live.parts.filter(p => p.group === 'STRIP').every(p => p.accentTint === '#86E610'));
    }
  }

  function check(state) {
    const config = state.ribbonArch, out = runDesignPipeline(state);
    const { parts2D, parts3D, stability: s, nestedLayout: layout, ribbonArchMetrics: m } = out;
    try {
      assert(Object.values(m).every(Number.isFinite));
      assert(m.jointCount > 0 && m.maxJointGapMm >= 0 && m.maxJointGapMm < .05);
      assert(m.overlapWidthMm >= 4 && m.overlapWidthMm <= config.stripWidth);
      assert(m.minBendRadiusMm > 0 && m.minLocalBendRadiusMm > 0);
      maxGap = Math.max(maxGap, m.maxJointGapMm);
      minOverlap = Math.min(minOverlap, m.overlapWidthMm);
      const strips = parts3D.filter(p => p.group === 'STRIP');
      assert.equal(m.stripCount, strips.length);
      assert.equal(new Set(ids(parts3D)).size, parts3D.length);
      assert.deepEqual(ids(strips), ids(parts2D));
      const bounds = new Box3(), sheetBounds = new Box3();
      for (const part of parts3D) {
        const box = checkMesh(part);
        bounds.union(box);
        if (part.group === 'STRIP') sheetBounds.union(box);
      }
      assert(Math.abs(bounds.min.y) < .05, 'floor ' + bounds.min.y);
      assert.deepEqual(s.boundingBoxMm, sheetBounds.getSize(new Vector3()).toArray());
      assert(s.boundingBoxMm.every(x => Number.isFinite(x) && x > 0));
      assert(sheetBounds.containsPoint(new Vector3(...s.centerOfMass)));
      assert.deepEqual([layout.bedWidth, layout.bedHeight], [600, 400]);
      assert.deepEqual(layout.overflowParts, []);
      assert.deepEqual(ids(layout.placements.map(p => p.part)), ids(parts2D));
      for (const part of parts2D) {
        assert(part.width > 0 && part.width <= config.maxStripLength + .01, part.id);
        assert.equal(part.height, config.stripWidth);
        assert.equal(part.cutPolygons.length, 1);
        const [loop] = part.cutPolygons;
        assert.equal(loop.length, 5);
        assert.deepEqual(loop[0], loop.at(-1));
        assert(Math.abs(Math.abs(signedArea(loop)) - part.width * part.height) < 1e-6);
        assert(part.engraveTexts.some(t => t.text.includes(part.id) && t.size > 0));
      }
      // Integrate the actual neutral triangles. The flatAreaMm2 metadata comes
      // from the cut list itself and would hide a stretching or trimming error.
      const area3D = sum(strips, p => sheetMoments(p.geometry).area);
      const area2D = sum(parts2D, p => p.width * p.height);
      const error = Math.abs(area3D / area2D - 1);
      assert(error < .01, 'relative area error ' + error);
      maxError = Math.max(maxError, error);
      const weight = area3D * state.material.thickness * MATERIAL_PRESETS[state.material.id].densityKgM3 * 1e-6;
      assert(s.estimatedWeightGrams > 0 && Math.abs(s.estimatedWeightGrams / weight - 1) < .01);
      checkFasteners(config, out);
      checkExports(layout);
      checkXR(state, out);
      cases++;
      return { metrics: m, stability: s, parts2D };
    } catch (error) {
      console.error(state.title, config);
      throw error;
    } finally {
      for (const part of parts3D) part.geometry.dispose();
      out.baseSurfaceGeometry.dispose();
    }
  }

  const names = ['helicalTunnel', 'concentricRosette', 'archedCanopy', 'spiralRibbon'];
  const edit = (state, ribbonArch) => applyDesignPatch(state, { ribbonArch });
  const bendWarning = result => result.stability.craftWarnings.some(w => w.includes('材料预设参考弯曲半径'));
  for (const pattern of names) {
    const { defaults } = patterns.find(p => p.id === pattern);
    const state = applyDesignPatch(base, { module: 'ribbonArch', material: { id: 'polypropylene', thickness: .5 },
      ribbonArch: { pattern, ...defaults } });
    const normal = check(state);
    assert(normal.metrics.minBendRadiusMm >= 6);
    const tight = check(edit(state, { waveCount: 16, waveAmp: 42 }));
    assert(tight.metrics.minBendRadiusMm < .85 * normal.metrics.minBendRadiusMm, pattern);
    check(edit(state, { layerCount: 4, waveCount: 16, waveAmp: 42, layerSpacing: 36, stripWidth: 10,
      axialStep: 24, innerRadius: 22, layerTwistDeg: 45, layerShiftY: -24, profileSwell: .75,
      maxStripLength: 240, spliceOverlapMm: 32 }));
    console.log(pattern, 'R', normal.metrics.minBendRadiusMm.toFixed(2), '->', tight.metrics.minBendRadiusMm.toFixed(2));
  }

  for (const example of [tunnel, rosette, canopy]) {
    const result = check(example);
    assert.equal(result.stability.stabilityLevel, 'stable', example.title);
    assert(result.metrics.minBendRadiusMm >= 6);
    if (example === canopy) {
      assert(!bendWarning(result));
      const sharp = check(edit(canopy, { waveCount: 16, waveAmp: 42 }));
      assert(sharp.metrics.minLocalBendRadiusMm < MATERIAL_PRESETS.polypropylene.minBendRadiusMm);
      assert(bendWarning(sharp));
    }
    console.log(example.title, result.stability.verdictZh, 'R', result.metrics.minBendRadiusMm.toFixed(2));
  }

  // A hidden fastener must leave exactly the same cut, hole and alignment data.
  for (const fastenerMode of ['staple', 'rivet', 'cord']) {
    const state = edit(tunnel, { fastenerMode });
    const shown = check(state), hidden = check(edit(state, { showFasteners: false }));
    assert.deepEqual(hidden.parts2D, shown.parts2D);
    assert.deepEqual(hidden.metrics, shown.metrics);
  }

  const old = JSON.parse(JSON.stringify(base));
  delete old.ribbonArch;
  const restored = applyDesignPatch(base, old);
  assert.deepEqual(restored.ribbonArch, base.ribbonArch);
  assert.deepEqual(applyDesignPatch(old, { module: 'ribbonArch' }).ribbonArch, base.ribbonArch);
  const imported = await importXRAssetFiles([new File([JSON.stringify({ schemaVersion: 1, designState: old })], 'old.json')]);
  try { assert.deepEqual(imported.designState.ribbonArch, base.ribbonArch); }
  finally { disposeXRAsset(imported.asset); }

  async function ask(prompt, state) {
    const result = await askMaterialAgent(prompt, state, {}, [], { ...DEFAULT_DEEPSEEK_SETTINGS, mode: 'passcode', passcode: '' });
    assert.equal(result.engineSource, 'local', prompt);
    return result;
  }
  for (const [prompt, state, key, expected] of [
    ['螺旋拱筒', rosette, 'pattern', 'helicalTunnel'],
    ['波浪花环', tunnel, 'pattern', 'concentricRosette'],
    ['层叠拱壳', tunnel, 'pattern', 'archedCanopy'],
    ['加多层数', tunnel, 'layerCount', tunnel.ribbonArch.layerCount+1],
    ['加大波幅', tunnel, 'waveAmp', tunnel.ribbonArch.waveAmp+3],
    ['订书钉', canopy, 'fastenerMode', 'staple'],
  ]) {
    const { patch } = await ask(prompt, state);
    assert.equal(patch.module, 'ribbonArch', prompt);
    assert.equal(applyDesignPatch(state, patch).ribbonArch[key], expected, prompt);
  }
  const { variants } = await ask('对比三种弯带叠拱', base);
  assert(variants.every(v => v.patch.module === 'ribbonArch'));
  assert.deepEqual(variants.map(v => applyDesignPatch(base, v.patch).ribbonArch.pattern).sort(), names.slice(0, 3).sort());
  console.log('PASS ribbon arch', { cases, sheets, maxGap, minOverlap, maxError, prompts: 7 });
} finally {
  await vite.close();
}
