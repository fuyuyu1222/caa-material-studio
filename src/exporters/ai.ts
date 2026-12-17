import ImageTracer from 'imagetracerjs';
import { placedLaserGeometry } from '../engine/nesting';
import type { NestedLayout2D, Point2D } from '../types/design';

const POINTS_PER_MM = 72 / 25.4;
const points = (mm: number) => Number((mm * POINTS_PER_MM).toFixed(5));
const xy = (x: number, y: number) => `${points(x)} ${points(y)}`;

function polyline(vertices: Point2D[], closed: boolean) {
  const commands = vertices.map(({ x, y }, i) => `${xy(x, y)} ${i === 0 ? 'm' : 'L'}`);
  // AI's closing paint operator expects the last anchor to repeat the first.
  if (closed) commands.push(`${xy(vertices[0].x, vertices[0].y)} L`);
  commands.push(closed ? 's' : 'S');
  return commands.join('\n');
}

function circle(x: number, y: number, r: number) {
  // Illustrator represents an ellipse with four smooth cubic Bézier segments.
  const k = r * 4 * (Math.SQRT2 - 1) / 3;
  return [
    `${xy(x + r, y)} m`,
    `${xy(x + r, y + k)} ${xy(x + k, y + r)} ${xy(x, y + r)} c`,
    `${xy(x - k, y + r)} ${xy(x - r, y + k)} ${xy(x - r, y)} c`,
    `${xy(x - r, y - k)} ${xy(x - k, y - r)} ${xy(x, y - r)} c`,
    `${xy(x + k, y - r)} ${xy(x + r, y - k)} ${xy(x + r, y)} c`, 's',
  ].join('\n');
}

// Match the blueprint's engraving font and freeze its glyphs as compound vector paths.
// Only lettering is sampled. All toolpaths above come directly from the nested geometry.
function makeLettering() {
  const em = 160;
  const font = `600 ${em}px monospace`;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('浏览器无法生成刻字轮廓。');

  const trace = (run: string) => {
    context.font = font;
    let metrics = context.measureText(run);
    const width = metrics.width;
    // Limit the tracing surface for long, unbroken imported names. Keep their physical size.
    const ratio = Math.min(1, 2048 / Math.max(1, metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight));
    const sampledFont = ratio === 1 ? font : `600 ${em * ratio}px monospace`;
    if (ratio < 1) {
      context.font = sampledFont;
      metrics = context.measureText(run);
    }
    const left = Math.ceil(metrics.actualBoundingBoxLeft) + 2;
    const baseline = Math.ceil(metrics.actualBoundingBoxAscent) + 2;
    canvas.width = left + Math.ceil(metrics.actualBoundingBoxRight) + 2;
    canvas.height = baseline + Math.ceil(metrics.actualBoundingBoxDescent) + 2;
    context.font = sampledFont;
    context.fillText(run, left, baseline);
    // Preserve the silhouette of color glyphs as well as monochrome type.
    context.globalCompositeOperation = 'source-in';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const ink = ImageTracer.imagedataToTracedata(context.getImageData(0, 0, canvas.width, canvas.height), {
      pal: [{ r: 0, g: 0, b: 0, a: 255 }, { r: 0, g: 0, b: 0, a: 0 }],
      colorquantcycles: 1, pathomit: 0, ltres: 0.8, qtres: 0.8,
    });
    return { left, baseline, width, ratio, paths: ink.layers[0] };
  };

  const cache = new Map<string, ReturnType<typeof trace>>();
  return (label: ReturnType<typeof placedLaserGeometry>['labels'][number]) => {
    const paths: string[] = [];
    const scale = label.size / em;
    const rotated = label.angle === 90;
    let advance = 0;
    // Reuse frequent part numbers and Han glyphs, keeping other scripts in shaped runs.
    const text = label.text.normalize('NFC').replace(/\s+/gu, ' ');
    const runs = text.match(/[\x20-\x7e]\p{M}*|\p{Script=Han}\p{M}*|[^\x20-\x7e\p{Script=Han}]+/gu) ?? [];
    for (const run of runs) {
      let glyph = cache.get(run);
      if (!glyph) { glyph = trace(run); cache.set(run, glyph); }
      const { left, baseline, width, ratio, paths: outlines } = glyph;
      const point = (x: number, y: number) => {
        const dx = (advance + (x - left) / ratio) * scale, dy = (baseline - y) * scale / ratio;
        return rotated ? xy(label.x - dy, label.y + dx) : xy(label.x + dx, label.y + dy);
      };
      for (const { segments } of outlines) {
        if (!segments.length) continue;
        paths.push(`${point(segments[0].x1, segments[0].y1)} m`);
        for (const s of segments) {
          if (s.type === 'L') paths.push(`${point(s.x2, s.y2)} L`);
          else {
            // Elevate the quadratic to a cubic without changing the curve.
            const a = point((s.x1 + 2 * s.x2) / 3, (s.y1 + 2 * s.y2) / 3);
            const b = point((s.x3 + 2 * s.x2) / 3, (s.y3 + 2 * s.y2) / 3);
            paths.push(`${a} ${b} ${point(s.x3, s.y3)} C`);
          }
        }
        paths.push('f');
      }
      advance += width;
    }
    return paths.length ? ['*u', ...paths, '*U'].join('\n') : '';
  };
}

// AI 8 native operators. The prolog also paints the same artwork in PostScript readers.
const prolog = `%%BeginProlog
/Lb {13 {pop} repeat} bind def /Ln /pop load def /LB {} def
/m /moveto load def /L /lineto load def /c /curveto load def /C /curveto load def
/s {closepath stroke} bind def /S /stroke load def /w /setlinewidth load def
/XA {setrgbcolor pop pop pop pop} bind def /Xa /XA load def /XR /pop load def
/*u {newpath} bind def /f {closepath} bind def /*U {eofill} bind def
%%EndProlog`;

function layer(name: string, color: [number, number, number], objects: string[], filled = false) {
  const rgb = color.map(c => c / 255);
  const max = Math.max(...rgb);
  const colorValues = [...rgb.map(c => 1 - c / max), 1 - max, ...rgb].map(c => Number(c.toFixed(6)));
  return ['%AI5_BeginLayer', `1 1 1 1 0 0 1 -1 ${color.join(' ')} 0 50 Lb`, `(${name}) Ln`,
    `${colorValues.join(' ')} ${filled ? 'Xa' : 'XA'}`, filled ? '1 XR' : `${points(0.2)} w`,
    objects.join('\n'), 'LB', '%AI5_EndLayer--'].join('\n');
}

export function exportLayoutToAI(layout: NestedLayout2D, sheetIndex = 0): string {
  const cut: string[] = [], score: string[] = [], engrave: string[] = [];
  let lettering: ReturnType<typeof makeLettering> | undefined;
  for (const placement of layout.placements) {
    if (placement.sheetIndex !== sheetIndex) continue;
    const { contours, cutPaths, circles, scores, labels } = placedLaserGeometry(placement);
    for (const loop of contours) cut.push(polyline(loop, true));
    for (const path of cutPaths) cut.push(polyline(path, false));
    for (const c of circles) cut.push(circle(c.x, c.y, c.r));
    for (const { start, end } of scores) score.push(polyline([start, end], false));
    for (const label of labels) {
      lettering ??= makeLettering();
      engrave.push(lettering(label));
    }
  }
  const w = points(layout.bedWidth), h = points(layout.bedHeight);
  return [
    '%!PS-Adobe-3.0', '%%Creator: Material Studio', `%%Title: (Laser sheet ${sheetIndex + 1})`,
    `%%BoundingBox: 0 0 ${Math.ceil(w)} ${Math.ceil(h)}`, `%%HiResBoundingBox: 0 0 ${w} ${h}`,
    '%AI5_FileFormat 4.0', '%AI3_ColorUsage: Color', '%AI3_DocumentPreview: None',
    `%AI5_ArtSize: ${w} ${h}`, `%AI3_Cropmarks: 0 0 ${w} ${h}`, '%AI5_RulerUnits: 1', '%AI5_NumLayers: 3',
    '%%EndComments', prolog, '%%BeginSetup', '%%EndSetup',
    layer('CUT', [220, 38, 38], cut), layer('SCORE', [37, 99, 235], score),
    layer('ENGRAVE', [21, 128, 61], engrave, true), '%%PageTrailer', 'showpage', '%%Trailer', '%%EOF', '',
  ].join('\n');
}
