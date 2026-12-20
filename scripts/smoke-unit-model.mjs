import assert from 'node:assert/strict';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Box3, Triangle, Vector3 } from 'three';
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' });
try {
  const { DEFAULT_DESIGN_STATE: base, UNIT_MODEL_CONNECT_LAYOUTS, UNIT_MODEL_PRESETS, SURFACE_PRESETS } = await vite.ssrLoadModule('/src/data/presets.ts');
  const { runDesignPipeline } = await vite.ssrLoadModule('/src/engine/pipeline.ts');
  const { createSurfaceEvaluator } = await vite.ssrLoadModule('/src/engine/surfaces.ts');
  const { parseStlBuffer } = await vite.ssrLoadModule('/src/engine/unitModelImport.ts');
  const { findHingePairs, generateUnitModel, getOccupiedHingeEdges, hingeEdgeKey, planUnitColumnCopy,
    SNAP_UNIT_LIMIT } = await vite.ssrLoadModule('/src/engine/unitModel.ts');
  const { applyDesignPatch, askMaterialAgent } = await vite.ssrLoadModule('/src/ai/deepseek.ts');
  const { LeftControlRack } = await vite.ssrLoadModule('/src/components/LeftControlRack.tsx');
  const { useUnitModelTools } = await vite.ssrLoadModule('/src/components/UnitModelStage.tsx');
  const noop = () => {};
  let cases = 0;
  function check(unitModel, surface = base.surface, actions = []) {
    let state = applyDesignPatch(base, { module: 'unitModel', unitModel, surface });
    let output, info, tools, patch;
    function dispose() {
      output.baseSurfaceGeometry.dispose();
      output.parts3D.forEach(p => p.geometry.dispose());
    }
    function Rack() {
      // Replay clicks as consecutive renders of the same hook, keeping its local selection state.
      const [step, advance] = useState(0);
      output = runDesignPipeline(state);
      info = output.unitModelAssembly;
      tools = useUnitModelTools(state.unitModel, info, next => { patch = next; }, noop);
      if (step < actions.length) {
        actions[step](tools, info);
        if (patch) state = applyDesignPatch(state, { unitModel: patch });
        patch = undefined;
        dispose();
        advance(step + 1);
        return null;
      }
      return createElement(LeftControlRack, { state, output, unitTools: tools, viewport: {}, onPatchState: noop });
    }
    const html = renderToStaticMarkup(createElement(Rack));
    assert(html.includes('① 单元与连接') && html.includes('② 构成与组合'));
    assert.equal(html.includes('曲面形状与调形'), info.mode === 'surface');
    assert.equal(html.includes('导入 STL / STEP 单元模型'), info.mode === 'single');
    for (const label of ['单元旋转角度', '重置 0°', 'X 轴旋转', 'Y 轴旋转', 'Z 轴旋转', 'Y 平面快捷角']) {
      assert.equal(html.includes(label), info.mode !== 'connect', info.mode + ' ' + label);
    }
    if (info.mode === 'surface') assert.match(html, /min="0.5" max="1.8" step="0.01"[^>]+aria-label="单元尺度"/);
    assert.equal(html.includes('自由转动角'), info.mode === 'connect');
    const snap = info.mode === 'connect' && info.connectLayout === 'snap';
    const twoPoint = snap && tools.snapLinkMode === 'twoPoint';
    assert.equal(html.includes('新件端口'), snap && !twoPoint);
    assert.equal(html.includes('同位双点复制'), twoPoint);
    assert.equal(html.includes('+ 整列复制'), twoPoint);
    if (snap && !tools.pendingParentPort) assert(html.includes(info.unitCount + '/48'));
    if (twoPoint) {
      assert(!html.includes('倾角') && html.includes('新件默认转角') && html.includes('翻转朝向'));
      assert(html.includes('同侧 A') && html.includes('另一侧 B') && html.includes('撤销整列'));
      if (tools.canCopyColumn) assert(html.includes('+ 整列复制 (×' + tools.copyColumnCount + ' 件)'));
    }
    if (info.mode === 'connect' && info.connectLayout === 'hingeStrip') {
      assert(html.includes('整列复制（列数）') && html.includes('+ 复制一列'));
      assert.equal(html.includes('列间侧向转角'), state.unitModel.hingeCols > 1);
      assert.equal(html.includes('同侧复制方向'), state.unitModel.hingeCols > 1);
    }
    assert.equal(info.candidates.length > 0, info.mode === 'single');
    assert(info.candidates.every(p => p.unitId === 'M1'));
    assert(!html.includes('NaN'));
    const centers = output.parts3D.slice(0, info.unitCount).map(p => new Vector3(...p.centroid));
    if (info.joints.some(j => j.hingeGroupId) && state.unitModel.showPins) {
      assert(output.parts3D.some(p => p.id === 'M-PINS'));
    }
    dispose();
    cases++;
    return { tools, info, centers, html, config: state.unitModel, change(action) {
      patch = undefined;
      action(tools);
      return patch && applyDesignPatch(state, { unitModel: patch }).unitModel;
    } };
  }

  const single = check({ assemblyMode: 'single', targetSizeMm: 100 });
  const face = single.info.candidates.find(p => p.kind === 'face');
  const selected = single.change(t => t.toggleCandidate(face));
  assert.equal(selected.connectionPorts[0].id, 'P1');
  assert.deepEqual(check(selected).change(t => t.toggleCandidate(face)).connectionPorts, []);
  const custom = check(selected).change(t => t.addCustomPort([10, 20, -30], [0, 1, 0]));
  const port = custom.connectionPorts[1];
  assert.deepEqual(port.customPosition, [.1, .2, -.3]);
  assert.equal(port.customTangent[1], 0);
  assert.deepEqual(check({ ...custom, targetSizeMm: 150 }).info.ports[1].position, [15, 30, -45]);
  for (const { config } of SURFACE_PRESETS) {
    const { info } = check({ assemblyMode: 'surface', surfaceCols: 10, surfaceRows: 6 }, config);
    assert.equal(info.unitCount, 60);
  }
  const vec = p => new Vector3(...p);
  // A saddle tile with an off-center fifth vertex. Exercise the STL importer as well as the poses.
  const corners = ['-45 -9 -30', '-45 9 30', '45 -9 30', '45 9 -30'];
  const facets = corners.map((p, i) => ['facet normal 0 1 0', 'outer loop', 'vertex ' + p,
    'vertex ' + corners[(i + 1) % 4], 'vertex 3 4 1', 'endloop', 'endfacet'].join('\n'));
  const customMesh = parseStlBuffer('saddle.stl', new TextEncoder().encode(['solid tile', ...facets, 'endsolid tile'].join('\n')).buffer);
  const tile = { sourceMode: 'custom', customMesh, assemblyMode: 'single', connectorKind: 'point', targetSizeMm: 90 };
  const angles = { unitRotateX: 31, unitRotateY: -47, unitRotateZ: 23 };
  const xAxis = new Vector3(1, 0, 0), yAxis = new Vector3(0, 1, 0), zAxis = new Vector3(0, 0, 1);
  const rad = Math.PI / 180;
  const rotate = (v, r) => v.clone().applyAxisAngle(zAxis, (r.unitRotateZ ?? 0) * rad)
    .applyAxisAngle(xAxis, (r.unitRotateX ?? 0) * rad).applyAxisAngle(yAxis, (r.unitRotateY ?? 0) * rad);
  const near = (a, b, eps = 1e-4) => assert(a.distanceTo(b) < eps, a.toArray() + ' vs ' + b.toArray());
  const vertex = (g, i) => new Vector3().fromBufferAttribute(g.attributes.position, g.index.getX(i));
  function generate(unitModel, surface = base.surface, evaluator) {
    const result = generateUnitModel(applyDesignPatch(base, { module: 'unitModel', unitModel, surface }), evaluator);
    cases++;
    return { ...result, info: result.unitModelAssembly, g: result.parts3D[0].geometry,
      dispose: () => result.parts3D.forEach(p => p.geometry.dispose()) };
  }
  function diagonalPorts({ info, g }) {
    return [0, 6].map((i, k) => {
      const p = info.candidates.find(p => p.kind === 'point' && vec(p.position).distanceTo(vertex(g, i)) < 1e-5);
      return { id: 'P' + (k + 1), kind: p.kind, targetIndex: p.targetIndex };
    });
  }
  const original = generate(tile);
  assert.equal(original.info.sourceLabel, customMesh.name);
  assert.deepEqual(original.info.unitSizeMm, [90, 18, 60]);
  const diagonal = diagonalPorts(original);
  const rotated = generate({ ...tile, ...angles, connectionPorts: diagonal });
  const spun = Array.from({ length: original.g.index.count }, (_, i) => rotate(vertex(original.g, i), angles));
  const box = new Box3().setFromPoints(spun), offset = box.getCenter(new Vector3()).setY(box.min.y);
  spun.forEach((v, i) => near(vertex(rotated.g, i), v.sub(offset)));
  near(vec(rotated.parts3D[0].centroid), rotate(vec(original.parts3D[0].centroid), angles).sub(offset));
  near(vec(rotated.info.unitSizeMm), box.getSize(new Vector3()));
  near(rotated.g.boundingBox.getCenter(new Vector3()).setY(rotated.g.boundingBox.min.y), new Vector3());
  for (const p of [...rotated.info.candidates, ...rotated.info.ports]) {
    const ref = original.info.candidates.find(q => q.kind === p.kind && q.targetIndex === p.targetIndex);
    near(vec(p.position), rotate(vec(ref.position), angles).sub(offset));
    for (const key of ['normal', 'tangent']) near(vec(p[key]), rotate(vec(ref[key]), angles), 1e-8);
  }
  const triangle = g => new Triangle(vertex(g, 0), vertex(g, 1), vertex(g, 2));
  const hit = triangle(rotated.g);
  const picked = check({ ...tile, ...angles, connectionPorts: diagonal }).change(t =>
    t.addCustomPort(hit.getMidpoint(new Vector3()).toArray(), hit.getNormal(new Vector3()).toArray()));
  assert.deepEqual(picked.connectionPorts.slice(0, 2), diagonal);
  let maxPickErrorMm = 0;
  for (const pose of [angles, { unitRotateX: -64, unitRotateY: 90, unitRotateZ: -12 },
    { unitRotateX: 0, unitRotateY: 0, unitRotateZ: 0, targetSizeMm: 175 }]) {
    const test = generate({ ...picked, ...pose });
    const tri = triangle(test.g), anchor = test.info.ports[2];
    const error = tri.getMidpoint(new Vector3()).distanceTo(vec(anchor.position));
    assert(error < 1e-4, 'picked point drift ' + error);
    maxPickErrorMm = Math.max(maxPickErrorMm, error);
    near(vec(anchor.normal), tri.getNormal(new Vector3()));
    assert(Math.abs(vec(anchor.normal).dot(vec(anchor.tangent))) < 1e-8);
    test.dispose();
  }
  original.dispose();
  rotated.dispose();

  // Recover the tile axes from its two diagonals, independently of the selected ports.
  let surfaceUnits = 0, minSaddleY = 1;
  for (const { config } of SURFACE_PRESETS) {
    const evaluator = createSurfaceEvaluator(config);
    const grid = { ...tile, assemblyMode: 'surface', surfaceCols: 4, surfaceRows: 3, connectionPorts: diagonal };
    for (const pose of [{}, { unitRotateY: 45 }, { unitRotateY: 90 }, { unitRotateX: 30 }, angles,
      { orientation: 'zToY', unitRotateY: 45 }, { orientation: 'xToY', unitRotateZ: 20 }]) {
      const placed = generate({ ...grid, ...pose }, config, evaluator);
      const [sx,,sz] = placed.info.unitSizeMm;
      assert.equal(placed.info.unitCount, 12);
      assert(placed.info.jointCount > 0);
      const orient = v => pose.orientation === 'zToY' ? v.clone().applyAxisAngle(xAxis, -Math.PI / 2)
        : pose.orientation === 'xToY' ? v.clone().applyAxisAngle(zAxis, Math.PI / 2) : v;
      placed.parts3D.forEach(({ geometry }, k) => {
        const i = k % 4, j = Math.floor(k / 4), u = (i + .5) / 4, v = (j + .5) / 3;
        const { pos, du, normal } = evaluator.samplePoint(u, v);
        if (config.type === 'saddle') normal.negate();
        const U = du.normalize(), V = U.clone().cross(normal);
        const expected = axis => {
          const p = rotate(orient(axis), pose);
          return U.clone().multiplyScalar(p.x).addScaledVector(normal, p.y).addScaledVector(V, p.z);
        };
        const ac = vertex(geometry, 6).sub(vertex(geometry, 0)), bd = vertex(geometry, 9).sub(vertex(geometry, 3));
        const x = ac.clone().add(bd), z = ac.clone().sub(bd), y = z.clone().cross(x).normalize();
        const pitchU = pos.distanceTo(evaluator.pointAt(u + (i === 3 ? -.25 : .25), v));
        const pitchV = pos.distanceTo(evaluator.pointAt(u, v + (j === 2 ? -1 : 1) / 3));
        assert(Math.abs(x.length() / 180 - Math.min(pitchU / sx, pitchV / sz)) < 1e-5);
        near(x.normalize(), expected(xAxis));
        near(y, expected(yAxis));
        near(z.normalize(), expected(zAxis));
        if (config.type === 'saddle' && !pose.unitRotateX && !pose.orientation) minSaddleY = Math.min(minSaddleY, y.y);
        surfaceUnits++;
      });
      placed.dispose();
    }
  }
  assert(minSaddleY > 0);
  // At matching U/V pitch a planar 90 × 60 tile must touch both neighbors, even with diagonal ports.
  const flatMesh = { ...customMesh, origSizeMm: [90, 0, 60], positions: customMesh.positions.map((n, i) => i % 3 === 1 ? 0 : n) };
  const flat = { ...tile, customMesh: flatMesh, assemblyMode: 'surface', surfaceCols: 3, surfaceRows: 2 };
  const saddle = SURFACE_PRESETS.find(p => p.type === 'saddle').config;
  const pointAt = (u, v) => new Vector3(270 * u, 0, 120 * v);
  const plane = { pointAt, samplePoint: (u, v) => ({ pos: pointAt(u, v), du: xAxis, normal: new Vector3(0, -1, 0) }) };
  const flatUnit = generate({ ...flat, assemblyMode: 'single' });
  const flatPorts = diagonalPorts(flatUnit);
  flatUnit.dispose();
  const fit = generate({ ...flat, connectionPorts: flatPorts }, saddle, plane);
  const corner = (unit, index) => vertex(fit.parts3D[unit].geometry, index * 3);
  const seamErrors = [];
  for (let i = 0; i < 6; i++) {
    if (i % 3 < 2) seamErrors.push(corner(i, 3).distanceTo(corner(i + 1, 0)), corner(i, 2).distanceTo(corner(i + 1, 1)));
    if (i < 3) seamErrors.push(corner(i, 1).distanceTo(corner(i + 3, 0)), corner(i, 2).distanceTo(corner(i + 3, 3)));
  }
  const flatSeamMm = Math.max(...seamErrors);
  assert(flatSeamMm < 1e-5);
  assert.equal(fit.info.jointCount, 7);
  fit.dispose();
  for (const surfaceUnitScale of [.5, 1.8]) {
    const scaled = generate({ ...flat, surfaceUnitScale }, saddle, plane);
    near(scaled.g.boundingBox.getSize(new Vector3()), new Vector3(90, 0, 60).multiplyScalar(surfaceUnitScale));
    scaled.dispose();
  }
  const connect = { assemblyMode: 'connect', connectorKind: 'point', pivotMotionDeg: 0 };
  const strip = { ...connect, connectLayout: 'hingeStrip', chainCount: 6, preset: 'archedShell' };
  function locked(info, count, flipped = []) {
    assert.equal(info.unitCount, count);
    assert.equal(info.jointCount, 2 * (count - 1));
    assert(info.maxGapMm < 1e-5, 'hinge gap ' + info.maxGapMm);
    assert.equal(getOccupiedHingeEdges(info.joints).size, 2 * (count - 1), 'each hinge occupies two distinct edges');
    const groups = new Set();
    for (let i = 0; i < info.joints.length; i += 2) {
      const a = info.joints[i], b = info.joints[i + 1];
      assert(a.hingeGroupId && !groups.has(a.hingeGroupId));
      groups.add(a.hingeGroupId);
      assert.equal(a.hingeGroupId, b.hingeGroupId);
      assert.equal(a.unitA, b.unitA);
      assert.equal(a.unitB, b.unitB);
      assert.notEqual(a.portA, b.portA);
      assert.deepEqual([a.portB, b.portB], flipped.includes(a.unitB) ? [a.portA, b.portA] : [b.portA, a.portA],
        'same-edge hinge on ' + a.unitB);
      assert.deepEqual(a.axis, b.axis);
      assert(vec(b.from).sub(vec(a.from)).normalize().distanceTo(vec(a.axis)) < 1e-8);
      for (const j of [a, b]) {
        assert(vec(j.from).distanceTo(vec(j.to)) < 1e-5);
        assert(info.ports.find(p => p.unitId === j.unitA && p.portId === j.portA)?.occupied);
        assert(info.ports.find(p => p.unitId === j.unitB && p.portId === j.portB)?.occupied);
        if (info.connectLayout === 'snap') assert.equal(j.childUnitId, j.unitB);
      }
    }
  }
  function distinct(centers) {
    centers.forEach((c, i) => {
      for (let j = 0; j < i; j++) assert(c.distanceTo(centers[j]) > 1e-5, 'overlap M' + (j + 1) + ' and M' + (i + 1));
    });
  }
  // An off-center mesh (tetArch) alternates its centroid offset on every half-turn.
  // Compare units with the same orientation and independently check the signed hinge axes.
  function direction({ centers, info }) {
    const step = centers[2].clone().sub(centers[0]);
    assert(step.length() > 1);
    const axis = vec(info.joints[0].axis);
    assert(Math.abs(step.normalize().dot(axis)) < 1e-5);
    for (let i = 3; i < centers.length; i++) {
      assert(centers[i].clone().sub(centers[i - 2]).normalize().distanceTo(step) < 1e-5);
    }
    return step;
  }
  function alternating(info, pairIndex = 0) {
    const root = info.ports.filter(p => p.unitId === 'M1');
    const { a1, a2, b1, b2 } = findHingePairs(root)[pairIndex];
    assert.equal(new Set([a1, a2, b1, b2]).size, 4);
    for (let i = 0; i < info.joints.length; i += 2) {
      const expected = i % 4 === 0 ? [a1, a2] : [b2, b1];
      assert.deepEqual([info.joints[i].portA, info.joints[i + 1].portA], expected.map(k => root[k].portId));
      assert(vec(info.joints[i].axis).distanceTo(vec(info.joints[0].axis)) < 1e-5, 'hinge axis reversed');
    }
  }
  assert.deepEqual(UNIT_MODEL_CONNECT_LAYOUTS.map(p => p.id), ['staggeredGrid', 'chain', 'ring', 'hingeStrip', 'snap']);
  assert.deepEqual(UNIT_MODEL_PRESETS.map(p => p.id).sort(), ['archedShell', 'octaPod', 'starBlock', 'tetArch']);
  for (const { id: preset } of UNIT_MODEL_PRESETS) {
    for (const { id, nameZh } of UNIT_MODEL_CONNECT_LAYOUTS) {
      const { info, html } = check({ ...connect, preset, connectLayout: id, pivotMotionDeg: 22 });
      assert(html.includes(nameZh));
      assert.equal(info.connectLayout, id);
      assert(info.maxGapMm < 1e-5, preset + ' ' + nameZh);
    }
    const straight = check({ ...strip, preset });
    locked(straight.info, 6);
    alternating(straight.info);
    assert(straight.html.includes('交替折扇') && straight.html.includes('同向弯卷') && straight.html.includes('铰接点对'));
    assert.equal(straight.info.hingePairLabels.length, 2);
    const other = check({ ...strip, preset, hingePairIndex: 1 });
    assert.equal(other.info.activeHingePairIndex, 1);
    locked(other.info, 6);
    alternating(other.info, 1);
    assert(Math.abs(direction(straight).dot(direction(other))) < 1e-5);
    assert(Math.abs(vec(straight.info.joints[0].axis).dot(vec(other.info.joints[0].axis))) < 1e-5);
    const folded = {};
    for (const hingeMode of ['curve', 'zigzag']) for (const pivotMotionDeg of [30, -45, 0]) {
      const result = check({ ...strip, preset, hingeMode, pivotMotionDeg });
      locked(result.info, 6);
      alternating(result.info);
      result.info.joints.forEach((j, i) => {
        const sign = hingeMode === 'zigzag' && i % 4 >= 2 ? -1 : 1;
        assert(Math.abs(j.angleDeg - sign * pivotMotionDeg) < 1e-8);
      });
      if (pivotMotionDeg === 0 && preset === 'archedShell') {
        assert(result.centers.every(c => Math.abs(c.y - result.centers[0].y) < 1e-4));
      }
      if (pivotMotionDeg === 30) folded[hingeMode] = result;
    }
    const reach = r => r.centers[5].clone().sub(r.centers[0]);
    assert(reach(folded.curve).distanceTo(reach(folded.zigzag)) > 1);
    assert(reach(folded.curve).distanceTo(reach(straight)) > 1);
  }
  const manual = [0, 1, 2, 3].map((targetIndex, i) => ({ id: 'P' + (i + 1), kind: 'point', targetIndex }));
  const two = manual.slice(0, 2), three = manual.slice(0, 3);
  function realSelection({ tools, config, html }, ports) {
    assert.deepEqual(config.connectionPorts, ports);
    assert.deepEqual(tools.realRoot.map(p => p.portId).sort(), ports.map(p => p.id).sort());
    assert(html.includes('· ' + ports.length + ' 个连接点 · 90 mm'));
    assert(!html.includes('4 个连接点') && !html.includes('当前连接位不足，已采用自动推荐'));
  }
  const grid = { ...connect, connectLayout: 'staggeredGrid', connectionPorts: two };
  const defaultGrid = check({ ...grid, connectionPorts: [] });
  assert.equal(defaultGrid.tools.realRoot.length, 4);
  assert(defaultGrid.html.includes('已采用自动推荐'));
  function scissor(config) {
    const result = check(config), { info, centers, tools } = result;
    const { gridRows: rows, gridCols: cols } = result.config, { connectionPorts } = config;
    realSelection(result, connectionPorts);
    assert.deepEqual(tools.root.map(p => p.targetIndex), connectionPorts.map(p => p.targetIndex));
    assert.equal(info.unitCount, rows * cols);
    assert.equal(info.jointCount, rows * (cols - 1) + cols * (rows - 1));
    assert(info.maxGapMm < 1e-5);
    distinct(centers);
    // Grid gapMm measures horizontal error only. Check all three coordinates.
    for (const j of info.joints) {
      near(vec(j.from), vec(j.to), 1e-5);
      const k = Number(j.unitB.slice(1)) - 1, row = Math.floor(k / cols), col = k % cols;
      const vertical = k + 1 - Number(j.unitA.slice(1)) === cols;
      const pin = (row + col) % 2 ? 'P2' : 'P1';
      assert.deepEqual([j.portA, j.portB], vertical ? [pin, pin] : ['P2', 'P1']);
    }
    return result;
  }
  for (const [gridRows, gridCols] of [[2, 3], [3, 4]]) {
    const cfg = { ...grid, gridRows, gridCols };
    const low = scissor({ ...cfg, pivotMotionDeg: 22 }), high = scissor({ ...cfg, pivotMotionDeg: 45 });
    assert(low.centers[0].distanceTo(high.centers[0]) > 1);
  }
  scissor({ ...grid, connectionPorts: three, pivotMotionDeg: 22 });
  assert.match(scissor(grid).info.warning, /实际转角限制为 15\.0°/);
  const pickedGrid = check({ ...grid, assemblyMode: 'single', connectionPorts: [] }, undefined, [
    t => t.addCustomPort([-45, 0, -18], [-1, 0, 0]), t => t.addCustomPort([45, 0, 26], [1, 0, 0]),
    t => t.setCompose('connect'),
  ]);
  assert(pickedGrid.tools.root.every(p => p.isCustom));
  scissor({ ...pickedGrid.config, pivotMotionDeg: 45 });
  scissor({ ...pickedGrid.config, ...angles, pivotMotionDeg: 22 });
  scissor({ ...pickedGrid.config, unitRotateZ: .00005, pivotMotionDeg: 22 });
  const backwards = scissor({ ...grid, connectionPorts: two.map((p, i) => ({ ...p, targetIndex: 1 - i })) });
  assert(backwards.centers.every(c => c.y > 0));
  for (const { config } of SURFACE_PRESETS) {
    const result = check({ ...grid, assemblyMode: 'surface', surfaceCols: 5, surfaceRows: 3 }, config);
    realSelection(result, two);
    assert.equal(result.info.unitCount, 15);
    assert.equal(result.info.ports.length, 30);
  }
  for (const cfg of [{ assemblyMode: 'single', connectLayout: 'snap' }, { connectLayout: 'chain' }, { connectLayout: 'ring' }]) {
    assert(!check({ ...grid, ...cfg }).info.ports.some(p => p.isDerived));
  }
  const twoStrip = { ...strip, connectionPorts: two, hingeCols: 3, hingeColAngleDeg: 25 };
  for (const hingeMode of ['curve', 'zigzag']) for (const hingeColSide of [1, -1]) {
    const result = check({ ...twoStrip, hingeMode, hingeColSide, pivotMotionDeg: 18 });
    realSelection(result, two);
    locked(result.info, 18);
    distinct(result.centers);
    assert.equal(result.info.warning, undefined);
    assert.deepEqual(result.info.joints.slice(0, 4).map(j => j.portA), ['P1', 'P2', 'P10', 'P9']);
    assert(result.info.joints.slice(10).every(j => j.angleDeg === 25));
  }
  for (const hingeColAngleDeg of [-120, 120]) {
    const result = check({ ...twoStrip, hingeColAngleDeg, chainCount: 12, hingeCols: 6 });
    locked(result.info, 72);
    assert.equal(result.info.warning, undefined);
  }
  const middle = y => two.map((p, i) => ({ ...p, targetIndex: -1, customPosition: [i - .5, y, 0] }));
  for (const connectionPorts of [middle(0), middle(.225), three]) {
    const result = check({ ...strip, connectionPorts, chainCount: 4, hingeCols: 2 });
    realSelection(result, connectionPorts);
    locked(result.info, 8);
    distinct(result.centers);
    assert.equal(result.info.warning, undefined);
    assert(result.tools.root.filter(p => p.isDerived).every(p => p.targetIndex === -1));
  }
  // A seam through the middle of a flat sheet must use its in-plane extent.
  const planar = generate({ ...flat, ...strip, sourceMode: 'custom', connectionPorts: middle(0), chainCount: 4, hingeCols: 2 });
  locked(planar.info, 8);
  distinct(planar.parts3D.slice(0, 8).map(p => vec(p.centroid)));
  planar.dispose();
  for (const cfg of [grid, strip]) for (const offset of [0, .000001]) {
    const tooClose = middle(0);
    tooClose[1].customPosition[0] = -.5 + offset;
    const { info } = check({ ...cfg, connectionPorts: tooClose });
    assert.equal(info.unitCount, 1);
    assert.match(info.warning, /间距过小/);
  }
  const snapConfig = { ...connect, preset: 'archedShell', connectLayout: 'snap', connectionPorts: manual };
  const enable = t => t.setSnapLinkMode('twoPoint');
  const pickFirst = t => {
    assert.equal(t.snapLinkMode, 'twoPoint');
    const [pair] = findHingePairs(t.root);
    t.attach(t.root[pair.a1]);
  };
  const pending = check(snapConfig, undefined, [enable, pickFirst]);
  assert.deepEqual(pending.tools.pendingParentPort, { unitId: 'M1', portId: 'P2' });
  assert(pending.html.includes('已选第 1 点') && pending.html.includes('取消') && !pending.html.includes('倾角'));
  assert(pending.html.includes('同位双点复制') && !pending.html.includes('新件端口 1'));
  const clicked = check(snapConfig, undefined, [enable, pickFirst, pickFirst, t => {
    assert.equal(t.pendingParentPort, null);
    pickFirst(t);
  }, t => t.attach(t.root[3])]);
  locked(clicked.info, 2);
  assert.equal(clicked.tools.pendingParentPort, null);
  assert.equal(clicked.tools.selectedId, 'M2');
  assert(clicked.html.includes('M2 双点铰接转角') && clicked.html.includes('+ 双点延伸') && clicked.html.includes('整列复制'));
  const [unit] = clicked.config.snappedUnits;
  const rotatedStrip = check({ ...strip, ...angles, pivotMotionDeg: 36 });
  const rotatedSnap = check({ ...clicked.config, ...angles, pivotMotionDeg: -27 });
  locked(rotatedStrip.info, 6);
  locked(rotatedSnap.info, 2);
  assert.deepEqual(rotatedSnap.config.connectionPorts, clicked.config.connectionPorts);
  assert.deepEqual(rotatedSnap.config.snappedUnits, clicked.config.snappedUnits);
  const maxHingeGapMm = Math.max(rotatedStrip.info.maxGapMm, rotatedSnap.info.maxGapMm);
  // Same-point docking: clicking P2 & P4 uses P4 & P2 (same two points, upright), NOT P1 & P3.
  assert.deepEqual([unit.parentPortId, unit.parentPortId2, unit.childPortId, unit.childPortId2], ['P2', 'P4', 'P4', 'P2']);
  assert(Math.abs(clicked.centers[0].y - clicked.centers[1].y) < 1e-4, 'upright same-edge copy preserves height');
  // Clicking any other boundary edge (P1·P2, P3·P4, P1·P3) also uses those exact same two points with 0mm gap.
  for (const [i, j] of [[0, 1], [2, 3], [0, 2]]) {
    const res = check(snapConfig, undefined, [enable, t => t.attach(t.root[i]), t => t.attach(t.root[j])]);
    locked(res.info, 2);
    const [u] = res.config.snappedUnits;
    assert.deepEqual([u.parentPortId, u.parentPortId2, u.childPortId, u.childPortId2],
      [res.tools.root[i].portId, res.tools.root[j].portId, res.tools.root[j].portId, res.tools.root[i].portId]);
    assert(Math.abs(res.centers[0].y - res.centers[1].y) < 1e-4);
  }
  const relative = r => r.centers[1].clone().sub(vec(r.info.joints[0].from));
  for (const rollDeg of [0, 45, -60]) {
    const result = check({ ...snapConfig, snappedUnits: [{ ...unit, rollDeg }] });
    locked(result.info, 2);
    const expected = relative(clicked).applyAxisAngle(vec(clicked.info.joints[0].axis), rollDeg * Math.PI / 180);
    assert(expected.distanceTo(relative(result)) < 1e-5);
    if (rollDeg) assert(relative(clicked).distanceTo(relative(result)) > 1);
  }
  const flipped = check({ ...snapConfig, snappedUnits: [{ ...unit, flip: true }] });
  locked(flipped.info, 2, ['M2']);
  assert.equal(flipped.info.joints[0].portB, unit.childPortId2);
  const childAxis = r => {
    const ports = r.info.ports.filter(p => p.unitId === 'M2');
    return vec(ports[3].position).sub(vec(ports[1].position)).normalize();
  };
  assert(childAxis(clicked).dot(childAxis(flipped)) < -.99999);
  for (const { id: preset } of UNIT_MODEL_PRESETS) for (const connectorKind of ['point', 'face']) {
    const extended = check({ ...snapConfig, preset, connectorKind, connectionPorts: [] }, undefined,
      [enable, t => t.attach(), t => t.attach(), t => t.attach()]);
    locked(extended.info, 4);
    assert.deepEqual(extended.config.snappedUnits.map(u => u.parentId), ['M1', 'M2', 'M3']);
    assert(extended.config.snappedUnits.every(u => u.childPortId === u.parentPortId2 && u.childPortId2 === u.parentPortId));
    assert.deepEqual(extended.change(t => t.removePort(extended.config.snappedUnits[0].childPortId2)).snappedUnits, []);
  }
  // Snap column copy: 3-unit column -> C2 (6) -> C3 (9) -> opposite side C4 (12), setColumnRoll, undoColumn.
  const colCopied = check(snapConfig, undefined, [
    enable,
    t => t.attach(),
    t => t.attach(),
    t => { assert.equal(t.canCopyColumn, true); assert.equal(t.copyColumnCount, 3); t.copyColumn(); },
    t => { assert.equal(t.copyColumnCount, 3); t.copyColumn(); },
    t => t.setColSide(-1),
    t => { assert.equal(t.copyColumnCount, 3); t.copyColumn(); },
  ]);
  locked(colCopied.info, 12);
  assert.deepEqual(colCopied.tools.columnGroups, ['C2', 'C3', 'C4']);
  for (let i = 0; i < colCopied.centers.length; i++) for (let j = i + 1; j < colCopied.centers.length; j++) {
    assert(colCopied.centers[i].distanceTo(colCopied.centers[j]) > 20, `overlap between unit ${i} and ${j}`);
  }
  const rolledCol = check(colCopied.config, undefined, [enable, t => t.setColumnRoll('C2', 25)]);
  assert(rolledCol.config.snappedUnits.filter(u => u.colGroup === 'C2').every(u => u.rollDeg === 25));
  locked(rolledCol.info, 12);
  const undoneCol = check(rolledCol.config, undefined, [enable, t => t.undoColumn()]);
  locked(undoneCol.info, 9);
  assert.deepEqual(undoneCol.tools.columnGroups, ['C2', 'C3']);

  // hingeStrip multi-column copy: 4 rows x 3 cols = 12 units on both sides with 0mm gap.
  const multiA = check({ ...strip, chainCount: 4, hingeCols: 3, hingeColAngleDeg: 25, hingeColSide: 1 });
  const multiB = check({ ...strip, chainCount: 4, hingeCols: 3, hingeColAngleDeg: 25, hingeColSide: -1 });
  for (const r of [multiA, multiB]) {
    locked(r.info, 12);
    for (let i = 0; i < r.centers.length; i++) for (let j = i + 1; j < r.centers.length; j++) {
      assert(r.centers[i].distanceTo(r.centers[j]) > 20);
    }
  }
  const lateralA = multiA.centers[4].clone().sub(multiA.centers[0]);
  const lateralB = multiB.centers[4].clone().sub(multiB.centers[0]);
  assert(lateralA.clone().setY(0).dot(lateralB.clone().setY(0)) < -100);

  // Asymmetric 4-port unit (unequal opposite edges): same-point docking achieves 0mm gap.
  const asymPorts = [
    { id: 'P1', kind: 'point', targetIndex: -1, customPosition: [-.5, 0, -.3], customNormal: [-1, 0, 0] },
    { id: 'P2', kind: 'point', targetIndex: -1, customPosition: [.5, 0, -.5], customNormal: [1, 0, 0] },
    { id: 'P3', kind: 'point', targetIndex: -1, customPosition: [-.5, 0, .3], customNormal: [-1, 0, 0] },
    { id: 'P4', kind: 'point', targetIndex: -1, customPosition: [.5, 0, .5], customNormal: [1, 0, 0] },
  ];
  const asym = check({ ...strip, connectionPorts: asymPorts, chainCount: 5, hingeCols: 2 });
  locked(asym.info, 10);

  const switched = check(clicked.config, undefined, [enable, t => t.attach(t.root[0]), (t, info) => {
    assert.equal(t.pendingParentPort.unitId, 'M1');
    t.attach(info.ports.find(p => p.unitId === 'M2' && !p.occupied));
  }]);
  assert.equal(switched.tools.pendingParentPort.unitId, 'M2');
  assert.equal(switched.info.unitCount, 2);
  const singlePort = check({ ...snapConfig, connectionPorts: manual.slice(0, 1) }, undefined, [enable]);
  assert.equal(singlePort.tools.snapLinkMode, 'single');
  const twoSnap = { ...snapConfig, connectionPorts: two };
  const attach = t => { assert(t.canAttach); t.attach(); };
  const singles = check(twoSnap, undefined, [attach, attach, attach, attach]);
  realSelection(singles, two);
  assert.equal(singles.info.unitCount, 5);
  assert(singles.info.maxGapMm < 1e-5);
  assert(singles.info.joints.every(j => ['P1', 'P2'].includes(j.portA) && ['P1', 'P2'].includes(j.portB)));
  const dropdown = singles.html.match(/新件端口[\s\S]*?<\/select>/)[0];
  assert.deepEqual([...dropdown.matchAll(/<option[^>]*value="(P\d+)"/g)].map(m => m[1]), ['P1', 'P2']);
  assert.equal(singles.change(t => t.attach(t.root[2])), undefined);
  const extended = check(twoSnap, undefined, [enable, attach, attach, attach]);
  realSelection(extended, two);
  locked(extended.info, 4);
  distinct(extended.centers);
  assert.equal(extended.tools.canAttach, true);
  assert.deepEqual(extended.tools.root.filter(p => p.isDerived).map(p => p.portId), ['P9', 'P10']);
  assert.deepEqual(extended.config.snappedUnits.map(u => u.parentId), ['M1', 'M2', 'M3']);
  assert.deepEqual(extended.info.joints.slice(0, 4).map(j => j.portA), ['P1', 'P2', 'P10', 'P9']);
  const copyFour = t => { assert(t.canCopyColumn); assert.equal(t.copyColumnCount, 4); t.copyColumn(); };
  const copied = check(extended.config, undefined, [
    enable, copyFour, (t, info) => { locked(info, 8); copyFour(t); },
    (t, info) => { locked(info, 12); t.setColSide(-1); }, copyFour,
  ]);
  realSelection(copied, two);
  locked(copied.info, 16);
  distinct(copied.centers);
  assert.deepEqual(copied.tools.columnGroups, ['C2', 'C3', 'C4']);
  const rolled = check(copied.config, undefined, [enable, t => t.setColumnRoll('C2', -35)]);
  locked(rolled.info, 16);
  assert(rolled.config.snappedUnits.filter(u => u.colGroup === 'C2').every(u => u.rollDeg === -35));
  const undone = check(rolled.config, undefined, [enable, t => t.undoColumn()]);
  locked(undone.info, 12);
  assert.deepEqual(undone.tools.columnGroups, ['C2', 'C3']);
  const removed = check(undone.config, undefined, [enable, t => t.removeUnit('M4')]);
  locked(removed.info, 9);
  assert.equal(removed.tools.columnGroups.length, 2);
  const editor = check({ ...removed.config, assemblyMode: 'single' });
  assert.equal(editor.tools.root.length, 2);
  assert.deepEqual(editor.change(t => t.setPorts(two)).snappedUnits, removed.config.snappedUnits);
  assert.deepEqual(editor.change(t => t.setPorts(three)).snappedUnits.map(u => u.id), ['M2']);
  assert.deepEqual(editor.change(t => t.removePort('P2')).snappedUnits, []);
  assert.deepEqual(editor.change(t => t.setPorts([])).snappedUnits, []);
  assert.deepEqual(editor.change(t => t.setPorts(two, true)).snappedUnits, []);
  // Click the real seam, then its generated opposite edge on M2.
  const click = (id, port) => (t, info) => t.attach(info.ports.find(p => p.unitId === id && p.portId === port));
  for (const flip of [false, true]) {
    const result = check(twoSnap, undefined, [enable, t => t.setFlip(flip), click('M1', 'P1'), click('M1', 'P2'),
      click('M2', 'P9'), click('M2', 'P10')]);
    locked(result.info, 3, flip ? ['M2', 'M3'] : []);
    distinct(result.centers);
    assert.deepEqual(result.info.joints.map(j => j.portA), ['P1', 'P2', 'P9', 'P10']);
    assert.equal(result.tools.copyColumnCount, 3);
  }
  const originalMid = check({ ...twoSnap, connectionPorts: middle(.225), assemblyMode: 'single' });
  const midSnap = check({ ...twoSnap, connectionPorts: middle(.225) }, undefined, [enable, attach, attach]);
  locked(midSnap.info, 3);
  assert.equal(midSnap.tools.copyColumnCount, 3);
  for (const [i, p] of midSnap.tools.realRoot.entries()) {
    near(vec(p.position).sub(midSnap.centers[0]), vec(originalMid.tools.root[i].position).sub(originalMid.centers[0]));
  }
  const vertical = check({ ...extended.config, unitRotateZ: 90, pivotMotionDeg: 22 }, undefined,
    [enable, copyFour, t => t.setColSide(-1), copyFour]);
  locked(vertical.info, 12);
  distinct(vertical.centers);
  const specialIds = two.map((p, i) => ({ ...p, id: 'P' + (9 + i) }));
  const extra = check({ ...twoSnap, connectionPorts: specialIds }, undefined, [enable, attach, attach]);
  locked(extra.info, 3);
  assert.deepEqual(extra.tools.root.map(p => p.portId), ['P9', 'P10', 'P11', 'P12']);
  const duplicate = { ...extended.config.snappedUnits[1], id: 'M5' };
  const sanitized = applyDesignPatch(base, { unitModel: { ...extended.config,
    snappedUnits: [...extended.config.snappedUnits, duplicate] } });
  assert.deepEqual(sanitized.unitModel.snappedUnits, extended.config.snappedUnits);
  let full = extended;
  while (full.info.unitCount < SNAP_UNIT_LIMIT) {
    const n = Math.min(12, SNAP_UNIT_LIMIT - full.info.unitCount);
    const count = full.info.unitCount + n;
    full = check(full.config, undefined, [enable, ...Array(n).fill(attach)]);
    locked(full.info, count);
  }
  distinct(full.centers);
  assert.equal(full.tools.canAttach, false);
  assert.equal(full.tools.canCopyColumn, false);
  const mismatch = check({ ...snapConfig, snappedUnits: [
    { ...unit, childPortId: 'P1', childPortId2: 'P2' },
    { ...unit, id: 'M3', parentId: 'M2', parentPortId: 'P3', parentPortId2: 'P4', childPortId: 'P1', childPortId2: 'P2' },
  ] });
  assert.equal(mismatch.info.jointCount, 4);
  assert.equal(mismatch.info.warning.match(/沿铰轴居中对齐/g).length, 1);
  const [left, right] = mismatch.info.joints;
  assert(left.gapMm > .5 && Math.abs(left.gapMm - right.gapMm) < 1e-5);
  assert(vec(left.from).add(vec(right.from)).distanceTo(vec(left.to).add(vec(right.to))) < 1e-5);
  for (const pivotMotionDeg of [-120, 120]) {
    const model = { ...clicked.config, ...strip, hingeMode: 'zigzag', hingePairIndex: 1, pivotMotionDeg };
    const { config, info } = check(model);
    assert.equal(config.hingeMode, 'zigzag');
    assert.equal(config.hingePairIndex, 1);
    assert.equal(config.pivotMotionDeg, pivotMotionDeg);
    assert.equal(info.pivotMotionDeg, pivotMotionDeg);
    assert.deepEqual(config.snappedUnits, [unit]);
    assert.equal(check({ ...config, connectLayout: 'snap' }).info.pivotMotionDeg, Math.sign(pivotMotionDeg) * 65);
  }
  for (const bad of [{ childPortId2: undefined }, { parentPortId2: 'P2' }, { childPortId2: 'P4' }, { parentPortId2: 'bad' }]) {
    assert.deepEqual(applyDesignPatch(base, { unitModel: { snappedUnits: [{ ...unit, ...bad }] } }).unitModel.snappedUnits, []);
  }
  // Edge-level occupancy: duplicating exact occupied edge on M2 (P2·P4 or P4·P2) is rejected,
  // while an adjacent perpendicular edge sharing a corner pin (P3·P4 on M1) is allowed!
  const dupEdge = { ...unit, id: 'M3', parentId: 'M2', parentPortId: 'P2', parentPortId2: 'P4', childPortId: 'P4', childPortId2: 'P2' };
  assert.deepEqual(applyDesignPatch(base, { unitModel: { snappedUnits: [unit, dupEdge] } }).unitModel.snappedUnits, [unit]);
  const adjEdge = { id: 'M3', parentId: 'M1', parentPortId: 'P3', parentPortId2: 'P4', childPortId: 'P4', childPortId2: 'P3', rollDeg: 0, tiltDeg: 0, flip: false };
  const adjRes = check({ ...snapConfig, snappedUnits: [unit, adjEdge] });
  locked(adjRes.info, 3);
  for (const [prompt, mode] of [['两点铰接延伸，同向弯卷', 'curve'], ['双点交替折扇', 'zigzag']]) {
    const { patch } = await askMaterialAgent(prompt + '，折角 -110°', base, {}, [], { mode: 'passcode', passcode: '' });
    assert.equal(patch.module, 'unitModel');
    assert.equal(patch.unitModel.connectLayout, 'hingeStrip');
    assert.equal(patch.unitModel.hingeMode, mode);
    assert.equal(patch.unitModel.connectorKind, 'point');
    assert.equal(patch.unitModel.pivotMotionDeg, -110);
  }
  const colPrompt = await askMaterialAgent('双点铰接延伸整列复制 3 列', base, {}, [], { mode: 'passcode', passcode: '' });
  assert.equal(colPrompt.patch.unitModel.connectLayout, 'hingeStrip');
  assert.equal(colPrompt.patch.unitModel.hingeCols, 3);
  for (const sign of [-1, 1]) {
    const value = sign * 300;
    const { unitModel: clamped } = applyDesignPatch(base, { unitModel: {
      unitRotateX: value, unitRotateY: value, unitRotateZ: value, surfaceUnitScale: value,
    } });
    assert.deepEqual([clamped.unitRotateX, clamped.unitRotateY, clamped.unitRotateZ], Array(3).fill(sign * 180));
    assert.equal(clamped.surfaceUnitScale, sign > 0 ? 1.8 : .5);
  }
  const offline = (prompt, state) => askMaterialAgent(prompt, state, {}, [], { mode: 'passcode', passcode: '' });
  for (const assemblyMode of ['single', 'surface', 'connect']) {
    const state = applyDesignPatch(base, { module: 'unitModel', unitModel: { ...rotatedSnap.config, assemblyMode } });
    for (const [prompt, expected] of [
      ['绕X轴旋转 -220°，绕 y 轴旋转 +45 度，绕Z轴旋转 200°', { unitRotateX: -180, unitRotateY: 45, unitRotateZ: 180 }],
      ['单元旋转 -90°', { unitRotateY: -90 }],
      ['单件绕Z轴旋转 30°', { unitRotateZ: 30 }],
      ['重置旋转', { unitRotateX: 0, unitRotateY: 0, unitRotateZ: 0 }],
    ]) {
      const { patch, engineSource } = await offline(prompt, state);
      assert.equal(engineSource, 'local');
      assert.deepEqual(patch.unitModel, expected);
      assert.deepEqual(applyDesignPatch(state, patch).unitModel, { ...state.unitModel, ...expected });
    }
    const mixed = await offline('绕X轴旋转 25°，联动 -40°', state);
    assert.deepEqual(mixed.patch.unitModel, { unitRotateX: 25, pivotMotionDeg: -40 });
  }
  // Coincident ports alone cannot distinguish external docking from same-side docking.
  for (const connectorKind of ['point', 'face']) {
    const root = check({ preset: 'octaPod', assemblyMode: 'connect', connectLayout: 'snap', connectorKind });
    const attached = root.change(t => t.attach(root.tools.root[1]));
    for (const flip of [false, true]) {
      const { info } = check({ ...attached, snappedUnits: [{ ...attached.snappedUnits[0], tiltDeg: 0, flip }] });
      const [joint] = info.joints;
      const normal = (unit, port) => info.ports.find(p => p.unitId === unit && p.portId === port).normal;
      const a = normal(joint.unitA, joint.portA), b = normal(joint.unitB, joint.portB);
      const dot = a.reduce((sum, x, i) => sum + x * b[i], 0);
      assert(Math.abs(dot - (flip ? 1 : -1)) < 1e-8, `${connectorKind} flip=${flip} dot=${dot}`);
      assert(info.maxGapMm < 1e-5);
    }
  }
  let snap = check({ assemblyMode: 'connect', connectLayout: 'snap', connectorKind: 'point' });
  const first = snap.tools.root[1];
  snap = check(snap.change(t => t.attach(first)));
  assert.equal(snap.info.joints[0].childUnitId, 'M2');
  assert.equal(snap.change(t => t.attach(first)), undefined, 'occupied parent port');
  while (snap.info.unitCount < 48) {
    const count = snap.info.unitCount;
    snap = check(snap.change(t => t.attach()));
    assert.equal(snap.info.unitCount, count + 1);
    assert(snap.info.maxGapMm < 1e-5);
  }
  assert.equal(snap.tools.canAttach, false);
  assert.equal(snap.change(t => t.attach()), undefined);
  assert.deepEqual(snap.change(t => t.removeUnit('M2')).snappedUnits, []);
  console.log('PASS unitModel rack SSR, hinge kinematics, same-point snap and column copy', { cases, surfaces: 3, layouts: 5, presets: 4, snapLimit: 48 });
  console.log('PASS unit rotation, surface frames and offline commands', { surfaceUnits, minSaddleY, flatSeamMm, maxPickErrorMm, maxHingeGapMm });
} finally {
  await vite.close();
}
