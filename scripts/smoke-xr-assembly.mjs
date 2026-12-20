import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Box3, BoxGeometry, Mesh, Quaternion, Vector3 } from 'three';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' });
const fixtures = 'node_modules/occt-import-js/test/testfiles/';
const source = async path => new File([await readFile(path)], path.split('/').pop());
function stl(x, y) {
  const mesh = new Mesh(new BoxGeometry(12, 10, 8));
  mesh.position.set(x, y, 34);
  mesh.updateMatrixWorld(true);
  const bytes = new STLExporter().parse(mesh, { binary: true });
  mesh.geometry.dispose();
  mesh.material.dispose();
  return bytes;
}
function near(actual, expected) {
  assert(Math.abs(actual - expected) < 1e-6, actual + ' != ' + expected);
}
const assets = [];
try {
  const { importXRAssetFiles } = await vite.ssrLoadModule('/src/xr/assetAdapter.ts');
  const { computeAssetLocalBounds } = await vite.ssrLoadModule('/src/xr/deskPhysics.ts');
  const { evaluatePartSnap, normalizePartPose } = await vite.ssrLoadModule('/src/xr/physicsEngine.ts');
  const { disassemblySlots, assemblyViewBounds } = await vite.ssrLoadModule('/src/xr/disassembly.ts');
  const { runDesignPipeline } = await vite.ssrLoadModule('/src/engine/pipeline.ts');
  const { DEFAULT_DESIGN_STATE } = await vite.ssrLoadModule('/src/data/presets.ts');
  const { buildXRManifest, exportAssemblyFile } = await vite.ssrLoadModule('/src/exporters/xrExport.ts');

  const { applyDesignPatch } = await vite.ssrLoadModule('/src/ai/deepseek.ts');
  const { activeSurface, buildModuleSwitchPatch, buildSurfaceSwitchPatch, buildEnableControlPointsPatch }
    = await vite.ssrLoadModule('/src/xr/workbench.ts');

  function checkDesign(state) {
    const output = runDesignPipeline(state);
    try {
      assert(output.parts3D.length > 0, state.module);
      const bounds = new Box3();
      for (const { geometry } of output.parts3D) {
        assert(geometry.attributes.position.count >= 3);
        geometry.computeBoundingBox();
        assert(!geometry.boundingBox.isEmpty());
        bounds.union(geometry.boundingBox);
      }
      assert([...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite));
      if (activeSurface(state)) assert(output.controlHandles.length > 0, state.module);
      return bounds.getSize(new Vector3()).toArray();
    } finally {
      output.baseSurfaceGeometry.dispose();
      for (const part of output.parts3D) part.geometry.dispose();
    }
  }

  const unit = DEFAULT_DESIGN_STATE;
  assert.equal(unit.module, 'selfLock');
  assert.equal(unit.selfLock.viewMode, 'unit');
  const origami = applyDesignPatch(unit, buildModuleSwitchPatch(unit, 'origami'));
  assert.equal(origami.module, 'origami');
  assert.equal(activeSurface(origami), null);
  checkDesign(origami);
  for (const base of [unit, origami, applyDesignPatch(unit, { module: 'kerfBend' })]) {
    const mobius = applyDesignPatch(base, buildSurfaceSwitchPatch(base, 'mobius'));
    assert.equal(activeSurface(mobius), 'mobius');
    assert.equal(mobius.module, base.module === 'kerfBend' ? 'selfLock' : base.module);
    checkDesign(mobius);
  }
  for (const base of [unit, origami, applyDesignPatch(unit, { module: 'unitModel' })]) {
    const surface = applyDesignPatch(base, buildEnableControlPointsPatch(base));
    assert.equal(surface.module, base.module);
    assert.equal(activeSurface(surface), base.surface.type);
    assert.deepEqual(surface.surface.controlPoints, base.surface.controlPoints);
    checkDesign(surface);
  }
  for (const assemblyMode of ['single', 'surface']) {
    const sizes = [0, 0.5, 1].map(foldProgress =>
      checkDesign(applyDesignPatch(origami, { origami: { assemblyMode, foldProgress } })));
    assert.equal(new Set(sizes.map(size => JSON.stringify(size))).size, 3, assemblyMode);
  }
  for (const pose of [
    { position: new Vector3(NaN, 2, 3), quaternion: new Quaternion() },
    { position: new Vector3(1, 2, 3), quaternion: new Quaternion(NaN, 0, 0, 1) },
    { position: new Vector3(1, 2, 3), quaternion: new Quaternion(0, 0, 0, 0) },
  ]) {
    assert.equal(normalizePartPose(pose), false);
    assert.deepEqual(pose.position.toArray(), [0, 0, 0]);
    assert.deepEqual(pose.quaternion.toArray(), [0, 0, 0, 1]);
  }

  async function load(files, n, settings) {
    const { asset } = await importXRAssetFiles(files, settings);
    assets.push(asset);
    assert.equal(asset.parts.length, n);
    assert.equal(new Set(asset.parts.map(p => p.id)).size, n);
    const bounds = computeAssetLocalBounds(asset);
    if (asset.modelImport) {
      near(bounds.min.y, 0);
      near(bounds.max.x + bounds.min.x, 0);
      near(bounds.max.z + bounds.min.z, 0);
      const poses = disassemblySlots(asset, bounds);
      const fit = assemblyViewBounds(asset, bounds, poses);
      const parked = [];
      for (const p of asset.parts) {
        const offset = new Vector3(...poses[p.id].position);
        const box = p.geometry.boundingBox.clone().translate(offset);
        assert(fit.containsBox(box));
        near(box.min.y, 0);
        assert(!bounds.intersectsBox(box));
        for (const other of parked) assert(!box.intersectsBox(other));
        parked.push(box);
        const center = p.geometry.boundingBox.getCenter(new Vector3());
        near(center.distanceTo(new Vector3(...p.centroidMeters)), 0);
      }
    }
    return asset;
  }

  const lamp = await load([await source('public/models/studio-lamp.glb')], 7);
  assert.equal(lamp.parts[5].label, '灯罩');
  assert.deepEqual(lamp.stability.boundingBoxMm, [323,287,192]);
  const step = await load([await source(fixtures + 'cax-if/as1_pe_203.stp')], 18);
  assert.equal(step.parts[0].label, 'PLATE');
  assert.equal(step.modelImport.up, 'Z');
  const one = await load([await source(fixtures + 'cube-10x10mm/Cube 10x10.stl')], 1);
  assert.deepEqual(one.stability.boundingBoxMm, [10,10,10]);
  const pair = await load([new File([stl(100,70)],'A.stl'), new File([stl(135,85)],'B.stl')], 2);
  near(pair.parts[1].centroidMeters[0] - pair.parts[0].centroidMeters[0], 0.035);
  near(pair.parts[1].centroidMeters[2] - pair.parts[0].centroidMeters[2], -0.015);
  const left = stl(10, 0), right = stl(35, 0);
  const merged = new Uint8Array(left.byteLength + right.byteLength - 84);
  merged.set(new Uint8Array(left.buffer));
  merged.set(new Uint8Array(right.buffer, 84), left.byteLength);
  new DataView(merged.buffer).setUint32(80, 24, true);
  const raw = new File([merged], 'merged.stl');
  const islands = await load([raw], 2);
  near(islands.parts[0].centroidMeters[0], -0.0125);
  await load([raw], 1, { split: 'objects' });
  const vertices = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nv 0 1 1\n';
  const obj = new File([vertices + 'o Front\nf 1 2 3\no Back\nf 1 4 5\n'], 'model.obj');
  const objects = await load([obj], 2, { unit: 'cm', up: 'Y' });
  assert.deepEqual(objects.parts.map(p => p.label), ['Front','Back']);
  assert.deepEqual(objects.stability.boundingBoxMm, [10,10,10]);
  await load([new File([vertices + 'f 1 2 3\nf 1 4 5\n'], 'touching.obj')], 2);

  // Nontrivial node placement, duplicate IDs and a genuine 10 m extent.
  const buffer = new Float32Array([0,0,0, 1,0,0, 0,1,0]);
  const gltf = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ translation: [110,20,4], children: [1,2] },
      { name: 'frame', mesh: 0, extras: { partId: 'dup' } },
      { name: 'frame', mesh: 0, translation: [9,0,0], extras: { partId: 'dup' } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0,0,0], max: [1,1,0] }],
    bufferViews: [{ buffer: 0, byteLength: 36 }],
    buffers: [{ byteLength: 36, uri: 'data:application/octet-stream;base64,' + Buffer.from(buffer.buffer).toString('base64') }],
  };
  globalThis.ProgressEvent ??= class { constructor(type, data) { Object.assign(this, { type }, data); } };
  const wide = await load([new File([JSON.stringify(gltf)],'frame.gltf')], 2);
  assert.deepEqual(wide.stability.boundingBoxMm, [10000,1000,0]);
  near(wide.parts[1].centroidMeters[0], 4.5);
  gltf.meshes[0].primitives.push({ attributes: { POSITION: 0 } });
  const grouped = await load([new File([JSON.stringify(gltf)],'materials.gltf')], 2);
  assert.equal(grouped.parts[0].geometry.attributes.position.count, 6);
  assert.equal(grouped.parts[0].id, 'dup');

  // The browser bridge sends its normalized GLB, with poses transported separately.
  globalThis.FileReader ??= class {
    async readAsArrayBuffer(blob) { this.result = await blob.arrayBuffer(); this.onloadend(); }
  };
  for (const original of [step, lamp, islands]) {
    const copy = await load([await exportAssemblyFile(original)], original.parts.length);
    assert.deepEqual(copy.parts.map(p => [p.id, p.label]), original.parts.map(p => [p.id, p.label]));
    assert.deepEqual(copy.stability.boundingBoxMm, original.stability.boundingBoxMm);
  }
  const manifest = new File([buildXRManifest(DEFAULT_DESIGN_STATE,runDesignPipeline(DEFAULT_DESIGN_STATE))], 'xr.json');
  const rebuilt = await importXRAssetFiles([manifest]);
  assets.push(rebuilt.asset);
  assert.equal(rebuilt.asset.source, 'imported-json');
  assert(rebuilt.asset.parts.length);
  const legacy = await load([await exportAssemblyFile(rebuilt.asset), manifest], rebuilt.asset.parts.length);
  assert.equal(legacy.source, 'imported-glb-json');
  assert.deepEqual(legacy.assemblySteps, rebuilt.asset.assemblySteps);
  assert(!legacy.modelImport);

  const q = new Quaternion();
  assert(evaluatePartSnap(new Vector3(0.012,0,0),q,1).snap);
  assert(!evaluatePartSnap(new Vector3(0.012,0,0),q,1,undefined,0.002).snap);
  await assert.rejects(importXRAssetFiles([new File(['foo'], 'broken.stl')]), /STL/);
  await assert.rejects(importXRAssetFiles([obj,raw]), /一次/);
  await assert.rejects(importXRAssetFiles([new File(['nothing'], 'bad.xyz')]), /STEP/);
  console.log('XR assembly checks passed for module and surface switching, handles, folding, pose recovery, CAD, meshes, part layout, snap, GLB round trip and XR manifests.');
} finally {
  for (const asset of assets) for (const part of asset.parts) part.geometry.dispose();
  await vite.close();
}
