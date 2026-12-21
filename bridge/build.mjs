import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
await build({
  entryPoints: [here('src/index.ts'), here('src/stdio.ts')],
  outdir: here('dist'), outExtension: { '.js': '.mjs' },
  bundle: true, platform: 'node', format: 'esm', target: 'node22', sourcemap: true, logLevel: 'warning',
  external: ['@modelcontextprotocol/*', 'express', 'ws', 'zod', 'immer', 'image-size', 'image-size/*', 'playwright'],
});
