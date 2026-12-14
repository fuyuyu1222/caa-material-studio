import { Box3, Vector3 } from 'three';
import { UNIT_MODEL_PRESETS } from '../data/presets';
import type { ImportedUnitMesh3D, UnitModelPreset } from '../types/design';

type XYZ = [number, number, number];
const v = (p: XYZ) => new Vector3(...p);

// Weld shared edges at construction time. A patch can contain several quads,
// e.g. one curved skin of the vault or a whole planar end of the shell.
class Body {
  vertices: Vector3[] = [];
  ids = new Map<string, number>();
  indices: number[] = [];
  faces: {first: number; last: number}[] = [];

  vertex(p: XYZ) {
    const key = p.join(',');
    let id = this.ids.get(key);
    if (id === undefined) {
      id = this.vertices.length;
      this.ids.set(key, id);
      this.vertices.push(v(p));
    }
    return id;
  }

  patch(polygons: XYZ[][], outward: XYZ) {
    const first = this.indices.length / 3;
    for (const polygon of polygons) {
      const [a,b,c] = polygon.map(v);
      const ids = polygon.map(p => this.vertex(p));
      if (b.sub(a).cross(c.sub(a)).dot(v(outward)) < 0) ids.reverse();
      for (let i = 2; i < ids.length; i++) this.indices.push(ids[0], ids[i-1], ids[i]);
    }
    this.faces.push({first, last: this.indices.length / 3 - 1});
  }
}

function arch(body: Body) {
  const steps = 24, ends = [-36, -22, 22, 36];
  function arc(i: number, z: number, outer: boolean): XYZ {
    const a = i * Math.PI / steps;
    return [(outer ? 50 : 41) * Math.cos(a), i === steps ? 6 : 6 + (outer ? 39 : 30) * Math.sin(a), z];
  }
  for (const outer of [true,false]) {
    const skin: XYZ[][] = [];
    for (let i = 0; i < steps; i++) for (let j = 0; j < 3; j++) {
      const z = ends[j], next = ends[j+1];
      skin.push([arc(i,z,outer), arc(i+1,z,outer), arc(i+1,next,outer), arc(i,next,outer)]);
    }
    body.patch(skin, [0,outer ? 1 : -1,0]);
  }
  for (const s of [-1,1]) {
    const z = s * 36;
    body.patch(Array.from({length: steps}, (_,i) =>
      [arc(i,z,true),arc(i+1,z,true),arc(i+1,z,false),arc(i,z,false)]), [0,0,s]);
    const a = s * 41, b = s * 50;
    body.patch([[[a,6,-22],[a,6,22],[b,6,22],[b,6,-22]]], [0,-1,0]);
    for (const side of [-1,1]) {
      const l = side * 22, r = side * 36;
      body.patch([[[a,0,l],[a,0,r],[b,0,r],[b,0,l]]], [0,-1,0]);
      for (const x of [a,b]) body.patch([[[x,0,l],[x,6,l],[x,6,r],[x,0,r]]], [x === b ? s : -s,0,0]);
      for (const z of [l,r]) body.patch([[[a,0,z],[b,0,z],[b,6,z],[a,6,z]]], [0,0,z === r ? side : -side]);
    }
  }
}

const axes: XYZ[] = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];

function pod(body: Body) {
  // The permutations of (0, ±1, ±2) lie on six square and eight hexagonal planes.
  const corners: Vector3[] = [], planes = axes.map(v);
  for (const a of axes) for (const b of axes) {
    if (v(a).dot(v(b)) === 0) corners.push(v(a).multiplyScalar(2).add(v(b)));
  }
  for (const x of [-1,1]) for (const y of [-1,1]) for (const z of [-1,1]) planes.push(new Vector3(x,y,z));
  for (const n of planes) {
    const points = corners.filter(p => p.dot(n) === (n.lengthSq() === 1 ? 2 : 3));
    const u = points[0].clone().projectOnPlane(n).normalize(), w = n.normalize().cross(u);
    const angle = (p: Vector3) => Math.atan2(p.dot(w),p.dot(u));
    body.patch([points.sort((a,b) => angle(a)-angle(b)).map(p => p.clone().multiplyScalar(21.25).toArray())],
      points.reduce((s,p) => s.add(p),new Vector3()).toArray());
  }
}

function pavilion(body: Body) {
  // Folded ridges terminate in two tips and a short flat front edge.
  const rim: XYZ[] = [[-47.5,0,-44],[0,17,-34],[47.5,0,-44],[23,17,0],[9,0,44],[-9,0,44],[-23,17,0]];
  const lift = ([x,y,z]: XYZ): XYZ => [x,y+8,z];
  const center: XYZ = [0,44,-10];
  rim.forEach((a,i) => {
    const b = rim[(i+1)%rim.length];
    body.patch([[center,a,b]], [0,-1,0]);
    body.patch([[lift(center),lift(a),lift(b)]], [0,1,0]);
    body.patch([[a,b,lift(b),lift(a)]], [b[2]-a[2],0,a[0]-b[0]]);
  });
}

function star(body: Body) {
  // Only exposed faces of each arm. The central cube has no exterior faces.
  for (const axis of axes) {
    const n = v(axis), u = v(axes.find(a => !v(a).dot(n))!), w = n.clone().cross(u);
    const ring = (d: number) => [[1,1],[-1,1],[-1,-1],[1,-1]].map(([a,b]) =>
      n.clone().multiplyScalar(d).addScaledVector(u,a*13).addScaledVector(w,b*13));
    const base = ring(13), tip = ring(n.y ? 32 : 45);
    body.patch([tip.map(p => p.toArray())], axis);
    base.forEach((p,i) => {
      const j = (i+1)%4;
      body.patch([[p,base[j],tip[j],tip[i]].map(q => q.toArray())], p.clone().add(base[j]).projectOnPlane(n).toArray());
    });
  }
}

export function buildPresetUnitMesh(preset: UnitModelPreset): ImportedUnitMesh3D {
  const body = new Body();
  ({archedShell: arch, octaPod: pod, tetArch: pavilion, starBlock: star})[preset](body);
  const box = new Box3().setFromPoints(body.vertices), center = box.getCenter(new Vector3());
  return {
    name: UNIT_MODEL_PRESETS.find(p => p.id === preset)!.nameZh, format: 'step',
    positions: body.vertices.flatMap(p => p.sub(center).toArray()), indices: body.indices,
    origSizeMm: box.getSize(new Vector3()).toArray(), triangleCount: body.indices.length / 3, brepFaces: body.faces,
  };
}
