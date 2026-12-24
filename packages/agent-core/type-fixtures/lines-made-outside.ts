// Compiled by scripts/check-type-fixtures.mjs, never run. FileLines.from hides secrets and shows what cannot
// be seen; an object made past it would carry a text nobody went through.
import { FileLines } from '../src/writer/file-lines.js';

// expect-error: only FileLines.from makes one
export const lines = new FileLines('csv', 'raw');
