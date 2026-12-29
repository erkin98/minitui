import { describe, it, expect, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// How minitui leaves, asked of a real process with real signals and ink mounted: the fake process of the
// app's own tests cannot show what ink and a second listener do with a signal. The keyboard and a closed
// window need a real terminal, which Node cannot make; they are tried by hand.
const APP = fileURLToPath(new URL('../../apps/cli/', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'minitui-leaving-'));
const children: ChildProcess[] = [];

afterAll(() => {
  for (const child of children) child.kill('SIGKILL');
  rmSync(root, { recursive: true, force: true });
});

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Left {
  readonly code: number | null;
  readonly signal: string | null;
  /** The half-written file is still there. */
  readonly half: boolean;
  readonly out: string;
  readonly err: string;
}

// Starts the program, waits until it is on the screen, sends the signals and waits for its end.
async function leave(
  name: string,
  needs: number,
  signals: readonly NodeJS.Signals[],
  crash: readonly string[] = [],
): Promise<Left> {
  const folder = join(root, name);
  mkdirSync(folder);
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', join(APP, 'test/support/leaving.ts'), folder, String(needs), ...crash],
    // Spelled out: with CI in it ink would draw nothing. Without a size ink asks the terminal the tests run in, and
    // the one of a git hook has none: every letter would get a line of its own.
    {
      cwd: APP,
      env: { PATH: process.env.PATH ?? '', HOME: root, COLUMNS: '80', LINES: '24' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  children.push(child);
  let out = '';
  let err = '';
  child.stdout.on('data', (part: Buffer) => (out += part.toString()));
  child.stderr.on('data', (part: Buffer) => (err += part.toString()));
  const ended = new Promise<Pick<Left, 'code' | 'signal'>>((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal }));
  });
  while (!existsSync(join(folder, 'ready')) && child.exitCode === null) await pause(10);
  for (const signal of signals) {
    child.kill(signal);
    await pause(60);
  }
  return { ...(await ended), half: existsSync(join(folder, 'half')), out, err };
}

describe.skipIf(process.platform === 'win32')('leaving on a signal', () => {
  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    '%s: the action ends first, then the process ends by the signal',
    async (signal) => {
      const left = await leave(signal, 400, [signal]);
      expect(left).toMatchObject({ code: null, signal, half: false, err: '' });
      expect(left.out).toContain('on the screen');
    },
  );

  it.each(['SIGTERM', 'SIGHUP'] as const)('a second %s changes nothing', async (signal) => {
    const left = await leave(`${signal}-twice`, 400, [signal, signal]);
    expect(left).toMatchObject({ code: null, signal, half: false });
  });

  it('a second Ctrl-C ends it at once', async () => {
    const left = await leave('ctrl-c-twice', 2000, ['SIGINT', 'SIGINT']);
    expect(left).toMatchObject({ code: null, signal: 'SIGINT', half: true });
  });

  it('a crash: the action ends first, only the cleaned text is written, and the status is 1', async () => {
    const left = await leave('crash', 400, [], ['crash']);
    expect(left).toMatchObject({ code: 1, signal: null, half: false, err: 'cleaned\n' });
  });
});
