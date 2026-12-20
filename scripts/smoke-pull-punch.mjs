import assert from 'node:assert/strict';
import {createServer} from 'vite';

const vite=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});
try {
  const {punchRimHoles}=await vite.ssrLoadModule('/src/engine/pullCutPunch.ts');
  const {triangulateDrawing,harmonic}=await vite.ssrLoadModule('/src/engine/pullCutMesh.ts');
  const circle=(cx,cy,r)=>({cx,cy,r});
  function grid(n) {
    const points=[], faces=[], rim=[];
    for (let y=0;y<=n;y++) for (let x=0;x<=n;x++) {
      const i=points.push({x:x*20/n,y:y*20/n})-1;
      if (!x || !y || x===n || y===n) rim.push(i);
      if (x && y) faces.push(i-n-2,i-n-1,i,i-n-2,i,i-1);
    }
    return {points,faces,rim,u:Float64Array.from(points,p=>(p.x+p.y)/40)};
  }
  function inspect({points,faces}) {
    const boundary=new Set(), seen=new Set();
    let area=0;
    for (let k=0;k<faces.length;k+=3) {
      const a=points[faces[k]],b=points[faces[k+1]],c=points[faces[k+2]];
      const twice=(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
      assert(twice>0,'non-positive triangle area');
      area+=twice/2;
      for (let j=0;j<3;j++) {
        const u=faces[k+j], v=faces[k+(j+1)%3], key=u+','+v;
        assert(!seen.has(key),'duplicate edge');
        seen.add(key);
        if (!boundary.delete(v+','+u)) boundary.add(key);
      }
    }
    return {area,boundary};
  }
  function check(mesh,holes) {
    const prev=structuredClone(mesh);
    const result=punchRimHoles(mesh,holes);
    const {points,faces,rim,holeRim,u}=result;
    assert.deepEqual(mesh,prev,'input mutated');
    assert.deepEqual(rim,mesh.rim);
    assert.equal(u.length,points.length);
    assert.equal(new Set(faces).size,points.length,'unused vertices');
    const before=inspect(mesh), after=inspect(result);
    for (const edge of before.boundary) assert(after.boundary.delete(edge),'outer edge or slit changed');
    const ring=new Set(holeRim);
    assert.equal(ring.size,holeRim.length);
    assert.equal(after.boundary.size,ring.size);
    for (let i=0;i<mesh.points.length;i++) {
      if (ring.has(i)) continue;
      assert.deepEqual(points[i],mesh.points[i]);
      assert.equal(u[i],mesh.u[i]);
    }
    const edges=new Map([...after.boundary].map(key=>key.split(',').map(Number)));
    for (const {cx,cy,r} of holes) {
      const ids=holeRim.filter(i=>Math.abs(Math.hypot(points[i].x-cx,points[i].y-cy)-r)<1e-7);
      assert(ids.length>=32);
      let id=ids[0];
      for (let k=0;k<ids.length;k++) {
        assert.equal(u[id],0);
        assert(ring.delete(id));
        const a=points[id], b=points[edges.get(id)];
        assert((a.x-cx)*(b.y-cy)-(a.y-cy)*(b.x-cx)<0,'hole winding');
        id=edges.get(id);
      }
      assert.equal(id,ids[0]);
    }
    assert(!ring.size);
    const removed=before.area-after.area, expected=holes.reduce((s,h)=>s+Math.PI*h.r*h.r,0);
    assert(Math.abs(expected-removed)<=expected*.0065+1e-8,'incorrect area removed');
  }
  const coarse=grid(1), dense=grid(10);
  check(coarse,[]);
  check(coarse,[circle(6,2,.5),circle(10,2,.7),circle(15,2,.7)]); // one face, multiple holes
  check(coarse,[circle(10,10,2)]); // shared diagonal
  check(grid(2),[circle(8,10,2)]); // one crossing exactly at an endpoint
  check(dense,[circle(10,10,2)]); // existing vertices on the circle and at its centre
  check(dense,[circle(10,10,6.8)]); // complete triangles removed
  check(dense,[circle(10.5,11,.5)]); // tangent to a shared edge
  const path=(...pairs)=>pairs.map(([x,y])=>({x,y}));
  const drawing={outer:path([0,0],[20,0],[20,20],[0,20]),holes:[],slits:[path([4,10],[16,10])]};
  const imported=triangulateDrawing(drawing,25);
  const sheet={...imported,rim:imported.boundary.flatMap((v,i)=>v===0?[i]:[]),
    u:harmonic(imported,drawing,{x:10,y:10},25)};
  check(sheet,[circle(6,8,1.25),circle(6,12,1.25),circle(2,10,1)]);
  assert.throws(()=>punchRimHoles(coarse,[circle(20,5,1)]));
  assert.throws(()=>punchRimHoles(coarse,[circle(30,5,1)]));
  assert.throws(()=>punchRimHoles(coarse,[circle(10,5,1),circle(10.5,5,1)]));
  console.log('Pull-cut punch: manifold edges, winding, area, stable IDs, slit lips and invalid holes passed.');
} finally {
  await vite.close();
}
