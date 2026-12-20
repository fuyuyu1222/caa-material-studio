import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});
try {
  const {sculptPullCut,samplePullCutOffset}=await vite.ssrLoadModule('/src/engine/pullCutSculpt.ts');
  const {sheetFaceAtHit,sheetPointAtHit,locateSheetPoint}=await vite.ssrLoadModule('/src/engine/pullCutPorts.ts');
  const {triangulateDrawing}=await vite.ssrLoadModule('/src/engine/pullCutMesh.ts');
  const {generatePullCut,pickPullCutFace,pickPullCutPoint,pickPullCutOffset}=await vite.ssrLoadModule('/src/engine/pullCut.ts');
  const {parsePullCutFile,generatePullCutTemplateSVG}=await vite.ssrLoadModule('/src/engine/pullCutImport.ts');
  const {WORKSHOP_RECIPES,PULLCUT_PATTERN_PRESETS}=await vite.ssrLoadModule('/src/data/presets.ts');
  const close=(a,b,tol=1e-4)=>assert(Math.abs(a-b)<tol,`${a} vs ${b} (tol ${tol})`);
  const target=(h,d,tol)=>h.position.forEach((v,k)=>close(v-h.basePosition[k],h.offset[k]*d,tol));

  // Two parallel slits. Deliberately set identical lift on both lips so
  // selection cannot be solved simply by comparing planar coordinates or u.
  const d=200;
  const path=(...coords)=>coords.map(([x,y])=>({x,y}));
  const mesh=triangulateDrawing({
    outer:path([-100,-100],[100,-100],[100,100],[-100,100]), holes:[],
    slits:[0,12].map(y=>path([-90,y],[90,y])),
  },d);
  const {points,faces,boundary}=mesh, n=points.length;
  const rim=boundary.flatMap((b,i)=>b===0?[i]:[]);
  const sheet={...mesh,rim,walls:[],u:new Float64Array(n)};
  const flat=Float32Array.from(points.flatMap(p=>[p.x,0,-p.y]));
  const triangles=[];
  for (let i=0;i<faces.length;i+=3) triangles.push(faces.slice(i,i+3));
  function lip(x,sign) {
    const face=triangles.find(f=>f.filter(i=>points[i].y===0).length===2 &&
      f.some(i=>sign*points[i].y>0) && f.some(i=>points[i].x<x) && f.some(i=>points[i].x>x) &&
      f.filter(i=>points[i].y===0).every(i=>Math.abs(points[i].x-x)<2.4));
    const [a,b]=face.filter(i=>points[i].y===0);
    const t=(x-points[a].x)/(points[b].x-points[a].x);
    const k=2*n+sheet.walls.length;
    sheet.walls.push(a,a+n,b+n,b);
    const hit={vertices:[k,k+1,k+2],weights:[(1-t)/2,(1-t)/2,t]};
    const faceHint=sheetFaceAtHit(sheet,hit), sheetPoint=sheetPointAtHit(sheet,d,hit);
    assert.deepEqual(faceHint,[a,a,b]);
    const located=locateSheetPoint(sheet,d,sheetPoint,faceHint);
    assert(located.vertices.includes(a) && located.vertices.includes(b));
    return {id:'pin'+x+':'+sign,unitId:'PC1',sheetPoint,faceHint,radius:.18,offset:[0,.12,0]};
  }
  const top=lip(0,1), bottom=lip(0,-1), second=lip(15,1);
  const deform=(pins,lock=false)=>{
    const positions=flat.slice();
    const result=sculptPullCut(sheet,d,positions,pins,lock);
    return {...result,positions};
  };
  assert.deepEqual(deform([]).positions,flat);
  assert.deepEqual(deform([{...top,offset:[0,0,0]}]).positions,flat);
  const one=deform([top]);
  assert.deepEqual(one.warnings,[]);
  target(one.handles[0],d);
  assert.deepEqual(one.handles[0].basePosition,[0,0,0]);
  for (const i of bottom.faceHint) assert.equal(one.positions[3*i+1],0);
  points.forEach(({x,y},i)=>{
    if (Math.abs(x)>=36 || y<0 || y>12) assert.equal(one.positions[3*i+1],0);
  });
  const moved=o=>points.filter((_,i)=>o.positions[3*i+1]!==0).length;
  assert(moved(one)>moved(deform([{...top,radius:.08}])));
  assert(moved(one)<moved(deform([{...top,radius:.28}])));
  const along=points.flatMap(({x,y},i)=>y===0 && x>0 && one.positions[3*i+1]>0 ?
    [[x,one.positions[3*i+1]]] : []).sort((a,b)=>a[0]-b[0]);
  assert(along.length>10);
  along.slice(1).forEach(([,v],i)=>assert(v<along[i][1] && along[i][1]-v<3));
  const multi=deform([top,{...second,offset:[.06,-.05,.03]},{...bottom,offset:[.01,-.1,0]}]);
  for (const h of multi.handles) target(h,d,.01);
  const wallHit={vertices:[2*n+8,2*n+9,2*n+10],weights:[.25,.25,.5]};
  const offset=samplePullCutOffset(sheet,d,[top],false,wallHit);
  const added={...second,offset,sheetPoint:sheetPointAtHit(sheet,d,wallHit)};
  const after=deform([top,added]);
  const [a,,b]=added.faceHint;
  close(offset[1]*d,(one.positions[3*a+1]+one.positions[3*b+1])/2);
  assert(offset[1]>0 && offset[1]<top.offset[1]);
  for (const h of after.handles) target(h,d,.01);
  for (const other of [top,lip(.01,1)]) {
    const packed=deform([top,{...other,id:'duplicate',offset:[0,-.12,0]}]);
    assert(packed.positions.every(Number.isFinite));
    for (const h of packed.handles) assert(Math.abs(h.position[1])<1);
    points.forEach((_,i)=>assert(Math.abs(packed.positions[i*3+1])<=.12*d*1.15));
  }
  const nearRim=lip(87,1);
  const free=deform([nearRim]);
  assert(rim.some(i=>free.positions[3*i+1]!==0));
  const locked=deform([nearRim],true);
  rim.forEach(i=>assert.equal(locked.positions[3*i+1],0));
  const bad=deform([{...top,id:'rim',sheetPoint:[.5,0,0]},{...top,id:'outside',sheetPoint:[1,0,0]}],true);
  assert.equal(bad.handles.length,0);
  assert.equal(bad.warnings.length,2);
  assert.deepEqual(bad.positions,flat);
  const invalid=deform([{...top,offset:[0,NaN,0]}]);
  assert.equal(invalid.warnings.length,1);
  assert.deepEqual(invalid.positions,flat);
  target(deform([top]).handles[0],d);
  const stale=deform([{...top,sheetPoint:[.1,.2,0],faceHint:[n,n+1,n+2]}]);
  target(stale.handles[0],d);
  close(stale.handles[0].basePosition[0],20);
  close(stale.handles[0].basePosition[2],-40);

  // Replay offsets with the same material picks. Confirm the cache leaves
  // the result independent of drag history and honours a radius change.
  const start=performance.now();
  for (let i=0;i<300;i++) {
    const pin={...top,offset:[.003,.1*Math.sin(i*.03),-.007]};
    const drag=deform([pin,second]);
    target(drag.handles[0],d,.01);
  }
  const dragMs=performance.now()-start;
  assert.deepEqual(deform([top]).positions,one.positions);

  // Real presets, plus an imported SVG. Check actual skin midpoints, picked
  // from the reverse face and followed through twist, lift and deformation.
  const base=WORKSHOP_RECIPES.find(s=>s.module==='pullCut');
  const customPattern=await parsePullCutFile('sample.svg',generatePullCutTemplateSVG());
  const patterns=[...PULLCUT_PATTERN_PRESETS.map(p=>({pattern:p.id,...p.defaults})),
    {sourceMode:'custom',customPattern,sheetDiameter:110}];
  for (const pattern of patterns) {
    const c={...base.pullCut,...pattern};
    const generate=(extra)=>generatePullCut({...base,pullCut:{...c,...extra}});
    const original=generate({}), g=original.parts3D[0].geometry;
    const {skinVertices:count,faceIndices}=g.userData.sheetTopology;
    const k=faceIndices+Math.floor(faceIndices/6)*3;
    const hit={vertices:Array.from(g.index.array.slice(k,k+3)),weights:[.2,.3,.5]};
    const faceHint=pickPullCutFace(c,hit), sheetPoint=pickPullCutPoint(c,hit);
    assert.deepEqual(faceHint,hit.vertices.map(i=>i-count));
    const pin={id:'a',unitId:'PC1',faceHint,sheetPoint,radius:.18,offset:[0,0,0]};
    const zero=generate({controlPoints:[pin]});
    assert.deepEqual(zero.parts3D[0].geometry.attributes.position.array,g.attributes.position.array);
    const controlPoints=[{...pin,offset:[.036,.09,-.024]}];
    const pulled=generate({controlPoints,twistDeg:35,pullProgress:.7});
    const narrow=generate({controlPoints:[{...pin,radius:.04,offset:[0,.09,0]}]});
    target(narrow.controlHandles[0],c.sheetDiameter);
    assert.deepEqual(pulled.parts2D,original.parts2D);
    const h=pulled.controlHandles[0], data=pulled.parts3D[0].geometry.attributes;
    assert.equal(h.id,pin.id);
    target(h,c.sheetDiameter);
    pickPullCutOffset({...c,controlPoints},hit,'PC1').forEach((v,j)=>close(v,h.offset[j]));
    assert.deepEqual(pickPullCutOffset({...c,controlPoints},hit,'PC2'),[0,0,0]);
    assert(data.position.array.every(Number.isFinite) && data.normal.array.every(Number.isFinite));
    h.position.forEach((v,j)=>close(v,faceHint.reduce((sum,i,l)=>{
      const p=data.position.array;
      return sum+hit.weights[l]*(p[3*i+j]+p[3*(i+count)+j])/2;
    },0)));
    for (const out of [original,zero,pulled,narrow]) out.parts3D.forEach(p=>p.geometry.dispose());
  }
  console.log('PASS pull sculpt: separated slit lips, walls, local support, multipoint, pinned rim, reverse skin, unchanged cutting paths',
    {patterns:patterns.length,vertices:n,drags:300,sculptMs:Math.round(dragMs)});
} finally { await vite.close(); }
