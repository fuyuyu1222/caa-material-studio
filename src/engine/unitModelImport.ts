import { Box3, Vector3, type BufferGeometry } from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import type { ImportedUnitMesh3D } from '../types/design';

export { buildPresetUnitMesh } from './unitModelPresets';
export { extractUnitModelCandidates, suggestDefaultUnitPorts } from './unitModelPorts';

const stlError = 'STL 文件不包含有效三角面，请检查导出设置。';
const stepError = 'STEP 文件解析失败或未包含实体曲面，请确认导出为 AP203 / AP214 / AP242 格式。';
const simplify = '模型超过 250,000 个三角面，请在 CAD 或 Blender 中简化网格后再导入。';

function centered(name: string, format: ImportedUnitMesh3D['format'], positions: number[], indices: number[],
  brepFaces?: ImportedUnitMesh3D['brepFaces']): ImportedUnitMesh3D {
  const box = new Box3(), point = new Vector3();
  for (let i = 0; i < positions.length; i += 3) box.expandByPoint(point.fromArray(positions, i));
  const center = box.getCenter(new Vector3()), origSizeMm = box.getSize(new Vector3()).toArray();
  const triangleCount = indices.length / 3;
  if (!triangleCount || !Number.isInteger(triangleCount) || !origSizeMm.every(Number.isFinite) ||
      !(Math.max(...origSizeMm) > 0)) throw new Error(format === 'stl' ? stlError : stepError);
  for (let i = 0; i < positions.length; i += 3) point.fromArray(positions, i).sub(center).toArray(positions, i);
  return { name, format, positions, indices, brepFaces, origSizeMm, triangleCount };
}

// Test neighboring buckets too, so near-identical vertices across a cell boundary weld.
export function createVertexWelder(min: Vector3, tolerance: number): {
  positions: number[]; vertex: (p: Vector3) => number;
} {
  const buckets = new Map<number, number[]>(), positions: number[] = [];
  const other = new Vector3();
  const key = (x: number, y: number, z: number) => (x * 10004 + y) * 10004 + z;
  function vertex(p: Vector3): number {
    const x = Math.floor((p.x - min.x) / tolerance), y = Math.floor((p.y - min.y) / tolerance);
    const z = Math.floor((p.z - min.z) / tolerance);
    for (const dx of [0,-1,1]) for (const dy of [0,-1,1]) for (const dz of [0,-1,1]) {
      const bucket = buckets.get(key(x + dx, y + dy, z + dz));
      if (bucket) for (const j of bucket) {
        if (other.fromArray(positions, j * 3).distanceToSquared(p) <= tolerance ** 2) return j;
      }
    }
    const id = positions.length / 3, k = key(x,y,z);
    const bucket = buckets.get(k) ?? [];
    bucket.push(id);
    buckets.set(k, bucket);
    p.toArray(positions, positions.length);
    return id;
  }
  return { positions, vertex };
}

function weld(geometry: BufferGeometry, name: string) {
  const attr = geometry.getAttribute('position');
  if (!attr?.count || attr.count % 3) throw new Error(stlError);
  if (attr.count > 750000) throw new Error(simplify);
  geometry.computeBoundingBox();
  const box = geometry.boundingBox!;
  const tolerance = Math.max(...box.getSize(new Vector3()).toArray()) * 1e-4;
  if (!(tolerance > 0 && Number.isFinite(tolerance))) throw new Error(stlError);
  const { positions, vertex } = createVertexWelder(box.min, tolerance);
  const indices: number[] = [], p = new Vector3();
  const indexAt = (i: number): number => vertex(p.fromBufferAttribute(attr, i));
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  for (let i = 0; i < attr.count; i += 3) {
    const u = indexAt(i), v = indexAt(i+1), w = indexAt(i+2);
    a.fromArray(positions,3*u);
    if (b.fromArray(positions,3*v).sub(a).cross(c.fromArray(positions,3*w).sub(a)).lengthSq() > 0) indices.push(u,v,w);
  }
  const mesh = centered(name, 'stl', positions, indices);
  if (attr.count > indices.length) mesh.removedDegenerates = (attr.count - indices.length) / 3;
  return mesh;
}

/** Retain the source coordinates for assemblies exported as multiple STL files. */
export function readStlGeometry(buffer: ArrayBuffer, maxTriangles = 250000): BufferGeometry {
  if (buffer.byteLength < 84) throw new Error(stlError);
  const count = new DataView(buffer).getUint32(80, true);
  // Validate the binary count before STLLoader allocates typed arrays from the header.
  if (84 + count * 50 === buffer.byteLength) {
    if (count > maxTriangles) throw new Error(maxTriangles === 250000 ? simplify : 'STL 面数过多，请简化后导入。');
  } else {
    const header = new TextDecoder().decode(buffer.slice(0, 84));
    if (!/^\s*solid/.test(header) || header.indexOf('solid') >= 5 || header.includes('\0')) throw new Error(stlError);
  }
  try { return new STLLoader().parse(buffer); }
  catch { throw new Error(stlError); }
}

export function parseStlBuffer(name: string, buffer: ArrayBuffer): ImportedUnitMesh3D {
  const geometry = readStlGeometry(buffer);
  try { return weld(geometry, name); }
  finally { geometry.dispose(); }
}

interface OcctMesh {
  name?: string;
  color?: [number, number, number];
  attributes: { position: { array: number[] }; normal?: { array: number[] } };
  index: { array: number[] };
  brep_faces?: ImportedUnitMesh3D['brepFaces'];
}
interface OcctNode {
  name: string;
  meshes: number[];
  children: OcctNode[];
}
interface Occt {
  ReadStepFile(bytes: Uint8Array, options: object): { success: boolean; meshes: OcctMesh[]; root: OcctNode };
}
type OcctFactory = (options?: { locateFile: (file: string) => string }) => Promise<Occt>;
let occtPromise: Promise<Occt> | undefined;

async function loadOcct(): Promise<Occt> {
  if (typeof window === 'undefined') {
    const packageName = 'occt-import-js';
    const { default: factory } = await import(/* @vite-ignore */ packageName);
    return factory();
  }
  const host = window as Window & { occtimportjs?: OcctFactory };
  const locateFile = (file: string) => new URL('./occt/' + file, window.location.href).href;
  if (!host.occtimportjs) await new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = locateFile('occt-import-js.js');
    script.onload = () => resolve();
    script.onerror = () => { script.remove(); reject(new Error('OCCT')); };
    document.head.appendChild(script);
  });
  return host.occtimportjs!({ locateFile });
}

/** OCCT has already applied occurrence placements and converted the CAD units to mm. */
export async function readStepAssembly(buffer: ArrayBuffer) {
  if (!buffer.byteLength) throw new Error(stepError);
  const occt = await (occtPromise ??= loadOcct().catch(() => {
    occtPromise = undefined;
    throw new Error('无法加载 STEP 解析器，请检查 OCCT 脚本与 WASM 文件。');
  }));
  let result: ReturnType<Occt['ReadStepFile']>;
  try {
    result = occt.ReadStepFile(new Uint8Array(buffer), {
      linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio',
      linearDeflection: .008, angularDeflection: .35,
    });
  } catch { throw new Error(stepError); }
  if (!result.success || !result.meshes?.length) throw new Error(stepError);
  return result;
}

export async function parseStepBuffer(name: string, buffer: ArrayBuffer): Promise<ImportedUnitMesh3D> {
  const result = await readStepAssembly(buffer);
  const positions: number[] = [], indices: number[] = [];
  const faces: NonNullable<ImportedUnitMesh3D['brepFaces']> = [];
  for (const mesh of result.meshes) {
    const vertexOffset = positions.length / 3, triangleOffset = indices.length / 3;
    const xyz = mesh.attributes.position.array, tris = mesh.index.array;
    if (indices.length + tris.length > 750000) throw new Error(simplify);
    for (const value of xyz) positions.push(value);
    for (const index of tris) indices.push(vertexOffset + index);
    for (const { first, last } of mesh.brep_faces ?? []) {
      if (first >= 0 && last >= first && last < tris.length / 3)
        faces.push({ first: triangleOffset + first, last: triangleOffset + last });
    }
  }
  return centered(name, 'step', positions, indices, faces);
}

export async function parseUnitModelFile(name: string, buffer: ArrayBuffer): Promise<ImportedUnitMesh3D> {
  if (/\.stl$/i.test(name)) return parseStlBuffer(name, buffer);
  if (/\.st(?:ep|p)$/i.test(name)) return parseStepBuffer(name, buffer);
  throw new Error('仅支持 .stl、.step、.stp 三维单元模型文件。');
}
