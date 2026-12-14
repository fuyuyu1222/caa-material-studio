import { Box3, Vector3 } from 'three';
import { MATERIAL_PRESETS } from '../data/presets';
import type { MaterialId } from '../types/design';
import { applyAnchorTransformToMatrix, computeAssetLocalBounds } from './deskPhysics';
import type { XRAnchorTransform, XRAssemblyAsset } from './types';

// Placed assets are immutable. Return a copy so callers can transform the box in place.
const snapshotBounds = new WeakMap<XRAssemblyAsset, Box3>();
export function placedLocalBounds(asset: XRAssemblyAsset): Box3 {
  let bounds = snapshotBounds.get(asset);
  if (!bounds) {
    bounds = computeAssetLocalBounds(asset);
    snapshotBounds.set(asset, bounds);
  }
  return bounds.clone();
}

export function cloneAssetForPlacement(asset: XRAssemblyAsset, materialOverride: MaterialId | null): XRAssemblyAsset {
  const { parts, ...metadata } = asset;
  const snapshot = structuredClone(metadata);
  if (materialOverride) {
    const { id, nameZh, nameEn, color, secondaryColor, metalness, roughness, opacity, laserNotes } =
      MATERIAL_PRESETS[materialOverride];
    snapshot.material = { id, nameZh, nameEn, color, secondaryColor, metalness, roughness, opacity,
      laserNotes, thicknessMm: asset.material.thicknessMm };
  }
  return {
    ...snapshot,
    ownsGeometries: true,
    parts: parts.map(({ geometry, ...part }) => ({ ...structuredClone(part), geometry: geometry.clone() })),
  };
}

export function nextPlacementAnchor(
  baseAnchor: XRAnchorTransform, existingCount: number, localBounds: Box3,
): XRAnchorTransform {
  // Use the rotated, scaled footprint. Fill right, left, then the center of the next row.
  const size = localBounds.clone().applyMatrix4(applyAnchorTransformToMatrix(baseAnchor)).getSize(new Vector3());
  const column = [1, -1, 0][existingCount % 3];
  const row = Math.floor((existingCount + 1) / 3);
  return {
    ...baseAnchor,
    xMm: baseAnchor.xMm + column * (Math.ceil(size.x * 1000) + 80),
    zMm: baseAnchor.zMm - row * (Math.ceil(size.z * 1000) + 80),
  };
}
