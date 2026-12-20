import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { DoubleSide, Mesh, MeshBasicMaterial, Raycaster, Vector3 } from 'three';

const vite=await createServer({configFile:false,server:{middlewareMode:true,hmr:false,watch:null},
  optimizeDeps:{noDiscovery:true,include:[]},appType:'custom'});
const material=new MeshBasicMaterial({side:DoubleSide});
try {
  const load=path=>vite.ssrLoadModule('/src/'+path+'.ts');
  const {PULLCUT_RIM_EXAMPLE:base,PULLCUT_PATTERN_PRESETS}=await load('data/presets');
  const {applyDesignPatch:apply,askMaterialAgent,DEFAULT_DEEPSEEK_SETTINGS}=await load('ai/deepseek');
  const {runDesignPipeline:run}=await load('engine/pipeline');
  const {parsePullCutFile}=await load('engine/pullCutImport');
  const {placedLaserGeometry,netCutArea}=await load('engine/nesting');
  const {exportLayoutToDXF}=await load('exporters/dxf');
  const {exportLayoutToSVG}=await load('exporters/svg');
  const {exportLayoutToAI}=await load('exporters/ai');
  const {encodePhase2ShareUrl}=await load('xr/assetAdapter');
  const near=(a,b,tol=1e-5)=>assert(Math.abs(a-b)<tol, a+' vs '+b);
  const state=(pullCut,material)=>apply(base,{pullCut,material});
  const dispose=o=>{o.baseSurfaceGeometry.dispose();for(const p of o.parts3D)p.geometry.dispose()};
  let pairs=0,sheets=0;
  function check(s, expected, raycast=false) {
    const o=run(s), a=o.pullCutAssembly, layout=o.nestedLayout;
    const [p,q]=o.parts2D, circles=p.cutCircles;
    try {
      assert(a.rimLace, 'missing lacing data');
      if (expected!==undefined) assert.equal(circles.length,expected,a.warning);
      assert.equal(a.rimLace.count,circles.length);
      assert.deepEqual(circles,q.cutCircles);
      assert.equal(layout.placements.length,2);
      assert(a.maxGapMm<1e-5);
      if(!circles.length) {
        assert.match(a.rimLace.warning,/未生成穿线孔/);
        assert(o.stability.craftWarnings.some(t=>t.includes(a.rimLace.warning)));
        return;
      }
      pairs+=circles.length;
      assert.match(o.assemblySteps[1].description,/穿线/);
      assert(circles.every(c=>c.r===s.pullCut.rimHoleMm/2));
      const outline=a.ports[0].faceOutline;
      const x0=Math.min(...outline.map(v=>v[0])),z0=Math.max(...outline.map(v=>v[2])),y0=a.ports[0].position[1];
      for(const [k,{geometry:g}] of o.parts3D.entries()){
        near(g.userData.flatAreaMm2,netCutArea(p));
        const {position:v}=g.attributes, n=g.userData.sheetTopology.skinVertices;
        const side=(k ? -1 : 1), y=y0+side*s.material.thickness;
        const mesh=new Mesh(g,material);
        for(const {cx,cy,r} of circles) {
          const x=x0+cx,z=z0-cy;
          let rim=0;
          for(let i=0;i<n;i++){
            if(Math.abs(v.getX(i)-x)>r+.001 || Math.abs(Math.hypot(v.getX(i)-x,v.getZ(i)-z)-r)>.00008) continue;
            if(Math.abs(v.getY(i)-y)>.00008) continue;
            near(v.getX(i+n),v.getX(i));near(v.getZ(i+n),v.getZ(i));near(v.getY(i+n),y0,.00008);
            rim++;
          }
          assert(rim>=32,'3D rim does not match the laser hole at '+[x,z]);
          if(raycast) {
            const ray=new Raycaster(new Vector3(x,y0-side*.05,z),new Vector3(0,side,0),0,s.material.thickness+.1);
            assert.equal(ray.intersectObject(mesh,false).length,0,'a skin covers the hole');
          }
        }
      }
      for(let i=0;i<layout.sheetCount;i++) {
        const target=layout.placements.filter(p=>p.sheetIndex===i).flatMap(p=>placedLaserGeometry(p).circles);
        const svg=exportLayoutToSVG(layout,i),dxf=exportLayoutToDXF(layout,i),ai=exportLayoutToAI(layout,i);
        const cut=ai.split('(CUT) Ln\n')[1].split('\nLB\n')[0];
        const arcs=[...cut.matchAll(/^([-\d.]+) ([-\d.]+) m\n((?:[-\d. ]+ c\n){4})s$/gm)];
        assert.equal(arcs.length,target.length);
        assert.equal((dxf.match(/\nCIRCLE\r\n8\r\nCUT/g)??[]).length,target.length);
        assert.equal((svg.match(/<circle /g)??[]).length,target.length);
        target.forEach(({x,y,r},j)=>{
          assert(svg.includes('<circle cx="'+x+'" cy="'+y+'" r="'+r+'"/>'));
          assert(dxf.includes(['CIRCLE',8,'CUT',10,x,20,y,30,0,40,r].join('\r\n')+'\r\n'));
          const [,right,mid,paths]=arcs[j];
          const [up,left,down,end]=paths.trim().split('\n').map(s=>s.split(' ').slice(-3,-1).map(t=>Number(t)*25.4/72));
          near(right*25.4/72,x+r);near(mid*25.4/72,y);near(up[1],y+r);near(left[0],x-r);near(down[1],y-r);near(end[0],x+r);
        });
        sheets++;
      }
      return circles;
    } finally {dispose(o)}
  }
  const initial=check(base,41,true);
  const changed=state({rimPitchMm:18,rimHoleMm:2.4,rimInsetMm:3.5});
  check(changed,34,true);
  const saved=apply(base,JSON.parse(JSON.stringify(changed)));
  const link=new URL(encodePhase2ShareUrl(saved,'https://example.org/'));
  const patch=JSON.parse(Buffer.from(new URLSearchParams(link.hash.slice(1)).get('d'),'base64url'));
  check(apply(base,patch),34);
  const split=state({pullHeight:190,twistDeg:55,controlPoints:[
    {id:'C1',unitId:'PC1',sheetPoint:[.46,0,0],offset:[.04,.09,0],radius:.18},
    {id:'C2',unitId:'PC2',sheetPoint:[0,.46,0],offset:[0,-.06,.02],radius:.13}
  ]},{bedWidth:210,bedHeight:210});
  assert.deepEqual(check(split,41),initial);
  for (const {id,defaults} of PULLCUT_PATTERN_PRESETS) {
    const circles=check(state({pattern:id,...defaults}));
    assert(circles.length>=30);
  }
  // Force a rotated placement and a concave outline with an existing cutout.
  const customPattern=await parsePullCutFile('lace.svg','<svg width="110mm" height="90mm" viewBox="0 0 110 90">'+
    '<path d="M0 0H110V90H75V70H60V90H0Z"/><path d="M12 12H23V20H12Z"/>'+
    '<path d="M10 32H108"/><path d="M30 58H100"/></svg>');
  assert(check(state({sourceMode:'custom',customPattern,sheetDiameter:110},{bedWidth:100,bedHeight:240})).length>0);
  check(state({sheetDiameter:100,ringCount:18,bridgesPerRing:12,innerHoleRatio:.35,rimHoleMm:4,rimInsetMm:12}),0);
  for(const update of [{rimLacing:false},{assemblyMode:'single'},{connectLayout:'ring'}]){
    const out=run(state(update));
    assert(!out.pullCutAssembly.rimLace && out.parts2D.every(p=>!p.cutCircles.length));
    dispose(out);
  }
  const {patch:request}=await askMaterialAgent('外圈穿线孔径 2 mm，孔距 12 mm',base,{},[],{...DEFAULT_DEEPSEEK_SETTINGS,mode:'passcode',passcode:''});
  const parsed=apply(base,request);
  assert.equal(parsed.pullCut.sheetDiameter,200);
  assert.equal(parsed.pullCut.rimHoleMm,2);
  check(parsed,51);
  console.log('PASS paired through holes, net area, saved settings, rotated/multi-sheet SVG, DXF and AI', {pairs,sheets});
} finally {material.dispose();await vite.close()}
