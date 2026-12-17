import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({ optimizeDeps:{ noDiscovery:true,include:[] },
  server:{ middlewareMode:true,hmr:false,watch:null }, appType:'custom' });
const load = file => vite.ssrLoadModule('/src/'+file+'.ts');
const close = (a,b,tol=1e-6) => assert(Math.abs(a-b)<tol,`${a} != ${b}`);
const length = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
function distance(p,a,b) {
  const x=b.x-a.x,y=b.y-a.y;
  const t=Math.min(1,Math.max(0,((p.x-a.x)*x+(p.y-a.y)*y)/(x*x+y*y||1)));
  return Math.hypot(p.x-a.x-x*t,p.y-a.y-y*t);
}
const holes = out => out.parts2D.flatMap(p => p.cutCircles);
const paths = out => out.parts2D.flatMap(p => p.cutPaths ?? []);
const release = out => {
  out.baseSurfaceGeometry.dispose();
  out.parts3D.forEach(p => p.geometry.dispose());
};
let checked = 0;
try {
  const { DEFAULT_DESIGN_STATE:base, ORIGAMI_PATTERN_PRESETS:presets, WORKSHOP_RECIPES:recipes, MATERIAL_PRESETS } = await load('data/presets');
  const { applyDesignPatch,askMaterialAgent } = await load('ai/deepseek');
  const { runDesignPipeline } = await load('engine/pipeline');
  const { sheetMoments,signedArea } = await load('engine/geometry');
  const { parseOrigamiFile,generateOrigamiTemplateSVG } = await load('engine/origamiImport');
  const { exportLayoutToDXF } = await load('exporters/dxf');
  const { exportLayoutToSVG } = await load('exporters/svg');
  const { pointInPolygon } = await load('engine/vectorImport');
  const states = ['edgeLace','metalFold'].map(hingeMode => recipes.find(p => p.module==='origami' && p.origami.hingeMode===hingeMode));
  const [lace,metal] = states;
  const run = (state,origami={},material={}) => runDesignPipeline(applyDesignPatch(state,{origami,material}));

  function check(out,state) {
    const lace = state.origami.hingeMode==='edgeLace';
    const {parts2D,parts3D,nestedLayout,stability,origamiAssembly,origamiCreases3D} = out;
    assert.equal(origamiAssembly.fabricationWarning,undefined);
    assert.deepEqual(nestedLayout.overflowParts,[]);
    assert.equal(parts3D.filter(p => p.group==='PANEL').length,parts2D.length);
    assert.equal(parts3D.some(p => p.hardwareKind==='cord'),lace);
    assert.equal(new Set(parts3D.map(p => p.id)).size,parts3D.length);
    assert(parts3D.every(p => p.geometry.attributes.position.array.every(Number.isFinite)));
    assert(!out.assemblySteps.some(s => /拼插|齿榫|SCORE/.test(s.title+s.description)));
    assert(!stability.craftWarnings.some(s => /齿榫/.test(s)));
    const circles=holes(out), slits=paths(out);
    assert(circles.length>0);
    assert(parts2D.every(p => !p.scoreLines.length && p.engraveTexts.length));
    if (lace) {
      assert.equal(circles.length%2,0);
      assert.equal(slits.length,0);
      for (const part of parts2D) {
        const loop=part.cutPolygons[0];
        part.cutCircles.forEach(({cx:x,cy:y,r},i) => {
          const p={x,y};
          assert(pointInPolygon(p,loop));
          for (let k=1;k<loop.length;k++) assert(distance(p,loop[k-1],loop[k])>r+1e-6);
          for (const q of part.cutCircles.slice(0,i)) assert(Math.hypot(x-q.cx,y-q.cy)>r+q.r+1e-6);
        });
      }
    } else {
      assert.equal(parts2D.length,origamiAssembly.unitCount);
      assert(slits.length>0 && slits.every(p => p.length===2));
      assert.equal(origamiCreases3D.reduce((n,c) => n+c.perforation.dots.length,0),circles.length);
      assert.equal(origamiCreases3D.reduce((n,c) => n+c.perforation.dashes.length,0),slits.length);
      const lookup = new Map(parts2D.map(p => [p.id,p]));
      for (const line of origamiCreases3D) {
        const p=lookup.get(line.partId ?? 'O-SHEET');
        const {dots,dashes,radius}=line.perforation;
        assert(dots[0]>0 && dots.at(-1)<1 && dashes.length>0);
        close(p.cutCircles[0].r,radius);
        assert(dashes.every(([a,b],i) => dots[i]<a && a<b && b<dots[i+1]));
      }
    }
    let net=0;
    for (const p of parts2D) net+=Math.abs(signedArea(p.cutPolygons[0]))-p.cutCircles.reduce((n,c)=>n+Math.PI*c.r*c.r,0);
    const mass=net*state.material.thickness*MATERIAL_PRESETS[state.material.id].densityKgM3*1e-6;
    close(stability.estimatedWeightGrams,mass);
    if (lace && origamiAssembly.mode==='single') {
      const actual=parts3D.filter(p => p.group==='PANEL').reduce((n,p)=>n+sheetMoments(p.geometry).area,0);
      close(actual/net,1,.003); // 16-sided rims approximate the circle in the preview.
    }
    for (let sheet=0;sheet<nestedLayout.sheetCount;sheet++) {
      const list=nestedLayout.placements.filter(p=>p.sheetIndex===sheet).map(p=>p.part);
      const svg=exportLayoutToSVG(nestedLayout,sheet),dxf=exportLayoutToDXF(nestedLayout,sheet);
      const nc=holes({parts2D:list}).length, np=paths({parts2D:list}).length;
      assert(!/stroke-dasharray|NaN|Infinity/.test(svg+dxf));
      assert.equal(svg.split('<circle ').length-1,nc);
      assert.equal(svg.split('<polyline ').length-1,np);
      assert.equal(dxf.split('\r\nCIRCLE\r\n8\r\nCUT\r\n').length-1,nc);
      assert.equal(dxf.split('POLYLINE\r\n8\r\nCUT\r\n66\r\n1\r\n10\r\n0\r\n20\r\n0\r\n30\r\n0\r\n70\r\n0\r\n').length-1,np);
    }
    checked++;
  }

  for (const state of states) {
    for (const {id,defaults} of presets) {
      let drawing;
      for (const foldProgress of [0,defaults.foldProgress,1]) {
        const out=run(state,{...defaults,pattern:id,foldProgress});
        try {
          check(out,state);
          drawing ??= out.parts2D;
          assert.deepEqual(out.parts2D,drawing,'Fabrication geometry must not change when folding');
        } catch (cause) { throw new Error([id,state.origami.hingeMode,foldProgress].join('/'),{cause}); }
        finally {release(out);}
      }
    }
    const template=parseOrigamiFile('三浦.svg',generateOrigamiTemplateSVG());
    for (const edit of [
      {sourceMode:'custom',customPattern:template},
      {assemblyMode:'surface',surfaceRows:2,surfaceCols:3},
      {assemblyMode:'snap',snappedUnits:[{id:'U2',parentId:'U1',parentPortId:'face-10',childPortId:'face-19'}]},
    ]) {
      const out=run(state,edit);
      check(out,state);
      if (edit.assemblyMode==='snap') assert.equal(out.origamiAssembly.unitCount,2);
      release(out);
    }
  }
  // The centre fold in a two-panel drawing must have identical holes on both sides.
  const simple=parseOrigamiFile('pair.svg','<svg width="120mm" height="80mm" viewBox="0 0 120 80"><rect width="120" height="80" stroke="#000"/><path d="M60 0V80" stroke="#f00"/></svg>');
  const custom={sourceMode:'custom',customPattern:simple,sheetWidth:120,laceHoleMm:3,lacePitchMm:12,laceInsetMm:5};
  const pair=run(lace,custom), hidden=run(lace,{...custom,showLacing:false});
  const [left,right]=pair.parts2D.map(p=>p.cutCircles);
  assert.equal(left.length,right.length);
  assert(left.length>=5);
  left.forEach((c,k)=>{
    close(c.cx+right[k].cx,60); close(Math.min(c.cx,right[k].cx),5);
    close(c.cy,right[k].cy); close(c.r,1.5);
    if(k)close(Math.abs(c.cy-left[k-1].cy),12);
  });
  assert.deepEqual(pair.parts2D,hidden.parts2D);
  assert(!hidden.parts3D.some(p=>p.hardwareKind==='cord'));
  release(pair); release(hidden);
  const cut=run(metal,{...custom,foldDotMm:1.6,foldDashMm:7,foldBridgeMm:2});
  const dots=holes(cut), dashes=paths(cut);
  assert.equal(dots.length,dashes.length+1);
  dashes.forEach(([a,b],k)=>{
    close(length(a,b),7);
    for (const [p,c] of [[a,dots[k]],[b,dots[k+1]]]) {
      close(c.r,.8); close(p.x,60); close(length(p,{x:c.cx,y:c.cy})-c.r,2);
    }
  });
  const tiny=run(metal,{...custom,sheetWidth:20,foldBridgeMm:6,foldDashMm:15});
  assert.equal(paths(tiny).length,0); assert(tiny.origamiAssembly.fabricationWarning);
  const offline={mode:'passcode',passcode:''};
  for (const [query,mode,key,value] of [['折纸打孔穿线，孔距 12 mm','edgeLace','lacePitchMm',12],
    ['折纸点划折痕，留桥 2 mm','metalFold','foldBridgeMm',2]]) {
    const {patch}=await askMaterialAgent(query,base,cut.stability,[],offline);
    assert.equal(patch.origami.hingeMode,mode);
    assert.equal(patch.origami[key],value);
    assert.equal(patch.material?.thickness,undefined);
  }
  release(cut);release(tiny);
  console.log('PASS origami fabrication',{checked,pairedHoles:left.length,dotDashRuns:dashes.length});
} finally { await vite.close(); }
