import type { Part3DMeshData } from '../types/design';

export const fastenerMaterials = {
  pinch: { color: '#485364', metalness: .88, roughness: .28 },
  rivet: { color: '#C68B2C', metalness: .90, roughness: .26 },
  cord: { color: '#C24322', metalness: .04, roughness: .86 },
};

export function hardwareMaterial(part: Pick<Part3DMeshData, 'group' | 'hardwareKind' | 'accentTint'>) {
  if (part.group !== 'RIVET') return undefined;
  const material = part.hardwareKind === 'cord' ? fastenerMaterials.cord
    : part.accentTint?.toUpperCase() === fastenerMaterials.pinch.color ? fastenerMaterials.pinch : fastenerMaterials.rivet;
  return { ...material, color: part.accentTint ?? material.color };
}
