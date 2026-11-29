// Bundle the cloud backup for the Supabase Edge Function (Deno): node:* built-ins and npm: packages stay as imports,
// things only the PC needs (sharp, ffmpeg, Vercel Blob, worker threads) become stubs that fail politely.
//   node scripts/build-edge.mjs   → edge/failsafe.bundle.js (committed, served to the function from jsDelivr)
import { build } from 'esbuild';
import { builtinModules } from 'node:module';
import fs from 'node:fs';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url)));
const lock = (() => { try { return JSON.parse(fs.readFileSync(new URL('../package-lock.json', import.meta.url))); } catch { return {}; } })();
const ver = (name) => lock.packages?.[`node_modules/${name}`]?.version || pkg.dependencies[name].replace(/^[\^~]/, '');
const NPM = { postgres: `npm:postgres@${ver('postgres')}` };
const STUB = new Set(['sharp', '@vercel/blob', 'ffmpeg-static', 'child_process', 'node:child_process', 'worker_threads', 'node:worker_threads']);

const plugin = {
  name: 'deno',
  setup(b) {
    b.onResolve({ filter: /.*/ }, (a) => {
      if (STUB.has(a.path)) return { path: a.path, namespace: 'stub' };
      if (NPM[a.path]) return { path: NPM[a.path], external: true };
      const bare = a.path.replace(/^node:/, '');
      if (builtinModules.includes(bare.split('/')[0])) return { path: `node:${bare}`, external: true };
      return null;
    });
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({
      contents: `const no = () => { throw new Error(${JSON.stringify(`${a.path} is not available in the cloud backup`)}); };
        export default new Proxy(no, { get: () => no }); export const put = no, del = no, spawn = no, spawnSync = no, execFile = no, Worker = no;`,
      loader: 'js',
    }));
  },
};

const r = await build({
  entryPoints: [new URL('../edge/entry.js', import.meta.url).pathname],
  outfile: new URL('../edge/failsafe.bundle.js', import.meta.url).pathname,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  mainFields: ['module', 'main'],
  conditions: ['import', 'default'],
  minify: true,
  legalComments: 'none',
  plugins: [plugin],
  banner: { js: `import __p from 'node:process'; import { Buffer as __B } from 'node:buffer'; globalThis.process ??= __p; globalThis.Buffer ??= __B;` },
  metafile: true,
  logLevel: 'warning',
});
const size = fs.statSync(new URL('../edge/failsafe.bundle.js', import.meta.url)).size;
console.log(`edge/failsafe.bundle.js ${(size / 1024).toFixed(0)} KB`);
