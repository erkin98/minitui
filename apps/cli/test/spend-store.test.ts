import { afterAll, describe, it, expect } from 'vitest';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { noopDiagnostics, type DiagnosticsPort } from '@minitui/types';
import { createSpendStore } from '../src/spend-store.js';

const root = mkdtempSync(join(tmpdir(), 'minitui-spend-'));
afterAll(() => {
  rmSync(root, { recursive: true });
});
const freshPath = (): string => join(mkdtempSync(join(root, 'one-')), 'spend.jsonl');
const storeAt = (path: string, diagnostics: DiagnosticsPort = noopDiagnostics) =>
  createSpendStore({ path, diagnostics });
/** What the file counts as spent, read by a store of its own that adds nothing to it. */
const spentIn = async (path: string): Promise<number> => {
  const held = await storeAt(path).hold(0);
  return held.total;
};
const fileWith = (text: string): string => {
  const path = freshPath();
  writeFileSync(path, text);
  return path;
};
function listening(onWarn: () => void = () => {}): { log: unknown[]; port: DiagnosticsPort } {
  const log: unknown[] = [];
  return {
    log,
    port: {
      debug: () => {},
      warn: (msg, meta) => {
        log.push([msg, meta]);
        onWarn();
      },
    },
  };
}

describe('what was spent, in a file', () => {
  it('starts at nothing, holds the most a call can cost, and puts the real cost in its place', async () => {
    const path = freshPath();
    const store = storeAt(path);
    const first = await store.hold(0.1);
    expect(first.total).toBeCloseTo(0.1, 9);
    await first.settle(0.02);
    const second = await store.hold(0.3);
    expect(second.total).toBeCloseTo(0.32, 9);
    await second.settle(0);
    expect(await spentIn(path)).toBeCloseTo(0.02, 9);
  });

  it('is there for the next run, with a call that never came back at its most', async () => {
    const path = freshPath();
    await storeAt(path).hold(0.1);
    expect((await storeAt(path).hold(0.2)).total).toBeCloseTo(0.3, 9);
  });

  it('makes the folder it stands in', async () => {
    const path = join(freshPath(), 'deeper', 'spend.jsonl');
    await storeAt(path).hold(0.1);
    expect(await spentIn(path)).toBeCloseTo(0.1, 9);
  });

  it.skipIf(process.platform === 'win32')('can be read by the person only', async () => {
    const path = freshPath();
    await storeAt(path).hold(0.1);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    chmodSync(path, 0o644);
    await storeAt(path).hold(0.1);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'starts in a folder that may be written and not read',
    async () => {
      const path = freshPath();
      chmodSync(dirname(path), 0o300);
      try {
        expect((await storeAt(path).hold(0.1)).total).toBeCloseTo(0.1, 9);
      } finally {
        chmodSync(dirname(path), 0o700);
      }
    },
  );

  it('is the same after an editor saved it with Windows line ends and a mark at its start', async () => {
    const path = freshPath();
    const held = await storeAt(path).hold(0.1);
    await held.settle(0.05);
    await storeAt(path).hold(0.2);
    writeFileSync(path, `\uFEFF${readFileSync(path, 'utf8').replaceAll('\n', '\r\n')}`);
    const { log, port } = listening();
    expect((await storeAt(path, port).hold(0)).total).toBeCloseTo(0.25, 9);
    expect(log).toEqual([]);
  });
});

describe('a file that cannot be counted on', () => {
  const HOLD = '{"id":"a","hold":0.1}\n';
  it.each([
    ['a text', 'hello'],
    ['a number alone', '12'],
    ['a list', '[]'],
    ['nothing at all, as JSON', 'null'],
    ['an amount in quotes', '{"id":"a","hold":"2"}'],
    ['a negative amount', '{"id":"a","hold":-1}'],
    ['an endless amount', '{"id":"a","hold":1e999}'],
    ['a cost without its hold', '{"id":"z","paid":1}'],
    ['two holds of one call', `${HOLD}${HOLD}`],
    ['both in one line', '{"id":"a","hold":1,"paid":1}'],
    ['a field nobody wrote', '{"id":"a","hold":1,"note":"x"}'],
    ['something behind the brace', '{"id":"a","hold":5} # january'],
    ['a comma behind the brace', '{"id":"a","hold":5},'],
    ['whole lines around a bad one', `${HOLD}{"id":"b",,}\n`],
  ])('stops the call, names the file and stays as it is: %s', async (_name, text) => {
    const path = fileWith(text);
    await expect(storeAt(path).hold(0.1)).rejects.toThrow(path);
    expect(readFileSync(path, 'utf8')).toBe(text);
  });

  it('is named also when it is a folder', async () => {
    const path = freshPath();
    mkdirSync(path);
    await expect(storeAt(path).hold(0.1)).rejects.toThrow(path);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'stops the call when it may be written and not read',
    async () => {
      const path = fileWith('{"id":"a","hold":0.1}\n');
      chmodSync(path, 0o200);
      await expect(storeAt(path).hold(0.1)).rejects.toThrow(path);
      chmodSync(path, 0o600);
      expect(readFileSync(path, 'utf8')).toBe('{"id":"a","hold":0.1}\n');
    },
  );

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'stops the call when it may be read and not written',
    async () => {
      const path = fileWith('{"id":"a","hold":0.1}\n');
      chmodSync(path, 0o400);
      await expect(storeAt(path).hold(0.1)).rejects.toThrow(`cannot be written: ${path}`);
    },
  );
});

describe('an amount that is not one', () => {
  it.each([NaN, Infinity, -0.1])('is not written, so the file stays good: %d', async (usd) => {
    const path = freshPath();
    const held = await storeAt(path).hold(0.1);
    const before = readFileSync(path, 'utf8');
    await expect(storeAt(path).hold(usd)).rejects.toThrow(path);
    await expect(held.settle(usd)).rejects.toThrow(path);
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(await spentIn(path)).toBeCloseTo(0.1, 9);
  });
});

describe('a file that is gone when the cost is known', () => {
  // The cost alone would be a cost without its hold, and that stops every call from then on.
  it.each([
    ['deleted', undefined],
    ['begun again by another window', '{"id":"other","hold":0.1}\n'],
  ])('gets no cost of a call it does not know: %s', async (_name, text) => {
    const path = freshPath();
    const held = await storeAt(path).hold(0.1);
    rmSync(path);
    if (text !== undefined) writeFileSync(path, text);
    await expect(held.settle(0.02)).rejects.toThrow(path);
    expect(existsSync(path) ? readFileSync(path, 'utf8') : undefined).toBe(text);
  });
});

describe('a line that was cut off, by a full disk or a power loss', () => {
  // Each record cut at each of its places: before the call when it is a hold, after it when it is a cost.
  it.each([
    ['a hold', '\n{"id":"b","hold":0.2}\n', 0.3, 0.1],
    ['a cost', '\n{"id":"a","paid":0.02}\n', 0.02, 0.1],
  ])('is left out, and the calls go on: %s', async (_name, record, whole, without) => {
    for (let length = 0; length <= record.length; length += 1) {
      const path = fileWith(`\n{"id":"a","hold":0.1}\n${record.slice(0, length)}`);
      const held = await storeAt(path).hold(0.3);
      const expected = length >= record.length - 1 ? whole : without;
      expect(held.total).toBeCloseTo(expected + 0.3, 9);
      expect(await spentIn(path)).toBeCloseTo(expected + 0.3, 9);
    }
  });

  it('is said in the log, once', async () => {
    const path = fileWith('{"id":"a","hold":0.1}\n{"id":"b","ho');
    const { log, port } = listening();
    const store = storeAt(path, port);
    await store.hold(0.1);
    await store.hold(0.1);
    expect(log).toEqual([['a line of the spend file was cut off and is left out', { lines: 1 }]]);
  });

  it('stops nothing when the log fails', async () => {
    const path = fileWith('{"id":"a","hold":0.1}\n{"id":"b","ho');
    const { port } = listening(() => {
      throw new Error('no log');
    });
    expect((await storeAt(path, port).hold(0.1)).total).toBeCloseTo(0.2, 9);
  });

  it('stops nothing when the log fails later, and leaves no rejection behind', async () => {
    const path = fileWith('{"id":"a","hold":0.1}\n{"id":"b","ho');
    const left: unknown[] = [];
    const onLeft = (reason: unknown): void => {
      left.push(reason);
    };
    process.on('unhandledRejection', onLeft);
    // The port says void; a log that writes elsewhere can still hand back a promise.
    const warn = (): unknown => Promise.reject(new Error('no log'));
    expect((await storeAt(path, { debug: () => {}, warn }).hold(0.1)).total).toBeCloseTo(0.2, 9);
    await new Promise((resolve) => setTimeout(resolve, 10));
    process.off('unhandledRejection', onLeft);
    expect(left).toEqual([]);
  });
});

describe('two windows at once', () => {
  // The log is told of a cut line between the reading of the file and the writing. So the other window can be put
  // exactly there: what it writes must be kept, and must be in the total.
  it('lose nothing, and each sees what the other holds', async () => {
    const path = fileWith('{"id":"a","hold":0.1}\n{"id":"b","ho');
    const other = storeAt(path);
    const { port } = listening(() => {
      void other.hold(0.2);
    });
    const held = await storeAt(path, port).hold(0.4);
    expect(held.total).toBeCloseTo(0.7, 9);
    await held.settle(0);
    expect(await spentIn(path)).toBeCloseTo(0.3, 9);
  });

  it('do not keep a hold whose call is not made, because the file went bad meanwhile', async () => {
    const path = fileWith('{"id":"a","hold":0.1}\n{"id":"b","ho');
    const { port } = listening(() => {
      appendFileSync(path, '\nhello\n');
    });
    await expect(storeAt(path, port).hold(0.4)).rejects.toThrow(path);
    writeFileSync(path, readFileSync(path, 'utf8').replace('hello', ''));
    expect(await spentIn(path)).toBeCloseTo(0.1, 9);
  });
});
