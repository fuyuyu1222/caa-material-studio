import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import { createServer } from 'vite';

const vite = await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});
try {
  const {WORKSHOP_RECIPES, PULLCUT_PATTERN_PRESETS, UNIT_MODEL_CONNECT_LAYOUTS} = await vite.ssrLoadModule('/src/data/presets.ts');
  const {applyDesignPatch, askMaterialAgent, DEFAULT_DEEPSEEK_SETTINGS} = await vite.ssrLoadModule('/src/ai/deepseek.ts');
  const {runDesignPipeline} = await vite.ssrLoadModule('/src/engine/pipeline.ts');
  const {pickPullCutPoint,pickPullCutFace} = await vite.ssrLoadModule('/src/engine/pullCut.ts');
  const {parsePullCutFile,generatePullCutTemplateSVG} = await vite.ssrLoadModule('/src/engine/pullCutImport.ts');
  const {planUnitColumnCopy} = await vite.ssrLoadModule('/src/engine/unitModel.ts');
  const {exportLayoutToDXF} = await vite.ssrLoadModule('/src/exporters/dxf.ts');
  const {exportLayoutToSVG} = await vite.ssrLoadModule('/src/exporters/svg.ts');
  const {buildXRManifest} = await vite.ssrLoadModule('/src/exporters/xrExport.ts');
  const {encodePhase2ShareUrl} = await vite.ssrLoadModule('/src/xr/assetAdapter.ts');
  const base=WORKSHOP_RECIPES.find(s => s.module==='pullCut');
  const change=(pullCut,state=base) => applyDesignPatch(state,{pullCut});
  const connect={assemblyMode:'connect'};
  const child={id:'PC2',parentId:'PC1',parentPortId:'P2',childPortId:'P1',rollDeg:15};
  let cases=0;
  function check(state,count,pins,inspect) {
    const o=runDesignPipeline(state), a=o.pullCutAssembly;
    try {
      assert.equal(o.unitModelAssembly,undefined);
      assert.equal(a.rootId,'PC1');
      assert.equal(a.unitCount,count);
      assert.equal(a.jointCount,pins);
      assert.equal(o.parts2D.length,count);
      assert.equal(o.stability.partCount,count);
      assert.equal(o.nestedLayout.placements.length,count);
      assert.equal(o.assemblySteps.length,a.mode==='single' ? 2 : count);
      assert.deepEqual(o.parts2D.map(p=>p.id),o.parts3D.filter(p=>p.group==='PANEL').map(p=>p.id));
      assert.equal(new Set(o.parts2D.map(p=>p.id)).size,count);
      const laced=a.mode==='connect' && a.connectLayout==='rimPair' && state.pullCut.rimLacing;
      if (laced) assert(a.rimLace.count>0);
      assert(o.parts2D.every(p=>p.cutPaths.length>0 && p.cutCircles.length===(laced?a.rimLace.count:0)));
      assert(a.maxGapMm<1e-5);
      assert(a.ports.every(p=>[...p.position,...p.normal,...p.tangent].every(Number.isFinite)));
      assert(o.parts3D.every(p=>p.geometry.attributes.position.array.every(Number.isFinite)));
      for (const j of a.joints) {
        for (const [id,port,point] of [[j.unitA,j.portA,j.from],[j.unitB,j.portB,j.to]]) {
          const hit=a.ports.find(p=>p.unitId===id && p.portId===port);
          assert(hit?.occupied);
          assert.deepEqual(hit.position,point);
        }
      }
      inspect?.(o,a);
      cases++;
      return o.stability.estimatedWeightGrams;
    } finally {
      o.baseSurfaceGeometry.dispose();
      for (const part of o.parts3D) part.geometry.dispose();
    }
  }
  const demo=WORKSHOP_RECIPES.find(s => s.module==='pullCut' && s.pullCut.connectLayout==='ring');
  check(demo,6,6,(_,a)=>assert.equal(a.connectLayout,'ring'));
  const customPattern=await parsePullCutFile('sample.svg',generatePullCutTemplateSVG());
  const patterns=[...PULLCUT_PATTERN_PRESETS.map(p=>({pattern:p.id,...p.defaults})),
    {sourceMode:'custom',customPattern,sheetDiameter:110}];
  for (const pattern of patterns) {
    const single=change(pattern);
    const weight=check(single,1,0,(o,a)=>{
      assert.equal(a.candidates.filter(p=>p.kind==='point').length,8);
      assert.equal(a.ports.length,0);
      assert.equal(o.parts2D[0].id,'PC1');
    });
    for (const {id} of UNIT_MODEL_CONNECT_LAYOUTS) {
      const state=change({...connect,connectLayout:id,snappedUnits:[child]},single);
      const [count,pins]=({staggeredGrid:[6,7],chain:[6,5],ring:[6,6],hingeStrip:[6,10],snap:[2,1]})[id];
      const mass=check(state,count,pins,(o,a)=>{
        if (id==='ring') {
          assert.equal(a.joints.at(-1).unitB,'PC1');
          assert.match(o.assemblySteps.at(-1).description,/PC1/);
        }
        assert.equal(o.parts2D[0].cutPaths.length,o.parts2D.at(-1).cutPaths.length);
      });
      assert(Math.abs(mass-count*weight)<1e-5);
    }
  }
  // At rest, round panels touch at the perimeter without overlapping.
  for (const chainCount of [3,4,6,9,12]) {
    check(change({...connect,connectLayout:'ring',chainCount}),chainCount,chainCount,o=>{
      const centers=o.parts3D.map(p=>new Vector3(...p.centroid));
      centers.forEach((p,i)=>assert(Math.abs(p.distanceTo(centers[(i+1)%chainCount])-200)<.4));
    });
  }
  const snaps={...connect,connectLayout:'snap',showPins:true};
  const auto=change({...snaps,snappedUnits:[child]});
  check(change({assemblyMode:'single'},auto),1,0,(_,a)=>{
    assert.deepEqual(a.ports.map(p=>p.portId),['P1','P2','P3','P4']);
    assert.equal(a.candidates.filter(p=>p.selected).length,4);
  });
  const shared=change({pivotMotionDeg:45},auto);
  const url=new URL(encodePhase2ShareUrl(shared,'http://localhost/'));
  const delta=JSON.parse(Buffer.from(new URLSearchParams(url.hash.slice(1)).get('d'),'base64url'));
  const linked=applyDesignPatch(base,delta);
  assert.equal(linked.pullCut.pivotMotionDeg,45);
  check(linked,2,1);
  const fromFace=change({connectorKind:'face',connectionPorts:[0,2,1,3].map((targetIndex,i)=>
    ({kind:'face',id:'P'+(i+1),targetIndex}))});
  const strip=change({...connect,connectLayout:'hingeStrip'},fromFace);
  assert.equal(strip.pullCut.connectorKind,'point');
  check(strip,6,10,(_,a)=>assert.deepEqual(a.ports.slice(0,4).map(p=>p.targetIndex),[0,2,1,3]));
  const hinge={...child,parentPortId:'P1',parentPortId2:'P3',childPortId:'P3',childPortId2:'P1'};
  const state=change({...snaps,snappedUnits:[hinge,{...child,id:'PC3',parentPortId:'P1'}]});
  assert.deepEqual(state.pullCut.snappedUnits,[hinge]);
  assert.deepEqual(state.unitModel,base.unitModel);
  check(state,2,2,(o,a)=>{
    const plan=planUnitColumnCopy(a,[hinge],{side:1,rollDeg:12,flip:false});
    assert.equal(plan.units.length,2);
    const copy=change({snappedUnits:[hinge,...plan.units]},state);
    const restored=applyDesignPatch(base,JSON.parse(JSON.stringify(copy)));
    assert.deepEqual(copy.pullCut,restored.pullCut);
    check(restored,4,6,out=>{
      const m=JSON.parse(buildXRManifest(restored,out));
      assert.deepEqual(m.partMeta.map(p=>p.id),['PC1','PC2','PC3','PC4','PC-PINS']);
      assert.deepEqual(m.assemblySteps.at(-1).partIds,['PC4','PC-PINS']);
      const layout=out.nestedLayout;
      let paths=0, contours=0;
      for (let i=0;i<layout.sheetCount;i++) {
        paths+=(exportLayoutToSVG(layout,i).match(/<polyline /g)??[]).length;
        contours+=(exportLayoutToDXF(layout,i).match(/POLYLINE\r\n8\r\nCUT/g)??[]).length;
      }
      assert.equal(paths,4*72);
      assert.equal(contours,4*(72+2));
    });
  });
  // Track a point on an actual triangle through lift, twist, thickness and floor translation.
  const weights=[.2,.3,.5];
  let hit,sheetPoint;
  check(base,1,0,o=>{
    const geometry=o.parts3D[0].geometry;
    const start=Math.floor(geometry.userData.sheetTopology.faceIndices/9)*3;
    hit={vertices:Array.from(geometry.index.array.slice(start,start+3)),weights};
    sheetPoint=pickPullCutPoint(base.pullCut,hit);
  });
  for (const connectorKind of ['point','face']) for (const pullProgress of [0,.5,1]) {
    const c=change({connectorKind,pullProgress,twistDeg:65,pullMode:'doublePull',
      connectionPorts:[{kind:connectorKind,id:'P1',targetIndex:-1,sheetPoint}]});
    check(c,1,0,(o,a)=>{
      const geometry=o.parts3D[0].geometry, pos=geometry.attributes.position;
      const point=new Vector3();
      hit.vertices.forEach((i,k)=>{
        const p=new Vector3().fromBufferAttribute(pos,i);
        if (connectorKind==='point') p.lerp(new Vector3().fromBufferAttribute(pos,i+geometry.userData.sheetTopology.skinVertices),.5);
        point.addScaledVector(p,weights[k]);
      });
      assert(point.distanceTo(new Vector3(...a.ports[0].position))<1e-4);
    });
  }
  // Local edits, snapshots and design links must agree on which slit lip was picked.
  const controlPoints=['PC1','PC2'].map((unitId,i)=>({
    id:'C'+(i+1),unitId,sheetPoint,faceHint:pickPullCutFace(base.pullCut,hit),
    offset:[.06,i ? -.08 : .09,-.02],radius:.13,
  }));
  const paired=change({...connect,connectLayout:'rimPair',controlPoints});
  const saved=applyDesignPatch(base,JSON.parse(JSON.stringify(paired)));
  const share=new URL(encodePhase2ShareUrl(saved,'http://localhost/'));
  const params=JSON.parse(Buffer.from(new URLSearchParams(share.hash.slice(1)).get('d'),'base64url'));
  const fromLink=applyDesignPatch(base,params);
  const singleAgain=change({assemblyMode:'single'},fromLink);
  const backToPair=change({...connect,twistDeg:40,sheetDiameter:210},singleAgain);
  check(singleAgain,1,0,o=>assert.deepEqual(o.controlHandles.map(p=>p.id),['C1']));
  for (const s of [paired,saved,fromLink,backToPair]) {
    assert.deepEqual(s.pullCut.controlPoints,controlPoints);
    check(s,2,1,o=>{
      assert.deepEqual(o.controlHandles.map(p=>p.id),['C1','C2']);
      assert.deepEqual(JSON.parse(buildXRManifest(s,o)).designState.pullCut.controlPoints,controlPoints);
    });
  }
  assert.deepEqual(change({pattern:'spiralCut'},paired).pullCut.controlPoints,[]);
  assert.deepEqual(change({sourceMode:'custom',customPattern},paired).pullCut.controlPoints,[]);
  const many=Array.from({length:16},(_,i)=>({...controlPoints[0],id:'C'+(i+1),offset:[-.9,.8,0],radius:4}));
  const cleaned=change({controlPoints:[null,{...many[0],offset:[NaN,0,0]},many[0],...many]}).pullCut.controlPoints;
  assert.equal(cleaned.length,12);
  assert.equal(new Set(cleaned.map(p=>p.id)).size,12);
  assert.deepEqual(cleaned[0].offset,[-.35,.35,0]);
  assert.equal(cleaned[0].radius,.6);
  assert.equal(applyDesignPatch(base,{unitModel:{connectLayout:'rimPair'}}).unitModel.connectLayout,base.unitModel.connectLayout);
  const help=await askMaterialAgent('怎样添加控制点？',paired,{},[],{...DEFAULT_DEEPSEEK_SETTINGS,mode:'passcode',passcode:''});
  assert.match(help.reply,/影响半径/);
  assert.equal(help.patch,undefined);
  for (const [prompt,layout,n] of [['切花成型自由连接组合','staggeredGrid',6],
    ['拉花对接','rimPair',2],['双片外圈对接','rimPair',2],
    ['拉花星形辐射环 5 片','ring',5],['双点铰接延伸 3 片 2 列','hingeStrip',6],['拉花逐个搭接','snap',1]]) {
    const {patch}=await askMaterialAgent(prompt,base,{},[],{...DEFAULT_DEEPSEEK_SETTINGS,mode:'passcode',passcode:''});
    assert.equal(patch.module,'pullCut');
    const state=applyDesignPatch(base,patch);
    assert.equal(state.pullCut.connectLayout,layout);
    check(state,n,({rimPair:1,ring:5,staggeredGrid:7,hingeStrip:10,snap:0})[layout]);
  }
  console.log('PASS pull-cut presets, imported sheet, ports, joints, columns, snapshots, fabrication, XR and local prompts',{cases});
} finally { await vite.close(); }
