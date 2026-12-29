// Compiled by scripts/check-type-fixtures.mjs, never run. The policy knows the person's own key; left out, the
// key would go to the model and nothing would say so.
import { FileLines } from '../src/writer/file-lines.js';

// expect-error: the redaction policy is not optional
export const lines = FileLines.from('csv', 'raw');
