// Run from material-studio: node scripts/smoke-selflock-origami.mjs
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' });
const eps = 1e-8, limit = 1e-5;
const key = (x, y) => x.toFixed(7) + ',' + y.toFixed(7);
const length = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const edgeKey = (i, j) => Math.min(i, j) + ':' + Math.max(i, j);
const cross = (a, b, p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
const stats = { cases: 0, parts: 0, sheets: 0, creases: 0, maxCrease: 0, maxEdge: 0, maxGap: 0 };

// Sweep in X. Collinear contacts and crossings both invalidate a simple contour.
function checkLoop(loop, signedArea, hole) {
  assert(loop.length >= 4 && loop.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
  assert.deepEqual(loop[0], loop.at(-1));
  assert((hole ? -1 : 1) * signedArea(loop) > 0);
  const pts = loop.slice(0, -1).filter((p, i) => !i || length(p, loop[i - 1]) > eps);
  if (length(pts[0], pts.at(-1)) < eps) pts.pop();
  const segments = pts.map((a, i) => {
    const b = pts[(i + 1) % pts.length];
    return { a, b, i, x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) };
  }).sort((a, b) => a.x0 - b.x0);
  const side = (s, p) => {
    const det = cross(s.a, s.b, p);
    return Math.abs(det) <= eps * length(s.a, s.b) ? 0 : Math.sign(det);
  };
  for (let i = 0; i < segments.length; i++) {
    const a = segments[i];
    for (let j = i + 1; j < segments.length && segments[j].x0 <= a.x1 + eps; j++) {
      const b = segments[j], separation = Math.abs(a.i - b.i);
      if (separation === 1 || separation === pts.length - 1 || b.y0 > a.y1 + eps || a.y0 > b.y1 + eps) continue;
      assert(side(a, b.a) * side(a, b.b) > 0 || side(b, a.a) * side(b, a.b) > 0,
        'self-intersection between contour edges ' + a.i + ' and ' + b.i);
    }
  }
}

function inside(loop, x, y) {
  let result = false;
  for (let i = 1; i < loop.length; i++) {
    const a = loop[i - 1], b = loop[i];
    if ((a.y > y) !== (b.y > y) && x < a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y)) result = !result;
  }
  return result;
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
      ['SCORE', 'line', 'LINE', p => p.scoreLines.length],
      ['ENGRAVE', 'text', 'TEXT', p => p.engraveTexts.length],
    ]) {
      const expected = sheet.reduce((sum, p) => sum + count(p.part), 0);
      assert(expected > 0);
      const group = svg.match(new RegExp('<g id="' + layer + '"[^>]*>([\\s\\S]*?)</g>'));
      assert(group);
      assert.equal(group[1].split('<' + tag + ' ').length - 1, expected);
      assert.equal(dxf.split('\r\n0\r\n' + entity + '\r\n8\r\n' + layer + '\r\n').length - 1, expected);
    }
  }
  stats.sheets += layout.sheetCount;
}

// Use the unfolded triangulation solely for vertex correspondence. All measured
// 3D coordinates come back from the final Float32 skins, after fitting and grounding.
function checkRigidSheet(state, part, mesh, flat, signedArea) {
  const { pattern, apertureRatio, archLift, waistCurve, invertFold, viewMode } = state.selfLock;
  const { points, faces } = flat.mesh, s = part.width / 2;
  const { geometry } = mesh, pos = geometry.attributes.position;
  const { skinVertices, faceIndices } = geometry.userData.sheetTopology;
  assert.equal(skinVertices, faces.length, 'faceted skin');
  assert.equal(faceIndices, faces.length);
  const world = [], edges = new Map();
  let area = 0;
  for (let i = 0; i < faces.length; i += 3) {
    const tri = faces.slice(i, i + 3);
    tri.forEach((id, j) => {
      const k = geometry.index.getX(i + j);
      const p = new Vector3().fromBufferAttribute(pos, k).lerp(new Vector3().fromBufferAttribute(pos, k + skinVertices), .5);
      if (world[id]) assert(world[id].distanceTo(p) < eps, 'split crease');
      world[id] = p;
      const edge = edgeKey(id, tri[(j + 1) % 3]);
      edges.set(edge, (edges.get(edge) ?? 0) + 1);
    });
    const [a, b, c] = tri.map(id => world[id]);
    area += b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
  }
  for (const [edge, count] of edges) {
    const [i, j] = edge.split(':').map(Number);
    const expected = length(points[i], points[j]);
    const error = Math.abs(world[i].distanceTo(world[j]) / expected - 1);
    assert(count === 1 || count === 2);
    assert(error < limit, 'mesh edge relative error ' + error + ', length ' + expected);
    stats.maxEdge = Math.max(stats.maxEdge, error);
  }
  const vertices = new Map(points.map((p, i) => [key(p.x + s, p.y + s), i]));
  const id = (x, y) => {
    const i = vertices.get(key(x, y));
    assert(i !== undefined, 'laser vertex missing from the mesh');
    return i;
  };
  const free = new Set([...edges].filter(([, count]) => count === 1).map(([edge]) => edge));
  assert.equal(geometry.index.count - 2 * faceIndices, 6 * free.size, 'sidewalls');
  assert.equal(part.cutHoles.length, apertureRatio > 0 ? 1 : 0);
  const contours = [...part.cutPolygons, ...part.cutHoles];
  for (const loop of contours) for (let i = 1; i < loop.length; i++) {
    const a = loop[i - 1], b = loop[i];
    assert(free.delete(edgeKey(id(a.x, a.y), id(b.x, b.y))), 'cut must be an open mesh boundary');
  }
  assert.equal(free.size, 0, 'extra cut edges');
  assert(Math.abs(area / contours.reduce((sum, loop) => sum + signedArea(loop), 0) - 1) < limit, 'cutout area');
  const solid = (x, y) => inside(part.cutPolygons[0], x, y) && !part.cutHoles.some(hole => inside(hole, x, y));
  assert.equal(part.scoreLines.length, 20);
  for (const { x1, y1, x2, y2 } of part.scoreLines) {
    const i = id(x1, y1), j = id(x2, y2);
    assert.equal(edges.get(edgeKey(i, j)), 2, 'score must join two facets');
    const error = Math.abs(world[i].distanceTo(world[j]) / Math.hypot(x2 - x1, y2 - y1) - 1);
    assert(error < limit, 'laser crease relative error ' + error);
    assert(solid((x1 + x2) / 2, (y1 + y2) / 2), 'score crosses a void');
    stats.maxCrease = Math.max(stats.maxCrease, error);
    stats.creases++;
  }
  for (const t of part.engraveTexts) for (const dx of [0, .35, .70]) for (const dy of [-.2, .4, 1]) {
    assert(solid(t.x + dx * t.size * t.text.length, t.y + dy * t.size), 'engraving overlaps a cut');
  }

  // Each U has two mouths on the square boundary and a full stock-width root.
  const rim = part.cutPolygons[0].slice(0, -1), width = Math.max(.01, state.material.thickness + state.selfLock.kerfTolerance);
  const outer = p => Math.abs(Math.max(Math.abs(p.x - s), Math.abs(p.y - s)) - s) < eps;
  const rootPairs = [[], [], [], []];
  for (let i = 0; i < rim.length; i++) {
    const prev = rim[(i + rim.length - 1) % rim.length], a = rim[i];
    const b = rim[(i + 1) % rim.length], next = rim[(i + 2) % rim.length];
    if (!outer(prev) || outer(a) || outer(b) || !outer(next)) continue;
    const p = id(a.x, a.y), q = id(b.x, b.y);
    assert(Math.abs(length(a, b) - width) < eps && Math.abs(world[p].distanceTo(world[q]) / width - 1) < limit);
    const k = Math.abs(prev.x - 2 * s) < eps ? 0 : Math.abs(prev.y - 2 * s) < eps ? 1 : prev.x < eps ? 2 : 3;
    rootPairs[k].push(flat.folded[p].clone().lerp(flat.folded[q], .5));
  }
  for (let k = 0; k < 4; k++) {
    assert.equal(rootPairs[k].length, 2, 'two slots per edge');
    for (const mate of [flat.sites[k].arm, flat.sites[k].portal]) for (const p of [mate.left, mate.right]) {
      assert(rootPairs[k].some(q => q.distanceTo(p) < eps), 'joint target misses cut slot root');
    }
  }
  if (viewMode === 'unit') {
    const height = (x, y) => world[id(x + s, y + s)].y;
    if (archLift === 0) assert(world.every(p => Math.abs(p.y - world[0].y) < eps), 'flat pose');
    if (!apertureRatio && archLift > 0) {
      const star = pattern === 'origamiStar';
      const gamma = archLift / 22 * (star ? 32 : invertFold ? 62 : 20) * Math.PI / 180;
      const x = star ? s : waistCurve * s;
      const z = Math.SQRT2 * x * Math.sin(gamma) * (star && invertFold ? 1 : -1);
      assert(Math.abs(height(x, x) - height(0, 0) - z) < limit * s, 'driven diagonal height');
      if (star) assert((height(s, 0) - height(s, s)) * (invertFold ? -1 : 1) > 0, 'edge arch branch');
      if (!star && waistCurve === .5 && invertFold) {
        const heights = [[0, 0], [s, 0], [x, x], [s, s], [s, x]].map(([u, v]) => height(u, v));
        assert(heights.slice(1).every((v, i) => v < heights[i]), 'crown spike branch');
      }
    }
  }
}

try {
  const { DEFAULT_DESIGN_STATE, SELFLOCK_PATTERN_PRESETS, SURFACE_PRESETS } = await vite.ssrLoadModule('/src/data/presets.ts');
  const { runDesignPipeline } = await vite.ssrLoadModule('/src/engine/pipeline.ts');
  const { buildOrigamiUnit } = await vite.ssrLoadModule('/src/engine/selfLockOrigami.ts');
  const { signedArea } = await vite.ssrLoadModule('/src/engine/geometry.ts');
  const { exportLayoutToDXF } = await vite.ssrLoadModule('/src/exporters/dxf.ts');
  const { exportLayoutToSVG } = await vite.ssrLoadModule('/src/exporters/svg.ts');
  const { applyDesignPatch, askMaterialAgent } = await vite.ssrLoadModule('/src/ai/deepseek.ts');
  const patterns = SELFLOCK_PATTERN_PRESETS.map(p => p.id);
  assert.deepEqual(patterns, ['tripodShell', 'crossLattice', 'origamiStar', 'origamiCrown']);
  assert.deepEqual(SURFACE_PRESETS.map(p => p.type), ['mobius', 'torus', 'saddle']);
  for (const pattern of patterns) for (const viewMode of ['unit', 'surface']) {
    for (const thickness of [0.3, 0.7, 2, 5]) {
      const state = applyDesignPatch(DEFAULT_DESIGN_STATE, { material: { thickness }, selfLock: { pattern, viewMode } });
      assert.equal(state.material.thickness, thickness);
      const out = runDesignPipeline(state);
      const context = [pattern, viewMode, thickness].join('/');
      assert(out.parts3D.length && out.parts3D.length === out.parts2D.length, context);
      for (const { geometry } of out.parts3D) {
        const { position, normal } = geometry.attributes;
        assert(position.array.every(Number.isFinite) && normal.array.every(Number.isFinite), context);
        const { skinVertices, faceIndices } = geometry.userData.sheetTopology;
        assert(faceIndices > 0 && skinVertices > 0, context);
        const top = new Vector3(), bottom = new Vector3();
        for (let i = 0; i < skinVertices; i++) {
          top.fromBufferAttribute(position, i);
          bottom.fromBufferAttribute(position, i + skinVertices);
          assert(Math.abs(top.distanceTo(bottom) - thickness) < 0.0001, context + ' skin separation');
        }
        geometry.dispose();
      }
      for (const part of out.parts2D) {
        const [rim] = part.cutPolygons;
        for (const loop of part.cutPolygons) checkLoop(loop, signedArea, false);
        for (const loop of part.cutHoles) checkLoop(loop, signedArea, true);
        const width = thickness + state.selfLock.kerfTolerance;
        if (pattern.startsWith('origami')) {
          // Each straight-sided notch has two interior root points between rim points.
          const onRim = p => Math.min(p.x, p.y, part.width - p.x, part.height - p.y) < eps;
          let slots = 0;
          for (let i = 0; i < rim.length - 1; i++) {
            const [a, b, c, d] = [0, 1, 2, 3].map(j => rim[(i + j) % (rim.length - 1)]);
            if (onRim(a) && !onRim(b) && !onRim(c) && onRim(d)) {
              assert(Math.abs(length(b, c) - width) < eps, context);
              slots++;
            }
          }
          assert.equal(slots, 8, context);
        } else {
          // Follow the developed lip from its first tip. Four right-angle turns
          // trace the first slit from its entrance to the root and back out.
          const corners = [];
          for (let i = 2; i < rim.length - 1 && corners.length < 4; i++) {
            const [a, b, c] = rim.slice(i - 1, i + 2);
            if (Math.abs(cross(a, b, c)) > .8 * length(a, b) * length(b, c)) corners.push(b);
          }
          assert.equal(corners.length, 4, context);
          const mouth = length(corners[0], corners[3]);
          assert(Math.abs(mouth - width) < .02 * width, context + ' slot mouth ' + mouth + ' vs ' + width);
        }
      }
      out.baseSurfaceGeometry.dispose();
    }
  }
  console.log('Thickness sweep passed: 4 patterns × 2 modes × 4 thicknesses (32 cases)');
  for (const pattern of patterns) {
    const origami = pattern.startsWith('origami');
    for (const preset of [null, ...SURFACE_PRESETS]) {
      for (const invertFold of [false, true]) for (const archLift of [0, 15, 22])
        for (const waistCurve of [.28, .50, .72]) for (const apertureRatio of [0, .25]) {
          const state = structuredClone(DEFAULT_DESIGN_STATE);
          if (preset) state.surface = structuredClone(preset.config);
          Object.assign(state.selfLock, { pattern, viewMode: preset ? 'surface' : 'unit', invertFold, archLift, waistCurve, apertureRatio });
          const which = [pattern, preset?.type ?? 'unit', invertFold, archLift, waistCurve, apertureRatio].join('/');
          try {
            const out = runDesignPipeline(state);
            assert(out.parts2D.length > 0 && out.parts2D.length === out.parts3D.length);
            assert.equal(new Set(out.parts2D.map(p => p.id)).size, out.parts2D.length);
            if (!preset) assert.equal(out.parts2D.length, 1);
            const templates = new Map();
            for (const [i, part] of out.parts2D.entries()) {
              const mesh = out.parts3D[i], g = mesh.geometry;
              assert.equal(mesh.id, part.id);
              assert(g.attributes.position.count > 2 && g.attributes.position.array.every(Number.isFinite), part.id);
              assert(g.attributes.normal.array.every(Number.isFinite) && g.index.count > 0 && g.index.array.every(k => k < g.attributes.position.count));
              assert(part.width > 0 && part.height > 0 && part.cutPolygons.length && part.scoreLines.length && part.engraveTexts.length);
              for (const loop of part.cutPolygons) checkLoop(loop, signedArea, false);
              for (const hole of part.cutHoles) checkLoop(hole, signedArea, true);
              if (origami) {
                if (!templates.has(mesh.sizeTier)) {
                  const radius = out.moduleTiers.find(t => t.tier === mesh.sizeTier).diameterMm / 2;
                  const template = buildOrigamiUnit({ ...state.selfLock, radius, slotWidth: state.material.thickness + state.selfLock.kerfTolerance });
                  templates.set(mesh.sizeTier, template);
                }
                checkRigidSheet(state, part, mesh, templates.get(mesh.sizeTier), signedArea);
              }
              g.dispose();
            }
            checkLayout(out.nestedLayout, out.parts2D, exportLayoutToDXF, exportLayoutToSVG);
            if (origami && preset) {
              const fit = out.selfLockJointFit;
              assert(fit.jointCount > 0 && fit.jointCount <= 2 * out.parts2D.length);
              assert(Number.isFinite(fit.maxRootGapMm) && fit.maxRootGapMm + eps >= fit.maxSpanMismatchMm / 2);
              stats.maxGap = Math.max(stats.maxGap, fit.maxRootGapMm);
            }
            out.baseSurfaceGeometry.dispose();
            stats.parts += out.parts3D.length;
            stats.cases++;
          } catch (err) {
            throw new Error(which + ': ' + err.message, { cause: err });
          }
        }
      console.log(pattern, preset?.type ?? 'unit', '36 cases passed');
    }
  }
  const stability = runDesignPipeline(DEFAULT_DESIGN_STATE).stability;
  const offline = { mode: 'passcode', passcode: '' };
  for (const [pattern, words] of [
    ['origamiStar', ['星穹', '折拱', '星形折纸', 'origamiStar', 'Star Origami']],
    ['origamiCrown', ['折角', '星冠', 'origamiCrown', 'Crown Origami']],
  ]) for (const word of words) for (const flip of ['反转', '反折', 'inside-out']) {
    const out = await askMaterialAgent(word + ' ' + flip, DEFAULT_DESIGN_STATE, stability, [], offline);
    assert.equal(out.patch.module, 'selfLock');
    assert.equal(out.patch.selfLock.pattern, pattern);
    assert.equal(out.patch.selfLock.invertFold, true);
  }
  const old = structuredClone(DEFAULT_DESIGN_STATE);
  delete old.selfLock.invertFold;
  assert.equal(applyDesignPatch(old, { selfLock: { invertFold: 'yes' } }).selfLock.invertFold, false);
  assert.equal(applyDesignPatch(old, { selfLock: { invertFold: true } }).selfLock.invertFold, true);
  assert.equal(stats.cases, 576);
  console.log(stats.cases, 'cases,', stats.parts, 'parts,', stats.sheets, 'exported sheets,', stats.creases, 'measured origami creases');
  console.log('Maximum relative error: crease', stats.maxCrease.toExponential(8), 'triangle edge', stats.maxEdge.toExponential(8));
  console.log('Maximum fitted surface slot-root gap:', stats.maxGap.toFixed(4), 'mm');
} finally {
  await vite.close();
}
