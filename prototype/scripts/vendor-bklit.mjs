// Fetch the official, MIT-licensed shadcn registry sources and their declared dependencies.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
const root = process.cwd();
const destination = path.join(root, 'src/vendor/bklit');
const seen = new Set();
const dependencies = { react: '^19.2.0', 'react-dom': '^19.2.0' };
const provenance = [];
async function fetchComponent(name) {
  if (seen.has(name)) return;
  if (!/^[a-z-]+$/.test(name)) throw new Error(`Unexpected registry name: ${name}`);
  seen.add(name);
  const url = `https://ui.bklit.com/r/${name}.json`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const registry = await response.json();
  for (const dependency of registry.dependencies || []) {
    const versionAt = dependency.lastIndexOf('@');
    const packageName = versionAt > 0 ? dependency.slice(0, versionAt) : dependency;
    dependencies[packageName] = versionAt > 0 ? dependency.slice(versionAt + 1) : 'latest';
  }
  for (const file of registry.files || []) {
    const relative = file.path.replace(/^src\//, '');
    const target = path.resolve(destination, relative);
    if (!target.startsWith(destination + path.sep)) throw new Error('Registry path escaped vendor directory.');
    if (typeof file.content !== 'string') throw new Error(`Missing registry source: ${file.path}`);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.content);
    provenance.push({ registry: name, url, path: relative, sha256: createHash('sha256').update(file.content).digest('hex') });
  }
  for (const dependency of registry.registryDependencies || []) {
    if (!dependency.startsWith('@bklit/')) throw new Error(`Unexpected external registry dependency: ${dependency}`);
    await fetchComponent(dependency.slice('@bklit/'.length));
  }
}
await fetchComponent('line-chart');
await fetchComponent('bar-chart');
const licenseResponse = await fetch('https://raw.githubusercontent.com/bklit/bklit-ui/main/LICENSE');
if (!licenseResponse.ok) throw new Error('Could not retrieve upstream license.');
await writeFile(path.join(destination, 'LICENSE'), await licenseResponse.text());
await writeFile(path.join(destination, 'registry-sources.json'), JSON.stringify(provenance, null, 2) + '\n');
const manifest = JSON.parse(await readFile('package.json', 'utf8'));
manifest.dependencies = { ...manifest.dependencies, ...dependencies };
manifest.devDependencies = { ...manifest.devDependencies, esbuild: '^0.25.0', '@tailwindcss/cli': '^4.1.0', tailwindcss: '^4.1.0' };
await writeFile('package.json', JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({ registries: [...seen], files: provenance.length, dependencies }, null, 2));
