import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { copyFile, stat } from 'node:fs/promises';
import path from 'node:path';

await build({
  entryPoints: ['src/motion.ts', 'src/motion-dom.ts', 'src/charts.tsx'],
  outdir: 'dist',
  splitting: true,
  chunkNames: 'chunks/[name]-[hash]',
  bundle: true,
  minify: true,
  format: 'esm',
  target: ['es2022'],
  jsx: 'automatic',
  keepNames: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  alias: { '@/lib/utils': path.resolve('src/vendor/bklit/lib/utils.ts') },
  legalComments: 'eof',
});

const tailwind = spawnSync(
  process.execPath,
  ['node_modules/@tailwindcss/cli/dist/index.mjs', '-i', 'src/chart-utilities.css', '-o', 'dist/chart-utilities.css', '--minify'],
  { stdio: 'inherit' }
);
if (tailwind.status !== 0) process.exit(tailwind.status || 1);

await copyFile('src/vendor/bklit/LICENSE', 'dist/BKLIT-LICENSE.txt');
const [motionStat, motionDomStat, chartsStat] = await Promise.all([
  stat('dist/motion.js'),
  stat('dist/motion-dom.js'),
  stat('dist/charts.js'),
]);
console.log(
  `Built motion.js (${(motionStat.size / 1024).toFixed(1)} KB), motion-dom.js (${(motionDomStat.size / 1024).toFixed(1)} KB), and lazy Bklit charts.js (${(chartsStat.size / 1024).toFixed(1)} KB).`
);
