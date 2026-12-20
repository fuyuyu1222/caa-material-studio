import assert from 'node:assert/strict';
import {Vector3} from 'three';
import {createServer} from 'vite';

const vite=await createServer({server:{middlewareMode:true,hmr:false,watch:null},appType:'custom'});
try {
  const {planRimHoles}=await vite.ssrLoadModule('/src/engine/pullCutLace.ts');
  const {buildRimThread}=await vite.ssrLoadModule('/src/engine/pullCutThread.ts');
  const flat=({x,y})=>new Vector3(x,0,-y);
  const close=(a,b)=>assert(Math.abs(a-b)<.00003, `${a} vs ${b}`);
  const path=(...pairs)=>pairs.map(([x,y])=>({x,y}));
  function check(legs,thickness,diameter) {
    const g=buildRimThread(legs,thickness,diameter);
    try {
      const {position,normal}=g.attributes, ids=g.index.array;
      const n=position.count;
      assert(n && ids.length===n*6);
      assert(position.array.every(Number.isFinite));
      assert(normal.array.every(Number.isFinite));
      const edges=new Set();
      const a=new Vector3(), b=new Vector3(), c=new Vector3(), w=new Vector3();
      for (let i=0;i<ids.length;i+=3) {
        for (let k=0;k<3;k++) {
          const x=ids[i+k], y=ids[i+(k+1)%3];
          assert(!edges.has(x*n+y));
          edges.add(x*n+y);
        }
        a.fromBufferAttribute(position,ids[i]);
        b.fromBufferAttribute(position,ids[i+1]).sub(a);
        c.fromBufferAttribute(position,ids[i+2]).sub(a);
        w.fromBufferAttribute(normal,ids[i]);
        assert(b.cross(c).dot(w)>0,'inverted thread triangle '+i/3);
      }
      for (const key of edges) assert(edges.has(key%n*n+Math.floor(key/n)),'open seam');
      const sides=ids[2], centers=[];
      for (let i=0;i<n;i+=sides) {
        const center=new Vector3();
        for (let j=0;j<sides;j++) center.add(a.fromBufferAttribute(position,i+j));
        center.divideScalar(sides);
        for (let j=0;j<sides;j++) {
          a.fromBufferAttribute(position,i+j).sub(center);
          close(a.length(),diameter/2);
          close(a.normalize().dot(w.fromBufferAttribute(normal,i+j)),1);
        }
        centers.push(center);
      }
      // Every through-hole and outside return must have a straight section
      // spanning both panels. These are the only rings on the seam plane.
      const seam=centers.filter(p=>Math.abs(p.y)<1e-6);
      assert.equal(seam.length,2*legs.length);
      legs.forEach((leg,i)=>close(seam[2*i].distanceTo(flat(leg.center)),0));
      for (const p of seam) {
        const k=centers.indexOf(p);
        const q=centers[(k+centers.length-1)%centers.length], r=centers[k+1];
        close(q.x,p.x); close(q.z,p.z); close(r.x,p.x); close(r.z,p.z);
        close(Math.abs(q.y-r.y),2*thickness);
      }
      return centers;
    } finally { g.dispose(); }
  }
  const square=path([0,0],[80,0],[80,80],[0,80]);
  const notched=path([0,0],[80,0],[80,80],[52,80],[52,37],[26,37],[26,80],[0,80]);
  const round=Array.from({length:160},(_,i)=>({x:100*Math.cos(i*Math.PI/80),y:100*Math.sin(i*Math.PI/80)}));
  for (const outer of [square,notched,round]) {
    for (const [d,p,inset,t,wire] of [[1.6,15,3,.5,.8],[.8,4,1,.1,.1],[5,6,3,2,4.8],[3,35,5,.4,1]]) {
      const {legs}=planRimHoles({outer,holes:[],slits:[]},d,p,inset);
      assert(legs.length>2);
      check(legs,t,wire);
    }
  }
  const {legs:arc}=planRimHoles({outer:notched,holes:[],slits:[]},3,4,12);
  assert(arc.some(leg=>leg.edge.length===1));
  const turns=check(arc,.5,2.8).filter(p=>Math.abs(p.y)<1e-6);
  arc.forEach((leg,i)=>{
    if (leg.edge.length!==1) return;
    const p=turns[2*i+1];
    assert(p.x>27.4 && p.x<50.6 && -p.z>38.4,'thread enters re-entrant corner');
  });
  const around=check([{center:{x:40,y:4},edge:[{x:40,y:0},...square.slice(1),square[0],{x:40,y:0}],skipped:20}],1,1);
  for (const p of square) assert(around.some(c=>c.distanceTo(flat(p))<2),'skipped the outline');
  console.log('Thread geometry: closed tube, diameter, winding, through-hole alignment, return and skipped corners passed.');
} finally {
  await vite.close();
}
