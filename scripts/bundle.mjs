#!/usr/bin/env node
/**
 * Bundle all @alfred/* workspace packages into a single distributable file.
 * External npm dependencies are kept as imports (resolved from node_modules at runtime).
 */
import { build } from 'esbuild';
import { readFileSync, writeFileSync, existsSync, cpSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolve paths relative to the repo root (one level up from scripts/)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = resolve(root, 'packages/cli/bundle/index.js');

await build({
  entryPoints: [resolve(root, 'packages/cli/dist/index.js')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  outfile,
  sourcemap: false,
  minify: true,
  keepNames: true,
  plugins: [
    {
      name: 'externalize-deps',
      setup(b) {
        // Bundle @alfred/* workspace packages (inline them).
        // Mark everything else (npm packages, node built-ins) as external.
        // External deps are installed at runtime via dependencies in package.json.
        b.onResolve({ filter: /^[^.]/ }, (args) => {
          if (args.path.startsWith('@alfred/')) {
            return null; // let esbuild resolve & bundle it
          }
          // Don't externalize absolute paths (entry points, resolved files)
          if (args.path.startsWith('/') || /^[a-zA-Z]:/.test(args.path)) {
            return null;
          }
          return { path: args.path, external: true };
        });
      },
    },
  ],
});

// Ensure exactly one shebang at the top (source may include one that esbuild preserves)
let code = readFileSync(outfile, 'utf-8');
code = code.replace(/^(#!.*\n)+/, '');
code = '#!/usr/bin/env node\n' + code;
writeFileSync(outfile, code);

console.log('✓ Bundle created: packages/cli/bundle/index.js');

// v2043 — Dart-Pakete der App für die Schwachstellen-Prüfung beilegen (Quelle: pubspec.lock, nur gehostete Pakete)
const pubLock = readFileSync(resolve(root, 'apps/flutter/pubspec.lock'), 'utf-8').replace(/\r\n/g, '\n');
const appPakete = [...pubLock.matchAll(/^  ([a-z0-9_]+):\n((?: {4}.*\n)+)/gm)].flatMap(m => {
  const version = /^ {4}version: "([^"]+)"/m.exec(m[2])?.[1];
  return version && /^ {4}source: hosted$/m.test(m[2]) ? [{ name: m[1], version }] : [];
});
if (appPakete.length < 20) throw new Error(`App-Pakete: nur ${appPakete.length} aus pubspec.lock gelesen`);
writeFileSync(resolve(root, 'packages/cli/bundle/app-pakete.json'), JSON.stringify(appPakete));
console.log(`✓ App-Pakete: ${appPakete.length}`);

// v697 — Copy sandbox-images (Dockerfiles for Project-Agent Sandbox)
const sandboxImagesSrc = resolve(root, 'packages/cli/sandbox-images');
const sandboxImagesDest = resolve(root, 'packages/cli/bundle/sandbox-images');
if (existsSync(sandboxImagesSrc)) {
  cpSync(sandboxImagesSrc, sandboxImagesDest, { recursive: true });
  console.log('✓ Sandbox images copied to: packages/cli/bundle/sandbox-images/');
}

// Copy web UI static files if built
const webUiSrc = resolve(root, 'apps/web/out');
const webUiDest = resolve(root, 'packages/cli/bundle/web-ui');
if (existsSync(webUiSrc)) {
  cpSync(webUiSrc, webUiDest, { recursive: true });
  console.log('✓ Web UI copied to: packages/cli/bundle/web-ui/');
} else {
  console.log('ℹ Web UI not built (apps/web/out/ not found) — skipping');
}
