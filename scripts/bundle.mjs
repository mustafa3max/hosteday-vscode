import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';

const commonOptions = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  external: ['vscode'],
  minify: true,
  sourcemap: 'external',
  legalComments: 'external',
  metafile: true,
};

const bundles = [
  { entryPoint: 'src/extension.ts', outfile: 'out/extension.js' },
  { entryPoint: 'src/generators/quicktypeWorker.ts', outfile: 'out/quicktypeWorker.js' },
];
const bundledPackages = new Map();

for (const { entryPoint, outfile } of bundles) {
  const result = await build({
    ...commonOptions,
    entryPoints: [entryPoint],
    outfile,
  });
  const output = result.metafile.outputs[outfile];
  if (!output) {
    throw new Error(`Bundler did not produce the expected output: ${outfile}`);
  }
  console.log(
    `Bundled ${entryPoint}: ${output.bytes} bytes from ${Object.keys(result.metafile.inputs).length} inputs`
  );
  for (const input of Object.keys(result.metafile.inputs)) {
    const segments = input.split(path.sep);
    const packageIndex = segments.lastIndexOf('node_modules');
    if (packageIndex < 0 || packageIndex + 1 >= segments.length) {
      continue;
    }
    const packageLength = segments[packageIndex + 1].startsWith('@') ? 3 : 2;
    const packageRoot = segments.slice(0, packageIndex + packageLength).join(path.sep);
    bundledPackages.set(packageRoot, packageRoot);
  }
}

const notices = ['Third-party dependency notices'];
for (const packageRoot of [...bundledPackages.keys()].sort()) {
  const packageJson = JSON.parse(
    await readFile(path.join(packageRoot, 'package.json'), 'utf8')
  );
  const entries = await readdir(packageRoot);
  const licenseFiles = entries.filter((entry) =>
    /^(license|licence|copying|notice)(\..*)?$/i.test(entry)
  );
  notices.push(
    `${packageJson.name}@${packageJson.version}\nLicense: ${
      typeof packageJson.license === 'string' ? packageJson.license : 'See bundled license files'
    }\n${packageJson.repository?.url ?? ''}`
  );
  for (const licenseFile of licenseFiles) {
    notices.push(
      `${packageJson.name}@${packageJson.version} — ${licenseFile}\n${await readFile(
        path.join(packageRoot, licenseFile),
        'utf8'
      )}`
    );
  }
}
await writeFile('out/THIRD_PARTY_NOTICES.txt', `${notices.join('\n\n')}\n`);
