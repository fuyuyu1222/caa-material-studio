import {
  BufferGeometry, Color, Float32BufferAttribute, InstancedMesh, LoadingManager, Matrix4,
  Mesh, Object3D, Vector3,
} from 'three';
import { GLTFLoader, type GLTFParser } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { readStepAssembly, readStlGeometry } from '../engine/unitModelImport';
import { MAX_PARTS, MAX_TRIANGLES, splitMeshIslands } from './meshIslands';
import type { XRAssemblyAsset } from './types';

export const MODEL_ACCEPT = '.step,.stp,.glb,.gltf,.bin,.obj,.stl,.json';
export interface ModelImportSettings {
  split?: 'auto' | 'objects' | 'shells';
  unit?: 'mm' | 'cm' | 'm';
  up?: 'Y' | 'Z';
  /** Auto-scale standalone models larger than 0.65m or smaller than 0.03m to fit this max side (meters). */
  fitDeskMeters?: number;
}
type SourceMesh = {
  name: string;
  userData: Record<string, unknown>;
  geometry: BufferGeometry;
  colorHex?: string;
};

function checkGeometry(geometry: BufferGeometry) {
  const position = geometry.getAttribute('position');
  const index = geometry.index;
  const size = index?.count ?? position?.count;
  const error = '模型网格无效，请检查三角面、顶点和索引。';
  if (!position || position.itemSize !== 3 || !size || size % 3) throw new Error(error);
  if (index) for (let i = 0; i < size; i++) {
    const v = index.getX(i);
    if (!Number.isInteger(v) || v < 0 || v >= position.count) throw new Error(error);
  }
  for (let i = 0; i < position.count; i++) {
    if (!Number.isFinite(position.getX(i) + position.getY(i) + position.getZ(i))) throw new Error(error);
  }
  geometry.computeBoundingBox();
  if (!geometry.boundingBox!.getSize(new Vector3()).length()) throw new Error(error);
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  const normal = geometry.getAttribute('normal');
  const n = new Vector3();
  for (let i = 0; i < normal.count; i++) {
    n.fromBufferAttribute(normal, i);
    if (!Number.isFinite(n.lengthSq()) || !n.lengthSq()) normal.setXYZ(i, 0, 1, 0);
  }
}

async function loadScene(file: File, bins: File[]): Promise<{ scene: Object3D; parser?: GLTFParser }> {
  if (/\.obj$/i.test(file.name)) {
    const { OBJLoader } = await import('three/examples/jsm/loaders/OBJLoader.js');
    return { scene: new OBJLoader().parse(await file.text()) };
  }
  // Resolve only selected, local buffers. Do not request URLs found in an unknown file.
  const urls = new Map(bins.map(bin => [bin.name, URL.createObjectURL(bin)]));
  const manager = new LoadingManager().setURLModifier(url => {
    if (/^(data|blob):/i.test(url)) return url;
    const local = urls.get(decodeURIComponent(url.split('/').pop() || ''));
    if (!local) throw new Error('请同时选择 glTF 引用的 BIN 文件，或导出为内嵌资源的 GLB。');
    return local;
  });
  try {
    const gltf = await new GLTFLoader(manager).parseAsync(await file.arrayBuffer(), '');
    return gltf;
  } finally {
    urls.forEach(url => URL.revokeObjectURL(url));
  }
}

// glTF stores a mesh as one primitive per material. Keep these together as one
// movable part, without merging the other nodes in the same assembly group.
function joinPrimitives(pieces: SourceMesh[]): BufferGeometry {
  const blocks = pieces.map(({ geometry, colorHex }) => {
    checkGeometry(geometry);
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    const color = new Color(colorHex ?? '#ffffff');
    const colors = new Float32Array(g.attributes.position.count * 3);
    for (let j = 0; j < colors.length; j += 3) color.toArray(colors, j);
    const block = new BufferGeometry();
    for (const name of ['position', 'normal']) {
      const attr = g.getAttribute(name);
      const a = new Float32BufferAttribute(new Float32Array(attr.count * 3), 3);
      for (let j = 0; j < attr.count; j++) a.setXYZ(j, attr.getX(j), attr.getY(j), attr.getZ(j));
      block.setAttribute(name, a);
    }
    block.setAttribute('color', new Float32BufferAttribute(colors, 3));
    if (g !== geometry) g.dispose();
    geometry.dispose();
    return block;
  });
  const merged = mergeGeometries(blocks);
  for (const block of blocks) block.dispose();
  return merged;
}

function readObjects(scene: Object3D, add: (mesh: SourceMesh) => void, parser?: GLTFParser) {
  scene.updateMatrixWorld(true);
  const matrix = new Matrix4();
  const grouped = new Map<Object3D, SourceMesh[]>();
  let triangleCount = 0;
  try {
    scene.traverse(obj => {
      if (!(obj instanceof Mesh) || !obj.geometry) return;
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      const colorHex = mat?.color instanceof Color && !mat.isMeshPhongMaterial
        ? '#' + mat.color.getHexString() : undefined;
      const n = obj instanceof InstancedMesh ? obj.count : 1;
      const node = obj.parent;
      const ref = parser?.associations.get(obj);
      const parentMesh = node && parser?.associations.get(node)?.meshes;
      const primitive = node && parentMesh != null && ref?.meshes === parentMesh && ref.nodes == null && n === 1;
      triangleCount += n * (obj.geometry.index?.count ?? obj.geometry.attributes.position.count) / 3;
      if (triangleCount > MAX_TRIANGLES) throw new Error('模型超过 120 万个三角面，请简化网格后导入。');
      for (let i = 0; i < n; i++) {
        if (obj instanceof InstancedMesh) {
          obj.getMatrixAt(i, matrix);
          matrix.premultiply(obj.matrixWorld);
        } else matrix.copy(obj.matrixWorld);
        const geometry = obj.geometry.clone().applyMatrix4(matrix);
        const mesh = { name: obj.name, userData: obj.userData, geometry, colorHex };
        if (primitive) {
          const list = grouped.get(node) ?? [];
          list.push(mesh);
          grouped.set(node, list);
        } else add(mesh);
      }
    });
    for (const [node, pieces] of grouped) {
      add({ name: node.name || pieces[0].name, userData: { ...pieces[0].userData, ...node.userData },
        geometry: joinPrimitives(pieces), colorHex: '#ffffff' });
    }
  } finally {
    scene.traverse(obj => {
      if (!(obj instanceof Mesh)) return;
      obj.geometry.dispose();
      for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        for (const value of Object.values(mat)) {
          if (value && typeof value === 'object' && 'isTexture' in value) {
            (value as import('three').Texture).dispose();
          }
        }
        mat.dispose();
      }
    });
  }
}

/** Keep one common world frame. Centering files individually loses the mating positions. */
export async function readModelMeshes(files: File[], settings: ModelImportSettings, hasManifest: boolean) {
  const models = files.filter(file => /\.(step|stp|obj|stl|glb|gltf)$/i.test(file.name));
  const bins = files.filter(file => /\.bin$/i.test(file.name));
  const file = models[0];
  if (!file || files.length !== models.length + bins.length + Number(hasManifest)) {
    throw new Error('请选择 STEP、GLB、glTF、OBJ、STL 模型或 XR JSON 清单。');
  }
  const format = file.name.split('.').pop()!.toUpperCase().replace(/^STP$/, 'STEP');
  const gltf = format === 'GLB' || format === 'GLTF';
  if (models.length > 1 && !models.every(f => /\.stl$/i.test(f.name))) {
    throw new Error('一次请选择一个装配文件，或多份使用同一坐标系的 STL。');
  }
  if ((hasManifest && !gltf) || (bins.length && format !== 'GLTF')) {
    throw new Error('XR JSON 仅搭配 GLB / glTF 导入，BIN 仅搭配 glTF 导入。');
  }
  const cad = format === 'STEP';
  const up = gltf ? 'Y' : settings.up ?? (cad || format === 'STL' ? 'Z' : 'Y');
  const unit = cad ? 'mm' : settings.unit ?? (gltf ? 'm' : 'mm');
  const scale = { m: 1, cm: 0.01, mm: 0.001 }[unit];
  const meshes: SourceMesh[] = [];
  let triangles = 0;
  const limit = '模型过于复杂，请先简化到 120 万个三角面和 ' + MAX_PARTS + ' 个零件以内。';
  function add(mesh: SourceMesh) {
    const g = mesh.geometry;
    triangles += (g.index?.count ?? g.getAttribute('position')?.count ?? 0) / 3;
    if (triangles > MAX_TRIANGLES || meshes.length >= MAX_PARTS) throw new Error(limit);
    checkGeometry(g);
    meshes.push(mesh);
  }
  try {
    if (cad || format === 'STL') {
      if (cad) {
        const result = await readStepAssembly(await file.arrayBuffer());
        const names = new Map<number, string>();
        function visit(node: typeof result.root) {
          if (node.name) for (const id of node.meshes) names.set(id, node.name);
          node.children.forEach(visit);
        }
        visit(result.root);
        result.meshes.forEach((m, i) => {
          const geometry = new BufferGeometry().setIndex(m.index.array);
          geometry.setAttribute('position', new Float32BufferAttribute(m.attributes.position.array, 3));
          if (m.attributes.normal) geometry.setAttribute('normal', new Float32BufferAttribute(m.attributes.normal.array, 3));
          const name = m.name && !/^(solid|shell|compound)$/i.test(m.name) ? m.name : names.get(i);
          add({ name: name || '', userData: {}, geometry, colorHex: m.color && '#' + new Color(...m.color).getHexString() });
        });
      } else {
        for (const f of models) {
          const geometry = readStlGeometry(await f.arrayBuffer(), MAX_TRIANGLES);
          geometry.computeVertexNormals();
          add({ name: f.name.replace(/\.stl$/i, ''), userData: {}, geometry });
        }
      }
    } else {
      const { scene, parser } = await loadScene(file, bins);
      readObjects(scene, add, parser);
    }
    if (!meshes.length) throw new Error('模型中没有可装配的网格。');
    const parts: SourceMesh[] = [];
    for (const mesh of meshes) {
      const split = !hasManifest && (settings.split === 'shells' ||
        (settings.split !== 'objects' && meshes.length === 1 && !mesh.userData.partId));
      const islands = split ? splitMeshIslands(mesh.geometry, MAX_PARTS - parts.length) : [mesh.geometry];
      if (islands.length > 1) mesh.geometry.dispose();
      islands.forEach((geometry, i) => {
        if (parts.length >= MAX_PARTS) throw new Error(limit);
        if (scale !== 1) geometry.scale(scale, scale, scale);
        if (up === 'Z') geometry.rotateX(-Math.PI / 2);
        geometry.computeBoundingBox();
        // OBJ and STL repeat triangle vertices. Compact *within* each identified part
        // including its normal/UV seams, so the live GLB stays small. The hash in
        // mergeVertices uses signed 32-bit coordinates, so bound its precision.
        if ((format === 'OBJ' || format === 'STL') && triangles > 20000) {
          const box = geometry.boundingBox!;
          const tolerance = Math.max(1e-7, box.min.length() / 2e9, box.max.length() / 2e9);
          const compact = mergeVertices(geometry, tolerance);
          geometry.dispose();
          geometry = compact;
          geometry.computeBoundingBox();
        }
        const label = /\?\?|\uFFFD/.test(mesh.name) ? '' : mesh.name;
        const name = islands.length > 1 ? (label || '网格') + ' · ' + (i + 1) : label;
        parts.push({ ...mesh, geometry, name });
      });
    }
    const separation = parts.length > meshes.length ? '独立网格'
      : cad ? 'CAD 实体' : format === 'STL' ? '源文件' : '模型对象';
    const info: XRAssemblyAsset['modelImport'] = { format, separation, unit, up };
    const title = file.name.replace(/\.[^.]+$/, '') + (models.length > 1 ? ' 等 ' + models.length + ' 份' : '');
    return { parts, info, title };
  } catch (error) {
    for (const mesh of meshes) mesh.geometry.dispose();
    throw error;
  }
}
