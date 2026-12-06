// Run from material-studio: node scripts/smoke-interlocking.mjs
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true, hmr: { port: 0 }, watch: null }, appType: 'custom' });

// Recover the assembly coordinates independently from the two exported skins.
function sheetFrame(part, mesh, angle) {
  const geo = mesh.geometry, pos = geo.attributes.position, n = geo.userData.sheetTopology.skinVertices;
  let start = Infinity, floor = Infinity, plane = 0;
  for (let i = 0; i < n; i++) {
    const x = (pos.getX(i) + pos.getX(i + n)) / 2, z = (pos.getZ(i) + pos.getZ(i + n)) / 2;
    const u = x * Math.cos(angle) + z * Math.sin(angle), v = -x * Math.sin(angle) + z * Math.cos(angle);
    start = Math.min(start, part.group === 'A' ? v : u);
    floor = Math.min(floor, (pos.getY(i) + pos.getY(i + n)) / 2);
    plane += (part.group === 'A' ? u : v) / n;
  }
  return { part, start, floor, plane };
}

function materialAt(sheet, along) {
  const x = along - sheet.start, hits = [];
  for (const loop of [...sheet.part.cutPolygons, ...sheet.part.cutHoles]) for (let i = 1; i < loop.length; i++) {
    const a = loop[i - 1], b = loop[i];
    if ((a.x <= x) !== (b.x <= x)) hits.push(sheet.floor + a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x));
  }
  for (const { cx, cy, r } of sheet.part.cutCircles) {
    const dy = Math.sqrt(r * r - (cx - x) ** 2);
    if (dy > 0) hits.push(sheet.floor + cy - dy, sheet.floor + cy + dy);
  }
  hits.sort((a, b) => a - b);
  return hits.filter((_, i) => i % 2 === 0).map((low, i) => [low, hits[2 * i + 1]]);
}

function checkMating(state, out, baffle) {
  const frames = out.parts2D.map((p, i) => sheetFrame(p, out.parts3D[i], baffle ? Math.PI / 4 : 0));
  const primary = frames.filter(f => f.part.group === 'A'), cross = frames.filter(f => f.part.group === 'B');
  const t = state.material.thickness, depth = state.interlocking.ribDepth;
  const nose = Math.max(2, Math.min(4, depth * 0.13)), drop = Math.min(1.5, depth * 0.06);
  for (const b of cross) {
    if (baffle) {
      for (const tick of b.part.scoreLines) assert(primary.some(a =>
        Math.abs(a.plane - b.start - tick.x1) < 0.001 && a.part.scoreLines.some(other =>
          Math.abs(b.plane - a.start - other.x1) < 0.001 &&
          Math.abs(a.floor + other.y1 - b.floor - tick.y1) < 0.001)), b.part.id + ' unmatched seat');
    } else {
      const hole = b.part.cutHoles[0];
      const mid = key => (Math.min(...hole.map(p => p[key])) + Math.max(...hole.map(p => p[key]))) / 2;
      const cx = mid('x') + b.start, cy = mid('y') + b.floor;
      const sticksOut = (a, distance) => materialAt(a, b.plane + t / 2 + distance).some(([lo, hi]) => lo < cy && cy < hi);
      assert(primary.some(a => Math.abs(a.plane - cx) < 0.001 && sticksOut(a, nose - 0.02) && !sticksOut(a, nose + 0.02)),
        b.part.id + ' missing free-ended tongue');
    }
    // Check assembled stock and the push/drop stroke against each crossing spine.
    // Positive fit clearance is used in these checks; negative allowance specifies a press fit.
    const stroke = baffle ? [[0, 0]] : [[t + nose + 0.1, drop + 0.05], [nose, drop + 0.05], [0, drop + 0.05], [0, drop / 2], [0, 0]];
    for (const a of primary) {
      if (a.plane + t / 2 < b.start || a.plane - t / 2 > b.start + b.part.width) continue;
      const panel = [-0.499, 0, 0.499].flatMap(f => materialAt(b, a.plane + t * f));
      for (const [advance, lift] of stroke) {
        const spine = [-0.499, 0, 0.499].flatMap(f => materialAt(a, b.plane + advance + t * f));
        for (const [lo, hi] of panel) for (const [bottom, top] of spine) {
          assert(Math.min(hi + lift, top) - Math.max(lo + lift, bottom) < 0.001,
            b.part.id + ' intersects ' + a.part.id + ' at travel ' + advance + ', lift ' + lift);
        }
      }
    }
  }
}
try {
  const { DEFAULT_DESIGN_STATE, SURFACE_PRESETS, WORKSHOP_RECIPES, INTERLOCKING_PATTERN_PRESETS } =
    await vite.ssrLoadModule('/src/data/presets.ts');
  const { runDesignPipeline } = await vite.ssrLoadModule('/src/engine/pipeline.ts');
  const { sheetMoments, signedArea } = await vite.ssrLoadModule('/src/engine/geometry.ts');
  const { exportLayoutToDXF } = await vite.ssrLoadModule('/src/exporters/dxf.ts');
  const { exportLayoutToSVG } = await vite.ssrLoadModule('/src/exporters/svg.ts');
  const { exportSceneToGLB } = await vite.ssrLoadModule('/src/exporters/xrExport.ts');
  // GLTFExporter's binary path only needs this browser Blob reader.
  globalThis.FileReader ??= class {
    async readAsArrayBuffer(blob) { this.result = await blob.arrayBuffer(); this.onloadend(); }
  };

  function checkOutput(out) {
    assert(out.parts2D.length && out.parts3D.length);
    assert.equal(new Set(out.parts2D.map(p => p.id)).size, out.parts2D.length);
    assert.deepEqual(out.nestedLayout.overflowParts, []);
    assert.equal(out.nestedLayout.placements.length, out.parts2D.length);
    for (const p of out.parts2D) {
      assert(p.width > 0 && p.height > 0 && p.cutPolygons.length, p.id);
      for (const loop of [...p.cutPolygons, ...p.cutHoles]) {
        assert(loop.length >= 4 && Math.abs(signedArea(loop)) > 0, p.id);
        assert.deepEqual(loop[0], loop.at(-1), p.id);
        assert(loop.every(v => Number.isFinite(v.x) && Number.isFinite(v.y)), p.id);
      }
      for (const circle of p.cutCircles) assert(Number.isFinite(circle.cx + circle.cy + circle.r) && circle.r > 0, p.id);
    }
    for (const { id, geometry } of out.parts3D) {
      const { position, normal } = geometry.attributes;
      assert(position.count > 2 && position.array.every(Number.isFinite) && normal.array.every(Number.isFinite), id);
      assert(geometry.index?.count > 0 && geometry.index.array.every(i => i < position.count), id);
    }
  }

  function checkNewParts(state, out) {
    const baffle = state.interlocking.pattern === 'staggeredBaffle';
    const waves = out.parts2D.filter(p => /^W\d+-\d+$/.test(p.id));
    if (baffle) assert(out.parts2D.length > state.interlocking.xSlices + state.interlocking.zSlices);
    else assert(waves.length && out.parts2D.some(p => /^S\d+$/.test(p.id)));
    for (const [i, p] of out.parts2D.entries()) {
      assert.equal(p.id, out.parts3D[i].id);
      assert.equal(p.cutPolygons.length, 1, p.id);
      assert.equal(p.engraveTexts.length, 1, p.id);
      assert.equal(p.engraveTexts[0].text, p.id);
      if (baffle) assert(/^F[AB]\d+-\d+$/.test(p.id) && p.scoreLines.length > 0, p.id);
      if (waves.includes(p)) {
        assert.equal(p.cutHoles.length, 1, p.id);
        assert.equal(p.cutCircles.length, 2, p.id);
        const xs = p.cutHoles[0].map(v => v.x);
        assert(Math.abs(Math.max(...xs) - Math.min(...xs) - state.material.thickness - state.interlocking.kerfTolerance) < 1e-5, p.id);
        assert(p.cutCircles.every(c => c.r >= 1.2 && c.r <= 1.6), p.id);
      }
      // Compare the actual neutral mesh against the laser outline, including the
      // 32-sided tessellation of DXF circles, to detect filled holes or missing skins.
      const area = signedArea(p.cutPolygons[0]) + p.cutHoles.reduce((s, h) => s + signedArea(h), 0)
        - p.cutCircles.reduce((s, c) => s + 16 * Math.sin(Math.PI / 16) * c.r ** 2, 0);
      assert(Math.abs(sheetMoments(out.parts3D[i].geometry).area - area) < Math.max(0.002, area * 1e-5), p.id);
    }
    assert.deepEqual(out.assemblySteps.flatMap(s => s.partIds), out.parts2D.map(p => p.id));
    checkMating(state, out, baffle);
  }

  async function checkExports(state, out) {
    for (let i = 0; i < out.nestedLayout.sheetCount; i++) {
      const sheet = out.nestedLayout.placements.filter(p => p.sheetIndex === i);
      const dxf = exportLayoutToDXF(out.nestedLayout, i), svg = exportLayoutToSVG(out.nestedLayout, i);
      assert(dxf.includes('$INSUNITS\r\n70\r\n4') && svg.includes('width="' + out.nestedLayout.bedWidth + 'mm"'));
      assert(!/NaN|Infinity/.test(dxf + svg));
      assert.equal((svg.match(/<polygon /g) ?? []).length, sheet.reduce((s, { part }) => s + part.cutPolygons.length + part.cutHoles.length, 0));
      assert.equal((dxf.match(/\r\nCIRCLE\r\n/g) ?? []).length, sheet.reduce((s, { part }) => s + part.cutCircles.length, 0));
    }
    const blob = await exportSceneToGLB(out.parts3D, state.material);
    const bytes = Buffer.from(await blob.arrayBuffer());
    assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
    assert.equal(bytes.readUInt32LE(8), bytes.length);
    const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
    assert.equal(gltf.meshes.length, out.parts3D.length);
    assert.deepEqual(gltf.nodes.find(n => n.name === 'Assembly').scale, [0.001, 0.001, 0.001]);
  }

  assert.equal(SURFACE_PRESETS.length, 3);
  assert.deepEqual(INTERLOCKING_PATTERN_PRESETS.map(p => p.id), ['waffle', 'diagrid', 'staggeredBaffle', 'waveTenon']);
  for (const { type, config } of SURFACE_PRESETS) for (const { id: pattern } of INTERLOCKING_PATTERN_PRESETS) {
    const state = structuredClone(DEFAULT_DESIGN_STATE);
    state.surface = structuredClone(config);
    state.module = 'interlocking';
    state.interlocking.pattern = pattern;
    const out = runDesignPipeline(state);
    checkOutput(out);
    assert.equal(out.parts2D.length, out.parts3D.length);
    if (pattern === 'waveTenon' || pattern === 'staggeredBaffle') {
      checkNewParts(state, out);
      await checkExports(state, out);
      state.surface.controlPoints[0].dy = 0.22;
      state.surface.controlPoints[1].dx = -0.14;
      state.surface.controlPoints[2].dz = 0.16;
      state.interlocking.lighteningHoles = false;
      const deformed = runDesignPipeline(state);
      checkOutput(deformed);
      checkNewParts(state, deformed);
      assert.notDeepEqual(deformed.parts3D[0].centroid, out.parts3D[0].centroid);
    }
    console.log(type, pattern, out.parts2D.length, 'parts,', out.nestedLayout.sheetCount, 'sheets');
  }
  assert.equal(WORKSHOP_RECIPES.length, 6);
  for (const recipe of WORKSHOP_RECIPES) {
    const out = runDesignPipeline(recipe);
    checkOutput(out);
    if (recipe.module === 'interlocking') checkNewParts(recipe, out);
    console.log(recipe.title, out.parts2D.length, 'parts,', out.nestedLayout.overflowParts.length, 'overflow');
  }
} finally {
  await vite.close();
}
