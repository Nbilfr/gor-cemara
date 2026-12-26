import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { build } from 'vite';

/** Menyusun .vercel/output: halaman statis dan satu fungsi API. Lihat vercel.com/docs/build-output-api */
const out = '.vercel/output';
const fn = `${out}/functions/api.func`;
await rm(out, { recursive: true, force: true });
await build();
await build({
  configFile: false,
  publicDir: false,
  ssr: { noExternal: true, external: ['pg-native'], target: 'node' },
  build: {
    ssr: 'src/server/vercel.ts', outDir: fn, target: 'node24',
    // Semua berkas harus .mjs: Vercel membaca .js tanpa package.json sebagai CommonJS.
    rollupOptions: { output: { entryFileNames: 'index.mjs', chunkFileNames: 'chunks/[name]-[hash].mjs' } },
  },
});
await mkdir(out, { recursive: true });
await cp('dist', `${out}/static`, { recursive: true });
await writeFile(`${fn}/.vc-config.json`, JSON.stringify({
  runtime: 'nodejs24.x', handler: 'index.mjs', launcherType: 'Nodejs', shouldAddHelpers: false,
  regions: ['sin1'], maxDuration: 30,
}));
await writeFile(`${out}/config.json`, JSON.stringify({
  version: 3,
  routes: [
    { src: '/assets/(.*)', headers: { 'cache-control': 'public, max-age=31536000, immutable' }, continue: true },
    { src: '/api/.*', dest: '/api' },
    { handle: 'filesystem' },
    { src: '/.*', dest: '/index.html' },
  ],
}));
