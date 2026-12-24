// Compiled by scripts/check-type-fixtures.mjs, never run. A change says at least one thing the person wants:
// an empty list would pay for a call that asks for nothing.
import type { WriteRequest } from '../src/writer/contract.js';

export const change: WriteRequest = {
  kind: 'change',
  problem: 'my books',
  folder: null,
  size: { cols: 100, rows: 24 },
  code: 'draw("hi")',
  done: [],
  // expect-error: an empty list is not a list with a first wish
  want: [],
  realError: null,
};
