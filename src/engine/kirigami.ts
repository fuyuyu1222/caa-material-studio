import { Matrix4, Quaternion, ShapeUtils, Vector2, Vector3 } from 'three';
import type { DesignState, KirigamiJoinMode, KirigamiCutoutPattern, LaserPart2D, Part3DMeshData } from '../types/design';
import { seamHardware, type SeamAnchor } from './joinHardware';
import { bounded, meshPart, newLaserPart, normalizePart, signedArea, thickenSheet } from './geometry';
import { createSurfaceEvaluator } from './surfaces';

type Face = [number, number, number];
const matPoint = (p: Vector2) => new Vector3(p.x, 0, -p.y);

// Circle-circle intersection on the left of an oriented hinge. The shared hinge and the
// other two spatial edge lengths determine the new vertex without any UV approximation.
function develop(a: Vector2, b: Vector2, ac: number, bc: number) {
  const edge = b.clone().sub(a), ab = edge.length();
  if (ab < 1e-10) return a.clone().add(new Vector2(ac, 0));
  const along = (ab * ab + (ac - bc) * (ac + bc)) / (2 * ab);
  const height = Math.sqrt(Math.max(0, (ac - along) * (ac + along)));
  edge.divideScalar(ab);
  return a.clone().addScaledVector(edge, along).addScaledVector(new Vector2(-edge.y, edge.x), height);
}

function frame(a: Vector3, b: Vector3, c: Vector3) {
  const x = b.clone().sub(a).normalize(), z = x.clone().cross(c.clone().sub(a)).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, z.clone().cross(x), z));
}

function foldPoses(faces: Face[], flat: Vector2[], target: Vector3[], progress: number, matOffset: Vector3) {
  const poses: { rotation: Quaternion; translation: Vector3 }[] = [];
  let previousTarget = new Quaternion();
  for (const [a, b, c] of faces) {
    const origin = matPoint(flat[a]);
    const wanted = frame(target[a], target[b], target[c])
      .multiply(frame(origin, matPoint(flat[b]), matPoint(flat[c])).invert());
    const parent = poses[poses.length - 1];
    const relative = previousTarget.clone().invert().multiply(wanted);
    const rotation = (parent?.rotation.clone() ?? new Quaternion()).multiply(new Quaternion().slerp(relative, progress));
    const anchor = parent ? origin.clone().applyQuaternion(parent.rotation).add(parent.translation)
      : origin.clone().add(matOffset).lerp(target[a], progress);
    poses.push({ rotation, translation: anchor.sub(origin.applyQuaternion(rotation)) });
    previousTarget = wanted;
  }
  return poses;
}

function bary(a: Vector2, b: Vector2, c: Vector2, wa: number, wb: number, wc: number) {
  return new Vector2(
    a.x * wa + b.x * wb + c.x * wc,
    a.y * wa + b.y * wb + c.y * wc,
  );
}

export function generateKirigami(state: DesignState, evaluator = createSurfaceEvaluator(state.surface)) {
  const config = state.kirigami;
  const joinMode: KirigamiJoinMode = config.joinMode ?? (config.addTabs ? 'glueTab' : 'cord');
  const nu = Math.round(bounded(config.uCount, 1, 96, 18)), nv = Math.round(bounded(config.vCount, 1, 64, 6));
  const depth = bounded(config.foldDepth, 0, 30, 5), ratio = bounded(config.cutoutRatio, 0, 0.62, 0.34);
  const pattern: KirigamiCutoutPattern = config.cutoutPattern || 'diamond';
  const progress = bounded(config.foldProgress, 0, 1, 1), thickness = bounded(state.material.thickness, 0.3, 5, 1);
  const parts3D: Part3DMeshData[] = [], parts2D: LaserPart2D[] = [];
  let cursorX = 0, cursorZ = 0, rowDepth = 0;

  const grid = Array.from({ length: nu + 1 }, (_, i) => Array.from({ length: nv + 1 }, (_, j) => {
    const { pos, normal } = evaluator.samplePoint(i / nu, j / nv);
    const seam = state.surface.type === 'mobius' ? Math.sin(Math.PI * i / nu) : 1;
    const row = state.surface.type === 'torus' && j === nv ? 0 : j;
    return pos.addScaledVector(normal, seam * ((i + row) % 2 ? -0.5 : 0.5) * depth);
  }));

  const wraps = state.surface.type === 'mobius';
  const reverseWrap = wraps && Math.max(1, Math.round(state.surface.twist)) % 2 === 1;
  if (wraps) grid[nu] = grid[0].map((_, j) => grid[0][reverseWrap ? nv-j : j]);
  function edgeFrame(i: number, j: number, right: boolean) {
    const column = i + Number(right);
    const origin = grid[column][j], end = grid[column][j+1];
    const tangent = end.clone().sub(origin).normalize();
    const rising = (i+j)%2 === 0;
    const third = grid[i+Number(!right)][j+Number(right ? !rising : rising)];
    const delta = third.clone().sub(origin);
    const inward = delta.clone().projectOnPlane(tangent);
    const height = inward.length(), length = origin.distanceTo(end);
    inward.normalize();
    const normal = tangent.clone().cross(inward).multiplyScalar(right ? 1 : -1);
    // Clearance from both sloping sides at stations in the middle half of the edge.
    const along = delta.dot(tangent);
    const room = .23 * length * height / Math.max(length, Math.hypot(along,height), Math.hypot(length-along,height));
    return { tangent, inward, normal, length, room, height, along };
  }
  const seams = new Map<string, {left?: SeamAnchor[]; right?: SeamAnchor[]; tangent: Vector3; edgeLength:number; radius: number; step: number}>();
  for (let i = 0; i < nu; i++) {
    const id = 'K' + (i + 1), step = 1 + Math.floor(3 * i / nu);
    const part = newLaserPart(id, 'PANEL', step);
    const target = grid[i].flatMap((p, j) => [p, grid[i + 1][j]]);
    const flat: Vector2[] = [new Vector2(), new Vector2(target[0].distanceTo(target[1]), 0)];
    const faces: Face[] = [], owners: number[] = [], triangles: number[] = [];
    const outerRight = [0, 1], outerLeft: number[] = [], angles: number[] = [];
    flat.length = target.length;

    function facet(a: number, b: number, c: number) {
      flat[c] = develop(flat[a], flat[b], target[c].distanceTo(target[a]), target[c].distanceTo(target[b]));
      const n = faces.length;
      for (const k of [a, b, c]) if (owners[k] === undefined) owners[k] = n;
      faces.push([a, b, c]);
      return n;
    }
    function add(p: Vector2, face: number) {
      owners[flat.length] = face;
      return flat.push(p) - 1;
    }
    function score(a: number, b: number) {
      part.scoreLines.push({ x1: flat[a].x, y1: flat[a].y, x2: flat[b].x, y2: flat[b].y });
    }
    function scorePts(a: Vector2, b: Vector2) {
      part.scoreLines.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
    }

    const bends: { indices: number[]; from: number; to: number; angle: number }[] = [];
    const anchors: {key:string; side:'left'|'right'; ids:number[]; face:number; reverse:boolean; radius:number;
      rimDistance?:number; flangeAngle:number; from:number; to:number}[] = [];
    function triangulate(outline: number[], holes: number[][]) {
      const ids=[...outline,...holes.flat()];
      for (const tri of ShapeUtils.triangulateShape(outline.map(k=>flat[k]), holes.map(h=>h.map(k=>flat[k])))) {
        triangles.push(...tri.map(k=>ids[k]));
      }
    }
    function circle(center: Vector2, r: number, face: number) {
      part.cutCircles.push({cx:center.x,cy:center.y,r});
      return Array.from({length:16},(_,k)=>add(center.clone().add(new Vector2(
        r*Math.cos(k*Math.PI/8),r*Math.sin(k*Math.PI/8))),face));
    }
    for (let j=0;j<nv;j++) {
      const a=2*j,b=a+1,c=a+2,d=a+3,rising=(i+j)%2===0;
      const f=rising?facet(a,b,d):facet(a,b,c), g=rising?facet(a,d,c):facet(c,b,d);
      const r0=rising?a:b,r1=rising?d:c;
      if(j) score(a,b);
      const holes: number[][][]=[[],[]];
      const reserve = [0, 0]; // Minimum weight of each ridge endpoint opposite a mated edge.
      const rightPath:number[]=[], leftPath:number[]=[];
      for(const right of [false,true]) {
        if(!wraps && (right?i===nu-1:i===0)) continue;
        const wrapsHere=right?i===nu-1:i===0, reverse=wrapsHere&&reverseWrap;
        const ni=(i+(right?1:-1)+nu)%nu, nj=reverse?nv-1-j:j;
        const from=right?b:a,to=right?d:c, face=(right===rising)?f:g;
        const own=edgeFrame(i,j,right), other=edgeFrame(ni,nj,!right);
        const length=own.length, room=Math.min(own.room,other.room);
        const radius=Math.min(joinMode==='pinch'?1:joinMode==='cord'?1.2:1.4,room*.18,length*.045);
        const receiver = right ? other : own;
        const requestedWidth = Math.max(.4, thickness+.12);
        const web = Math.min(.75, receiver.height*.035);
        const slotWidth = Math.min(requestedWidth, receiver.height*.83-web);
        const inset = joinMode==='tabSlot' ? web+slotWidth/2
          : Math.min(room*.40, Math.max(radius*1.9, thickness*.85));
        // At a given depth the triangle admits this interval along the shared edge.
        // An oblique narrow facet can require an off-centre tongue or a shorter neck.
        const deepest = web+slotWidth;
        const low = Math.max(.08,deepest*receiver.along/(receiver.length*receiver.height)+.015);
        const high = Math.min(.92,1+deepest*(receiver.along-receiver.length)/(receiver.length*receiver.height)-.015);
        const receiverCenter = (low+high)/2;
        const tabCenter = right&&reverse ? 1-receiverCenter : receiverCenter;
        const neck = Math.max(.012,Math.min(.15,(high-low)*.40));
        if (joinMode==='cord' || (!right && (joinMode==='tabSlot'||joinMode==='rivet'))) {
          const margin = joinMode==='tabSlot'?deepest:inset+radius;
          reserve[from === r0 || to === r0 ? 1 : 0] = margin / own.height + .015;
        }
        const dir=flat[to].clone().sub(flat[from]).normalize();
        const outside=new Vector2(dir.y,-dir.x).multiplyScalar(right?1:-1);
        const at=(t:number,z:number)=>flat[from].clone().lerp(flat[to],t).addScaledVector(outside,z);
        const stations=joinMode==='cord'?[.34,.66]:[.5];
        const hasFlange=joinMode==='pinch'||(right&&joinMode!=='cord');
        const anchorIds:number[]=[];
        let angle=0, rimDistance;
        if(hasFlange) {
          let targetDir=other.inward.clone();
          const innerNormal=other.normal.clone();
          if(innerNormal.dot(own.normal)<0)innerNormal.negate();
          let reach=Math.min(6,room*.89,length*.17);
          let holeDepth=inset;
          if(joinMode==='pinch') {
            const axis=innerNormal.add(own.normal).normalize();
            targetDir=axis.multiplyScalar(Math.sin(80*Math.PI/180)).addScaledVector(own.inward,Math.cos(80*Math.PI/180)).normalize();
            holeDepth=reach*.52;
            rimDistance=reach-holeDepth;
          } else {
            // Land the tab on the inner skin. The developed length accounts for the layer offset.
            const drop=joinMode==='tabSlot'?0:Math.min(thickness,inset*.8);
            targetDir.multiplyScalar(inset).addScaledVector(innerNormal,-drop).normalize();
            holeDepth=Math.hypot(inset,drop);
            reach=Math.max(reach,holeDepth+1.8*radius);
          }
          const startDir=own.inward.clone().negate();
          angle=Math.atan2(own.tangent.dot(startDir.clone().cross(targetDir)),startDir.dot(targetDir));
          const path=right?rightPath:leftPath;
          const tab=joinMode==='tabSlot';
          const shoulder=Math.min(.025,neck*.35);
          const l=tabCenter-neck,r=tabCenter+neck;
          const profile=tab?[[l,0],[l,inset],[l-shoulder,inset+radius],[l+shoulder,reach],
            [r-shoulder,reach],[r+shoulder,inset+radius],[r,inset],[r,0]]:
            [[.16,0],[.23,reach],[.77,reach],[.84,0]];
          path.push(...profile.map(([t,z])=>add(at(t,z),face)));
          score(path[0],path[path.length-1]);
          const rings:number[][]=[];
          if(joinMode==='pinch'||joinMode==='rivet') {
            const center=at(.5,holeDepth);
            rings.push(circle(center,radius,face));anchorIds.push(add(center,face));
          }
          const indices=[...path,...rings.flat(),...anchorIds];
          bends.push({indices,from,to,angle});
          if(tab) {
            const tip=path.slice(1,-1);
            triangulate([path[0],path[1],path[6],path[7]],[]);
            triangulate(tip,[]);
            score(path[1],path[6]);
            // A second hinge takes the head through the slit onto the back of the receiver.
            const sign=own.tangent.clone().cross(targetDir).dot(innerNormal)>0?-1:1;
            bends.push({indices:tip.slice(1,-1),from:path[1],to:path[6],angle:sign*Math.atan2(thickness,reach-inset)});
          } else triangulate(path,rings);
        } else if(joinMode==='tabSlot') {
          // The slot's long axis is parallel to the score at the tongue neck.
          const l=tabCenter-neck*1.05, r=tabCenter+neck*1.05;
          const ring=[[l,web],[r,web],[r,deepest],[l,deepest]]
            .map(([t,z])=>add(at(t,-z),face));
          holes[face-f].push(ring);part.cutHoles.push(ring.map(k=>flat[k]));
        } else if(joinMode==='cord'||joinMode==='rivet') {
          for(const t of stations) {
            const center=at(t,-inset);
            holes[face-f].push(circle(center,radius,face));anchorIds.push(add(center,face));
          }
        }
        if(anchorIds.length) anchors.push({key:(right?i:ni)+'-'+(right?j:nj),side:right?'right':'left',
          ids:anchorIds,face,reverse:!right&&reverse,radius,flangeAngle:angle,rimDistance,from,to});
      }
      // Include partial flange hinges in the facet boundary for a welded neutral mesh.
      const seamNodes=(tri:number[])=>tri.flatMap((k,n)=>{
        const next=tri[(n+1)%tri.length];
        for(const [from,to,path] of [[b,d,rightPath],[a,c,leftPath]] as const) {
          if(!path.length)continue;
          const first=path[0],last=path[path.length-1];
          if(k===from&&next===to)return [k,first,last];
          if(k===to&&next===from)return [k,last,first];
        }
        return [k];
      });
      const open=ratio>.04&&(pattern==='diamond'||pattern==='hexCell');
      // Contract the developed cell towards its safe ridge interval. Both facets
      // share the same map on the ridge, including when the receiver is off-centre.
      const remaining = 1 - reserve[0] - reserve[1];
      const apertureRatio = Math.min(ratio, .58);
      const safePoint = (t: number, depth: number, other: number, face: number) => add(
        bary(flat[r0], flat[r1], flat[other], reserve[0] + remaining * (1-t) * (1-depth),
          reserve[1] + remaining * t * (1-depth), remaining * depth), face);
      const lo = open ? safePoint((1-apertureRatio)/2, 0, r0, f) : -1;
      const hi = open ? safePoint((1+apertureRatio)/2, 0, r0, f) : -1;
      const aperture:number[][]=[];
      for(const face of [f,g]) {
        const tri=faces[face], other=tri.find(k=>k!==r0&&k!==r1)!;
        const boundary=seamNodes(tri), rings=holes[face-f];
        let outline=boundary;
        if(open) {
          const tip=(t:number,depth:number)=>safePoint(t, depth, other, face);
          const tips=pattern==='diamond'?[tip(.5,apertureRatio)]:[tip(.5-apertureRatio*.30,apertureRatio*.78),tip(.5+apertureRatio*.30,apertureRatio*.78)];
          aperture.push(tips);
          outline=boundary.flatMap((k,n)=>{
            const next=boundary[(n+1)%boundary.length];
            return k===r0&&next===r1?[k,lo,...tips,hi]:k===r1&&next===r0?[k,hi,...[...tips].reverse(),lo]:[k];
          });
        } else if(ratio>.04) {
          const norm=ratio/.62;
          const point = (t: number, height: number) =>
            safePoint(t, .14 + .72 * height, other, face);
          const half=.18+.24*norm;
          const patterns=pattern==='slitLattice'?[
            [[.5-half,.12],[.5+half,.12],[.5+half,.25],[.5-half,.25]],
            [[.5-half*.8,.48],[.5+half*.8,.48],[.5+half*.8,.59],[.5-half*.8,.59]]]:
            [[[.5-half,.12],[.5,.29],[.5+half,.12],[.5,.48+.26*norm]]];
          for(const coords of patterns) {
            const ring=coords.map(([t,z])=>point(t,z));rings.push(ring);part.cutHoles.push(ring.map(k=>flat[k]));
            if(pattern==='chevron') score(ring[0],ring[2]);
          }
        }
        triangulate(outline,rings);
      }
      if(open) {
        part.cutHoles.push([lo,...aperture[0],hi,...aperture[1].reverse()].map(k=>flat[k]));
        score(r0,lo);score(hi,r1);
      } else score(r0,r1);
      outerRight.push(...rightPath,d);outerLeft.push(...leftPath,c);
    }

    const boundary = [...outerRight, ...outerLeft.reverse()].map(k => flat[k]);
    part.cutPolygons.push(boundary);
    let priorNormal: Vector3 | undefined;
    for (const [a, b, c] of faces) {
      const normal = target[b].clone().sub(target[a]).cross(target[c].clone().sub(target[a])).normalize();
      if (priorNormal) angles.push(priorNormal.angleTo(normal) * 180 / Math.PI);
      priorNormal = normal;
    }
    part.foldAngleSummary = Math.round(Math.min(...angles)) + '–' + Math.round(Math.max(...angles)) + '°';
    const mark = flat[0].clone().lerp(flat[1], 0.20).lerp(flat[faces[0][2]], 0.10);
    const size = Math.min(2.6, flat[0].distanceTo(flat[1]) * 0.068, mark.distanceTo(flat[0]) * 0.42);
    part.engraveTexts.push({ x: mark.x, y: mark.y, text: id + ' ' + part.foldAngleSummary, size });
    normalizePart(part);
    parts2D.push(part);

    if (cursorX > 0 && cursorX + part.width > state.material.bedWidth) {
      cursorX = 0; cursorZ += rowDepth + 6; rowDepth = 0;
    }
    const minX = Math.min(...boundary.map(p => p.x)), minY = Math.min(...boundary.map(p => p.y));
    const poses = foldPoses(faces, flat, target, progress, new Vector3(cursorX - minX, 0, minY - cursorZ));
    const vertices = flat.map((p, k) => {
      const pose = poses[owners[k]];
      return matPoint(p).applyQuaternion(pose.rotation).add(pose.translation);
    });
    for(const {indices,from,to,angle} of bends) {
      const pivot=vertices[from],axis=vertices[to].clone().sub(pivot).normalize();
      for(const k of indices) vertices[k].sub(pivot).applyAxisAngle(axis,angle*progress).add(pivot);
    }
    for(const anchor of anchors) {
      const tangent=vertices[anchor.to].clone().sub(vertices[anchor.from]).normalize();
      const normal=new Vector3(0,1,0).applyQuaternion(poses[anchor.face].rotation)
        .applyAxisAngle(tangent,anchor.flangeAngle*progress);
      const seam=seams.get(anchor.key)??{tangent,edgeLength:vertices[anchor.to].distanceTo(vertices[anchor.from]),radius:anchor.radius,step};
      seam[anchor.side]=anchor.ids.map(k=>({point:vertices[k],normal,rimDistance:anchor.rimDistance,
        outward:vertices[k].clone().sub(vertices[anchor.from]).projectOnPlane(tangent).normalize()}));
      if(anchor.reverse)seam[anchor.side]!.reverse();
      seam.step=Math.max(seam.step,step);
      seams.set(anchor.key,seam);
    }
    parts3D.push(meshPart(id, 'PANEL', step, thickenSheet(vertices, triangles, thickness, true)));
    cursorX += part.width + 6; rowDepth = Math.max(rowDepth, part.height);
  }
  if(progress>.5 && (joinMode==='cord'||joinMode==='pinch'||joinMode==='rivet')) {
    for(const [id,seam] of seams) if(seam.right&&seam.left) parts3D.push(...seamHardware(
      'KJ'+id,seam.step,joinMode,seam.right,seam.left,seam.tangent,thickness,seam.radius,seam.right[0].outward,seam.edgeLength));
  }
  return { parts2D, parts3D };
}
