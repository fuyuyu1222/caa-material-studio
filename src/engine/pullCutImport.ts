import type { ImportedPullCut2D, Point2D as P } from '../types/design';
import { readDxfDrawing, readSvgDrawing, type DXFRecord } from './origamiImport';
import { signedArea, PlanarVertices } from './planarGraph';
import { applyMat, mulMat, pointInPolygon, sampleCubic, type Mat2D } from './vectorImport';

const tau = Math.PI * 2;
const dist = (a: P,b: P) => Math.hypot(a.x-b.x, a.y-b.y);
const last = <T>(a: T[]) => a[a.length-1];

async function inflate(bytes: Uint8Array) {
  if (typeof DecompressionStream === 'undefined') throw new Error('当前浏览器无法解压 PDF，请使用新版浏览器或导出 SVG。');
  for (const format of ['deflate', 'deflate-raw'] as const) {
    try {
      const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream(format));
      return await new Response(stream).text();
    } catch { /* Some CAD writers omit the zlib wrapper. */ }
  }
  throw new Error('PDF 压缩流读取失败，请另存为矢量 PDF 或 SVG。');
}

async function pdfPaths(bytes: Uint8Array) {
  // A single-byte decode keeps string offsets identical to binary stream offsets.
  const doc = new TextDecoder('latin1').decode(bytes);
  const streams: string[] = [];
  const marker = /\bstream[ \t]*(?:\r\n?|\n)/g;
  let match;
  while ((match = marker.exec(doc))) {
    const begin = marker.lastIndex, end = doc.indexOf('endstream', begin);
    if (end < 0) break;
    marker.lastIndex = end + 9;
    const dict = doc.slice(doc.lastIndexOf('obj',match.index)+3,match.index);
    if (/\/(?:Image|ObjStm|XRef|Metadata|FontFile\w*)\b/.test(dict)) continue;
    const size = Number(dict.match(/\/Length\s+(\d+)\b(?!\s+\d+\s+R)/)?.[1]);
    const stop = size > 0 && begin+size <= end ? begin+size : end;
    const data = bytes.subarray(begin,stop);
    if (/\/FlateDecode\b/.test(dict)) streams.push(await inflate(data));
    else if (!dict.includes('/Filter')) streams.push(new TextDecoder().decode(data));
  }

  const mm = 25.4/72, stack: Mat2D[] = [], paths: P[][] = [];
  let matrix: Mat2D = [mm,0,0,mm,0,0], args: number[] = [], pending: P[][] = [], line: P[] = [];
  const at = (i: number) => applyMat(matrix,{x:args[i],y:args[i+1]});
  const close = (p: P[]) => { if (p.length && last(p) !== p[0]) p.push(p[0]); };
  const tokens = streams.join('\n').replace(/%[^\r\n]*|\((?:\\.|[^()])*\)|\bBT\b[\s\S]*?\bET\b/g, ' ')
    .match(/\/[^\s<>[\]()/%]+|[-+]?(?:\d+\.?\d*|\.\d+)|[a-zA-Z]+\*?/g) ?? [];
  for (const op of tokens) {
    if (Number.isFinite(+op)) { args.push(+op); continue; }
    switch (op) {
      case 'q': stack.push(matrix); break;
      case 'Q': matrix = stack.pop() ?? matrix; break;
      case 'cm': if (args.length >= 6) matrix = mulMat(matrix,args.slice(-6) as Mat2D); break;
      case 'm': pending.push(line = [at(0)]); break;
      case 'l': line.push(at(0)); break;
      case 'h': close(line); break;
      case 're': {
        const [x,y,w,h] = args;
        pending.push(line = [at(0), ...[{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}].map(p => applyMat(matrix,p))]);
        close(line); break;
      }
      case 'c': case 'v': case 'y': {
        if (!line.length) break;
        const start = last(line), end = at(args.length-2);
        line.push(...sampleCubic(start, op === 'v' ? start : at(0), op === 'y' ? end : at(args.length-4),end,24));
        break;
      }
      case 's': case 'S': case 'f': case 'F': case 'f*': case 'B': case 'B*': case 'b': case 'b*': case 'n':
        if (op === 's' || op.startsWith('b')) close(line);
        if (/^[fF]/.test(op)) pending.forEach(close);
        if (op !== 'n') for (const p of pending) paths.push(p);
        pending = []; line = []; break;
    }
    args = [];
  }
  return paths;
}

function dxfCurve({type,fields}: DXFRecord, mm: number): P[] {
  const all = (code: number) => fields.filter(([id]) => id === code).map(([,s]) => Number(s));
  const get = (code: number, fallback = 0) => all(code)[0] ?? fallback;
  if (type === 'SPLINE') {
    const points = (code: number) => {
      const ys = all(code+10);
      return all(code).map((x,i) => ({x:x*mm, y:ys[i]*mm}));
    };
    const ctrl = points(10), knots = all(40), weights = all(41), degree = get(71,3);
    let path = ctrl.length ? ctrl : points(11);
    // Homogeneous de Boor evaluation, including rational weights.
    if (degree > 0 && degree < ctrl.length && degree <= 16 && knots.length === ctrl.length+degree+1) {
      path = [];
      for (let k=degree;k<ctrl.length;k++) {
        if (knots[k+1] <= knots[k]) continue;
        for (let j=path.length ? 1 : 0;j<=16;j++) {
          const t = knots[k]+(knots[k+1]-knots[k])*j/16;
          const d = Array.from({length:degree+1},(_,i) => {
            const index = k-degree+i, w = weights[index] ?? 1, p = ctrl[index];
            return [p.x*w,p.y*w,w];
          });
          for (let r=1;r<=degree;r++) for (let i=degree;i>=r;i--) {
            const l = k-degree+i, f = (t-knots[l])/(knots[l+degree+1-r]-knots[l]);
            for (let a=0;a<3;a++) d[i][a] += (1-f)*(d[i-1][a]-d[i][a]);
          }
          const [x,y,w] = d[degree];
          path.push({x:x/w,y:y/w});
        }
      }
    }
    if (path.length && (get(70)&1)) path.push(path[0]);
    return path;
  }
  if (!['ARC','CIRCLE','ELLIPSE'].includes(type)) return [];
  const ellipse = type === 'ELLIPSE', x = get(10), y = get(20);
  const a = ellipse ? get(11) : get(40), b = ellipse ? get(21) : 0, ratio = ellipse ? get(40) : 1;
  const start = ellipse ? get(41) : get(50)*tau/360;
  let span = (ellipse ? get(42,tau) : get(51,360)*tau/360)-start;
  if (span <= 0) span += tau;
  const n = Math.max(6,Math.ceil(span/tau*180));
  return Array.from({length:n+1},(_,i) => {
    const t = start+span*i/n, c = Math.cos(t), s = Math.sin(t)*ratio;
    return {x:mm*(x+a*c-b*s),y:mm*(y+b*c+a*s)};
  });
}

function stitch(raw: P[][], tolerance: number) {
  const pool = new PlanarVertices(tolerance), byTip = new Map<number,number[]>();
  const lines = raw.filter(p => p.length>1 && p.every(q => Number.isFinite(q.x) && Number.isFinite(q.y)))
    .map(p => p.filter((q,i) => !i || dist(q,p[i-1])>1e-6)).filter(p => p.length>1);
  const tips = lines.map((p,i) => [p[0],last(p)].map(q => {
    const id = pool.index(q);
    if (!byTip.has(id)) byTip.set(id,[]);
    byTip.get(id)!.push(i);
    return id;
  }));
  const used = new Set<number>(), loops: P[][] = [], open: P[][] = [];
  lines.forEach((p,i) => {
    if (used.has(i)) return;
    used.add(i);
    let [first,end] = tips[i];
    for (let pass=0;pass<2;pass++) {
      while (first !== end && byTip.get(end)!.length === 2) {
        const next = byTip.get(end)!.find(j => !used.has(j));
        if (next === undefined) break;
        used.add(next);
        const forward = tips[next][0] === end, part = lines[next];
        for (let k=1;k<part.length;k++) p.push(part[forward ? k : part.length-1-k]);
        end = tips[next][forward ? 1 : 0];
      }
      p.reverse(); [first,end] = [end,first];
    }
    if (first === end) {
      p.pop();
      if (p.length>=3 && Math.abs(signedArea(p))>1e-5) loops.push(p);
    } else if (p.reduce((d,q,j) => j ? d+dist(q,p[j-1]) : d,0)>=.5) open.push(p);
  });
  return {loops,open};
}

export function bounds(points: P[]) {
  let x = Infinity, y = Infinity, right = -Infinity, top = -Infinity;
  for (const p of points) {
    x = Math.min(x,p.x); right = Math.max(right,p.x);
    y = Math.min(y,p.y); top = Math.max(top,p.y);
  }
  return {x,y,width:right-x,height:top-y};
}

function classify(name: string, raw: P[][], tolerance: number): ImportedPullCut2D {
  const {loops,open} = stitch(raw,tolerance);
  loops.sort((a,b) => Math.abs(signedArea(b))-Math.abs(signedArea(a)));
  let outer = loops.shift();
  const inferredOutline = !outer;
  if (!outer) {
    if (!open.length) throw new Error('未识别到矢量切线，请检查文件图层。扫描图和位图无法直接拉展。');
    const pts = open.flat(), box = bounds(pts);
    const x = box.x+box.width/2, y = box.y+box.height/2;
    const r = pts.reduce((r,p) => Math.max(r,dist({x,y},p)),0)*1.06;
    outer = Array.from({length:180},(_,i) => ({x:x+r*Math.cos(i*tau/180), y:y+r*Math.sin(i*tau/180)}));
  }
  if (signedArea(outer)<0) outer.reverse();
  const {x,y,width,height} = bounds(outer);
  const shift = (p: P) => ({x:p.x-x,y:p.y-y});
  const outerLoop = outer.map(shift);
  const holes = loops.filter(loop => loop.every(p => pointInPolygon(p,outer)))
    .map(loop => (signedArea(loop)>0 ? loop.reverse() : loop).map(shift));
  const slits = open.filter(line => line.every(p => pointInPolygon(p,outer)) &&
    !holes.some(h => line.some(p => pointInPolygon(shift(p),h)))).map(line => line.map(shift));
  const center = {x:0,y:0}, area = signedArea(outerLoop);
  outerLoop.forEach((p,i) => {
    const q = outerLoop[(i+1)%outerLoop.length], weight = (p.x*q.y-p.y*q.x)/(6*area);
    center.x += (p.x+q.x)*weight; center.y += (p.y+q.y)*weight;
  });
  const radii = slits.map(p => dist(p[Math.floor(p.length/2)],center)).sort((a,b) => a-b);
  const groups = radii.filter((r,i) => !i || r-radii[i-1] > Math.max(.15, Math.max(width,height)*.006));
  return {name,inferredOutline,outerLoop,holes,slits,origWidth:width,origHeight:height,slitCount:slits.length,
    ...(groups.length && groups.length*2 <= radii.length ? {ringEstimate:groups.length} : {})};
}

export async function parsePullCutFile(name: string, input: string | ArrayBuffer | Uint8Array): Promise<ImportedPullCut2D> {
  if (/\.pdf$/i.test(name)) {
    const data = typeof input === 'string' ? Uint8Array.from(input, c => c.charCodeAt(0)) : new Uint8Array(input);
    return classify(name,await pdfPaths(data),.02);
  }
  const content = typeof input === 'string' ? input : new TextDecoder().decode(input);
  if (/\.svg$/i.test(name)) return classify(name,readSvgDrawing(content,true).map(p => p.points),.01);
  if (/\.dxf$/i.test(name)) return classify(name,readDxfDrawing(content,dxfCurve).map(p => p.points),.25);
  throw new Error('请选择 PDF、SVG 或 DXF 矢量文件。');
}

export function generatePullCutTemplateSVG() {
  const paths = ['<svg xmlns="http://www.w3.org/2000/svg" width="110mm" height="110mm" viewBox="0 0 110 110" fill="none" stroke-width="0.12">',
    '<circle cx="55" cy="55" r="55" stroke="#000000"/>','<g stroke="#DC2626">'];
  for (let k=1;k<=10;k++) for (let j=0;j<8;j++) {
    const r = k*5, phase = j+.5*(k%2);
    const xy = (a: number) => [55+r*Math.cos(a*tau/8),55+r*Math.sin(a*tau/8)].map(v => v.toFixed(5)).join(' ');
    paths.push('<path d="M '+xy(phase+.04)+' A '+r+' '+r+' 0 0 1 '+xy(phase+.96)+'"/>');
  }
  return [...paths,'</g>','</svg>'].join('\n');
}
