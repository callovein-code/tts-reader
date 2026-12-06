import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

/**
 * Generates dist/sw.js from sw/sw.js after the build, injecting the list of
 * files to precache (hashed bundle files + everything in public/) and a
 * version string, so the app works offline without an extra dependency.
 */
function serviceWorker(): Plugin {
  let root = process.cwd();
  let outDir = 'dist';
  let publicDir = 'public';
  return {
    name: 'tts-reader-service-worker',
    apply: 'build',
    configResolved(config) {
      root = config.root;
      outDir = resolve(config.root, config.build.outDir);
      publicDir = config.publicDir;
    },
    writeBundle(_options, bundle) {
      const files = new Set<string>();
      for (const name of Object.keys(bundle)) {
        if (!name.endsWith('.map')) files.add(name);
      }
      const walk = (dir: string) => {
        for (const entry of readdirSync(dir)) {
          const full = join(dir, entry);
          if (statSync(full).isDirectory()) walk(full);
          else files.add(relative(publicDir, full).split(sep).join('/'));
        }
      };
      if (publicDir) walk(publicDir);
      files.delete('sw.js');
      const precache = ['./', ...[...files].sort().map((f) => `./${f}`)];
      const version = createHash('sha256').update(precache.join('|')).update(String(Date.now())).digest('hex').slice(0, 12);
      const source = readFileSync(resolve(root, 'sw/sw.js'), 'utf8')
        .replace('__PRECACHE_MANIFEST__', JSON.stringify(precache, null, 2))
        .replace('__CACHE_VERSION__', version);
      writeFileSync(join(outDir, 'sw.js'), source);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [serviceWorker()],
  build: {
    target: 'es2022',
    sourcemap: false,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
