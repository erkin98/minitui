// Puts the closed engine beside the built package, where the packed copy looks for it. Every file in
// engine/checksums.json is checked against its hash first, and the copies after: the module is the
// wall around a generated app, so a changed or half-copied one must fail the build, never ship. The
// sources are in the list too, so glue.c edited without a rebuild fails here.
// It lives in this package, not in the repository's scripts/, so that turbo's build cache sees a
// change to it.
/* global URL */
import { copyFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyChecksum } from '../../../scripts/grammar-checksum.mjs';

const SHIPPED = ['engine.wasm', 'child.mjs'];
// The child travels to Node as one argument. Linux allows 128 KB for one, and Windows about 32,000
// characters for the whole command, with every quote in the text counted twice.
const MAX_CHILD = 16 * 1024;

const engine = fileURLToPath(new URL('../engine/', import.meta.url));
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const checksums = JSON.parse(readFileSync(join(engine, 'checksums.json'), 'utf8'));

const check = (file, name) => {
  if (typeof checksums[name] !== 'string') {
    throw new Error(`engine checksum missing: engine/checksums.json has no entry for ${name}`);
  }
  if (!verifyChecksum(file, checksums[name])) {
    throw new Error(
      `engine checksum mismatch: ${file} (after an intended change put the new hash into ` +
        `engine/checksums.json; a change to the module's sources needs engine/build.sh first)`,
    );
  }
};

// Everything is checked before anything is copied, so a refused file never reaches dist.
for (const name of new Set([...Object.keys(checksums), ...SHIPPED]))
  check(join(engine, name), name);
const { size } = statSync(join(engine, 'child.mjs'));
if (size > MAX_CHILD) {
  throw new Error(`engine child too large: child.mjs has ${size} bytes, the limit is ${MAX_CHILD}`);
}
mkdirSync(dist, { recursive: true });
for (const name of SHIPPED) {
  copyFileSync(join(engine, name), join(dist, name));
  check(join(dist, name), name);
}
