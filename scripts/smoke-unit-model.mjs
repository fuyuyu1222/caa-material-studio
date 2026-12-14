import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' });
try {
  const { DEFAULT_DESIGN_STATE: base, UNIT_MODEL_CONNECT_LAYOUTS, SURFACE_PRESETS } = await vite.ssrLoadModule('/src/data/presets.ts');
  const { runDesignPipeline } = await vite.ssrLoadModule('/src/engine/pipeline.ts');
  const { applyDesignPatch } = await vite.ssrLoadModule('/src/ai/deepseek.ts');
  const { LeftControlRack } = await vite.ssrLoadModule('/src/components/LeftControlRack.tsx');
  const { useUnitModelTools } = await vite.ssrLoadModule('/src/components/UnitModelStage.tsx');
  const noop = () => {};
  let cases = 0;
  function check(unitModel, surface = base.surface) {
    const state = applyDesignPatch(base, { module: 'unitModel', unitModel, surface });
    const output = runDesignPipeline(state);
    const info = output.unitModelAssembly;
    let tools, patch;
    function Rack() {
      tools = useUnitModelTools(state.unitModel, info, next => { patch = next; }, noop);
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
    output.baseSurfaceGeometry.dispose();
    output.parts3D.forEach(p => p.geometry.dispose());
    cases++;
    return { tools, info, change(action) {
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
  for (const { id, nameZh } of UNIT_MODEL_CONNECT_LAYOUTS) {
    const { info } = check({ assemblyMode: 'connect', connectLayout: id, connectorKind: 'point' });
    assert(info.maxGapMm < 1e-5, nameZh);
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
  console.log('PASS unitModel rack SSR and port actions', { cases, surfaces: 3, layouts: 4, snapLimit: 24 });
} finally {
  await vite.close();
}
