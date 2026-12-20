import {
  BufferGeometry, CanvasTexture, EdgesGeometry, Float32BufferAttribute,
  LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, SRGBColorSpace, Vector3,
} from 'three';
import { MATERIAL_PRESETS } from '../data/presets';
import type { MaterialId } from '../types/design';

const SIZE = 512;
const TILE_METERS = 0.18;
const TAU = 2 * Math.PI;

// A periodic value-noise lattice. Integer frequencies give every octave the same tile boundary.
function noiseField(columns: number, rows: number, random: () => number) {
  const values = Float32Array.from({ length: columns * rows }, () => random() * 2 - 1);
  return (u: number, v: number) => {
    const x = u * columns, y = v * rows;
    const ix = Math.floor(x), iy = Math.floor(y);
    const x0 = ((ix % columns) + columns) % columns, x1 = (x0 + 1) % columns;
    const y0 = (((iy % rows) + rows) % rows) * columns, y1 = (y0 + columns) % values.length;
    const dx = x - ix, dy = y - iy;
    const a = dx * dx * (3 - 2 * dx), b = dy * dy * (3 - 2 * dy);
    return (values[y0 + x0] * (1 - a) + values[y0 + x1] * a) * (1 - b)
      + (values[y1 + x0] * (1 - a) + values[y1 + x1] * a) * b;
  };
}

function makeTexture(pixels: ImageData, color = false) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  canvas.getContext('2d')!.putImageData(pixels, 0, 0);
  const texture = new CanvasTexture(canvas);
  if (color) texture.colorSpace = SRGBColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.anisotropy = 8;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  return texture;
}

function makeMaps(id: MaterialId) {
  const albedo = new ImageData(SIZE, SIZE);
  const roughness = new ImageData(SIZE, SIZE);
  const height = new ImageData(SIZE, SIZE);
  let seed = Array.from(id).reduce((n, c) => n * 31 + c.charCodeAt(0) | 0, 0);
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const metal = MATERIAL_PRESETS[id].category === 'metal';
  const wood = id === 'birch' || id === 'basswood' || id === 'walnut';
  const contrast = id === 'walnut' ? 1 : id === 'birch' ? 0.78 : 0.55;
  const rings = id === 'walnut' ? 14 : id === 'birch' ? 21 : 30;
  const cloud = noiseField(4, 5, random);
  const strand = noiseField(8, 256, random);
  const micro = noiseField(metal ? 26 : 84, 512, random);
  const flecks = noiseField(112, 224, random);

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const u = x / SIZE, v = y / SIZE;
      const grain = random() - 0.5;
      let tone: number, rough: number, bump: number;
      if (metal) {
        const brush = strand(u, v) * 0.55 + micro(u, v) * 0.45;
        tone = 236 + 17 * brush + 5 * cloud(u, v) + 6 * grain;
        rough = 214 - 38 * brush + 10 * grain;
        bump = 128 + 34 * brush + 8 * grain;
      } else if (wood) {
        const warp = cloud(u, v);
        const t = v + 0.022 * warp + 0.008 * Math.sin(TAU * (u + 2 * v));
        const ring = Math.pow(0.5 + 0.5 * Math.sin(TAU * rings * t), 5);
        const fiber = strand(u, t) + 0.5 * micro(u, t);
        const pore = Math.max(0, flecks(u, t) - 0.58) * 2.4;
        tone = 244 + contrast * (10 * warp - 33 * ring + 12 * fiber - 42 * pore) + grain * 6;
        rough = 215 + 17 * ring - 14 * fiber + 24 * pore;
        bump = 135 - 19 * ring + 14 * fiber - 80 * pore + 7 * grain;
      } else if (id === 'cardboard') {
        const pulp = flecks(u + 2 * v, v) + micro(u, v - u);
        const fleck = Math.sign(pulp) * Math.pow(Math.abs(pulp) * 0.5, 4);
        tone = 236 + 9 * cloud(u, v) + 80 * fleck + grain * 24;
        rough = 242 + 9 * pulp + 12 * grain;
        bump = 128 + 26 * pulp + grain * 54;
      } else {
        const frost = id === 'acrylic' ? 0.08 : 1;
        tone = 254 - frost * (6 + grain * 10);
        rough = 250 - frost * (20 + grain * 40);
        bump = 128 + frost * grain * 52;
      }
      const i = 4 * (y * SIZE + x);
      // Multiply the actual stock or tier tint in the material. Only albedo is sRGB.
      albedo.data[i] = tone;
      albedo.data[i + 1] = tone - (wood ? (255 - tone) * 0.08 : 0);
      albedo.data[i + 2] = tone - (wood ? (255 - tone) * 0.22 : 0);
      roughness.data[i] = roughness.data[i + 1] = roughness.data[i + 2] = rough;
      height.data[i] = height.data[i + 1] = height.data[i + 2] = bump;
      albedo.data[i + 3] = roughness.data[i + 3] = height.data[i + 3] = 255;
    }
  }
  return { map: makeTexture(albedo, true), roughnessMap: makeTexture(roughness), bumpMap: makeTexture(height) };
}

function makeFinish(id: MaterialId) {
  const preset = MATERIAL_PRESETS[id];
  const base = {
    ...makeMaps(id), metalness: preset.metalness, roughness: preset.roughness, opacity: preset.opacity ?? 1,
    envMapIntensity: 1, clearcoat: 0, clearcoatRoughness: 0.4, sheen: 0,
    // Three aliases reflectivity to IOR. Feed this strength to specularIntensity to preserve PMMA's IOR.
    reflectivity: 1, ior: 1.5, bumpScale: 0.00035,
  };
  switch (id) {
    case 'aluminum':
    case 'brass':
    case 'stainless':
      return { ...base, clearcoat: 0.22, clearcoatRoughness: 0.25, bumpScale: 0.00015,
        envMapIntensity: id === 'stainless' ? 1.65 : id === 'brass' ? 1.55 : 1.45 };
    case 'birch':
    case 'basswood':
    case 'walnut':
      return { ...base, clearcoat: 0.12, bumpScale: id === 'walnut' ? 0.002 : id === 'birch' ? 0.0016 : 0.0012 };
    case 'cardboard':
      return { ...base, roughness: 0.9, bumpScale: 0.0008 };
    case 'acrylic':
      return { ...base, clearcoat: 1, clearcoatRoughness: 0.05, roughness: 0.12,
        reflectivity: 0.9, ior: 1.49, envMapIntensity: 1.35, bumpScale: 0.00004 };
    case 'polypropylene':
      return { ...base, sheen: 0.35, clearcoat: 0.18, roughness: 0.48, opacity: 0.82 };
  }
}

const finishes = new Map<MaterialId, ReturnType<typeof makeFinish>>();

// Canvas maps are shared by all parts, and Three materials do not dispose their textures.
let viewportCount = 0;
export function retainProceduralMaterials() {
  viewportCount++;
  return () => {
    viewportCount--;
    queueMicrotask(() => {
      if (viewportCount) return;
      for (const finish of finishes.values()) {
        finish.map.dispose();
        finish.roughnessMap.dispose();
        finish.bumpMap.dispose();
      }
      finishes.clear();
    });
  };
}

export function getProceduralMaterial(id: MaterialId) {
  let finish = finishes.get(id);
  if (!finish) {
    finish = makeFinish(id);
    finishes.set(id, finish);
  }
  return finish;
}

// Derived GPU buffers share the source's lifetime. WeakMap alone would not release GL buffers on disposal.
function geometryCache<T extends BufferGeometry>() {
  const cache = new WeakMap<BufferGeometry, Map<number, T>>();
  return (source: BufferGeometry, key: number, create: () => T) => {
    let variants = cache.get(source);
    if (!variants) {
      const owned = new Map<number, T>();
      variants = owned;
      cache.set(source, owned);
      const release = () => {
        for (const result of owned.values()) if (result !== source) result.dispose();
        cache.delete(source);
        source.removeEventListener('dispose', release);
      };
      source.addEventListener('dispose', release);
    }
    let result = variants.get(key);
    if (!result) {
      result = create();
      variants.set(key, result);
    }
    return result;
  };
}

const projected = geometryCache<BufferGeometry>();
const contours = geometryCache<EdgesGeometry>();

// Test triangle density rather than global bounds, which can hide collapsed wall UVs.
function usableUVs(geometry: BufferGeometry, repeats: number) {
  const { position, uv } = geometry.attributes;
  if (!uv || uv.count !== position.count || uv.itemSize < 2) return false;
  const index = geometry.index;
  const origin = new Vector3(), ab = new Vector3(), ac = new Vector3();
  let valid = false;
  for (let i = 0; i + 2 < (index?.count ?? position.count); i += 3) {
    const a = index?.getX(i) ?? i, b = index?.getX(i + 1) ?? i + 1, c = index?.getX(i + 2) ?? i + 2;
    origin.fromBufferAttribute(position, a);
    ab.fromBufferAttribute(position, b).sub(origin);
    ac.fromBufferAttribute(position, c).sub(origin);
    const area = ab.cross(ac).length() * repeats * repeats;
    if (area < 1e-14) continue;
    const du = uv.getX(b) - uv.getX(a), dv = uv.getY(b) - uv.getY(a);
    const uvArea = Math.abs(du * (uv.getY(c) - uv.getY(a)) - dv * (uv.getX(c) - uv.getX(a)));
    if (!Number.isFinite(uvArea) || uvArea < area * 0.55 || uvArea > area * 1.8) return false;
    valid = true;
  }
  return valid;
}

export function ensurePlanarBoxUVs(geometry: BufferGeometry, unitScale: number): BufferGeometry {
  return projected(geometry, unitScale, () => {
    const repeats = unitScale / TILE_METERS;
    if (!geometry.attributes.position || usableUVs(geometry, repeats)) {
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      return geometry;
    }
    // Split shared vertices at projection seams and retain the original shading normals.
    const result = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    const p = result.attributes.position;
    const uv = new Float32Array(p.count * 2);
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    for (let i = 0; i + 2 < p.count; i += 3) {
      a.fromBufferAttribute(p, i);
      b.fromBufferAttribute(p, i + 1).sub(a);
      c.fromBufferAttribute(p, i + 2).sub(a);
      const normal = b.cross(c);
      const x = Math.abs(normal.x), y = Math.abs(normal.y), z = Math.abs(normal.z);
      const dropX = x >= y && x >= z;
      for (let j = i; j < i + 3; j++) {
        uv[2 * j] = (dropX ? p.getZ(j) : p.getX(j)) * repeats;
        uv[2 * j + 1] = (!dropX && y >= z ? p.getZ(j) : p.getY(j)) * repeats;
      }
    }
    result.setAttribute('uv', new Float32BufferAttribute(uv, 2));
    if (!result.attributes.normal) result.computeVertexNormals();
    result.computeBoundingBox();
    result.computeBoundingSphere();
    return result;
  });
}

export function getFeatureEdgesGeometry(geometry: BufferGeometry, thresholdAngle = 22): EdgesGeometry {
  return contours(geometry, thresholdAngle, () => new EdgesGeometry(geometry, thresholdAngle));
}
