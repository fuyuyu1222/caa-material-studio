// Run from material-studio. All WebGL model readers, including OCCT, stay inside the HTML.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'vite';

const pullCut = process.argv.includes('--pull-cut');
const demo = (await readFile('public/models/studio-lamp.glb')).toString('base64');
const wasm = (await readFile('public/occt/occt-import-js.wasm')).toString('base64');
const occt = await readFile('public/occt/occt-import-js.js', 'utf8');
const result = await build({
  publicDir: false, base: './',
  define: pullCut ? {'import.meta.env.VITE_STUDIO_EXAMPLE': JSON.stringify('rimPair')} : {},
  build: {
    write: false, cssCodeSplit: false, modulePreload: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
  plugins: [{
    name: 'offline-lamp',
    enforce: 'pre',
    transform(source, id) {
      if (id.endsWith('/xr/ModelImportDialog.tsx')) {
        return source.replace('./models/studio-lamp.glb', 'data:model/gltf-binary;base64,' + demo);
      }
    },
  }],
});
const assets = result.output;
const inline = source => source.replace(/<\/script/gi, '<\\/script');
const html = assets.find(v => v.fileName === 'index.html').source;
const js = assets.find(v => v.type === 'chunk' && v.isEntry).code;
const css = assets.find(v => v.fileName.endsWith('.css')).source;
const bootstrap = `${occt}
const factory = window.occtimportjs;
window.occtimportjs = options => factory({ ...options,
  wasmBinary: Uint8Array.from(atob('${wasm}'), c => c.charCodeAt(0)) });
`;
const output = html.replace(/<link rel="stylesheet"[^>]+>/, () => '<style>' + css + '</style>')
  .replace(/<script type="module"[^>]*><\/script>/, () =>
    '<script>' + inline(bootstrap) + '</script><script type="module">' + inline(js) + '</script>');
if (!output.includes(demo) || !output.includes(wasm)) throw new Error('离线资源未全部嵌入。');
await mkdir('../output', { recursive: true });
const file = pullCut ? '材料探索_Phase1_拉花对接与局部塑形.html' : '材料探索_虚拟拆装.html';
await writeFile('../output/' + file, output);
console.log('Built ' + file);
