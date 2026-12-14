import assert from 'node:assert/strict';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Vector3 } from 'three';
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' });
try {
  const { DEFAULT_DESIGN_STATE: base, UNIT_MODEL_CONNECT_LAYOUTS, UNIT_MODEL_PRESETS, SURFACE_PRESETS } = await vite.ssrLoadModule('/src/data/presets.ts');
  const { runDesignPipeline } = await vite.ssrLoadModule('/src/engine/pipeline.ts');
  const { findHingePairs } = await vite.ssrLoadModule('/src/engine/unitModel.ts');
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
    assert.equal(html.includes('新件端口'), info.mode === 'connect' && info.connectLayout === 'snap');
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
  function locked(info, count) {
    assert.equal(info.unitCount, count);
    assert.equal(info.jointCount, 2 * (count - 1));
    assert(info.maxGapMm < 1e-5, 'hinge gap ' + info.maxGapMm);
    const groups = new Set();
    for (let i = 0; i < info.joints.length; i += 2) {
      const a = info.joints[i], b = info.joints[i + 1];
      assert(a.hingeGroupId && !groups.has(a.hingeGroupId));
      groups.add(a.hingeGroupId);
      assert.equal(a.hingeGroupId, b.hingeGroupId);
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
  const direction = ({ centers }) => centers[1].clone().sub(centers[0]).normalize();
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
    assert(straight.html.includes('交替折扇') && straight.html.includes('同向弯卷') && straight.html.includes('铰接点对'));
    assert.equal(straight.info.hingePairLabels.length, 2);
    const other = check({ ...strip, preset, hingePairIndex: 1 });
    assert.equal(other.info.activeHingePairIndex, 1);
    locked(other.info, 6);
    assert(Math.abs(direction(straight).dot(direction(other))) < 1e-5);
    const folded = {};
    for (const hingeMode of ['curve', 'zigzag']) for (const pivotMotionDeg of [30, -45, 0]) {
      const result = check({ ...strip, preset, hingeMode, pivotMotionDeg });
      locked(result.info, 6);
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
    const result = check({ ...strip, connectionPorts: manual.slice(0, n) });
    locked(result.info, 2);
    assert.match(result.info.warning, /增设至 4 个连接点/);
    assert(result.centers[0].distanceTo(result.centers[1]) > 1);
  }
  const snapConfig = { ...connect, preset: 'archedShell', connectLayout: 'snap', connectionPorts: manual };
  const enable = t => t.setSnapLinkMode('twoPoint');
  const pickFirst = t => {
    assert.equal(t.snapLinkMode, 'twoPoint');
    const [pair] = findHingePairs(t.root);
    assert.equal(t.childPort, t.root[pair.b1].portId);
    assert.equal(t.childPort2, t.root[pair.b2].portId);
    t.attach(t.root[pair.a1]);
  };
  const pending = check(snapConfig, undefined, [enable, pickFirst]);
  assert.deepEqual(pending.tools.pendingParentPort, { unitId: 'M1', portId: 'P2' });
  assert(pending.html.includes('已选第 1 点') && pending.html.includes('取消') && !pending.html.includes('倾角'));
  const clicked = check(snapConfig, undefined, [enable, pickFirst, pickFirst, t => {
    assert.equal(t.pendingParentPort, null);
    pickFirst(t);
  }, t => t.attach(t.root[3])]);
  locked(clicked.info, 2);
  assert.equal(clicked.tools.pendingParentPort, null);
  assert.equal(clicked.tools.selectedId, 'M2');
  assert(clicked.html.includes('M2 双点铰接转角') && clicked.html.includes('+ 双点延伸'));
  const [unit] = clicked.config.snappedUnits;
  assert.deepEqual([unit.parentPortId, unit.parentPortId2, unit.childPortId, unit.childPortId2], ['P2', 'P4', 'P1', 'P3']);
  const relative = r => r.centers[1].clone().sub(vec(r.info.joints[0].from));
  for (const rollDeg of [0, 45, -60]) {
    const result = check({ ...snapConfig, snappedUnits: [{ ...unit, rollDeg }] });
    locked(result.info, 2);
    const expected = relative(clicked).applyAxisAngle(vec(clicked.info.joints[0].axis), rollDeg * Math.PI / 180);
    assert(expected.distanceTo(relative(result)) < 1e-5);
    if (rollDeg) assert(relative(clicked).distanceTo(relative(result)) > 1);
  }
  const flipped = check({ ...snapConfig, snappedUnits: [{ ...unit, flip: true }] });
  locked(flipped.info, 2);
  assert.equal(flipped.info.joints[0].portB, unit.childPortId2);
  const childAxis = r => {
    const ports = r.info.ports.filter(p => p.unitId === 'M2');
    return vec(ports[2].position).sub(vec(ports[0].position)).normalize();
  };
  assert(childAxis(clicked).dot(childAxis(flipped)) < -.99999);
  for (const { id: preset } of UNIT_MODEL_PRESETS) for (const connectorKind of ['point', 'face']) {
    const extended = check({ ...snapConfig, preset, connectorKind, connectionPorts: [] }, undefined,
      [enable, t => t.attach(), t => t.attach(), t => t.attach()]);
    locked(extended.info, 4);
    assert.deepEqual(extended.config.snappedUnits.map(u => u.parentId), ['M1', 'M2', 'M3']);
    assert.deepEqual(extended.change(t => t.removePort(extended.config.snappedUnits[0].childPortId2)).snappedUnits, []);
  }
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
    { ...unit, childPortId2: 'P2' },
    { ...unit, id: 'M3', parentId: 'M2', parentPortId: 'P3', childPortId2: 'P3' },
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
  for (const bad of [{ childPortId2: undefined }, { parentPortId2: 'P2' }, { childPortId2: 'P1' }, { parentPortId2: 'bad' }]) {
    assert.deepEqual(applyDesignPatch(base, { unitModel: { snappedUnits: [{ ...unit, ...bad }] } }).unitModel.snappedUnits, []);
  }
  const conflict = { ...unit, id: 'M3', parentId: 'M2', parentPortId2: unit.childPortId2 };
  assert.deepEqual(applyDesignPatch(base, { unitModel: { snappedUnits: [unit, conflict] } }).unitModel.snappedUnits, [unit]);
  for (const [prompt, mode] of [['两点铰接延伸，同向弯卷', 'curve'], ['双点交替折扇', 'zigzag']]) {
    const { patch } = await askMaterialAgent(prompt + '，折角 -110°', base, {}, [], { mode: 'passcode', passcode: '' });
    assert.equal(patch.module, 'unitModel');
    assert.equal(patch.unitModel.connectLayout, 'hingeStrip');
    assert.equal(patch.unitModel.hingeMode, mode);
    assert.equal(patch.unitModel.connectorKind, 'point');
    assert.equal(patch.unitModel.pivotMotionDeg, -110);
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
  while (snap.info.unitCount < 24) {
    const count = snap.info.unitCount;
    snap = check(snap.change(t => t.attach()));
    assert.equal(snap.info.unitCount, count + 1);
    assert(snap.info.maxGapMm < 1e-5);
  }
  assert.equal(snap.tools.canAttach, false);
  assert.equal(snap.change(t => t.attach()), undefined);
  assert.deepEqual(snap.change(t => t.removeUnit('M2')).snappedUnits, []);
  console.log('PASS unitModel rack SSR, hinge kinematics and port actions', { cases, surfaces: 3, layouts: 5, presets: 4, snapLimit: 24 });
} finally {
  await vite.close();
}
