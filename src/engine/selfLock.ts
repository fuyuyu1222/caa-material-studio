import { ShapeUtils, Vector2, Vector3 } from 'three';
import type { DesignState, LaserPart2D, Part3DMeshData, SelfLockPattern } from '../types/design';
import { bounded, meshPart, newLaserPart, normalizePart, signedArea, thickenSheet } from './geometry';
import { createSurfaceEvaluator, type SurfaceEvaluator } from './surfaces';

interface Unit2DSpec {
  outer: Vector2[];
  holes: Vector2[][];
  scores: LaserPart2D['scoreLines'];
  radius: number;
}

function polar(r: number, a: number): Vector2 {
  return new Vector2(r * Math.cos(a), r * Math.sin(a));
}

function regularPolygon(sides: number, r: number, phase = 0, cw = false): Vector2[] {
  return Array.from({ length: sides }, (_, i) => {
    const a = phase + (cw ? -1 : 1) * (Math.PI * 2 * i) / sides;
    return polar(r, a);
  });
}

/**
 * Generates a single flat 2D laser-cut self-interlocking module outline with exact kerf-compensated
 * locking slits, optional central aperture, and bend score lines.
 *
 * - tripodShell (图1 三爪弧拱自锁): 3 concave-arched arms (120° apart), each arm end has twin
 *   opposing side locking slits + bent-down foot flap score line so adjacent shells lock edge-to-edge.
 * - crossLattice (十字星环自锁): 4 slender flared arms (90° apart) with deep central + shoulder
 *   interlocking slits that cross-weave into an orthogonal/diagrid modular shell.
 * - hexVortex (六瓣互承旋锁): 6 chiral swept blades with tangential hook slits that mutually
 *   support neighbors in a reciprocal vortex frame.
 */
function buildUnit2D(
  pattern: SelfLockPattern,
  radius: number,
  slotWidth: number,
  apertureRatio: number,
): Unit2DSpec {
  const outer: Vector2[] = [];
  const scores: LaserPart2D['scoreLines'] = [];
  const holes: Vector2[][] = [];
  const sw = bounded(slotWidth, 0.5, radius * 0.24, 1.5);

  if (pattern === 'tripodShell') {
    const arms = 3;
    const armHalfAngle = 0.27; // half angular width at arm tip
    const notchDepth = Math.min(radius * 0.22, Math.max(4.5, sw * 2.4));
    const neckR = radius * 0.42;
    const flapR = radius * 0.86;

    for (let k = 0; k < arms; k++) {
      const a0 = (Math.PI * 2 * k) / arms;
      const cos0 = Math.cos(a0), sin0 = Math.sin(a0);
      const dir = new Vector2(cos0, sin0);
      const perp = new Vector2(-sin0, cos0);
      const halfTipW = Math.max(sw * 1.9, radius * Math.sin(armHalfAngle));
      const slitR = radius * 0.72;

      // Incoming side of arm k (from neck to tip) with an interlocking slit at r = slitR
      const pStart = dir.clone().multiplyScalar(neckR * 1.18).addScaledVector(perp, -halfTipW * 1.08);
      const pSlitA = dir.clone().multiplyScalar(slitR - sw * 0.5).addScaledVector(perp, -halfTipW * 0.98);
      const pSlitInA = pSlitA.clone().addScaledVector(perp, notchDepth);
      const pSlitInB = dir.clone().multiplyScalar(slitR + sw * 0.5).addScaledVector(perp, -halfTipW * 0.98 + notchDepth);
      const pSlitB = dir.clone().multiplyScalar(slitR + sw * 0.5).addScaledVector(perp, -halfTipW * 0.96);

      // Tip of arm k (slight rounded chamfer)
      const pTipL = dir.clone().multiplyScalar(radius).addScaledVector(perp, -halfTipW * 0.88);
      const pTipMid = dir.clone().multiplyScalar(radius * 1.03);
      const pTipR = dir.clone().multiplyScalar(radius).addScaledVector(perp, halfTipW * 0.88);

      // Outgoing side of arm k with a symmetrical interlocking slit slightly staggered
      const slitR2 = radius * 0.64;
      const pSlitC = dir.clone().multiplyScalar(slitR2 + sw * 0.5).addScaledVector(perp, halfTipW * 0.98);
      const pSlitInC = pSlitC.clone().addScaledVector(perp, -notchDepth);
      const pSlitInD = dir.clone().multiplyScalar(slitR2 - sw * 0.5).addScaledVector(perp, halfTipW * 0.98 - notchDepth);
      const pSlitD = dir.clone().multiplyScalar(slitR2 - sw * 0.5).addScaledVector(perp, halfTipW * 1.0);

      outer.push(
        pStart,
        pSlitA, pSlitInA, pSlitInB, pSlitB,
        pTipL, pTipMid, pTipR,
        pSlitC, pSlitInC, pSlitInD, pSlitD,
      );

      // Blue score line near each arm foot for curved/folded locking lip (Fig 1)
      const scoreL = dir.clone().multiplyScalar(flapR).addScaledVector(perp, -halfTipW * 0.84);
      const scoreR = dir.clone().multiplyScalar(flapR).addScaledVector(perp, halfTipW * 0.84);
      scores.push({ x1: scoreL.x, y1: scoreL.y, x2: scoreR.x, y2: scoreR.y });

      // Smooth concave waist arc connecting arm k to arm k+1
      const aMid = a0 + Math.PI / arms;
      const waistSamples = 5;
      for (let s = 1; s < waistSamples; s++) {
        const t = s / waistSamples;
        const a = a0 + 0.34 + t * ((Math.PI * 2) / arms - 0.68);
        const belly = Math.sin(Math.PI * t);
        const r = neckR * (1.28 - 0.36 * belly);
        outer.push(polar(r, a));
      }
      // Subtle rib score line from center to waist midpoint for arched pre-tension
      const innerScore = polar(neckR * 0.42, aMid);
      const outerScore = polar(neckR * 0.9, aMid);
      scores.push({ x1: innerScore.x, y1: innerScore.y, x2: outerScore.x, y2: outerScore.y });
    }

    if (apertureRatio > 0.04) {
      const holeR = neckR * bounded(apertureRatio * 1.45, 0.14, 0.62, 0.3);
      holes.push(regularPolygon(6, holeR, Math.PI / 6, true));
    }
  } else if (pattern === 'crossLattice') {
    const arms = 4;
    const halfW = Math.max(sw * 2.1, radius * 0.24);
    const slitDepth = Math.min(radius * 0.28, Math.max(5, radius * 0.22));
    const innerR = radius * 0.44;

    for (let k = 0; k < arms; k++) {
      const a0 = (Math.PI * 2 * k) / arms + Math.PI / 4;
      const dir = new Vector2(Math.cos(a0), Math.sin(a0));
      const perp = new Vector2(-Math.sin(a0), Math.cos(a0));

      // Arm shoulder to tip with axial locking slit right at the tip center + side snap notches
      const pShoulderL = dir.clone().multiplyScalar(innerR).addScaledVector(perp, -halfW);
      const pTipL = dir.clone().multiplyScalar(radius).addScaledVector(perp, -halfW * 0.84);
      const pSlotMouthL = dir.clone().multiplyScalar(radius).addScaledVector(perp, -sw * 0.5);
      const pSlotRootL = dir.clone().multiplyScalar(radius - slitDepth).addScaledVector(perp, -sw * 0.5);
      const pSlotRootR = dir.clone().multiplyScalar(radius - slitDepth).addScaledVector(perp, sw * 0.5);
      const pSlotMouthR = dir.clone().multiplyScalar(radius).addScaledVector(perp, sw * 0.5);
      const pTipR = dir.clone().multiplyScalar(radius).addScaledVector(perp, halfW * 0.84);
      const pShoulderR = dir.clone().multiplyScalar(innerR).addScaledVector(perp, halfW);

      outer.push(
        pShoulderL, pTipL,
        pSlotMouthL, pSlotRootL, pSlotRootR, pSlotMouthR,
        pTipR, pShoulderR,
      );

      // Concave fillet bridge to next arm
      const aBridge = a0 + Math.PI / arms;
      outer.push(polar(innerR * 0.92, aBridge));

      // Hinge score line across arm waist for gentle curvature accommodation
      const sL = dir.clone().multiplyScalar(innerR * 1.12).addScaledVector(perp, -halfW * 0.86);
      const sR = dir.clone().multiplyScalar(innerR * 1.12).addScaledVector(perp, halfW * 0.86);
      scores.push({ x1: sL.x, y1: sL.y, x2: sR.x, y2: sR.y });
    }

    if (apertureRatio > 0.04) {
      const holeR = innerR * bounded(apertureRatio * 1.35, 0.14, 0.62, 0.3);
      holes.push(regularPolygon(4, holeR, Math.PI / 4, true));
    }
  } else {
    // 'hexVortex': 6-blade chiral reciprocal interlocking star
    const blades = 6;
    const hubR = radius * 0.46;
    const slotLen = Math.min(radius * 0.24, Math.max(4.5, sw * 2.5));

    for (let k = 0; k < blades; k++) {
      const a0 = (Math.PI * 2 * k) / blades;
      const aTip = a0 + 0.30; // chiral tangential sweep
      const dirTip = new Vector2(Math.cos(aTip), Math.sin(aTip));
      const perpTip = new Vector2(-Math.sin(aTip), Math.cos(aTip));

      const pHub = polar(hubR, a0 - 0.12);
      const pLeadingMid = polar(radius * 0.78, a0 + 0.04);
      const pTipOuter = dirTip.clone().multiplyScalar(radius);
      const pTipBack = dirTip.clone().multiplyScalar(radius * 0.94).addScaledVector(perpTip, radius * 0.16);

      // Tangential locking hook slit on the trailing edge of each blade
      const pHookEntry = dirTip.clone().multiplyScalar(radius * 0.72).addScaledVector(perpTip, radius * 0.22);
      const pHookIn1 = pHookEntry.clone().addScaledVector(dirTip, -slotLen);
      const pHookIn2 = pHookIn1.clone().addScaledVector(perpTip, sw);
      const pHookExit = pHookEntry.clone().addScaledVector(perpTip, sw);

      outer.push(pHub, pLeadingMid, pTipOuter, pTipBack, pHookEntry, pHookIn1, pHookIn2, pHookExit);

      // Radial score crease along blade spine
      const sc0 = polar(hubR * 0.85, a0 + 0.08);
      const sc1 = polar(radius * 0.86, aTip - 0.04);
      scores.push({ x1: sc0.x, y1: sc0.y, x2: sc1.x, y2: sc1.y });
    }

    if (apertureRatio > 0.04) {
      const holeR = hubR * bounded(apertureRatio * 1.45, 0.16, 0.65, 0.32);
      holes.push(regularPolygon(6, holeR, 0, true));
    }
  }

  // Ensure outer polygon is CCW
  if (signedArea(outer) < 0) outer.reverse();
  return { outer, holes, scores, radius };
}

/**
 * Generates self-interlocking modular units mapped cleanly across the parent surface.
 * Each unit is simultaneously:
 *  - A flat 1:1 laser-cut LaserPart2D (with exact kerf-width interlocking slits, score lines, ID engraving)
 *  - A curved/domed 3D thickened Part3DMeshData oriented in the local surface frame with interlocking overlap
 */
export function generateSelfLock(state: DesignState, evaluator: SurfaceEvaluator = createSurfaceEvaluator(state.surface)) {
  const cfg = state.selfLock;
  const pattern: SelfLockPattern = cfg.pattern || 'tripodShell';
  const nu = Math.round(bounded(cfg.uCount, 3, 14, 7));
  const nv = Math.round(bounded(cfg.vCount, 2, 10, 5));
  const unitScale = bounded(cfg.unitScale, 0.75, 1.35, 1.08);
  const archLift = bounded(cfg.archLift, 0, 22, 9);
  const apertureRatio = bounded(cfg.apertureRatio, 0, 0.45, 0.14);
  const thickness = bounded(state.material.thickness, 0.05, 20, 1);
  const slotWidth = Math.max(0.4, thickness + (Number.isFinite(cfg.kerfTolerance) ? cfg.kerfTolerance : 0.12));

  const parts2D: LaserPart2D[] = [];
  const parts3D: Part3DMeshData[] = [];

  const isStaggered = pattern === 'tripodShell' || pattern === 'hexVortex';
  const periodicU = state.surface.type === 'mobius';
  const periodicV = state.surface.type === 'torus';

  const prefix = pattern === 'tripodShell' ? 'T' : pattern === 'crossLattice' ? 'X' : 'H';
  let seq = 0;

  for (let i = 0; i < nu; i++) {
    for (let j = 0; j < nv; j++) {
      const uRaw = (i + 0.5 + (isStaggered && j % 2 === 1 ? 0.5 : 0)) / nu;
      const u = periodicU ? ((uRaw % 1) + 1) % 1 : Math.min(0.95, Math.max(0.05, uRaw));
      const v = periodicV ? (j + 0.5) / nv : 0.08 + ((j + 0.5) / nv) * 0.84;

      // Measure local physical cell dimensions on the surface to size this unit to real mm
      const duStep = 0.5 / nu;
      const dvStep = 0.5 / nv;
      const uPrev = periodicU ? (u - duStep + 1) % 1 : Math.max(0, u - duStep);
      const uNext = periodicU ? (u + duStep) % 1 : Math.min(1, u + duStep);
      const vPrev = periodicV ? (v - dvStep + 1) % 1 : Math.max(0, v - dvStep);
      const vNext = periodicV ? (v + dvStep) % 1 : Math.min(1, v + dvStep);

      const pU0 = evaluator.pointAt(uPrev, v);
      const pU1 = evaluator.pointAt(uNext, v);
      const pV0 = evaluator.pointAt(u, vPrev);
      const pV1 = evaluator.pointAt(u, vNext);

      const spanU = pU0.distanceTo(pU1);
      const spanV = pV0.distanceTo(pV1);
      const baseRadius = Math.max(10, Math.min(spanU, spanV) * 0.62 * unitScale);

      const { pos, normal, du } = evaluator.samplePoint(u, v);
      const tangentU = du.clone().normalize();
      if (tangentU.lengthSq() < 1e-8) tangentU.set(1, 0, 0);
      const tangentV = new Vector3().crossVectors(normal, tangentU).normalize();
      const orthoU = new Vector3().crossVectors(tangentV, normal).normalize();

      // Alternate orientation on checkerboard cells so tripod/vortex slits engage opposite neighbors
      const parity = (i + j) % 2;
      const twistAngle =
        pattern === 'tripodShell'
          ? parity * (Math.PI / 3)
          : pattern === 'crossLattice'
            ? parity * (Math.PI / 8)
            : parity * (Math.PI / 6);

      const cRot = Math.cos(twistAngle), sRot = Math.sin(twistAngle);
      const axisX = orthoU.clone().multiplyScalar(cRot).addScaledVector(tangentV, sRot);
      const axisY = orthoU.clone().multiplyScalar(-sRot).addScaledVector(tangentV, cRot);

      const spec = buildUnit2D(pattern, baseRadius, slotWidth, apertureRatio);
      seq++;
      const id = `${prefix}${seq}`;
      const stepIndex = 1 + Math.floor((3 * i) / nu);

      // 1) Build flat 1:1 laser-cut 2D part
      const part2D = newLaserPart(id, 'UNIT', stepIndex);
      part2D.cutPolygons.push(spec.outer.map((p) => ({ x: p.x, y: p.y })));
      for (const hole of spec.holes) {
        part2D.cutHoles.push(hole.map((p) => ({ x: p.x, y: p.y })));
      }
      part2D.scoreLines.push(...spec.scores);
      const textSize = Math.min(2.8, Math.max(1.4, baseRadius * 0.11));
      const textY = apertureRatio > 0.04 ? -baseRadius * 0.30 : -textSize * 0.35;
      part2D.engraveTexts.push({ x: -textSize * id.length * 0.3, y: textY, text: id, size: textSize });
      normalizePart(part2D);
      parts2D.push(part2D);

      // 2) Build 3D curved/arched unit mesh projected onto the surface frame
      // Add subtle radial subdivision (center ring) when there is no hole so the arch domes smoothly
      const outerPts = spec.outer;
      const holeLoops = spec.holes;
      const all2D = [outerPts, ...holeLoops].flat();
      const tris2D = ShapeUtils.triangulateShape(outerPts, holeLoops);

      // Subtle alternating normal stagger (0.55 * thickness) lets interlocking arms weave cleanly without z-fighting
      const layerLift = (parity === 0 ? 1 : -1) * thickness * 0.58;
      const vertices3D = all2D.map((pt) => {
        const rNorm = Math.min(1.15, pt.length() / Math.max(1, baseRadius));
        // Parabolic dome / arch profile matching Fig 1 arched tripod shells (high center, dipped locking tips)
        const domeOffset = archLift * (1 - rNorm * rNorm) + layerLift;
        return pos
          .clone()
          .addScaledVector(axisX, pt.x)
          .addScaledVector(axisY, pt.y)
          .addScaledVector(normal, domeOffset);
      });

      const faces: number[] = [];
      for (const [a, b, c] of tris2D) faces.push(a, b, c);
      if (!faces.length) continue;

      const mesh = meshPart(id, 'UNIT', stepIndex, thickenSheet(vertices3D, faces, thickness, false));
      // Use subtle alternating tint to visually distinguish interlocking shells
      mesh.explodeDir = normal.clone().multiplyScalar(0.85).addScaledVector(new Vector3(0, 0.35, 0), 1).normalize().toArray();
      parts3D.push(mesh);
    }
  }

  return { parts2D, parts3D };
}
