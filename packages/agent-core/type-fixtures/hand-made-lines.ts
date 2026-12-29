// Compiled by scripts/check-type-fixtures.mjs, never run. Lines of a file reach the model only as the object
// the person was shown, which FileLines.from alone can make: one put together by hand must not compile.
import type { PickedFolder } from '../src/writer/contract.js';

// expect-error: an object with the same fields is not one that FileLines made
export const lines: PickedFolder['lines'] = { kind: 'csv', text: 'never shown' };
