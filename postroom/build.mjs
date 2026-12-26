// Bundles the UI (React + Astryx) into public/:
//   app.js, app.css      our own screens: small, changes with every update
//   chunk-HASH.js        React and the Astryx components: named after its contents, so phones keep it until it really changes
//   astryx.css, font-*   Astryx's own styles and its font (Figtree)
//   index.html           src/index.html with the names of the files above
import crypto from 'node:crypto';
import fs from 'node:fs';
import * as esbuild from 'esbuild';
const watch = process.argv.includes('--watch');
// public/index.html is written here from src/index.html, with the file names of this build: the phone can then fetch the
// styles and all the code at once instead of finding out about each file from the one before.
// Astryx ships the styles of every component it has. Its classes (x1abc23…) are written out in the components' own code, so
// a rule whose class is nowhere in our built code can never match anything: leave it out.
function onlyUsed(css, js) {
  const used = new Set(js.match(/\bx[a-z0-9]{5,}\b/g));
  const alive = (sel) => (sel.match(/\.x[a-z0-9]{5,}(?![\w-])/g) || []).every((c) => used.has(c.slice(1)));
  const commas = (sel) => { const out = []; let d = 0, last = 0; for (let i = 0; i < sel.length; i++) { const c = sel[i]; if (c === '(' || c === '[') d++; else if (c === ')' || c === ']') d--; else if (c === ',' && !d) { out.push(sel.slice(last, i)); last = i + 1; } } return [...out, sel.slice(last)]; };
  const rules = (text) => {
    let out = '', i = 0;
    while (i < text.length) {
      let j = i, q = null;
      for (; j < text.length; j++) { const c = text[j]; if (q) { if (c === '\\') j++; else if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '{' || c === ';' || c === '}') break; }
      if (text[j] !== '{') { out += text.slice(i, j + 1); i = j + 1; continue; } // @import, @layer a, b;
      const head = text.slice(i, j).trim();
      let k = j + 1, depth = 1; q = null;
      for (; depth && k < text.length; k++) { const c = text[k]; if (q) { if (c === '\\') k++; else if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '{') depth++; else if (c === '}') depth--; }
      const body = text.slice(j + 1, k - 1);
      if (/^@(layer|media|supports|container|starting-style)/.test(head)) { const inner = rules(body); if (inner.trim()) out += `${head}{${inner}}`; }
      else if (head.startsWith('@')) out += `${head}{${body}}`; // fonts, animations, properties
      else { const keep = commas(head).filter(alive); if (keep.length) out += `${keep.join(',')}{${body}}`; }
      i = k;
    }
    return out;
  };
  return rules(css);
}
const page = {
  name: 'page',
  setup: (b) => b.onEnd((r) => {
    if (r.errors.length) return;
    const outs = r.metafile.outputs, need = new Set();
    const walk = (f) => { for (const i of outs[f].imports) if (i.kind === 'import-statement' && outs[i.path] && !need.has(i.path)) { need.add(i.path); walk(i.path); } };
    walk('public/app.js');
    if (!watch) {
      const js = Object.keys(outs).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
      fs.writeFileSync('public/astryx.css', onlyUsed(fs.readFileSync('public/astryx.css', 'utf8'), js));
    }
    const url = (f) => f.replace(/^public/, '');
    const tags = [
      ...Object.keys(outs).filter((f) => /font-figtree-latin-(400|600)-.*woff2$/.test(f)).map((f) => `<link rel="preload" as="font" type="font/woff2" crossorigin href="${url(f)}" />`),
      `<link rel="stylesheet" href="/astryx.css?v=${crypto.createHash('sha1').update(fs.readFileSync('public/astryx.css')).digest('hex').slice(0, 10)}" />`, '<link rel="stylesheet" href="/app.css" />',
      ...[...need].map((f) => `<link rel="modulepreload" href="${url(f)}" />`),
    ];
    fs.writeFileSync('public/index.html', fs.readFileSync('src/index.html', 'utf8').replace('<!-- build -->', tags.join('\n  ')));
  }),
};
const opts = {
  // vendor.js lists what the app takes from React and Astryx; sharing it with app.js is what puts it in its own file
  entryPoints: { app: 'src/main.jsx', vendor: 'src/vendor.js', astryx: 'src/astryx.css' },
  bundle: true,
  splitting: true,
  minify: !watch,
  sourcemap: watch,
  format: 'esm',
  target: ['es2022', 'chrome114', 'safari17'],
  outdir: 'public',
  chunkNames: 'chunk-[hash]',
  assetNames: 'font-[name]-[hash]',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': watch ? '"development"' : '"production"' },
  loader: { '.woff2': 'file' },
  legalComments: 'none',
  logLevel: 'info',
  metafile: true,
  plugins: [page],
};
// files from earlier builds have other names and would pile up
for (const f of fs.readdirSync('public')) if (/^(chunk-.*\.js|font-.*\.woff2)(\.map)?$/.test(f)) fs.rmSync(`public/${f}`);
if (watch) await (await esbuild.context(opts)).watch();
else {
  await esbuild.build(opts);
  // Standalone command line (served as /postroom.mjs) so other machines can hand posts to Postroom with plain Node.
  await esbuild.build({
    entryPoints: ['cli/postroom.mjs'], bundle: true, platform: 'node', format: 'esm', target: 'node18',
    outfile: 'public/postroom.mjs', minify: false, logLevel: 'warning', legalComments: 'none',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
}
