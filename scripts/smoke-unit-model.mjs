import assert from 'node:assert/strict';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Vector3 } from 'three';
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' });
try {
  const { DEFAULT_DESIGN_STATE: base, UNIT_MODEL_CONNECT_LAYOUTS, UNIT_MODEL_PRESETS, SURFACE_PRESETS } = await vite.ssrLoadModule('/src/data/presets.ts');
  const { runDesignPipeline } = await vite.ssrLoadModule('/src/engine/pipeline.ts');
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
  for (const n of [2, 3]) {
    const result = check({ ...strip, connectionPorts: manual.slice(0, n), hingeCols: 2 });
    locked(result.info, 2);
    assert.match(result.info.warning, /增设至 4 个连接点/);
    assert.match(result.info.warning, /不足以向该侧整列复制/);
    assert(result.centers[0].distanceTo(result.centers[1]) > 1);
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
  const full = check({ ...snapConfig, connectionPorts: manual.slice(0, 2) }, undefined, [enable, t => t.attach()]);
  locked(full.info, 2);
  assert.equal(full.tools.canAttach, false);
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
} finally {
  await vite.close();
}
