import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsup';

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

export default defineConfig({
  entry: { aranx: 'src/main.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  bundle: true,
  splitting: false,
  sourcemap: false,
  clean: true,
  minify: false,
  outDir: 'dist',
  banner: { js: '#!/usr/bin/env node' },
  define: { __ARANX_VERSION__: JSON.stringify(pkg.version) },
});
