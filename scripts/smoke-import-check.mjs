import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BoxGeometry, PlaneGeometry } from 'three';
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom' });
const svg = body => '<svg width="100mm" height="100mm" viewBox="0 0 100 100" fill="none">' + body + '</svg>';
const dxf = (entities, units = 4, table = []) => [
  ...(units === null ? [] : [0,'SECTION',2,'HEADER',9,'$INSUNITS',70,units,0,'ENDSEC']),
  ...(table.length ? [0,'SECTION',2,'TABLES',0,'TABLE',2,'LAYER',...table,0,'ENDTAB',0,'ENDSEC'] : []),
  0,'SECTION',2,'ENTITIES',...entities,0,'ENDSEC',0,'EOF',
].join('\n');
const line = (x,y,u,v) => [0,'LINE',8,'0',10,x,20,y,11,u,21,v];
const rect = [...line(0,0,100,0), ...line(100,0,100,100), ...line(100,100,0,100), ...line(0,100,0,0)];
const insert = [0,'INSERT',8,'0',2,'Block1'];
const slits = Array.from({ length: 6 }, (_, i) => line(10,10+i*10,90,10+i*10)).flat();
const detail = report => report.checks.map(c => c.detail).join(' ') + ' ' + report.suggestions.join(' ');
function status(report, expected) {
  assert.equal(report.status, expected, JSON.stringify(report, null, 2));
  assert(report.suggestions.length && report.checks.length && report.headline && report.summary);
  assert.doesNotMatch(JSON.stringify(report), /NaN|Infinity/);
  return report;
}
function binaryStl({ positions, indices }) {
  const buffer = new ArrayBuffer(84 + 50 * indices.length / 3);
  const view = new DataView(buffer);
  view.setUint32(80, indices.length / 3, true);
  indices.forEach((id, i) => {
    const offset = 96 + Math.floor(i / 3) * 50 + i % 3 * 12;
    for (let j = 0; j < 3; j++) view.setFloat32(offset + j*4, positions[id*3+j], true);
  });
  return buffer;
}

try {
  const api = await vite.ssrLoadModule('/src/engine/importCheck.ts');
  const { parseOrigamiFile, generateOrigamiTemplateSVG } = await vite.ssrLoadModule('/src/engine/origamiImport.ts');
  const { parsePullCutFile, generatePullCutTemplateSVG } = await vite.ssrLoadModule('/src/engine/pullCutImport.ts');
  const { parseVectorFile } = await vite.ssrLoadModule('/src/engine/vectorImport.ts');
  const { buildPresetUnitMesh, parseUnitModelFile } = await vite.ssrLoadModule('/src/engine/unitModelImport.ts');
  const { RightAgentDeck } = await vite.ssrLoadModule('/src/components/RightAgentDeck.tsx');
  const { DEFAULT_DESIGN_STATE: state } = await vite.ssrLoadModule('/src/data/presets.ts');
  const { askMaterialAgent } = await vite.ssrLoadModule('/src/ai/deepseek.ts');

  async function run(name, source, parse, check, expected) {
    let parsed, error;
    try { parsed = await parse(name, source); } catch (e) { error = e; }
    return status(check(name, source, parsed, error), expected);
  }
  const origami = (name, source, expected) => run(name, source, parseOrigamiFile, api.checkOrigamiImport, expected);
  const pull = (name, source, expected) => run(name, source, parsePullCutFile, api.checkPullCutImport, expected);
  const kerf = (name, source, expected) => run(name, source, parseVectorFile, api.checkKerfVectorImport, expected);
  const template = generateOrigamiTemplateSVG();
  const pass = await origami('miura.svg', template, 'pass');
  assert.deepEqual(pass.layers.map(l => [l.name,l.count]), [['BORDER',1],['MOUNTAIN',7],['VALLEY',10]]);
  assert.equal(pass.dimensionsMm, '260 × 200 mm');
  const broken = dxf([...rect, ...insert], null, [0,'LAYER',2,'0',62,7]);
  const error = await origami('black.dxf', broken, 'error');
  for (const token of ['INSERT','ACI 1','ACI 5']) assert(error.suggestions.join().includes(token));
  assert.match(detail(error), /黑色/);
  assert.match(detail(error), /INSUNITS 未声明/);
  assert.equal(error.checks.find(c => c.label === '闭合外框').status, 'pass');
  const warn = await origami('red.svg', svg('<g stroke="red"><line x1="50" y2="100" x2="50"/></g>'), 'warn');
  assert.match(detail(warn), /只有山折/);
  assert.match(detail(warn), /外框缺失/);
  const colors = dxf([...rect, ...line(10,10,90,10),62,1, ...line(10,50,90,50),420,255], 4, [0,'LAYER',2,'0',62,7]);
  assert.deepEqual((await origami('colors.dxf', colors, 'pass')).layers.map(l => l.role), ['外框 BORDER','山折 (M)','谷折 (V)']);
  const raw = api.inspectDxfRaw(dxf([0,'POLYLINE',8,'A',0,'VERTEX',30,2,0,'SEQEND',
    0,'ARC',8,'B',0,'DIMENSION',8,'B',0,'SPLINE',8,'C'], 5,
    [0,'LAYER',2,'A',70,1,62,1,0,'LAYER',2,'B',62,-5,0,'LAYER',2,'C',420,16711680]));
  assert.deepEqual([raw.insUnits, raw.hiddenEntityCount, raw.nonPlanarCount, raw.curveCount, raw.textCount], [5,3,1,2,1]);
  assert.equal(raw.layers[2].groups[0].color, '#ff0000');
  const styled = api.inspectSvgRaw(svg('<style>.c{stroke:#00f}</style><g class="c" inkscape:label="图层"><path/></g>' +
    '<rect fill="red" stroke="none"/><g style="display:none"><line/></g><image/><text/>'));
  assert.equal(styled.layers[0].name, '图层');
  assert.equal(styled.layers[0].groups[0].role, 'V');
  assert.deepEqual([styled.shapeCount,styled.hiddenCount,styled.fillOnlyCount,styled.rasterCount,styled.textCount], [3,1,1,1,1]);

  const sample = await pull('pull.svg', generatePullCutTemplateSVG(), 'pass');
  assert.match(sample.summary, /80.*10 圈/);
  const closed = await pull('closed.svg', svg([48,35,20].map(r => '<circle cx="50" cy="50" r="'+r+'"/>').join('')), 'error');
  assert.match(detail(closed), /闭合内圈但无开放切缝.*连接桥/);
  assert.match(closed.summary, /2 个/);
  assert.match(detail(await pull('auto.dxf', dxf(slits), 'warn')), /自动生成圆形/);
  await pull('cut.dxf', new TextEncoder().encode(dxf([...rect,...slits])).buffer, 'pass');
  const raster = Buffer.from('%PDF-1.4\n1 0 obj << /Subtype /Image /Filter /DCTDecode >>\nstream\n0 0 m 2 2 l\nendstream\nendobj');
  assert.equal(api.inspectPdfRaw(raster).hasVectorPaths, false);
  const bitmap = await pull('scan.pdf', raster, 'error');
  assert.match(detail(bitmap), /位图/);
  assert.match(bitmap.suggestions.join(), /矢量 PDF/);
  const paths = Buffer.from('0 0 300 300 re S\n' + Array.from({length: 6}, (_,i) => '20 '+(i+1)*30+' m 280 '+(i+1)*30+' l S').join('\n'));
  for (const compressed of [false, true]) {
    const bytes = compressed ? deflateSync(paths) : paths;
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj << /Length '+bytes.length+(compressed ? ' /Filter /FlateDecode' : '')+' >>\nstream\n'),
      bytes, Buffer.from('\nendstream\nendobj')]);
    assert.equal(api.inspectPdfRaw(pdf).hasVectorPaths, !compressed);
    await pull('paths.pdf', pdf, 'pass');
  }

  await kerf('plate.dxf', dxf(rect), 'pass');
  assert.match(detail(await kerf('open.dxf', dxf(rect.slice(0,-12)), 'error')), /Join/);
  assert.match(detail(await kerf('block.dxf', dxf(insert), 'error')), /Explode/);
  assert.match(detail(await kerf('long.svg', '<svg width="500mm" height="30mm" viewBox="0 0 500 30"><rect width="500" height="30"/></svg>', 'warn')), /8:1/);
  await kerf('open.svg', svg('<path d="M0 0H80V80H0"/>'), 'error');
  const extras = await kerf('extra.svg', svg('<rect width="60" height="60"/><rect x="70" width="20" height="20"/><line x2="15"/>'), 'warn');
  assert.match(detail(extras), /未闭合路径.*分离/);
  assert.match(detail(await kerf('scaled.svg', svg('<rect width="1800" height="500"/>'), 'warn')), /1800 × 500/);

  const stl = binaryStl(buildPresetUnitMesh('archedShell'));
  const mesh = await parseUnitModelFile('arch.stl', stl);
  const watertight = { boundaryEdges: 0, nonManifoldEdges: 0, degenerateTris: 0 };
  assert.deepEqual(api.inspectMeshTopology(mesh), watertight);
  const arch = status(api.checkUnitModelImport('arch.stl', stl, mesh), 'pass');
  assert.match(detail(arch), /Binary/);
  assert(arch.layers.length === 3 && arch.layers.every(l => l.count > 1));
  const cube = new BoxGeometry(.8,.8,.8);
  const open = binaryStl({ positions: cube.attributes.position.array, indices: cube.index.array.slice(3) });
  cube.dispose();
  const tiny = await parseUnitModelFile('tiny.stl', open);
  const tinyReport = status(api.checkUnitModelImport('tiny.stl', open, tiny), 'warn');
  assert.match(detail(tinyReport), /3 条开放边/);
  assert.match(detail(tinyReport), /小于 5 mm.*米或厘米/);
  const empty = new ArrayBuffer(0);
  await assert.rejects(parseUnitModelFile('empty.stl', empty), cause => {
    const failure = status(api.checkUnitModelImport('empty.stl', empty, undefined, undefined, cause), 'error');
    assert.match(failure.suggestions.join(), /ASCII.*250,000.*AP203.*AP214.*AP242/);
    return true;
  });
  const stepBytes = await readFile(new URL('../node_modules/occt-import-js/test/testfiles/cube-units/cube-mm.step', import.meta.url));
  const buffer = Uint8Array.from(stepBytes).buffer;
  const step = await parseUnitModelFile('cube.stp', buffer);
  assert.deepEqual(api.inspectMeshTopology(step), watertight);
  assert.equal(status(api.checkUnitModelImport('cube.stp', buffer, step), 'pass').layers[0].count, 6);
  const triangle = [0,0,0, 1,0,0, 0,1,0];
  const soup = { ...mesh, positions: [...triangle,...triangle,...triangle,0,0,0,1,0,0,2,0,0], indices: undefined, triangleCount: 4 };
  assert.deepEqual(api.inspectMeshTopology(soup), { boundaryEdges: 0, nonManifoldEdges: 3, degenerateTris: 1 });
  const grid = new PlaneGeometry(100, 100, 250, 200);
  const large = { ...mesh, triangleCount: 100000, positions: Array.from(grid.attributes.position.array), indices: Array.from(grid.index.array) };
  grid.dispose();
  const start = performance.now();
  assert.equal(api.inspectMeshTopology(large).boundaryEdges, 900);
  const elapsed = performance.now() - start;
  const sparse = status(api.checkUnitModelImport('dense.stl', stl, large, []), 'warn');
  assert.match(detail(sparse), /Decimate.*点击表面自选/);

  api.clearImportMessages();
  const events = [];
  const unsubscribe = api.subscribeImportMessages(items => events.push(items.length));
  for (const report of [pass, warn, arch, error]) {
    const message = api.emitImportReport(report);
    assert.equal(message.content, report.headline + '\n' + report.summary);
    assert.equal(message.engineSource, 'local');
    assert.equal(message.importReport, report);
  }
  unsubscribe();
  const stability = { craftWarnings: [] };
  const settings = { mode: 'passcode', passcode: '', model: 'deepseek-chat' };
  const html = renderToStaticMarkup(createElement(RightAgentDeck, {
    state, output: { stability }, deepseekSettings: settings, snapshots: [], tab: 'chat', draft: '',
    messages: [{ id: 'earlier', role: 'user', content: '先前消息', timestamp: 1 }],
  }));
  for (const word of ['✓ 检查通过','⚠ 发现可优化项','✕ 未通过检查','图层 / 结构识别','MOUNTAIN · 山折 (M)','修改意见','检查明细','使用建议','候选连接面']) {
    assert(html.includes(word), word);
  }
  assert(html.indexOf('先前消息') < html.indexOf('miura.svg'));
  assert.doesNotMatch(html, /NaN|Infinity/);
  const offline = await askMaterialAgent('图层怎么改', state, stability, [], settings);
  assert.match(offline.reply, /black.dxf.*未通过检查/s);
  assert(offline.reply.includes('Explode') && !offline.patch);
  const savedFetch = globalThis.fetch;
  let payload;
  try {
    globalThis.fetch = async (_, options) => {
      payload = JSON.parse(JSON.parse(options.body).messages.at(-1).content);
      return Response.json({ choices: [{ message: { content: '{"reply":"ok","craftAdvice":[]}' } }] });
    };
    const imported = { ...state, unitModel: { ...state.unitModel, customMesh: mesh },
      origami: { ...state.origami, customPattern: parseOrigamiFile('miura.svg', template) },
      kerfBend: { ...state.kerfBend, customVector: parseVectorFile('plate.dxf', dxf(rect)) } };
    const online = await askMaterialAgent('修改意见', imported, stability, [], { ...settings, passcode: 'mock' });
    assert.equal(online.engineSource, 'deepseek');
  } finally { globalThis.fetch = savedFetch; }
  assert.deepEqual(Object.keys(payload.latestImportCheck).sort(), ['checks','fileName','format','module','status','suggestions']);
  assert.equal(payload.latestImportCheck.fileName, 'black.dxf');
  assert.doesNotMatch(JSON.stringify(payload), /"(positions|indices|creases|outerLoop|slits)":/);
  for (let i = 0; i < 32; i++) api.emitImportReport({ ...pass, id: String(i) });
  assert.equal(api.getImportMessages().length, 30);
  assert.equal(api.getImportMessages()[0].id, '2');
  assert.equal(api.getLatestImportReport().id, '31');
  api.clearImportMessages();
  assert.equal(api.getLatestImportReport(), undefined);
  assert.deepEqual(events, [1,2,3,4]);
  console.log('PASS import checks: origami, pull-cut, kerf, STL/STEP, SSR, chat store, offline and mock online assistant.');
  console.log('Indexed topology (100,000 triangles): ' + elapsed.toFixed(2) + ' ms');
} finally {
  await vite.close();
}
