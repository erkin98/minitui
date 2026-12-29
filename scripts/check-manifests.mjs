/* global console, process */
// Manifest gate (`pnpm lint` runs it):
//  - every dependency of a workspace package (packages/*, apps/*) is `catalog:` or `workspace:`, so a
//    version is pinned once, in pnpm-workspace.yaml's catalog; the root manifest's tooling is exempt;
//  - the sanitizer has no runtime dependency: it is the zero-dependency leaf every other package trusts
//    to strip terminal control sequences, so only `@types/*` may appear in its `dependencies`.
// Controls run on every invocation against planted manifests, so a check that stops firing reds at once.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

export function problems(name, manifest) {
  const out = [];
  for (const field of FIELDS) {
    for (const [dep, spec] of Object.entries(manifest[field] ?? {})) {
      if (!/^(catalog:|workspace:)/.test(spec))
        out.push(
          `${name}: ${field}.${dep} is "${spec}"; use "catalog:" (pin it in pnpm-workspace.yaml)`,
        );
    }
  }
  if (manifest.name === '@minitui/sanitizer') {
    for (const dep of Object.keys(manifest.dependencies ?? {})) {
      if (!dep.startsWith('@types/'))
        out.push(`${name}: the sanitizer must have no runtime dependency, found ${dep}`);
    }
  }
  return out;
}

const CONTROLS = [
  ['literal version', { name: '@minitui/x', dependencies: { zod: '4.6.7' } }, 1],
  [
    'catalog and workspace',
    { name: '@minitui/x', dependencies: { zod: 'catalog:', '@minitui/types': 'workspace:*' } },
    0,
  ],
  [
    'sanitizer runtime dependency',
    { name: '@minitui/sanitizer', dependencies: { chalk: 'catalog:' } },
    1,
  ],
  [
    'sanitizer type-only dependency',
    { name: '@minitui/sanitizer', dependencies: { '@types/node': 'catalog:' } },
    0,
  ],
];
let failed = false;
for (const [label, manifest, want] of CONTROLS) {
  if ((problems('control', manifest).length > 0 ? 1 : 0) !== want) {
    console.error(`check-manifests control broken: ${label} should ${want ? 'fail' : 'pass'}`);
    failed = true;
  }
}
if (failed) process.exit(2);

let count = 0;
for (const group of ['packages', 'apps']) {
  for (const entry of readdirSync(join(root, group), { withFileTypes: true })) {
    const file = join(root, group, entry.name, 'package.json');
    if (!entry.isDirectory() || !existsSync(file)) continue;
    count += 1;
    for (const line of problems(
      `${group}/${entry.name}/package.json`,
      JSON.parse(readFileSync(file, 'utf8')),
    )) {
      console.error(line);
      failed = true;
    }
  }
}
if (count === 0) {
  console.error('check-manifests: no workspace manifest found; the check would cover nothing');
  process.exit(2);
}
console.log(
  `check-manifests: ${count} manifests, ${CONTROLS.length} controls ${failed ? 'with FAILURES' : 'OK'}`,
);
process.exit(failed ? 1 : 0);
