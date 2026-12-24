import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import type { Held, SpendStore } from '@minitui/agent-core';
import type { DiagnosticsPort } from '@minitui/types';
import { z } from 'zod';

// What every call to the model cost, over all runs, in one file. Each call writes a line with the most it can cost
// before it is sent, and a line with what it cost after it. The file is only ever added to, so two windows cannot
// overwrite each other. Not exported from the package.

const Usd = z.number().nonnegative();
const RecordSchema = z.union([
  z.strictObject({ id: z.string(), hold: Usd }),
  z.strictObject({ id: z.string(), paid: Usd }),
]);
type SpendRecord = z.infer<typeof RecordSchema>;

interface Spent {
  /** What each call counts as: its hold, or its cost once that is known. */
  readonly calls: ReadonlyMap<string, number>;
  readonly cutLines: number;
}

function jsonIn(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

// Null for a file that cannot be counted on. A line that opens and has no closing brace was cut off by a full disk
// or a power loss, and is left out: a hold that was cut was never followed by a call, and without its cost a call
// counts as the most it can have cost. Any other line that is not a record could hide money.
function spentIn(text: string): Spent | null {
  // An editor can have put a mark at the start of the file or a return at the end of each line.
  const lines = text.split('\n').map((line) => line.trim());
  const isCut = (line: string): boolean => line.startsWith('{') && !line.includes('}');
  const calls = new Map<string, number>();
  for (const line of lines) {
    if (line === '' || isCut(line)) continue;
    const record = RecordSchema.safeParse(jsonIn(line)).data;
    if (record === undefined || calls.has(record.id) === 'hold' in record) return null;
    calls.set(record.id, 'hold' in record ? record.hold : record.paid);
  }
  return { calls, cutLines: lines.filter(isCut).length };
}

function textOf(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch (cause) {
    if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') return '';
    throw new Error(`the spend file cannot be read: ${path}`, { cause });
  }
}

function spentAt(path: string): Spent {
  const spent = spentIn(textOf(path));
  if (spent === null) throw new Error(`the spend file is damaged: ${path}`);
  return spent;
}

// A new file is on the disk for good only when its folder is too. Done at every writing, because the one that made
// the file can have failed half way. Not every folder can be opened or put there (on
// Windows none can), and the line itself is written by now, so one that cannot stops no call.
function keepName(path: string): void {
  try {
    const folder = openSync(dirname(path), constants.O_RDONLY);
    try {
      fsyncSync(folder);
    } finally {
      closeSync(folder);
    }
  } catch {
    // only a power loss soon after the file was made could still lose it
  }
}

// On a line of its own whatever stands before it, and on the disk before this returns: a call may only be sent
// after its hold would outlive a power loss. Only a hold makes the file: a cost alone in a new one would stop every
// call from then on.
function append(path: string, record: SpendRecord): void {
  try {
    const line = Buffer.from(`\n${JSON.stringify(RecordSchema.parse(record))}\n`);
    mkdirSync(dirname(path), { recursive: true });
    const made = 'hold' in record ? constants.O_CREAT : 0;
    const file = openSync(path, constants.O_APPEND | constants.O_WRONLY | made, 0o600);
    try {
      // The mode given to openSync applies only when the file is created, so tighten an existing one too.
      fchmodSync(file, 0o600);
      // Writes all of it or throws; writeSync can stop half way and say nothing.
      writeFileSync(file, line);
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
    keepName(path);
  } catch (cause) {
    throw new Error(`the spend file cannot be written: ${path}`, { cause });
  }
}

// Runs at once; what it throws becomes a rejection.
const promised = <T>(run: () => T): Promise<T> =>
  new Promise((resolve) => {
    resolve(run());
  });

/** The person's spend file as the writer's `SpendStore`. Every error names the file. */
export function createSpendStore(args: {
  readonly path: string;
  readonly diagnostics: DiagnosticsPort;
}): SpendStore {
  const { path, diagnostics } = args;
  let told = false;

  // Once: the line stays in the file for good.
  function tellOfCutLines(lines: number): void {
    if (told || lines === 0) return;
    told = true;
    try {
      const said: unknown = diagnostics.warn(
        'a line of the spend file was cut off and is left out',
        { lines },
      );
      if (said instanceof Promise) said.catch(() => {});
    } catch {
      // a log that fails, now or later, must not stop a call
    }
  }

  // Everything the file counts. It has to know the call: it can be deleted or replaced at any moment, and then
  // neither its total nor a cost written to it would be right.
  function callsWith(id: string): Spent['calls'] {
    const { calls } = spentAt(path);
    if (!calls.has(id)) {
      throw new Error(`the spend file does not know this call any more: ${path}`);
    }
    return calls;
  }

  function settle(id: string, paid: number): void {
    // A cost without its hold would stop every call from then on.
    callsWith(id);
    append(path, { id, paid });
  }

  // Read again after the hold, so that a call another window holds by now is in the total.
  function totalWith(id: string): number {
    try {
      return [...callsWith(id).values()].reduce((sum, call) => sum + call, 0);
    } catch (error) {
      // The call is not made, so its hold is given back, if the file still has it.
      if (textOf(path).includes(id)) append(path, { id, paid: 0 });
      throw error;
    }
  }

  function hold(usd: number): Held {
    // Read first, so that a damaged file is not added to.
    tellOfCutLines(spentAt(path).cutLines);
    const id = randomUUID();
    append(path, { id, hold: usd });
    const total = totalWith(id);
    return {
      total,
      settle: (paid) =>
        promised(() => {
          settle(id, paid);
        }),
    };
  }

  return { hold: (usd) => promised(() => hold(usd)) };
}
