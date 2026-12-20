import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { createServer } from 'vite';

const vite = await createServer({server:{middlewareMode:true, hmr:false, watch:null}, appType:'custom'});
try {
  const {WORKSHOP_RECIPES, PULLCUT_PATTERN_PRESETS} = await vite.ssrLoadModule('/src/data/presets.ts');
  const {runDesignPipeline} = await vite.ssrLoadModule('/src/engine/pipeline.ts');
  const {assemblePullCutRim} = await vite.ssrLoadModule('/src/engine/pullCutRim.ts');
  const {thickenSheet,newLaserPart} = await vite.ssrLoadModule('/src/engine/geometry.ts');
  const {parsePullCutFile, generatePullCutTemplateSVG} = await vite.ssrLoadModule('/src/engine/pullCutImport.ts');
  const {exportLayoutToSVG} = await vite.ssrLoadModule('/src/exporters/svg.ts');
  const {exportLayoutToDXF} = await vite.ssrLoadModule('/src/exporters/dxf.ts');
  const base = WORKSHOP_RECIPES.find(s => s.module === 'pullCut' && s.pullCut.connectLayout === 'rimPair');
  // Keep the panel-only grounding checks independent of the projecting thread.
  const state = (config, material) => ({...base, pullCut:{...base.pullCut, showRimThread:false, ...config}, material:{...base.material, ...material}});
  const near = (a,b,tol=1e-4) => assert(Math.abs(a-b) < tol, `${a} differs from ${b}`);
  const ids = ['PC1','PC2'];
  let cases = 0;

  function check(s, inspect) {
    const o = runDesignPipeline(s), a = o.pullCutAssembly, layout = o.nestedLayout;
    try {
      assert.equal(a.mode, 'connect');
      assert.equal(a.connectLayout, 'rimPair');
      assert.equal(a.connectorKind, 'face');
      assert.equal(a.unitCount, 2);
      assert.equal(a.jointCount, 1);
      assert.deepEqual(o.parts3D.map(p => p.id), ids);
      assert.deepEqual(o.parts2D.map(p => p.id), ids);
      assert.deepEqual(o.assemblySteps.map(step => step.partIds), [['PC1'],['PC2']]);
      assert(!o.stability.craftWarnings.some(s => s.includes('销钉')));
      assert.deepEqual(o.parts3D.map(p => p.explodeDir), [[0,1,0],[0,-1,0]]);
      assert.deepEqual(layout.placements.map(p => p.part.id), ids);
      assert.deepEqual(layout.overflowParts, []);
      assert.equal(o.stability.partCount, 2);
      assert(o.stability.centerOfMass.every(Number.isFinite));
      assert.equal(a.ports.length, 2);
      const [up,down] = a.ports, [joint] = a.joints;
      assert.notEqual(joint.from, joint.to);
      assert.notEqual(joint.from, up.position);
      assert.notEqual(joint.to, down.position);
      assert.deepEqual(joint.from, up.position);
      assert.deepEqual(joint.to, down.position);
      near(a.maxGapMm, 0);
      near(joint.gapMm, 0);
      const plane = up.position[1];
      assert(plane > 0);
      const [top,bottom] = o.parts3D.map(p => p.geometry);
      assert.notEqual(top.attributes.position.array, bottom.attributes.position.array);
      near(Math.min(top.boundingBox.min.y,bottom.boundingBox.min.y), 0);
      if (!s.pullCut.controlPoints?.length) {
        near(top.boundingBox.min.y, plane);
        near(bottom.boundingBox.max.y, plane);
        near(o.stability.centerOfMass[1], plane);
        near(o.stability.boundingBoxMm[1], 2*plane);
        if (!s.pullCut.pullProgress) near(plane, s.material.thickness);
        else assert(plane > s.material.thickness);
      }
      for (const [k,port] of a.ports.entries()) {
        assert.equal(port.unitId, ids[k]);
        assert(port.occupied && port.kind === 'face');
        assert.deepEqual(port.normal, [0,k ? 1 : -1,0]);
        const g = o.parts3D[k].geometry, n = g.userData.sheetTopology.skinVertices;
        const {position, normal} = g.attributes;
        assert(position.array.every(Number.isFinite));
        assert(normal.array.every(Number.isFinite));

        // Verify actual inner-skin vertices after grounding, not only joint metadata.
        const inner = new Map();
        for (let i=n; i<2*n; i++) inner.set([position.getX(i),position.getZ(i)].join(), i);
        assert(port.faceOutline.length > 3);
        for (const [x,y,z] of port.faceOutline) {
          const i = inner.get([x,z].join());
          assert(i !== undefined);
          near(y, plane);
          near(position.getY(i), plane);
          near(normal.getY(i), port.normal[1]);
          near(position.getY(i-n), plane + (k ? -1 : 1)*s.material.thickness);
        }
      }
      assert.equal(up.faceOutline.length, down.faceOutline.length);
      up.faceOutline.forEach((p,i) => p.forEach((value,k) => near(value, down.faceOutline[i][k])));
      if (s.pullCut.sourceMode === 'preset' && s.pullCut.pattern === 'linearGrid') {
        const {width,height} = o.parts2D[0];
        const sides = [0,0,0,0];
        for (const [x,,z] of up.faceOutline) {
          const edge = [x+width/2,x-width/2,z+height/2,z-height/2].map(d => Math.abs(d) < 1e-4);
          assert(edge.some(Boolean), 'a grid perimeter vertex moved off the rectangle');
          edge.forEach((on,k) => { if (on) sides[k]++; });
        }
        assert(sides.every(count => count > 2), 'all four edges must participate in the seam');
      }
      // Check the entire ordered perimeter against the laser outline, including concavities.
      const perimeter = points => points.reduce((sum,[x,y],i) => {
        const [u,v] = points[(i+1)%points.length];
        return sum + Math.hypot(x-u,y-v);
      }, 0);
      near(perimeter(up.faceOutline.map(([x,,z]) => [x,z])),
        perimeter(o.parts2D[0].cutPolygons[0].map(p => [p.x,p.y])), .1);

      // Reflection changes handedness. Each bottom triangle must reverse its winding.
      const u = top.index.array, v = bottom.index.array;
      assert.equal(u.length, v.length);
      for (let i=0; i<u.length; i+=3)
        assert(u[i]===v[i] && u[i+1]===v[i+2] && u[i+2]===v[i+1]);
      inspect?.(o, plane);
      cases++;
    } finally {
      o.baseSurfaceGeometry.dispose();
      for (const p of o.parts3D) p.geometry.dispose();
    }
  }

  const patterns = PULLCUT_PATTERN_PRESETS.map(p => ({pattern:p.id,...p.defaults}));
  const asymmetric = '<svg xmlns="http://www.w3.org/2000/svg" width="110mm" height="90mm" viewBox="0 0 110 90">' +
    '<path d="M0 0 H110 V90 H75 V70 H60 V90 H0 Z"/><path d="M12 12 H23 V20 H12 Z"/>' +
    '<path d="M10 32 H80"/><path d="M30 58 H100"/></svg>';
  for (const svg of [generatePullCutTemplateSVG(),asymmetric]) {
    const customPattern = await parsePullCutFile('ring.svg', svg);
    assert(!customPattern.inferredOutline && customPattern.slitCount > 0);
    patterns.push({sourceMode:'custom', customPattern, sheetDiameter:110});
  }
  for (const config of patterns) {
    const material = {thickness:.7};
    const single = runDesignPipeline(state({...config, assemblyMode:'single', connectLayout:'chain'}, material));
    const original = single.parts2D[0];
    single.baseSurfaceGeometry.dispose();
    single.parts3D[0].geometry.dispose();
    for (const pullProgress of [0,.5,1]) {
      // With lacing switched off the original tooling and mass must be unchanged.
      const s = state({...config, rimLacing:false, pullProgress, pullMode:'doublePull', twistDeg:63,
        pullOffsetX:.13, pullOffsetY:-.08, showPins:true, pivotMotionDeg:28}, material);
      check(s, o => {
        near(o.stability.estimatedWeightGrams, 2*single.stability.estimatedWeightGrams);
        for (const p of o.parts2D) {
          for (const layer of ['cutPolygons','cutHoles','cutPaths','cutCircles','scoreLines'])
            assert.deepEqual(p[layer], original[layer]);
        }
      });
    }
  }

  check(state({rimLacing:false}, {bedWidth:210,bedHeight:210}), o => {
    const layout = o.nestedLayout;
    assert.equal(layout.sheetCount, 2);
    for (let i=0; i<2; i++) {
      const part = o.parts2D[i], svg = exportLayoutToSVG(layout,i), dxf = exportLayoutToDXF(layout,i);
      assert.equal((svg.match(/<polyline /g) ?? []).length, part.cutPaths.length);
      assert.equal((svg.match(/<polygon /g) ?? []).length, 1 + part.cutHoles.length);
      assert(!svg.includes('<circle '));
      assert.equal((dxf.match(/POLYLINE\r\n8\r\nCUT/g) ?? []).length, 1 + part.cutHoles.length + part.cutPaths.length);
    }
  });

  // Compare in seam-relative coordinates because moving PC2 changes the floor translation.
  const control = (unitId, offset) => ({id:'C'+unitId, unitId, sheetPoint:[0,0,1], offset, radius:.18});
  function snapshot(controlPoints) {
    let result;
    check(state({innerHoleRatio:0,pullProgress:1,pullHeight:52,controlPoints}), (o,plane) => {
      assert.deepEqual(o.controlHandles.map(h => h.id), controlPoints.map(c => c.id));
      o.controlHandles.forEach((h,k) => {
        const sign = controlPoints[k].unitId === 'PC1' ? 1 : -1;
        near(h.basePosition[1], plane + sign*(52+base.material.thickness/2));
        near(h.position[1], h.basePosition[1] + h.offset[1]*base.pullCut.sheetDiameter, .2);
      });
      result = o.parts3D.map(({geometry}) => geometry.attributes.position.array.map((v,i) => i%3===1 ? v-plane : v));
    });
    return result;
  }
  const pc1 = control('PC1',[.07,.08,0]), pc2 = control('PC2',[0,-.12,-.05]);
  const initial = snapshot([]), upper = snapshot([pc1]), lower = snapshot([pc2]), both = snapshot([pc1,pc2]);
  for (const k of [0,1]) {
    const own = k ? lower : upper, other = k ? upper : lower;
    assert(own[k].some((v,i) => Math.abs(v-initial[k][i]) > 5));
    assert(other[k].every((v,i) => Math.abs(v-initial[k][i]) < 1e-4));
    assert(own[k].every((v,i) => Math.abs(v-both[k][i]) < 1e-4));
  }
  // The brush overlaps the joint but the stock edge itself must stay locked.
  check(state({rimLacing:false,controlPoints:[{...pc2,sheetPoint:[.48,0,0]}]}), o => {
    const [handle] = o.controlHandles;
    assert(handle.position[1] < handle.basePosition[1]-5);
  });
  check(state({innerHoleRatio:0,pullProgress:1,pullHeight:20,controlPoints:[control('PC1',[0,-.25,0])]}), o => {
    assert.match(o.pullCutAssembly.warning, /PC1.*接合面/);
    assert(o.stability.craftWarnings.includes(o.pullCutAssembly.warning));
  });
  // A single displaced vertex away from the first sample must drive the measured gap.
  const rim = [0,1,2,3], walls = rim.flatMap(i => [i,i+4,4+(i+1)%4,(i+1)%4]);
  const points = [{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}], faces = [0,1,2,0,2,3];
  const sheet = {rim,walls,points,faces,u:new Float64Array(4),part:newLaserPart('PC1','PANEL',1)};
  const top = thickenSheet(points.map(p => new Vector3(p.x,.5,-p.y)),faces,1);
  const bottom = top.clone().scale(1,-1,1);
  bottom.attributes.position.setZ(6,-1.25);
  const {assembly} = assemblePullCutRim(base,sheet,top,bottom);
  near(assembly.maxGapMm,.25);
  assert.deepEqual(assembly.joints[0].to,[1,0,-1.25]);
  assert.match(assembly.warning,/0\.25 mm/);
  top.dispose(); bottom.dispose();
  cases++;
  console.log('PASS pull-cut rim pairs, contact, mirrored skins, laser layouts, imports and independent handles', {cases});
} finally { await vite.close(); }
