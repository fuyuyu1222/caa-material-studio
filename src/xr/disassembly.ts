import { Box3, Matrix4, Quaternion, Vector3 } from 'three';
import type { XRAssemblyAsset, XRPartTransform } from './types';

type Poses = Record<string, XRPartTransform>;

/** Park parts on both sides of the home volume. Keep the slot assignment stable
 * so removing one part at a time gives the same layout as disassembling all. */
export function disassemblySlots(asset: XRAssemblyAsset, bounds: Box3): Poses {
  const size = bounds.getSize(new Vector3());
  const gap = size.length() * 0.055;
  const items = asset.parts.map(part => {
    const box = part.geometry.boundingBox!;
    return {
      part,
      size: box.getSize(new Vector3()).multiplyScalar(asset.unitScale),
      center: box.getCenter(new Vector3()).multiplyScalar(asset.unitScale),
    };
  });
  const area = items.reduce((sum, item) => sum + (item.size.x + gap) * (item.size.z + gap), 0);
  const depth = Math.max(size.z, Math.sqrt(area * 0.8));
  const poses: Poses = {};
  for (const sign of [-1, 1]) {
    const queue = items.filter((_, i) => i % 2 === (sign === 1 ? 1 : 0)).sort((a, b) => b.size.x - a.size.x);
    let x = sign < 0 ? bounds.min.x - gap : bounds.max.x + gap;
    for (let i = 0; i < queue.length;) {
      const start = i, width = queue[start].size.x;
      let span = -gap;
      while (i < queue.length && (i === start || span + gap + queue[i].size.z <= depth)) {
        span += queue[i++].size.z + gap;
      }
      let z = (bounds.min.z + bounds.max.z - span) / 2;
      for (let j = start; j < i; j++) {
        const { part, center, size: d } = queue[j];
        poses[part.id] = {
          position: [x + sign * width / 2 - center.x, bounds.min.y + d.y / 2 - center.y, z + d.z / 2 - center.z],
          quaternion: [0, 0, 0, 1],
        };
        z += d.z + gap;
      }
      x += sign * (width + gap);
    }
  }
  return poses;
}

/** Camera fitting includes the empty home and the rotated, translated loose parts.
 * Physics and placement still use the unchanged assembled bounds. */
export function assemblyViewBounds(asset: XRAssemblyAsset, home: Box3, poses: Poses) {
  const result = home.clone();
  const rotation = new Quaternion(), origin = new Vector3(), position = new Vector3();
  const scale = new Vector3().setScalar(asset.unitScale);
  const matrix = new Matrix4();
  for (const part of asset.parts) {
    if (!Object.prototype.hasOwnProperty.call(poses, part.id)) continue;
    const pose = poses[part.id];
    origin.fromArray(part.centroidMeters);
    rotation.fromArray(pose.quaternion).normalize();
    position.fromArray(pose.position).add(origin).sub(origin.applyQuaternion(rotation));
    matrix.compose(position, rotation, scale);
    result.union(part.geometry.boundingBox!.clone().applyMatrix4(matrix));
  }
  return result;
}
