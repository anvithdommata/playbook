import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const out = path.join(cwd, 'dist');
const target = path.join(cwd, 'target/web');
const triple = 'wasm32-unknown-unknown';

function run(exe, args) {
  const result = spawnSync(exe, args, { cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(exe + ' failed');
}

// 1. Build the TS visual enhancement bundles (motion.js, motion-dom.js, lazy Bklit charts.js, chunks/).
run(process.execPath, ['scripts/build-charts.mjs']);

// 2. Build the Rust/WASM application bundle directly into dist/.
run('cargo', ['build', '-p', 'playbook-web', '--release', '--target', triple, '--target-dir', target]);
await mkdir(out, { recursive: true });
run('wasm-bindgen', [
  '--target', 'web',
  '--no-typescript',
  '--out-dir', out,
  path.join(target, triple, 'release/playbook_web.wasm'),
]);

// 3. Copy canonical index.html and write the minimal WASM bootstrapper.
await copyFile(path.join(cwd, 'src/index.html'), path.join(out, 'index.html'));
await writeFile(path.join(out, 'bootstrap.js'), "import init from './playbook_web.js';\nawait init();\n");
console.log('Built', out);
