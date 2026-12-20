import assert from 'node:assert/strict';
import { Line3, Vector3 } from 'three';
import { createServer } from 'vite';

const vite = await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});
try {
  const {planRimHoles}=await vite.ssrLoadModule('/src/engine/pullCutLace.ts');
  const {generatePullCut}=await vite.ssrLoadModule('/src/engine/pullCut.ts');
  const {parsePullCutFile}=await vite.ssrLoadModule('/src/engine/pullCutImport.ts');
  const {pointInPolygon}=await vite.ssrLoadModule('/src/engine/vectorImport.ts');
  const {WORKSHOP_RECIPES,PULLCUT_PATTERN_PRESETS}=await vite.ssrLoadModule('/src/data/presets.ts');
  const base=WORKSHOP_RECIPES.find(s => s.module==='pullCut');
  const eps=1e-6;
  const vec=p => new Vector3(p.x,p.y,0);
  const segments=(path,closed) => path.slice(closed?0:1).map((p,i) =>
    new Line3(vec(path[closed?(i+path.length-1)%path.length:i]),vec(p))).filter(line=>line.distanceSq()>0);
  let tests=0;

  function check(drawing,diameter=1.6,pitch=15,inset=3) {
    const {outer,holes,slits}=drawing;
    const args=[diameter,pitch,inset];
    const plan=planRimHoles(drawing,...args);
    assert.deepEqual(plan,planRimHoles(drawing,...args));
    const {circles,legs,pitchMm,skipped,warning}=plan;
    assert.equal(legs.length,circles.length);
    const count=circles.length+skipped;
    assert.equal(Boolean(warning),!!skipped || !circles.length);
    assert(Number.isFinite(pitchMm));
    for (const n of [count-1,count+1]) if (n>0 && count)
      assert(Math.abs(pitchMm-pitch)<=Math.abs(count*pitchMm/n-pitch)+eps);
    const boundary=segments(outer,true);
    const cuts=[...holes.flatMap(h=>segments(h,true)),...slits.flatMap(l=>segments(l,false))];
    const closest=new Vector3();
    const onRim=p => boundary.some(line=>line.closestPointToPoint(p,true,closest).distanceTo(p)<eps);
    let length=0, area=0;
    for (const [i,{cx,cy,r}] of circles.entries()) {
      assert.equal(r,diameter/2);
      const p=vec({x:cx,y:cy});
      const {center,edge}=legs[i];
      assert.deepEqual(center,{x:cx,y:cy});
      assert(edge.length>=1);
      assert.deepEqual(edge.at(-1),legs[(i+1)%legs.length].edge[0]);
      assert(Math.abs(vec(edge[0]).distanceTo(p)-inset)<eps);
      assert(onRim(vec(edge[0])));
      for (let j=1;j<edge.length;j++) {
        const a=vec(edge[j-1]), b=vec(edge[j]);
        assert(a.distanceTo(b)>0 && onRim(b));
        assert(onRim(a.clone().lerp(b,.5)));
        length+=a.distanceTo(b);
        area+=a.x*b.y-a.y*b.x;
      }
      assert(pointInPolygon(p,outer) && holes.every(h=>!pointInPolygon(p,h)));
      const distance=line=>line.closestPointToPoint(p,true,closest).distanceTo(p);
      assert(Math.abs(Math.min(...boundary.map(distance))-inset)<eps);
      for (const line of cuts) assert(distance(line)>=r+.5-eps);
      for (const q of circles.slice(0,i)) assert(Math.hypot(q.cx-cx,q.cy-cy)>=diameter+.5-eps);
    }
    if (legs.length) {
      assert(area>0,'outer rim must run counterclockwise');
      assert(Math.abs(length-boundary.reduce((s,line)=>s+line.distance(),0))<eps,'exactly one full circuit');
      assert(legs.every(l=>Number.isInteger(l.skipped) && l.skipped>=0));
      assert.equal(legs.reduce((n,l)=>n+l.skipped,0),skipped);
    }
    tests++;
    return plan;
  }

  function flat(preset) {
    const pullCut={...base.pullCut,sheetDiameter:200,...preset,assemblyMode:'single'};
    const {parts2D,parts3D}=generatePullCut({...base,pullCut});
    parts3D.forEach(p=>p.geometry.dispose());
    const {cutPolygons,cutHoles,cutPaths}=parts2D[0];
    return {outer:cutPolygons[0],holes:cutHoles,slits:cutPaths};
  }
  const dense=flat({pattern:'concentricCircle',sheetDiameter:100,ringCount:18,bridgesPerRing:12});
  assert.equal(check(dense,2,4,12).circles.length,0);
  for (const {id,defaults} of PULLCUT_PATTERN_PRESETS) {
    const drawing=flat({pattern:id,...defaults});
    const plan=check(drawing);
    assert.equal(plan.skipped,0);
    assert(plan.circles.length>0);
    if (id==='concentricCircle') {
      assert.equal(plan.circles.length,41);
      assert(Math.abs(plan.pitchMm-2*Math.PI*97/41)<.01);
      const angles=plan.circles.map(c=>Math.atan2(c.cy-100,c.cx-100));
      angles.forEach((a,i) => assert(Math.abs((angles[(i+1)%41]-a+2*Math.PI)%(2*Math.PI)-2*Math.PI/41)<.0001));
      assert(check(drawing,2,8,2).circles.length>plan.circles.length);
    }
    console.log(id,plan.circles.length,plan.pitchMm.toFixed(4));
    check(drawing,5,6,3);
  }

  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="100mm" viewBox="0 0 120 100">'+
    '<path d="M0 0 H120 V40 H60 V100 H0 Z"/><path d="M10 1 H42 V12 H10 Z"/><path d="M4 30 V90"/></svg>';
  const {outerLoop:outer,holes,slits}=await parsePullCutFile('notch.svg',svg);
  assert.equal(holes.length,1);
  assert.equal(slits.length,1);
  const plain={outer,holes:[],slits:[]};
  const notch=check(plain,1,4);
  assert.equal(notch.skipped,0);
  assert(Math.abs(notch.circles.length*notch.pitchMm-(440-5*6+3*Math.PI/2))<eps);
  assert.equal(check({...plain,outer:[...outer].reverse()},1,4).circles.length,notch.circles.length);
  const shared=check(plain,1,4,10);
  assert(shared.legs.some(leg=>leg.edge.length===1),'two feet share a concave corner');
  const blocked=check({outer,holes,slits},1.6,6);
  assert(blocked.skipped>0 && blocked.circles.length>0);
  assert(check(plain,4,2,3).skipped>0);
  assert.equal(check(plain,5,10,2).circles.length,0);
  const box={outer:[{x:-20,y:-20},{x:20,y:-20},{x:20,y:20},{x:-20,y:20}],holes:[],slits:[]};
  const tiny=box.outer.map(({x,y})=>({x:x*.35,y:y*.35}));
  const single=check({...box,outer:[...tiny,tiny[0]]},1,60);
  assert.equal(single.legs.length,1);
  assert.equal(single.legs[0].edge.length,6);
  const window=box.outer.map(({x,y})=>({x:x*.95,y:y*.95}));
  const empty=check({...box,holes:[window]});
  assert.equal(empty.circles.length,0);
  assert(empty.skipped>0);
  assert.match(empty.warning,/未生成穿线孔/);
  // Hole centres clear a slit by 6 mm, but a thread would pull on the cut strip.
  const square=inset=>box.outer.map(({x,y})=>({x:x*(1-inset/20),y:y*(1-inset/20)}));
  const barrier=square(2);
  const behindSlit=check({...box,slits:[[...barrier,barrier[0]]]},1,4,8);
  assert.equal(behindSlit.circles.length,0);
  const side=check({...box,slits:[barrier.slice(0,2)]},1,4,8);
  assert(side.skipped>0 && side.circles.length>0);
  assert(side.circles.every(c=>Math.abs(c.cy+12)>eps || Math.abs(Math.abs(c.cx)-12)<eps));
  const slot=[{x:-18,y:-18},{x:18,y:-18},{x:18,y:-16},{x:-18,y:-16}];
  const behindSlot=check({...box,holes:[slot]},1,4,8);
  assert.deepEqual(behindSlot.circles,side.circles);
  // No implicit closing segment on an imported slit.
  assert(check({...box,slits:[barrier]},1,4,8).circles.some(c=>Math.abs(c.cx+12)<eps));
  console.log('Rim hole planner passed',tests,'cases');
} finally {
  await vite.close();
}
