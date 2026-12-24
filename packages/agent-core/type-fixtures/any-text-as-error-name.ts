// Compiled by scripts/check-type-fixtures.mjs, never run. An app can name its error anything, a file's name
// too, and the model is told the name: only one from the closed list may stand there.
import type { WriteRequest } from '../src/writer/contract.js';

export const change: WriteRequest = {
  kind: 'change',
  problem: 'my books',
  folder: null,
  size: { cols: 100, rows: 24 },
  code: 'draw("hi")',
  done: [],
  want: ['make it red'],
  // expect-error: a file name is not the name of an error
  realError: 'IMG_1.jpg',
};
