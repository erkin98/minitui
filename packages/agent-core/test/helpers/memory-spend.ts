import type { SpendStore } from '../../src/writer/contract.js';

/** What is counted as spent, in memory: a hold counts from the moment it is made, and a correction replaces it. */
export interface MemorySpend extends SpendStore {
  counted(): number;
}

/** A spend store that keeps its amounts in memory. `spent` is what earlier runs left in it. */
export function memorySpend(spent = 0): MemorySpend {
  const calls: number[] = [];
  const counted = (): number => calls.reduce((sum, usd) => sum + usd, spent);
  return {
    counted,
    hold: (usd) => {
      const id = calls.push(usd) - 1;
      const total = counted();
      return Promise.resolve({
        total,
        settle: (paid) => {
          calls[id] = paid;
          return Promise.resolve();
        },
      });
    },
  };
}
