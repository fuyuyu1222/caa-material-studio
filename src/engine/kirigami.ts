import { Matrix4, Quaternion, ShapeUtils, Vector2, Vector3 } from 'three';
import type { DesignState, KirigamiCutoutPattern, LaserPart2D, Part3DMeshData } from '../types/design';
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
  const nu = Math.round(bounded(config.uCount, 1, 96, 18)), nv = Math.round(bounded(config.vCount, 1, 64, 6));
  const depth = bounded(config.foldDepth, 0, 30, 5), ratio = bounded(config.cutoutRatio, 0, 0.62, 0.34);
  const pattern: KirigamiCutoutPattern = config.cutoutPattern || 'diamond';
  const progress = bounded(config.foldProgress, 0, 1, 1), thickness = bounded(state.material.thickness, 0.05, 20, 1);
  const parts3D: Part3DMeshData[] = [], parts2D: LaserPart2D[] = [];
  let cursorX = 0, cursorZ = 0, rowDepth = 0;

  const grid = Array.from({ length: nu + 1 }, (_, i) => Array.from({ length: nv + 1 }, (_, j) => {
    const { pos, normal } = evaluator.samplePoint(i / nu, j / nv);
    const seam = state.surface.type === 'mobius' ? Math.sin(Math.PI * i / nu) : 1;
    const row = state.surface.type === 'torus' && j === nv ? 0 : j;
    return pos.addScaledVector(normal, seam * ((i + row) % 2 ? -0.5 : 0.5) * depth);
  }));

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

    /** Punch 1+ strictly interior polygon holes inside a single facet triangle. */
    function punchTriangleHoles(faceIndex: number, holes: Vector2[][]) {
      const tri = faces[faceIndex];
      const outerPts = tri.map((idx) => flat[idx]);
      const ccw = signedArea(outerPts) >= 0;
      const orderedOuter = ccw ? outerPts : [...outerPts].reverse();
      const outerIndices = ccw ? [...tri] : [...tri].reverse();
      const holeIndices: number[][] = [];
      const holeLoops: Vector2[][] = [];

      for (const rawHole of holes) {
        if (rawHole.length < 3) continue;
        // Holes for ShapeUtils.triangulateShape must be CW when outer is CCW
        const orderedHole = signedArea(rawHole) > 0 ? [...rawHole].reverse() : rawHole;
        const indices = orderedHole.map((pt) => add(pt, faceIndex));
        holeIndices.push(indices);
        holeLoops.push(orderedHole);
        part.cutHoles.push(orderedHole);
      }

      const indexMap = [...outerIndices, ...holeIndices.flat()];
      const tris = ShapeUtils.triangulateShape(orderedOuter, holeLoops);
      for (const [t0, t1, t2] of tris) {
        if (ccw) triangles.push(indexMap[t0], indexMap[t1], indexMap[t2]);
        else triangles.push(indexMap[t0], indexMap[t2], indexMap[t1]);
      }
    }

    for (let j = 0; j < nv; j++) {
      const a = 2 * j, b = a + 1, c = a + 2, d = a + 3;
      const rising = (i + j) % 2 === 0;
      const f = rising ? facet(a, b, d) : facet(a, b, c);
      const g = rising ? facet(a, d, c) : facet(c, b, d);
      const r0 = rising ? a : b, r1 = rising ? d : c;
      if (j) score(a, b);

      if (ratio > 0.04) {
        if (pattern === 'diamond') {
          const p = add(flat[r0].clone().lerp(flat[r1], (1 - ratio) / 2), f);
          const q = add(flat[r0].clone().lerp(flat[r1], (1 + ratio) / 2), f);
          const mid = flat[p].clone().lerp(flat[q], 0.5);
          const tips: number[] = [];
          for (const n of [f, g]) {
            const tri = faces[n];
            const other = tri.find(v => v !== r0 && v !== r1)!;
            const tip = add(mid.clone().lerp(flat[other], ratio), n);
            tips.push(tip);
            const forward = tri[(tri.indexOf(r0) + 1) % 3] === r1;
            const edge = forward ? [r0, p, tip, q, r1] : [r1, q, tip, p, r0];
            for (let k = 0; k < 4; k++) triangles.push(edge[k], edge[k + 1], other);
          }
          part.cutHoles.push([flat[p], flat[tips[0]], flat[q], flat[tips[1]]]);
          score(r0, p); score(q, r1);
        } else if (pattern === 'hexCell') {
          // 6-sided hexagonal honeycomb aperture straddling the shared diagonal fold
          const p = add(flat[r0].clone().lerp(flat[r1], (1 - ratio) / 2), f);
          const q = add(flat[r0].clone().lerp(flat[r1], (1 + ratio) / 2), f);
          const span = ratio * 0.30;
          const baseL = flat[r0].clone().lerp(flat[r1], 0.5 - span);
          const baseR = flat[r0].clone().lerp(flat[r1], 0.5 + span);
          const hexSide: [number, number][] = [];
          for (const n of [f, g]) {
            const tri = faces[n];
            const other = tri.find(v => v !== r0 && v !== r1)!;
            const hL = add(baseL.clone().lerp(flat[other], ratio * 0.78), n);
            const hR = add(baseR.clone().lerp(flat[other], ratio * 0.78), n);
            hexSide.push([hL, hR]);
            const forward = tri[(tri.indexOf(r0) + 1) % 3] === r1;
            const edge = forward ? [r0, p, hL, hR, q, r1] : [r1, q, hR, hL, p, r0];
            for (let k = 0; k < 5; k++) triangles.push(edge[k], edge[k + 1], other);
          }
          part.cutHoles.push([
            flat[p], flat[hexSide[0][0]], flat[hexSide[0][1]],
            flat[q], flat[hexSide[1][1]], flat[hexSide[1][0]],
          ]);
          score(r0, p); score(q, r1);
        } else if (pattern === 'slitLattice') {
          // Staggered auxetic parallel laser-cut slits inside each facet
          const rNorm = bounded(ratio / 0.62, 0.18, 1, 0.55);
          for (const n of [f, g]) {
            const tri = faces[n];
            const other = tri.find(v => v !== r0 && v !== r1)!;
            const vA = flat[r0], vB = flat[r1], vC = flat[other];
            const slitH = 0.08 + 0.06 * rNorm;
            const slitLen = 0.24 + 0.26 * rNorm;
            // Lower wide slit parallel to diagonal
            const lo1 = 0.14, hi1 = lo1 + slitH;
            const s1 = 0.5 * (1 - lo1) - slitLen * 0.48;
            const e1 = 0.5 * (1 - lo1) + slitLen * 0.48;
            const s1h = Math.max(0.06, s1 * (1 - hi1) / (1 - lo1));
            const e1h = Math.min(1 - hi1 - 0.06, e1 * (1 - hi1) / (1 - lo1));
            const slit1 = [
              bary(vA, vB, vC, 1 - lo1 - s1, s1, lo1),
              bary(vA, vB, vC, 1 - lo1 - e1, e1, lo1),
              bary(vA, vB, vC, 1 - hi1 - e1h, e1h, hi1),
              bary(vA, vB, vC, 1 - hi1 - s1h, s1h, hi1),
            ];
            // Upper shorter slit parallel to diagonal
            const lo2 = hi1 + 0.13, hi2 = Math.min(0.76, lo2 + slitH * 0.85);
            const holes = [slit1];
            if (hi2 - lo2 > 0.05) {
              const span2 = (1 - lo2) * (0.28 + 0.28 * rNorm);
              const s2 = (1 - lo2 - span2) / 2, e2 = s2 + span2;
              const span2h = (1 - hi2) * (0.26 + 0.24 * rNorm);
              const s2h = (1 - hi2 - span2h) / 2, e2h = s2h + span2h;
              holes.push([
                bary(vA, vB, vC, 1 - lo2 - s2, s2, lo2),
                bary(vA, vB, vC, 1 - lo2 - e2, e2, lo2),
                bary(vA, vB, vC, 1 - hi2 - e2h, e2h, hi2),
                bary(vA, vB, vC, 1 - hi2 - s2h, s2h, hi2),
              ]);
            }
            punchTriangleHoles(n, holes);
          }
          score(r0, r1);
        } else {
          // 'chevron': V-shaped directional louver cutout with fold hinge score line along base
          const rNorm = bounded(ratio / 0.62, 0.2, 1, 0.55);
          for (const n of [f, g]) {
            const tri = faces[n];
            const other = tri.find(v => v !== r0 && v !== r1)!;
            const vA = flat[r0], vB = flat[r1], vC = flat[other];
            const baseW = 0.14;
            const apexW = 0.34 + 0.36 * rNorm;
            const span = (1 - baseW) * (0.34 + 0.34 * rNorm);
            const leftT = (1 - baseW - span) / 2;
            const rightT = leftT + span;
            const notchW = baseW + (apexW - baseW) * 0.36;
            const pLeft = bary(vA, vB, vC, 1 - baseW - leftT, leftT, baseW);
            const pRight = bary(vA, vB, vC, 1 - baseW - rightT, rightT, baseW);
            const pTip = bary(vA, vB, vC, (1 - apexW) / 2, (1 - apexW) / 2, apexW);
            const pInner = bary(vA, vB, vC, (1 - notchW) / 2, (1 - notchW) / 2, notchW);
            // Chevron V-wing aperture
            punchTriangleHoles(n, [[pLeft, pInner, pRight, pTip]]);
            // Blue hinge score line connecting the chevron wing base for outward louver folding
            scorePts(pLeft, pRight);
          }
          score(r0, r1);
        }
      } else {
        triangles.push(...faces[f], ...faces[g]);
        score(r0, r1);
      }

      if (config.addTabs) {
        const dir = flat[d].clone().sub(flat[b]), length = dir.length();
        const side = new Vector2(dir.y, -dir.x).normalize();
        const reach = Math.min(5, length * 0.18, flat[a].distanceTo(flat[b]) * 0.18);
        const face = rising ? f : g;
        const t0 = add(flat[b].clone().addScaledVector(dir, 0.22).addScaledVector(side, reach), face);
        const t1 = add(flat[d].clone().addScaledVector(dir, -0.22).addScaledVector(side, reach), face);
        triangles.push(b, t0, t1, b, t1, d);
        outerRight.push(t0, t1);
        score(b, d);
      }
      outerRight.push(d); outerLeft.push(c);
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
    parts3D.push(meshPart(id, 'PANEL', step, thickenSheet(vertices, triangles, thickness, true)));
    cursorX += part.width + 6; rowDepth = Math.max(rowDepth, part.height);
  }
  return { parts2D, parts3D };
}
