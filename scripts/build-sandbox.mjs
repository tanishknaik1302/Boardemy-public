// Builds SANDBOX (the 3D designer on its own, plus Blockly blocks) into one self-contained HTML file.
//   dist/sandbox.artifact.html  page content for publishing as an artifact
//   public/sandbox.html         the same page with a full document wrapper (served by the dev server)
//   sandbox-occ.js (in both)     OpenCascade's WebAssembly, loaded by the page; it only changes when the package does
// SANDBOX uses OpenCascade where BOARDEMY uses Manifold: the plugin below swaps the two engine files.
// The shapes-screen markup and CSS are taken from src/lab3d/template.html at build time, so the two apps stay in step.
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const useOpenCascade = {
  name: 'use-opencascade',
  setup(b) {
    b.onResolve({ filter: /\/(engine|csg-manifold)$/ }, (a) =>
      a.kind === 'import-statement' && /[\\/]src[\\/](shapes|sandbox)([\\/]|$)/.test(a.resolveDir)
        ? { path: resolve('src/sandbox/occ', a.path.endsWith('engine') ? 'engine-occ.ts' : 'csg-occ.ts') }
        : null,
    );
  },
};

const out = await build({
  entryPoints: ['src/sandbox/main.ts'],
  bundle: true,
  minify: true,
  format: 'esm', // the WebAssembly loaders use top-level await, so the page runs as <script type="module">
  target: 'es2022',
  write: false,
  legalComments: 'none',
  loader: { '.json': 'json' },
  plugins: [useOpenCascade],
  external: ['node:module'], // only reached under Node, never in the browser
  define: { 'import.meta.url': '"about:blank"' },
});
const js = out.outputFiles[0].text.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');

const lab = readFileSync('src/lab3d/template.html', 'utf8');
const cut = (from, to) => {
  const a = lab.indexOf(from);
  const b = lab.indexOf(to, a);
  if (a < 0 || b < 0) throw new Error(`could not find ${from} … ${to} in src/lab3d/template.html`);
  return lab.slice(a, b + to.length);
};
const head = cut('<link rel="preconnect"', '</style>'); // fonts + all the shared CSS
const screen = cut('<section id="screen-shapes"', '</section>').replace(' hidden aria-label', ' aria-label');
const dialog = cut('<dialog id="s-dialog"', '</dialog>');

const template = readFileSync('src/sandbox/template.html', 'utf8');
const page = `<title>SANDBOX</title>\n${template
  .replace('<!--__SHAPES_HEAD__-->', () => head)
  .replace('<!--__SHAPES_SCREEN__-->', () => `${screen}\n${dialog}`)
  .replace('<script>/*__BUNDLE__*/</script>', () => `<script type="module">${js}</script>`)}`;
if (!page.includes('<script type="module">') || !page.includes('id="s-stage"')) throw new Error('placeholder not filled');
const wasm = gzipSync(readFileSync('node_modules/replicad-opencascadejs/dist/replicad_single.wasm'), { level: 9 });
wasm[9] = 255; // same bytes on every computer, so git sees no change
const occ = `/* OpenCascade (OCCT), LGPL-2.1, from replicad-opencascadejs. gzip + base64. */globalThis.__OCC_WASM="${wasm.toString('base64')}";\n`;
mkdirSync('dist', { recursive: true });
writeFileSync('dist/sandbox-occ.js', occ);
writeFileSync('dist/sandbox.artifact.html', page);
mkdirSync('public', { recursive: true });
writeFileSync('public/sandbox-occ.js', occ);
writeFileSync(
  'public/sandbox.html',
  `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n<style>html,body{height:100%;margin:0}[hidden]{display:none!important}</style>\n</head>\n<body>\n${page}\n</body>\n</html>\n`,
);
console.log(`built sandbox ${(page.length / 1024).toFixed(0)} KB`);
