// Compiled by scripts/check-type-fixtures.mjs, never run. The policy knows the person's own key: a writer without
// it would send the key wherever it stands in a problem or a program.
import type { ModelRoute } from '../src/provider/provider-port.js';
import type { SpendStore } from '../src/writer/contract.js';
import { createWriter } from '../src/writer/writer.js';

export const write = (route: ModelRoute, spend: SpendStore) =>
  // expect-error: the redaction policy is not optional
  createWriter({ route, spend, cap: 3, price: { input: 2, output: 10 } });
