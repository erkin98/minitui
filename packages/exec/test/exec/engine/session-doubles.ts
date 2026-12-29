// Real processes for the session's tests: the closed child with small apps, small hostile programs in its
// place, and a host of its own for what a test runner must not go through itself.
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { engineAssets, type EngineAssets } from '../../../src/exec/engine/assets.js';
import type { EngineEnd, EngineSession, EngineTag } from '../../../src/exec/engine/contract.js';
import { startWith } from '../../../src/exec/engine/session.js';
import type { SpawnFn, SpawnOptions } from '../../../src/exec/spawn-opts.js';

const WAIT_MS = 15_000;

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Waits for something to become true, with a wide bound for a loaded machine. */
export async function until(what: string, ready: () => boolean): Promise<void> {
  const late = performance.now() + WAIT_MS;
  while (!ready()) {
    if (performance.now() > late) throw new Error(`waited too long for: ${what}`);
    await pause(5);
  }
}

/** Keeps this process busy, so that no timer fires and no pipe is read. */
export function block(ms: number): void {
  const start = performance.now();
  while (performance.now() - start < ms);
}

/**
 * A process that ended and was not collected by its parent still answers a signal. In a container whose first
 * process collects nobody, the children of a killed minitui stay like that for ever.
 */
function ended(pid: number): boolean {
  if (process.platform !== 'linux') return false;
  try {
    return /^\d+ \(.*\) [ZX] /s.test(readFileSync(`/proc/${String(pid)}/stat`, 'latin1'));
  } catch {
    return true;
  }
}

export function gone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return ended(pid);
  } catch {
    return true;
  }
}

/**
 * What every hostile program starts with. `msg` makes one message, with a false length if asked; `say`
 * writes its arguments in one go, so they arrive together; `hear` calls back for each whole message.
 */
const HELPERS = `
import { Buffer } from 'node:buffer';
import { closeSync, writeSync } from 'node:fs';
const msg = (type, body = '', size = Buffer.byteLength(body)) => {
  const head = Buffer.alloc(5);
  head.writeUInt32LE(size, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, Buffer.from(body)]);
};
const say = (...parts) => process.stdout.write(Buffer.concat(parts.map((p) => Buffer.from(p))));
const DONE = msg('O');
let acc = Buffer.alloc(0);
const hear = (f) => process.stdin.on('data', (d) => {
  acc = Buffer.concat([acc, d]);
  while (acc.length >= 5 && acc.length >= 5 + acc.readUInt32LE(0)) {
    const end = 5 + acc.readUInt32LE(0);
    const type = String.fromCharCode(acc[4]);
    const body = acc.toString('utf8', 5, end);
    acc = acc.subarray(end);
    f(type, body);
  }
});
`;

/** A child wholly taken over, from its first line. */
export const raw = (program: string): string => HELPERS + program;

/** One that answers the module and the app as a good child does, then runs `onEvent` for each event. */
export const hostile = (onEvent: string, afterLoad = ''): string =>
  raw(`hear((type, body) => {
  if (type === 'E') { ${onEvent} }
  else { say(DONE); if (type === 'A') { ${afterLoad} } }
});`);

export interface Spawned {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: SpawnOptions;
  readonly child: ChildProcess;
}

export interface Run {
  readonly bench: Bench;
  readonly session: EngineSession;
  readonly frames: readonly { readonly text: string; readonly tag: EngineTag }[];
  readonly dones: readonly { readonly hadFrame: boolean; readonly tag: EngineTag }[];
  readonly ends: readonly EngineEnd[];
  /** Waits for the end and gives its reason. */
  ended(): Promise<EngineEnd | undefined>;
}

export interface Opening {
  readonly code?: string;
  readonly folder?: string | null;
  /** The child's program. Without it the real child runs, with the real engine. */
  readonly child?: string;
  readonly assets?: () => EngineAssets;
  readonly spawn?: SpawnFn;
  /** Where working folders go. The bench's own folder, if not given. */
  readonly tmp?: string;
  /** Run after the call was noted. What they return is dropped. */
  readonly on?: {
    readonly onFrame?: (text: string, tag: EngineTag) => unknown;
    readonly onDone?: (hadFrame: boolean, tag: EngineTag) => unknown;
    readonly onEnd?: (why: EngineEnd) => unknown;
  };
}

/** Runs a start with another temp folder. A start reads it before it returns, so tests can run side by side. */
export function inTemp<T>(dir: string, start: () => T): T {
  const before = process.env['TMPDIR'];
  process.env['TMPDIR'] = dir;
  try {
    return start();
  } finally {
    if (before === undefined) delete process.env['TMPDIR'];
    else process.env['TMPDIR'] = before;
  }
}

/** One test's sessions, with a temp folder of their own. `close` leaves no process and no folder behind. */
export class Bench {
  readonly spawned: Spawned[] = [];
  readonly tmp = mkdtempSync(join(tmpdir(), 'session-'));

  open(o: Opening = {}): Run {
    const frames: { text: string; tag: EngineTag }[] = [];
    const dones: { hadFrame: boolean; tag: EngineTag }[] = [];
    const ends: EngineEnd[] = [];
    const { child, on } = o;
    const taken = child === undefined ? engineAssets : () => ({ engine: Buffer.from('x'), child });
    const start = startWith({
      spawn: this.recording(o.spawn ?? nodeSpawn),
      assets: o.assets ?? taken,
    });
    const session = inTemp(o.tmp ?? this.tmp, () =>
      start(
        { code: o.code ?? '', folder: o.folder ?? null },
        {
          onFrame(text, tag) {
            frames.push({ text, tag });
            on?.onFrame?.(text, tag);
          },
          onDone(hadFrame, tag) {
            dones.push({ hadFrame, tag });
            on?.onDone?.(hadFrame, tag);
          },
          onEnd(why) {
            ends.push(why);
            on?.onEnd?.(why);
          },
        },
      ),
    );
    const ended = async (): Promise<EngineEnd | undefined> => {
      await until('the end', () => ends.length > 0);
      return ends[0];
    };
    return { bench: this, session, frames, dones, ends, ended };
  }

  /** The working folders that are there now. */
  folders(): string[] {
    return readdirSync(this.tmp).filter((name) => name.startsWith('minitui-engine-'));
  }

  async close(): Promise<void> {
    for (const { child } of this.spawned) {
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) continue;
      const exit = once(child, 'exit');
      child.kill('SIGKILL');
      await exit;
    }
    rmSync(this.tmp, { recursive: true, force: true });
  }

  private recording(spawn: SpawnFn): SpawnFn {
    return (command, args, options) => {
      const child = spawn(command, args, options);
      this.spawned.push({ command, args, options, child });
      return child;
    };
  }
}

const SESSION = new URL('../../../src/exec/engine/session.ts', import.meta.url).href;
const PACKAGE = fileURLToPath(new URL('../../../', import.meta.url)); // from here Node finds tsx
const IDLE = raw('setInterval(() => {}, 1000); hear(() => say(DONE));');

/**
 * Runs a small program that plays minitui, in a process of its own and with the bench's temp folder. It has
 * `start(child, callbacks)`, `spawned`, `print`, `IDLE`, a child that answers everything and never leaves
 * by itself, and `SMALL`, which starts `sleep` where only a process being there matters. `left` holds
 * the children that outlived it by two seconds; they are killed here.
 */
export async function host(bench: Bench, program: string, files?: number) {
  const text = `
import { spawn } from 'node:child_process';
import { writeSync, openSync, closeSync, existsSync } from 'node:fs';
import { startWith } from ${JSON.stringify(SESSION)};
const print = (line) => writeSync(1, line + '\\n');
const spawned = [];
const SMALL = 'something small in the place of the child';
const start = (child, cb = {}) => startWith({
  spawn: (c, a, options) => {
    const p = child === SMALL ? spawn('/bin/sleep', ['60'], options) : spawn(c, a, options);
    if (p.pid !== undefined) print('pid ' + p.pid);
    spawned.push({ child: p, options });
    return p;
  },
  assets: () => ({ engine: Buffer.from('x'), child }),
})({ code: '', folder: null }, { onFrame() {}, onDone() {}, onEnd() {}, ...cb });
const IDLE = ${JSON.stringify(IDLE)};
${program}`;
  const limit = files === undefined ? '' : `ulimit -n ${String(files)}; `;
  const argv = [process.execPath, '--import', 'tsx', '--input-type=module', '-e', text];
  const child = nodeSpawn('/bin/sh', ['-c', `${limit}exec "$@"`, 'sh', ...argv], {
    cwd: PACKAGE,
    env: { ...process.env, TMPDIR: bench.tmp },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (d: Buffer) => (out += d.toString()));
  child.stderr.on('data', (d: Buffer) => (err += d.toString()));
  const timer = setTimeout(() => child.kill('SIGKILL'), WAIT_MS);
  await once(child, 'close');
  clearTimeout(timer);
  const pids = [...out.matchAll(/^pid (\d+)$/gm)].map((m) => Number(m[1]));
  return { code: child.exitCode, out, err, left: await outlived(pids) };
}

async function outlived(pids: readonly number[]): Promise<readonly number[]> {
  const late = performance.now() + 2000;
  while (performance.now() < late && !pids.every(gone)) await pause(10);
  const left = pids.filter((pid) => !gone(pid));
  for (const pid of left) process.kill(pid, 'SIGKILL');
  return left;
}
