// Run from material-studio: node scripts/smoke-interlocking.mjs
import assert from 'node:assert/strict';
import { DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true, hmr: { port: 0 }, watch: null }, appType: 'custom' });

const mmTolerance = 0.002;
const mean = xs => xs.reduce((sum, x) => sum + x, 0) / xs.length;
const angle = (a, b) => Math.acos(Math.min(1, Math.abs(a.dot(b)))) * 180 / Math.PI;
const delta = (a, b) => new Vector3().subVectors(a, b);

function readSheet(geometry) {
  const pos = geometry.attributes.position;
  const { skinVertices, faceIndices } = geometry.userData.sheetTopology;
  const vertex = i => new Vector3().fromBufferAttribute(pos, i);
  const neutral = i => vertex(i).lerp(vertex(i + skinVertices), 0.5);
  const normal = new Vector3();
  for (let i = 0; i < faceIndices; i += 3) {
    const [a, b, c] = [0, 1, 2].map(k => neutral(geometry.index.getX(i + k)));
    normal.add(delta(b, a).cross(delta(c, a)));
  }
  // A sidewall quad exposes a neutral boundary segment even on a bent sheet.
  const edges = new Map();
  const add = (a, b, front) => {
    const key = a.toArray().join(',');
    if (!edges.has(key)) edges.set(key, { point: a, front, neighbors: [] });
    edges.get(key).neighbors.push(b);
  };
  for (let i = 2 * faceIndices; i < geometry.index.count; i += 6) {
    const at = k => vertex(geometry.index.getX(i + k));
    const a = at(0).lerp(at(1), 0.5), b = at(2).lerp(at(5), 0.5);
    add(a, b, delta(at(0), a));
    add(b, a, delta(at(5), b));
  }
  return { normal: normal.normalize(), edges };
}

// Register the complete laser loop to a closed chain of actual sidewall edges.
function matchRim(edges, closed, id) {
  const lengths = closed.slice(1).map((p, i) => Math.hypot(p.x - closed[i].x, p.y - closed[i].y));
  function follow(path, i) {
    const point = path.at(-1);
    for (const next of edges.get(point.toArray().join(',')).neighbors) {
      if (Math.abs(point.distanceTo(next) - lengths[i]) >= mmTolerance) continue;
      if (i === lengths.length - 1) {
        if (next.equals(path[0])) return path;
      } else if (!path.some(p => p.equals(next))) {
        const result = follow([...path, next], i + 1);
        if (result) return result;
      }
    }
  }
  for (const { point } of edges.values()) {
    const rim = follow([point], 0);
    if (rim) return rim;
  }
  assert.fail(id + ' missing matching 3D rim');
}

function readScaleHoles(part, sheet, holes) {
  const flat = part.cutPolygons[0];
  matchRim(sheet.edges, flat, part.id);
  // Extract every closed sidewall loop directly from the 3D sheet mesh.
  const visited = new Set(), circles3D = [];
  for (const [startKey, node] of sheet.edges.entries()) {
    if (visited.has(startKey)) continue;
    const loop = [];
    let curKey = startKey, prevKey = null;
    while (!visited.has(curKey)) {
      visited.add(curKey);
      const cur = sheet.edges.get(curKey);
      loop.push(cur.point);
      const next = cur.neighbors.find(n => n.toArray().join(',') !== prevKey);
      if (!next) break;
      prevKey = curKey;
      curKey = next.toArray().join(',');
    }
    if (loop.length !== 32) continue;
    const center = loop.reduce((s, p) => s.add(p), new Vector3()).divideScalar(loop.length);
    const radii = loop.map(p => p.distanceTo(center));
    const r = mean(radii);
    if (radii.every(rad => Math.abs(rad - r) < 0.01)) {
      circles3D.push({ center, r });
    }
  }
  assert.equal(circles3D.length, part.cutCircles.length, `${part.id} 3D hole count mismatch with 2D cutCircles`);
  for (const { center, r } of circles3D) {
    if (r > 1.55) continue;
    holes.push({ id: part.id, center, normal: sheet.normal, r });
  }
}

function checkRivetedHoles(holes, thickness) {
  const gaps = [], used = new Set();
  for (let i = 0; i < holes.length; i++) {
    if (used.has(i)) continue;
    const a = holes[i];
    let bestJ = -1, bestLat = Infinity, bestGap = Infinity;
    for (let j = i + 1; j < holes.length; j++) {
      if (used.has(j) || holes[j].id === a.id) continue;
      const b = holes[j];
      const nB = b.normal.dot(a.normal) >= 0 ? b.normal : b.normal.clone().negate();
      const axis = a.normal.clone().add(nB);
      if (axis.lengthSq() < 1e-6) continue;
      axis.normalize();
      const diff = delta(b.center, a.center);
      const axial = Math.abs(diff.dot(axis));
      const lateral = diff.clone().addScaledVector(axis, -diff.dot(axis)).length();
      if (lateral < 0.05 && axial < Math.max(thickness * 4.5, 16) && lateral < bestLat) {
        bestLat = lateral;
        bestGap = axial;
        bestJ = j;
      }
    }
    assert(bestJ >= 0, `${a.id} unmatched rivet hole (non-concentric)`);
    assert(Math.abs(a.r - holes[bestJ].r) < mmTolerance, `${a.id} ↔ ${holes[bestJ].id} hole radius mismatch`);
    used.add(i);
    used.add(bestJ);
    gaps.push(bestGap);
  }
  assert(gaps.length > 0, 'expected concentric riveted fish-scale hole pairs');
  return { count: gaps.length, meanGap: mean(gaps) };
}

const doubleSided = new MeshBasicMaterial({ side: DoubleSide });
function checkTongue(part, sheet, spine, thickness, slot) {
  const hole = part.cutHoles[0], rim = matchRim(sheet.edges, hole, part.id);
  const xs = hole.map(p => p.x), ys = hole.map(p => p.y);
  const width = Math.max(...xs) - Math.min(...xs), height = Math.max(...ys) - Math.min(...ys);
  assert(Math.abs(width - slot) < mmTolerance && height > width, part.id + ' mortise dimensions');
  const cx = Math.min(...xs) + width / 2, cy = Math.min(...ys) + height / 2;
  for (const p of hole) {
    const capY = Math.max(0, Math.abs(p.y - cy) - (height - width) / 2);
    assert(Math.abs(Math.hypot(p.x - cx, capY) - width / 2) < mmTolerance, part.id + ' capsule profile');
  }
  const center = rim.reduce((sum, p) => sum.add(p), new Vector3()).divideScalar(rim.length);
  const front = new Vector3();
  rim.forEach((p, i) => front.add(delta(p, center).cross(delta(rim[(i + 1) % rim.length], center))));
  front.normalize();
  if (front.dot(sheet.edges.get(rim[0].toArray().join(',')).front) < 0) front.negate();
  // From inside the stock at the hole center, find the first exit through
  // the tip and the first exit through the back of the same numbered spine.
  const mesh = new Mesh(spine.geometry, doubleSided);
  const exit = (direction, origin = center) => {
    const hit = new Raycaster(origin, direction).intersectObject(mesh, false)[0];
    assert(hit && hit.face.normal.dot(direction) > 0, part.id + ' hole center outside ' + spine.id);
    return hit.distance;
  };
  const exposure = exit(front) - thickness / 2;
  assert(exposure >= 2.5 - mmTolerance && exposure <= 4 + mmTolerance, part.id + ' tongue exposure ' + exposure);
  assert(exit(front.clone().negate()) > thickness / 2, part.id + ' tongue lacks backing');
  // Sample both rounded ends inside the hole, including the transition from
  // the flat tip to the shoulders. A rectangular peg has no such profile.
  const apex = ys.indexOf(Math.max(...ys));
  const along = delta(rim[apex], center).normalize();
  for (const sign of [-1, 1]) {
    const heights = new Set();
    for (let k = 1; k < 40; k++) {
      const origin = center.clone().addScaledVector(along, sign * height * k / 80);
      const hit = new Raycaster(origin, front).intersectObject(mesh, false)[0];
      if (hit && hit.face.normal.dot(front) > 0 && hit.distance > thickness / 2 &&
          hit.distance < thickness / 2 + exposure - 0.02) heights.add(hit.distance.toFixed(2));
    }
    assert(heights.size >= 2, part.id + ' missing rounded tongue shoulder');
  }
}
try {
  const { DEFAULT_DESIGN_STATE, SURFACE_PRESETS, WORKSHOP_RECIPES, INTERLOCKING_PATTERN_PRESETS } =
    await vite.ssrLoadModule('/src/data/presets.ts');
  const { runDesignPipeline } = await vite.ssrLoadModule('/src/engine/pipeline.ts');
  const { createSurfaceEvaluator } = await vite.ssrLoadModule('/src/engine/surfaces.ts');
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
    const { xRows: columns, zRows: rows } = out.interlockingGrid;
    const surface = createSurfaceEvaluator(state.surface);
    const { thickness } = state.material;
    const { type } = state.surface;
    const tilts = [], holes = [];
    const spines = new Map(out.parts3D.filter(p => /^S\d+$/.test(p.id)).map(p => [p.id, p]));
    const rivets = out.parts3D.filter(p => p.group === 'RIVET');
    if (baffle) {
      assert.equal(rivets.length, 1, 'staggeredBaffle missing batched SC-RIVETS hardware mesh');
      assert.equal(rivets[0].id, 'SC-RIVETS');
    } else {
      assert.equal(spines.size, columns);
    }
    const periodicU = type === 'mobius', periodicV = type === 'torus';
    const uPad = periodicU ? 0 : 0.04, vPad = periodicV ? 0 : 0.05;
    const du = periodicU ? 1 / columns : (1 - 2 * uPad) / (columns - 1);
    const dv = periodicV ? 1 / rows : (1 - 2 * vPad) / (rows - 1);
    for (const [i, p] of out.parts2D.entries()) {
      const mesh = out.parts3D[i];
      assert.equal(p.id, mesh.id);
      assert.equal(p.group, mesh.group);
      assert.equal(p.cutPolygons.length, 1, p.id);
      assert.deepEqual(p.engraveTexts.map(t => t.text), [p.id]);
      if (baffle) {
        const match = /^SC(\d+)-(\d+)$/.exec(p.id);
        assert(match, p.id);
        const row = Number(match[1]) - 1, col = Number(match[2]) - 1;
        assert.equal(p.group, row % 2 === 0 ? 'A' : 'B', p.id);
        const rivetCircles = p.cutCircles.filter(c => c.r <= 1.55);
        assert(rivetCircles.length >= 1, p.id + ' missing concentric rivet hole');
        assert(rivetCircles.every(c => c.r >= 1.0 && c.r <= 1.55), p.id + ' unexpected rivet hole radius');
        assert(p.scoreLines.length >= 1, p.id + ' missing alignment tick');
        const sheet = readSheet(mesh.geometry);
        readScaleHoles(p, sheet, holes);
        const u = uPad + (col + 0.5 * (row % 2)) * du;
        const v = vPad + row * dv;
        tilts.push(angle(sheet.normal, surface.samplePoint(u, v).normal));
      } else if (spines.has(p.id)) {
        assert.equal(p.group, 'A', p.id);
      } else {
        const match = /^W(\d+)-(\d+)$/.exec(p.id);
        assert(match, p.id);
        assert.equal(p.group, 'B', p.id);
        assert.equal(p.cutHoles.length, 1, p.id);
        assert(p.cutCircles.length >= 1 && p.cutCircles.every(c => c.r >= 1 && c.r <= 1.8), p.id);
        const row = Number(match[1]) - 1, col = 2 * (Number(match[2]) - 1) + row % 2;
        const u = type === 'mobius' ? col / columns : 0.08 + 0.84 * col / (columns - 1);
        const v = type === 'torus' ? (row + 0.5) / rows : 0.1 + 0.8 * row / (rows - 1);
        const surfaceNormal = surface.samplePoint(u, v).normal, sheet = readSheet(mesh.geometry);
        const tilt = angle(sheet.normal, surfaceNormal);
        assert(tilt < 50, p.id + ' weave tilt ' + tilt);
        tilts.push(tilt);
        checkTongue(p, sheet, spines.get('S' + (col + 1)), thickness, thickness + state.interlocking.kerfTolerance);
      }
      // Compare the actual neutral mesh against the laser outline, including the
      // 32-sided tessellation of DXF circles, to detect filled holes or missing skins.
      if (baffle || p.group === 'A') {
        const area = signedArea(p.cutPolygons[0]) + p.cutHoles.reduce((s, h) => s + signedArea(h), 0)
          - p.cutCircles.reduce((s, c) => s + 16 * Math.sin(Math.PI / 16) * c.r ** 2, 0);
        assert(Math.abs(sheetMoments(mesh.geometry).area - area) < Math.max(0.002, area * 1e-5), p.id);
      }
    }
    const expectedGroups = baffle ? ['A', 'B', 'RIVET'] : ['A', 'B'];
    assert.deepEqual(out.assemblySteps.map(s => s.partIds), expectedGroups.map(group =>
      out.parts3D.filter(p => p.group === group).map(p => p.id)));
    assert(mean(tilts) < 45, 'mean surface tilt ' + mean(tilts));
    if (baffle) {
      const { count, meanGap } = checkRivetedHoles(holes, thickness);
      console.log(type, 'mean scale tilt', mean(tilts).toFixed(1), 'deg,', count, 'concentric rivet pairs, mean stack gap', meanGap.toFixed(2), 'mm');
    }
  }

  async function checkExports(state, out) {
    for (let i = 0; i < out.nestedLayout.sheetCount; i++) {
      const sheet = out.nestedLayout.placements.filter(p => p.sheetIndex === i);
      const dxf = exportLayoutToDXF(out.nestedLayout, i), svg = exportLayoutToSVG(out.nestedLayout, i);
      assert(dxf.includes('$INSUNITS\r\n70\r\n4') && svg.includes('width="' + out.nestedLayout.bedWidth + 'mm"'));
      assert(!/NaN|Infinity/.test(dxf + svg));
      const scoreLayer = svg.match(/<g id="SCORE" stroke="#2563EB">([\s\S]*?)<\/g>/);
      assert(scoreLayer);
      assert.equal((scoreLayer[1].match(/<line /g) ?? []).length, sheet.reduce((s, { part }) => s + part.scoreLines.length, 0));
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

  const { askMaterialAgent, DEFAULT_DEEPSEEK_SETTINGS } = await vite.ssrLoadModule('/src/ai/deepseek.ts');
  const stability = runDesignPipeline(DEFAULT_DESIGN_STATE).stability;
  for (const [pattern, prompts] of [
    ['staggeredBaffle', ['鳞片', '鱼鳞', '鱼鳞铆接', '瓦片', '斜插', 'Shingle Scales', 'scale']],
    ['waveTenon', ['波浪编织', '编织穿榫', '龙骨穿榫', 'Wave Weave Tenon', 'wave-weave']],
  ]) {
    for (const prompt of prompts) {
      const result = await askMaterialAgent(prompt, DEFAULT_DESIGN_STATE, stability, [], DEFAULT_DEEPSEEK_SETTINGS);
      assert.equal(result.patch?.module, 'interlocking', prompt);
      assert.equal(result.patch?.interlocking?.pattern, pattern, prompt);
    }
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
    assert.equal(out.parts2D.length, out.parts3D.filter(p => p.group !== 'RIVET').length);
    await checkExports(state, out);
    if (pattern === 'waveTenon' || pattern === 'staggeredBaffle') {
      checkNewParts(state, out);
      state.surface.controlPoints[0].dy = 0.22;
      state.surface.controlPoints[1].dx = -0.14;
      state.surface.controlPoints[2].dz = 0.16;
      state.interlocking.lighteningHoles = false;
      const deformed = runDesignPipeline(state);
      checkOutput(deformed);
      checkNewParts(state, deformed);
      await checkExports(state, deformed);
      assert.notDeepEqual(deformed.parts3D[0].centroid, out.parts3D[0].centroid);
    }
    console.log(type, pattern, out.parts2D.length, 'parts,', out.nestedLayout.sheetCount, 'sheets');
  }
  // Keep the full workshop catalog covered by the pipeline and export checks below.
  const exampleCounts = {};
  for (const {module} of WORKSHOP_RECIPES) exampleCounts[module] = (exampleCounts[module] ?? 0) + 1;
  assert.deepEqual(exampleCounts, { selfLock:4, interlocking:2, kirigami:1, weaving:1,
    unitModel:2, pullCut:4, kerfBend:3, origami:4, ribbonArch:3 });
  assert.deepEqual(WORKSHOP_RECIPES.filter(recipe => recipe.module === 'pullCut')
    .map(({pullCut:c}) => c.assemblyMode === 'single' ? c.pattern : c.connectLayout).sort(),
    ['concentricCircle', 'rimPair', 'ring', 'spiralCut']);
  assert.deepEqual(WORKSHOP_RECIPES.filter(recipe => recipe.module === 'origami')
    .map(recipe => recipe.origami.pattern).sort(), ['cylindricalV', 'vFoldSpan', 'vFoldSpan', 'xFormSpan']);
  for (const recipe of WORKSHOP_RECIPES) {
    const out = runDesignPipeline(recipe);
    checkOutput(out);
    await checkExports(recipe, out);
    if (recipe.module === 'interlocking') checkNewParts(recipe, out);
    console.log(recipe.title, out.parts2D.length, 'parts,', out.nestedLayout.overflowParts.length, 'overflow');
  }
} finally {
  await vite.close();
}
