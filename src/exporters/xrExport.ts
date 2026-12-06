import { DoubleSide, Group, Mesh, MeshStandardMaterial, Scene } from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { MATERIAL_PRESETS } from '../data/presets';
import type { DesignState, MaterialConfig, Part3DMeshData, PipelineOutput } from '../types/design';

const MM_TO_METERS = 0.001;

export async function exportSceneToGLB(parts3D: Part3DMeshData[], materialConfig: MaterialConfig): Promise<Blob> {
  const preset = MATERIAL_PRESETS[materialConfig.id];
  const scene = new Scene(), assembly = new Group();
  assembly.name = 'Assembly';
  // GLTFExporter serializes the scene's children. Their parent carries the unit conversion once.
  assembly.scale.setScalar(MM_TO_METERS);
  scene.add(assembly);
  const materials = new Map<string, MeshStandardMaterial>();
  try {
    for (const part of parts3D) {
      const color = part.accentTint ?? (part.group === 'RIVET' ? preset.secondaryColor : preset.color);
      let material = materials.get(color);
      if (!material) {
        material = new MeshStandardMaterial({ color, metalness: preset.metalness, roughness: preset.roughness,
          opacity: preset.opacity ?? 1, transparent: (preset.opacity ?? 1) < 1, side: DoubleSide });
        material.name = preset.nameEn;
        materials.set(color, material);
      }
      // Vertices already occupy their assembled positions in the studio's Y-up frame.
      const mesh = new Mesh(part.geometry, material);
      mesh.name = part.id;
      mesh.userData = { partId: part.id, label: part.label, group: part.group, stepIndex: part.stepIndex };
      assembly.add(mesh);
    }
    const binary = await new GLTFExporter().parseAsync(scene, { binary: true, trs: true });
    if (!(binary instanceof ArrayBuffer)) throw new Error('GLB 导出未生成二进制数据。');
    return new Blob([binary], { type: 'model/gltf-binary' });
  } finally {
    for (const material of materials.values()) material.dispose();
  }
}

export function buildXRManifest(state: DesignState, output: PipelineOutput): string {
  const { material } = state;
  return JSON.stringify({
    schemaVersion: 1, title: state.title, units: 'meters', upAxis: 'Y', scaleToMeters: MM_TO_METERS,
    designState: state,
    material: { ...MATERIAL_PRESETS[material.id], thicknessMm: material.thickness,
      bedWidthMm: material.bedWidth, bedHeightMm: material.bedHeight },
    partMeta: output.parts3D.map(part => ({
      id: part.id, label: part.label, group: part.group, stepIndex: part.stepIndex,
      centroidMeters: part.centroid.map(v => v * MM_TO_METERS), explodeDir: part.explodeDir,
    })),
    assemblySteps: output.assemblySteps,
    stability: { ...output.stability, lengthUnit: 'mm',
      centerOfMassMeters: output.stability.centerOfMass.map(v => v * MM_TO_METERS) },
  }, null, 2);
}

export function triggerDownload(blobOrText: Blob | string, filename: string, mimeType?: string): void {
  const blob = typeof blobOrText === 'string'
    ? new Blob([blobOrText], { type: mimeType ?? 'text/plain;charset=utf-8' })
    : mimeType && mimeType !== blobOrText.type ? blobOrText.slice(0, blobOrText.size, mimeType) : blobOrText;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  try {
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    // Let the browser take ownership of the download before releasing the backing blob.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
