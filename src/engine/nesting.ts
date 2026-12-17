import type { LaserPart2D, NestedLayout2D, NestedPartPlacement, Point2D } from '../types/design';
import { openLoop, signedArea } from './geometry';

interface Shelf {
  y: number;
  height: number;
  nextX: number;
}

export function netCutArea(part: LaserPart2D) {
  const envelope = part.width * part.height;
  if (!part.cutPolygons.length) return envelope;
  const area = (loops: Point2D[][]) => loops.reduce((sum, loop) => sum + Math.abs(signedArea(loop)), 0);
  const circles = part.cutCircles.reduce((sum, circle) => sum + Math.PI * circle.r ** 2, 0);
  return Math.max(0, Math.min(envelope, area(part.cutPolygons) - area(part.cutHoles) - circles));
}

export function nestLaserParts(parts2D: LaserPart2D[], bedWidth: number, bedHeight: number, spacingMm = 6): NestedLayout2D {
  bedWidth = Number.isFinite(bedWidth) ? Math.max(0, bedWidth) : 0;
  bedHeight = Number.isFinite(bedHeight) ? Math.max(0, bedHeight) : 0;
  const gap = Number.isFinite(spacingMm) ? Math.max(0, spacingMm) : 6;
  const placements: NestedPartPlacement[] = [], overflowParts: string[] = [];
  const sheets: Shelf[][] = [];
  let usedArea = 0;

  const candidates = parts2D.filter(({ id, width, height }) => {
    if (width > 0 && height > 0 && ((width <= bedWidth && height <= bedHeight) ||
        (height <= bedWidth && width <= bedHeight))) return true;
    overflowParts.push(id);
    return false;
  });
  candidates.sort((a, b) => Math.max(b.width, b.height) - Math.max(a.width, a.height) ||
    b.width * b.height - a.width * a.height || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  for (const part of candidates) {
    const orientations = [
      { w: part.width, h: part.height, rotated: false },
      { w: part.height, h: part.width, rotated: true },
    ].filter(o => o.w <= bedWidth && o.h <= bedHeight);
    // A new row takes the shallowest feasible orientation. Existing rows accept
    // the closest height match, breaking ties by the remaining horizontal gap.
    orientations.sort((a, b) => a.h - b.h);
    const shallowest = orientations[0];
    let chosen: { shelf: Shelf; orientation: typeof shallowest; sheetIndex: number } | undefined;
    for (let sheetIndex = 0; sheetIndex < sheets.length; sheetIndex++) {
      const shelves = sheets[sheetIndex];
      let heightWaste = Infinity, widthWaste = Infinity;
      for (const shelf of shelves) {
        for (const o of orientations) {
          const dh = shelf.height - o.h, dw = bedWidth - shelf.nextX - o.w;
          if (dh >= 0 && dw >= 0 && (dh < heightWaste || (dh === heightWaste && dw < widthWaste))) {
            chosen = { shelf, orientation: o, sheetIndex };
            heightWaste = dh;
            widthWaste = dw;
          }
        }
      }
      if (chosen) break;
      const last = shelves[shelves.length - 1];
      const y = last.y + last.height + gap;
      if (y + shallowest.h <= bedHeight) {
        const shelf = { y, height: shallowest.h, nextX: 0 };
        shelves.push(shelf);
        chosen = { shelf, orientation: shallowest, sheetIndex };
        break;
      }
    }
    if (!chosen) {
      const shelf = { y: 0, height: shallowest.h, nextX: 0 };
      chosen = { shelf, orientation: shallowest, sheetIndex: sheets.length };
      sheets.push([shelf]);
    }
    const { shelf, orientation, sheetIndex } = chosen;
    placements.push({ part, x: shelf.nextX, y: shelf.y, rotated: orientation.rotated, sheetIndex });
    shelf.nextX += orientation.w + gap;
    usedArea += netCutArea(part);
  }
  const capacity = sheets.length * bedWidth * bedHeight;
  return { bedWidth, bedHeight, sheetCount: sheets.length, placements, overflowParts,
    utilization: capacity ? Math.min(1, usedArea / capacity) : 0 };
}

/** Materialize one placement in lower-left, Y-up bed coordinates for the preview and laser exporters. */
export function placedLaserGeometry({ part, x, y, rotated }: NestedPartPlacement) {
  const point = (px: number, py: number): Point2D =>
    rotated ? { x: x + (part.height - py), y: y + px } : { x: x + px, y: y + py };
  return {
    contours: [...part.cutPolygons, ...part.cutHoles].map(openLoop).filter(loop => loop.length >= 3)
      .map(loop => loop.map(p => point(p.x, p.y))),
    cutPaths: (part.cutPaths ?? []).filter(path => path.length >= 2)
      .map(path => path.map(p => point(p.x, p.y))),
    circles: part.cutCircles.filter(c => c.r > 0).map(c => ({ ...point(c.cx, c.cy), r: c.r })),
    scores: part.scoreLines.map(l => ({ start: point(l.x1, l.y1), end: point(l.x2, l.y2) })),
    labels: part.engraveTexts.map(t => ({ ...point(t.x, t.y), text: t.text,
      size: t.size && t.size > 0 ? t.size : 3, angle: rotated ? 90 : 0 })),
  };
}
