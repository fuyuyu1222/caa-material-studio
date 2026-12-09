import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const vite = await createServer({ optimizeDeps: { noDiscovery:true, include:[] }, server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' });
const stats = { cases: 0, sheets: 0, panels: 0, commands: 0 };
const eps = 1e-8;
const length = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const cross = (a, b, p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
// Sweep in X. Collinear contacts and crossings both invalidate a simple contour.
function checkContours(loops) {
  const segments = [];
  for (const [ring, loop] of loops.entries()) {
    assert(loop.length >= 4 && loop.every(p => Number.isFinite(p.x) && Number.isFinite(p.y)));
    assert.deepEqual(loop[0], loop.at(-1));
    const count = loop.length - 1;
    for (let i = 0; i < count; i++) {
      const a = loop[i], b = loop[i+1];
      assert(length(a,b) > eps, 'zero contour edge');
      segments.push({ a, b, ring, count, i, x0: Math.min(a.x,b.x), x1: Math.max(a.x,b.x),
        y0: Math.min(a.y,b.y), y1: Math.max(a.y,b.y) });
    }
  }
  segments.sort((a,b) => a.x0-b.x0);
  const side = (s, p) => {
    const det = cross(s.a, s.b, p);
    return Math.abs(det) <= eps * length(s.a, s.b) ? 0 : Math.sign(det);
  };
  for (let i = 0; i < segments.length; i++) {
    const a = segments[i];
    for (let j = i + 1; j < segments.length && segments[j].x0 <= a.x1 + eps; j++) {
      const b = segments[j], separation = Math.abs(a.i - b.i);
      if ((a.ring === b.ring && (separation === 1 || separation === a.count - 1)) || b.y0 > a.y1 + eps || a.y0 > b.y1 + eps) continue;
      assert(side(a, b.a) * side(a, b.b) > 0 || side(b, a.a) * side(b, a.b) > 0,
        'self-intersection between contour edges ' + a.i + ' and ' + b.i);
    }
  }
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
      ['CUT', 'circle', 'CIRCLE', p => p.cutCircles.length],
      ['SCORE', 'line', 'LINE', p => p.scoreLines.length],
      ['ENGRAVE', 'text', 'TEXT', p => p.engraveTexts.length],
    ]) {
      const expected = sheet.reduce((sum, p) => sum + count(p.part), 0);
      if (layer === 'ENGRAVE' || tag === 'polygon') assert(expected > 0);
      const group = svg.match(new RegExp('<g id="' + layer + '"[^>]*>([\\s\\S]*?)</g>'));
      assert(group);
      assert.equal(group[1].split('<' + tag + ' ').length - 1, expected);
      assert.equal(dxf.split('\r\n0\r\n' + entity + '\r\n8\r\n' + layer + '\r\n').length - 1, expected);
    }
  }
  stats.sheets += layout.sheetCount;
}

try {
  const { ORIGAMI_PATTERN_PRESETS: presets, ORIGAMI_KNIFE_VARIANTS: knives, DEFAULT_DESIGN_STATE: base } =
    await vite.ssrLoadModule('/src/data/presets.ts');
  const { runDesignPipeline } = await vite.ssrLoadModule('/src/engine/pipeline.ts');
  const { resolveOrigamiHingeMode } = await vite.ssrLoadModule('/src/types/design.ts');
  const { applyDesignPatch, askMaterialAgent } = await vite.ssrLoadModule('/src/ai/deepseek.ts');
  const { exportLayoutToDXF } = await vite.ssrLoadModule('/src/exporters/dxf.ts');
  const { exportLayoutToSVG } = await vite.ssrLoadModule('/src/exporters/svg.ts');
  const { toggleOrigamiPort } = await vite.ssrLoadModule('/src/components/origamiPorts.ts');
  const { LeftControlRack } = await vite.ssrLoadModule('/src/components/LeftControlRack.tsx');
  const variants = {
    vFoldSpan: [1, 2, 3].map(rows => ({ rows })),
    xFormSpan: [60, 90, 125].map(pleatAngle => ({ pleatAngle })),
    knifePleat: knives.map(v => ({ knifeVariant: v.id })),
  };
  assert.equal(presets.length, 8);
  assert.equal(knives.length, 4);
  assert.equal(resolveOrigamiHingeMode('auto', 1.5), 'scoreCrease');
  assert.equal(resolveOrigamiHingeMode('auto', 1.51), 'fingerJoint');
  let stability;
  for (const preset of presets) {
    for (const variant of variants[preset.id] ?? [{}]) {
      for (const foldProgress of [0, .5, 1]) {
        for (const thickness of [.7, 3]) {
          const state = applyDesignPatch(base, { module: 'origami', material: { thickness },
            origami: { ...preset.defaults, ...variant, pattern: preset.id, hingeMode: 'auto', foldProgress } });
          const out = runDesignPipeline(state);
          try {
            const { parts2D, parts3D, assemblySteps, origamiCreases3D } = out;
            assert.deepEqual(out.controlHandles, []);
            assert.equal(parts2D.length, parts3D.length);
            for (const { geometry } of parts3D) {
              const positions = geometry.getAttribute('position');
              assert(positions.count > 0 && positions.array.every(Number.isFinite));
            }
            for (const part of parts2D) checkContours([...part.cutPolygons, ...part.cutHoles]);
            const thin = thickness === .7;
            assert.equal(resolveOrigamiHingeMode(state.origami.hingeMode, thickness), thin ? 'scoreCrease' : 'fingerJoint');
            if (foldProgress === 0) {
              const rack = renderToStaticMarkup(createElement(LeftControlRack, { state, output: out, viewport: {} }));
              assert(!rack.includes('曲面形状与调形'));
              assert(rack.includes('>连接面<') && rack.includes('>连接点<'));
              assert(!rack.includes('呈现方式（二选一）'));
              assert(rack.includes('折叠进度'));
              assert.equal(rack.includes('拼齿数量'), !thin);
              assert.equal(rack.includes('折叠扇翼变体（4 种）'), preset.id === 'knifePleat');
              for (const p of presets) assert(rack.includes(p.nameEn));
            }
            if (thin) {
              assert.equal(parts2D.length, 1);
              assert(parts2D[0].scoreLines.length > 0);
              assert.equal(origamiCreases3D.length, parts2D[0].scoreLines.length);
              assert.deepEqual(new Set(origamiCreases3D.map(c => c.kind)), new Set(['M', 'V']));
              for (const c of origamiCreases3D) assert([...c.p1, ...c.p2, ...c.offsets.flat()].every(Number.isFinite));
              assert.deepEqual(assemblySteps.map(s => s.step), [1, 2]);
            } else {
              assert(parts2D.length > 1);
              assert(parts2D.every(p => p.cutPolygons[0].length - 1 > 4 && !p.scoreLines.length));
              assert.deepEqual(assemblySteps.map(s => s.step), [1, 2, 3, 4]);
              assert.deepEqual(assemblySteps.flatMap(s => s.partIds), parts2D.map(p => p.id));
              stats.panels += parts2D.length;
            }
            checkLayout(out.nestedLayout, parts2D, exportLayoutToDXF, exportLayoutToSVG);
            stability = out.stability;
            stats.cases++;
          } catch (cause) {
            throw new Error(JSON.stringify({ pattern: preset.id, ...variant, foldProgress, thickness }), { cause });
          } finally {
            out.parts3D.forEach(p => p.geometry.dispose());
            out.baseSurfaceGeometry.dispose();
          }
        }
      }
    }
  }
  const commands = {
    vFoldSpan: ['V折', 'V-fold', 'V 折拱跨'], xFormSpan: ['X折', 'Yoshimura'], cylindricalV: ['环形V折', '灯筒'],
    knifePleat: ['刀折', 'knife'], gatheredAccordion: ['风琴荚', '收束风琴'],
    spiralPleat: ['螺旋斜折', 'spiral'], glideChevron: ['滑移波纹', 'Glide Chevron'], waterbomb: ['水雷', 'waterbomb'],
  };
  const offline = { mode: 'passcode', passcode: '' };
  for (const [pattern, words] of Object.entries(commands)) {
    for (const word of words) {
      const res = await askMaterialAgent(word, base, stability, [], offline);
      assert.equal(res.engineSource, 'local');
      assert.equal(res.patch.module, 'origami', word);
      assert.deepEqual(res.patch.origami, { pattern, ...presets.find(p => p.id === pattern).defaults });
      stats.commands++;
    }
  }
  for (const [mode, words] of Object.entries({ scoreCrease: ['激光折痕', '压痕'], fingerJoint: ['齿状榫卯', '齿榫', 'finger joint'] })) {
    for (const word of words) {
      const res = await askMaterialAgent('水雷 ' + word, base, stability, [], offline);
      assert.equal(res.patch.module, 'origami');
      assert.equal(res.patch.origami.pattern, 'waterbomb');
      assert.equal(res.patch.origami.hingeMode, mode);
      stats.commands++;
    }
  }
  assert.equal(stats.cases, 90);
  const { parseOrigamiFile, generateOrigamiTemplateSVG } = await vite.ssrLoadModule('/src/engine/origamiImport.ts');
  const { encodePhase2ShareUrl, parseInitialStudioUrl } = await vite.ssrLoadModule('/src/xr/assetAdapter.ts');
  const template = parseOrigamiFile('三浦.svg', generateOrigamiTemplateSVG());
  assert(template.mountainCount > 0 && template.valleyCount > 0);
  const border = '<rect class="st0" width="100" height="80"/>';
  const svgDoc = body => '<svg width="100mm" height="80mm" viewBox="0 0 100 80">' +
    '<style>.st0{stroke:#000}.st1{stroke:#f00}.st2{stroke:#00f;stroke-opacity:.6}</style>' + body + '</svg>';
  const css = parseOrigamiFile('样图.svg',svgDoc(border +
    '<line class="st1" x1="50" y1="0" x2="50" y2="80"/><line class="st2" x1="0" y1="25" x2="20" y2="25"/>'));
  assert.deepEqual([css.origWidth,css.origHeight,css.mountainCount,css.valleyCount], [100,80,1,1]);
  assert.equal(css.creases.find(c => c.kind === 'V').foldStrength,.6);
  assert.throws(() => parseOrigamiFile('边框.svg',svgDoc(border)), /未识别.*山折.*谷折/);
  const noBorder = parseOrigamiFile('无边框.svg',svgDoc(
    '<path class="st1" d="M0 0L100 80"/><path class="st2" d="M100 0L0 80"/>'));
  assert.deepEqual([noBorder.origWidth,noBorder.origHeight,noBorder.outerLoop.length], [100,80,4]);

  const dxf = [0,'SECTION',2,'HEADER',9,'$INSUNITS',70,4,0,'ENDSEC',0,'SECTION',2,'TABLES',
    0,'TABLE',2,'LAYER',70,3, ...[7,1,5].flatMap(i => [0,'LAYER',2,'Layer'+i,70,0,62,i,6,'CONTINUOUS']),
    0,'ENDTAB',0,'ENDSEC',0,'SECTION',2,'ENTITIES',0,'LWPOLYLINE',8,'Layer7',90,4,70,1,
    10,0,20,0,10,100,20,0,10,100,20,80,10,0,20,80,
    ...[1,5].flatMap(i => [0,'LINE',8,'Layer'+i,62,256,10,i*10,20,0,11,i*10,21,80]),0,'ENDSEC',0,'EOF'];
  const byLayer = parseOrigamiFile('图层.dxf',dxf.join('\r\n'));
  assert.deepEqual([byLayer.origWidth,byLayer.origHeight,byLayer.mountainCount,byLayer.valleyCount],[100,80,1,1]);
  const importedState = applyDesignPatch(base,{ module:'origami',origami:{ sourceMode:'custom', customPattern:template, customFoldAngle:115 } });
  const restored = applyDesignPatch(base,JSON.parse(JSON.stringify(importedState)));
  assert.deepEqual(restored.origami,importedState.origami);
  const url = new URL(encodePhase2ShareUrl(restored,'https://example.test/'));
  const previousWindow = globalThis.window;
  try {
    globalThis.window = { location:url };
    assert.deepEqual(applyDesignPatch(base,parseInitialStudioUrl().statePatch).origami,restored.origami);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
  const cleared = applyDesignPatch(importedState,{ origami:{ customPattern:undefined } });
  assert.equal(cleared.origami.customPattern,undefined);
  const fallback = runDesignPipeline(cleared);
  const presetOutput = runDesignPipeline({...cleared,origami:{...cleared.origami,sourceMode:'preset'}});
  assert.deepEqual(fallback.parts2D,presetOutput.parts2D);
  for (const out of [fallback,presetOutput]) {
    out.parts3D.forEach(p => p.geometry.dispose());
    out.baseSurfaceGeometry.dispose();
  }
  const presetSheets = stats.sheets;
  let customCases = 0;
  for (const customPattern of [template,css,noBorder,byLayer]) {
    for (const hingeMode of ['scoreCrease','fingerJoint']) {
      const thin = hingeMode === 'scoreCrease';
      for (const foldProgress of [0,.5,1]) {
        const state = applyDesignPatch(importedState,{ origami:{ customPattern,hingeMode,foldProgress,sheetWidth:customPattern.origWidth },
          material:{id:thin ? 'cardboard' : 'basswood',thickness:thin ? .7 : 3} });
        const out = runDesignPipeline(state);
        try {
          assert.deepEqual(out.controlHandles,[]);
          assert.equal(out.parts3D.length,out.parts2D.length);
          for (const p of out.parts3D) {
            const pos = p.geometry.getAttribute('position');
            assert(pos.count > 0 && pos.array.every(Number.isFinite));
          }
          assert.deepEqual(new Set(out.origamiCreases3D.map(c => c.kind)),new Set(['M','V']));
          for (const c of out.origamiCreases3D) {
            assert([...c.p1,...c.p2,...c.offsets.flat()].every(Number.isFinite));
            assert(c.offsets.every(offset => Math.hypot(...offset) > 0));
          }
          if (customPattern === template) {
            if (foldProgress > 0) assert(out.stability.boundingBoxMm[1] > 5);
            assert.equal(out.parts2D.length,thin ? 1 : 12);
            if (!thin) assert(out.parts2D.every(p => p.cutPolygons[0].length > 5));
          }
          if (thin) {
            assert.deepEqual(out.parts2D[0].cutPolygons[0].slice(0,-1),customPattern.outerLoop);
            assert.equal(out.parts2D[0].scoreLines.length,out.origamiCreases3D.length);
          }
          if (customPattern === css) {
            // The blue interior mark is 20 mm long and survives both fabrication modes.
            const scoreLength = out.parts2D.flatMap(p => p.scoreLines).reduce((n,l) => n+Math.hypot(l.x2-l.x1,l.y2-l.y1),0);
            assert(Math.abs(scoreLength-(thin ? 100 : 20)) < 1e-6);
            const blue = out.origamiCreases3D.filter(c => c.kind === 'V');
            assert(Math.abs(blue.reduce((n,c) => n+Math.hypot(...c.p1.map((x,i) => x-c.p2[i])),0)-20)<1e-5);
          }
          for (const p of out.parts2D) checkContours(p.cutPolygons);
          checkLayout(out.nestedLayout,out.parts2D,exportLayoutToDXF,exportLayoutToSVG);
          if (foldProgress === 0) {
            const html = renderToStaticMarkup(createElement(LeftControlRack,{state,output:out,viewport:{}}));
            assert(html.includes(customPattern.name) && html.includes('折痕目标角') && html.includes('<details open'));
            assert(!html.includes('折纸样式（8 种）') && !html.includes('板材高度'));
            assert.equal(html.includes('拼齿数量'),!thin);
          }
          assert(out.assemblySteps.every(s => s.title.includes(customPattern.name) &&
            s.description.includes('山折 '+customPattern.mountainCount+' · 谷折 '+customPattern.valleyCount) &&
            s.description.includes(Math.round(foldProgress*100)+'%')));
          customCases++;
        } catch (cause) {
          throw new Error([customPattern.name,hingeMode,foldProgress].join(' / '),{cause});
        } finally {
          out.parts3D.forEach(p => p.geometry.dispose());
          out.baseSurfaceGeometry.dispose();
        }
      }
    }
  }
  for (const [id,thickness] of [['polypropylene',.8],['acrylic',3]]) {
    const state = applyDesignPatch(importedState,{ material:{id,thickness,bedWidth:80,bedHeight:50},
      origami:{customPattern:css,sheetWidth:480,hingeMode:'auto'} });
    const out = runDesignPipeline(state);
    assert(out.origamiSheetWidth < 480);
    checkLayout(out.nestedLayout,out.parts2D,exportLayoutToDXF,exportLayoutToSVG);
    out.parts3D.forEach(p => p.geometry.dispose());
    out.baseSurfaceGeometry.dispose();
  }
  const { findNextSnapAttachment, computeDockingMatrix } = await vite.ssrLoadModule('/src/engine/origamiModular.ts');
  const { Vector3 } = await import('three');
  const faceVector = a => new Vector3(...a);
  const close = (a,b) => assert(Math.abs(a-b) < 1e-6, `${a} != ${b}`);
  const release = out => {
    out.parts3D.forEach(p => p.geometry.dispose());
    out.baseSurfaceGeometry.dispose();
  };
  const presetState = applyDesignPatch(base,{module:'origami',origami:{pattern:'vFoldSpan',...presets[0].defaults}});
  let modularCases = 0;
  function checkModular(out) {
    const info = out.origamiAssembly;
    assert.equal(new Set(out.parts2D.map(p => p.id)).size,out.parts2D.length);
    const ids = new Set(out.parts3D.map(p => p.id));
    for (const {geometry} of out.parts3D) assert(geometry.attributes.position.array.every(Number.isFinite));
    for (const c of out.origamiCreases3D) {
      assert(ids.has(c.partId));
      assert([...c.p1,...c.p2,...(c.offsets ?? []).flat()].every(Number.isFinite));
    }
    for (const p of [...info.candidates,...info.ports]) {
      assert([...p.position,...(p.faceOutline ?? []).flat()].every(Number.isFinite));
      close(Math.hypot(...p.normal),1);
      close(Math.hypot(...p.tangent),1);
      close(faceVector(p.normal).dot(faceVector(p.tangent)),0);
    }
    for (const j of info.joints) close(faceVector(j.from).distanceTo(faceVector(j.to)),j.gapMm);
    for (const p of out.parts2D) {
      checkContours([...p.cutPolygons,...p.cutHoles]);
      assert(p.engraveTexts.length);
    }
    checkLayout(out.nestedLayout,out.parts2D,exportLayoutToDXF,exportLayoutToSVG);
    modularCases++;
  }
  for (const source of [presetState,importedState]) for (const kind of ['face','point']) {
    const state = applyDesignPatch(source,{origami:{assemblyMode:'single',connectorKind:kind,hingeMode:'scoreCrease'}});
    const single = runDesignPipeline(state);
    const anchors = single.origamiAssembly.ports;
    assert(anchors.length >= 2 && anchors.every(a => a.kind === kind && a.selected));
    for (const k of ['face','point']) assert(single.origamiAssembly.candidates.some(a => a.kind === k));
    const list = anchors.map(({portId:id,kind,targetIndex}) => ({id,kind,targetIndex}));
    const remaining = toggleOrigamiPort(state.origami, anchors, anchors[0]);
    assert.deepEqual(remaining.map(p => p.id), list.slice(1).map(p => p.id));
    const other = single.origamiAssembly.candidates.find(p => p.kind !== kind);
    const mixed = toggleOrigamiPort({ ...state.origami, connectionPorts: remaining }, [], other);
    assert.deepEqual(mixed.slice(0, -1), remaining);
    assert.deepEqual(toggleOrigamiPort({ ...state.origami, connectionPorts: mixed }, [], other), remaining);
    const empty = runDesignPipeline(applyDesignPatch(state,{origami:{connectionPorts:[]}}));
    assert.equal(empty.origamiAssembly.ports.length,0);
    assert.deepEqual(empty.parts2D,single.parts2D);
    release(empty);
    const [p,c] = anchors;
    const m = computeDockingMatrix(p,c,37,kind === 'point' ? 19 : 0,kind,2);
    const target = faceVector(p.position).addScaledVector(faceVector(p.normal),kind === 'face' ? 1 : 0);
    close(faceVector(c.position).applyMatrix4(m).distanceTo(target),0);
    close(faceVector(c.normal).transformDirection(m).dot(faceVector(p.normal)),-Math.cos(kind === 'point' ? 19*Math.PI/180 : 0));
    release(single);
    for (const surface of ['mobius','torus','saddle']) {
      const out = runDesignPipeline(applyDesignPatch(state,{surface:{type:surface},
        origami:{assemblyMode:'surface',surfaceCols:4,surfaceRows:2,connectionPorts:[],
          hingeMode:surface === 'torus' ? 'fingerJoint' : 'scoreCrease'}}));
      assert(out.controlHandles.length > 0);
      assert.equal(out.origamiAssembly.unitCount,8);
      assert.equal(out.assemblySteps.length,2);
      assert(out.origamiAssembly.joints.length >= 10);
      checkModular(out);
      release(out);
    }
    const units = [];
    for (let i=1;i<=5;i++) {
      const next = findNextSnapAttachment(anchors,list,units);
      assert(next);
      units.push({...next,rollDeg:i*13,tiltDeg:-i*7});
      if (i%2 === 0) continue;
      const out = runDesignPipeline(applyDesignPatch(state,{material:{bedWidth:80,bedHeight:50},
        origami:{assemblyMode:'snap',connectionPorts:list,snappedUnits:units}}));
      assert.equal(out.origamiAssembly.unitCount,1+i);
      assert.equal(out.origamiAssembly.joints.length,i);
      assert.equal(out.origamiAssembly.ports.filter(p => p.occupied).length,2*i);
      assert(out.origamiAssembly.meanGapMm < 5);
      assert.equal(out.assemblySteps.length,1+i);
      checkModular(out);
      release(out);
    }
  }
  const dense = runDesignPipeline(applyDesignPatch(importedState,{material:{bedWidth:80,bedHeight:50},
    origami:{assemblyMode:'surface',hingeMode:'fingerJoint',surfaceCols:14,surfaceRows:8}}));
  assert.equal(dense.parts2D.length,112);
  checkModular(dense);
  release(dense);
  const ask = (message,state=presetState) => askMaterialAgent(message,state,stability,[],offline);
  for (const [message,type,kind] of [
    ['用折纸在莫比乌斯环上自动生成曲面','mobius'], ['按连接点铺满马鞍面','saddle','point'],
    ['用折纸铺满莫比乌斯环','mobius'], ['按连接点生成马鞍面','saddle','point'],
  ]) {
    const {patch} = await ask(message);
    assert.equal(patch.module,'origami');
    assert.equal(patch.origami.assemblyMode,'surface');
    assert.equal(patch.surface.type,type);
    if (kind) assert.equal(patch.origami.connectorKind,kind);
  }
  const surfaceState = applyDesignPatch(presetState,{surface:{type:'saddle'},origami:{assemblyMode:'surface',surfaceCols:3,surfaceRows:2}});
  const deformed = applyDesignPatch(surfaceState,{surface:{controlPoints:surfaceState.surface.controlPoints.map((p,i) => i ? p : {...p,dx:.25,dy:-.2,dz:.15})}});
  const normalSurface = runDesignPipeline(surfaceState), movedSurface = runDesignPipeline(deformed);
  const renderRack = (state, output) => renderToStaticMarkup(createElement(LeftControlRack, {
    state, output, viewport: {}, origamiSnapOptions: { rollDeg: 90, tiltDeg: 15 },
  }));
  const surfaceRack = renderRack(surfaceState, normalSurface);
  for (const label of ['① 单元与连接', '② 组合呈现', '三大曲面', '逐个吸附']) {
    assert(surfaceRack.includes('>' + label + '<'), 'Missing origami switch label: ' + label);
  }
  assert(surfaceRack.includes('修改单元') && !surfaceRack.includes('折纸样式（8 种）'));
  assert(!surfaceRack.includes('③ 逐个吸附'));
  assert(surfaceRack.includes('曲面形状与调形') && surfaceRack.includes('横向单元数'));
  assert(normalSurface.origamiAssembly.ports.some((p,i) => faceVector(p.position).distanceTo(faceVector(movedSurface.origamiAssembly.ports[i].position)) > .1));
  release(normalSurface);
  release(movedSurface);
  for (const [msg,cols,rows] of [['密一点',4,3],['稀疏',2,1],['9×5',9,5]]) {
    const patch = (await ask(msg,surfaceState)).patch.origami;
    assert.deepEqual([patch.surfaceCols,patch.surfaceRows],[cols,rows]);
  }
  assert.equal((await ask('编辑连接',surfaceState)).patch.origami.assemblyMode,'single');
  const snapped = (await ask('再吸附 3 个模块')).patch;
  assert.equal(snapped.origami.assemblyMode,'snap');
  assert.equal(snapped.origami.snappedUnits.length,3);
  const snapState = applyDesignPatch(presetState,snapped);
  const more = (await ask('吸附2个模块',snapState)).patch;
  const grownState = applyDesignPatch(snapState,more);
  const grown = runDesignPipeline(grownState);
  const snapRack = renderRack(grownState, grown);
  assert(snapRack.includes('吸附一个模块') && !snapRack.includes('曲面形状与调形'));
  const { ports } = grown.origamiAssembly;
  const rootPorts = ports.filter(p => p.unitId === 'U1');
  const definitions = rootPorts.map(({ portId: id, kind, targetIndex }) => ({ id, kind, targetIndex }));
  const target = ports.find(p => p.unitId !== 'U1' && !p.occupied);
  const clicked = findNextSnapAttachment(ports, definitions, grownState.origami.snappedUnits, target);
  assert.equal(clicked.parentId, target.unitId);
  assert.equal(clicked.parentPortId, target.portId);
  const local = faceVector(rootPorts.find(p => p.portId === target.portId).position);
  const distances = rootPorts.map(p => local.distanceTo(faceVector(p.position)));
  close(distances[rootPorts.findIndex(p => p.portId === clicked.childPortId)], Math.max(...distances));
  assert.equal(findNextSnapAttachment(ports, definitions, grownState.origami.snappedUnits, ports.find(p => p.occupied)), undefined);
  assert.equal(grown.origamiAssembly.unitCount,6);
  release(grown);
  assert.deepEqual(applyDesignPatch(snapState,{origami:{assemblyMode:'single'}}).origami.snappedUnits,snapState.origami.snappedUnits);
  assert.deepEqual(applyDesignPatch(snapState,{origami:{snappedUnits:[]}}).origami.snappedUnits,[]);
  const compared = await ask('对比折纸三大曲面方案',base);
  assert.deepEqual(compared.variants.map(v => v.patch.surface.type).sort(),['mobius','saddle','torus']);
  assert(compared.variants.every(v => v.patch.module === 'origami' && v.patch.origami.assemblyMode === 'surface'));
  console.log('PASS modular origami', {modularCases});
  stats.sheets = presetSheets;
  console.log('PASS custom origami', { customCases, undersizedBeds:2 });
  console.log('PASS standalone origami', stats);
} finally {
  await vite.close();
}
