// One running app: the only file that owns a process, a timer and a working folder. What the child may
// say is decided in wire.ts and turns.ts; this file reads, writes, keeps time and ends.
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sanitize, stripHyperlinks } from '@minitui/sanitizer';
import { buildSpawnOptions, type SpawnFn } from '../spawn-opts.js';
import { engineAssets, type EngineAssets } from './assets.js';
import type {
  EngineCallbacks,
  EngineEnd,
  EngineEvent,
  EngineSession,
  StartApp,
} from './contract.js';
import { openFolder, type FileAnswer, type Folder, type Listed } from './folder.js';
import {
  heard,
  limitOf,
  NO_TURNS,
  sent,
  type Outgoing,
  type Turns,
  type Verdict,
} from './turns.js';
import { EMPTY_WIRE, pack, take } from './wire.js';

export interface EngineDeps {
  readonly spawn: SpawnFn;
  readonly assets: () => EngineAssets;
}

/** A process that was started, and the empty folder it runs in. */
interface Started {
  readonly child: ChildProcess;
  readonly dir: string;
}

const NODE_FLAGS = [
  '--permission',
  '--no-experimental-sqlite',
  '--max-old-space-size=128',
  '--disallow-code-generation-from-strings',
  '--input-type=module',
  '-e',
] as const;
const SECOND_LOOK_MS = 50;
/** Added to three seconds it stays under the five after which the child ends itself. */
const AGAIN_MS = 1000;

const ignore = (): void => {};

// Every session that is not closed yet, for the one listener that cleans up when minitui quits first.
const open = new Set<Started>();

const onExit = (): void => {
  for (const started of open) {
    started.child.kill('SIGKILL');
    removeDir(started.dir);
  }
};

function removeDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // An empty folder is left in the temp folder. That is no reason to stop minitui.
  }
}

function release(started: Started): void {
  removeDir(started.dir);
  open.delete(started);
  if (open.size === 0) process.off('exit', onExit);
}

/** Null when the process cannot be started: `spawn` throws for some reasons and reports others later. */
function launch(spawn: SpawnFn, program: string): Started | null {
  let dir: string | null = null;
  try {
    dir = mkdtempSync(join(tmpdir(), 'minitui-engine-'));
    const options = buildSpawnOptions({ cwd: dir, env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
    const started = { child: spawn(process.execPath, [...NODE_FLAGS, program], options), dir };
    if (open.size === 0) process.on('exit', onExit);
    open.add(started);
    return started;
  } catch {
    if (dir !== null) removeDir(dir);
    return null;
  }
}

interface Clock {
  start(ms: number): void;
  stop(): void;
}

/**
 * Calls `passed` when the limit is over and nobody stopped the clock. minitui may have been busy, with
 * the answer waiting in the pipe: so 50 ms more are given to read it, which an answer larger than the
 * pipe needs, and what the pipe holds at that moment is still read first. A timer that comes late means
 * that this whole process stood still, and perhaps the computer slept: then the child had no time either,
 * and gets a second more, once.
 */
function clock(passed: () => void): Clock {
  let timer: NodeJS.Timeout | undefined;
  let last: NodeJS.Immediate | undefined;
  const stop = (): void => {
    clearTimeout(timer);
    clearImmediate(last);
  };
  const look = (): void => {
    last = setImmediate(passed);
  };
  const wait = (ms: number, again: boolean): void => {
    const from = performance.now();
    timer = setTimeout(() => {
      const late = performance.now() - from - ms > SECOND_LOOK_MS;
      if (late && again) wait(AGAIN_MS, false);
      else timer = setTimeout(look, SECOND_LOOK_MS);
    }, ms);
  };
  return {
    start(ms) {
      stop();
      wait(ms, true);
    },
    stop,
  };
}

type ToApp =
  | EngineEvent
  | FileAnswer
  | { readonly type: 'folder'; readonly files: readonly Listed[] };

const packEvent = (event: ToApp): Buffer => pack('E', Buffer.from(JSON.stringify(event)));

/** Makes a message's bytes when its turn comes, so what waits stays small and no file is read early. */
const writer =
  (engine: Buffer, code: string, folder: Folder) =>
  (out: Outgoing): Buffer => {
    switch (out.kind) {
      case 'module':
        return pack('W', engine);
      case 'load':
        return pack('A', Buffer.from(code));
      case 'folder':
        return packEvent({ type: 'folder', files: folder.files });
      case 'file':
        return packEvent(folder.read(out.index));
      case 'event':
        return packEvent(out.event);
      default: {
        const never: never = out;
        return never;
      }
    }
  };

/** Text, line breaks and colours. The sanitizer keeps tabs and carriage returns, and both move the cursor. */
const clean = (body: Buffer): string =>
  stripHyperlinks(sanitize(body.toString('utf8'), { allow: 'renderer-sgr' }))
    .replace(/\r\n/g, '\n')
    .replace(/[\r\t]/g, ' ');

/** Everything after the start. State and clock are settled before a callback runs, so it may call back in. */
function converse(
  started: Started | null,
  bytesOf: (out: Outgoing) => Buffer,
  listed: number,
  cb: EngineCallbacks,
): EngineSession {
  const child = started?.child;
  let wire = EMPTY_WIRE;
  let turns = NO_TURNS;
  let ended: EngineEnd | null = null;

  const end = (why: EngineEnd): void => {
    if (ended !== null) return;
    ended = why;
    limit.stop();
    // Nothing more is read, and `close` does not wait for whoever else holds the other side.
    child?.stdout?.destroy();
    child?.kill('SIGKILL');
  };
  const limit = clock(() => {
    end('deadline');
  });

  const closed = (): void => {
    end('child ended');
    if (started !== null) release(started);
    cb.onEnd(ended ?? 'child ended');
  };

  const settle = (to: Turns): void => {
    const next = to.now === turns.now ? null : to.now;
    turns = to;
    if (to.now === null) limit.stop();
    if (next === null) return;
    child?.stdin?.write(bytesOf(next.out));
    limit.start(limitOf(next.out));
  };

  const act = (verdict: Verdict): void => {
    switch (verdict.kind) {
      case 'frame':
        cb.onFrame(clean(verdict.body), verdict.tag);
        return;
      case 'nothing':
        return;
      case 'done':
        cb.onDone(verdict.hadFrame, verdict.tag);
        return;
      case 'end':
        end(verdict.why);
        return;
      default: {
        const never: never = verdict;
        return never;
      }
    }
  };

  const onData = (chunk: Buffer): void => {
    // Half a message has no meaning yet, but while nobody asked it is already too much.
    if (turns.now === null) {
      end('spoke when nobody asked');
      return;
    }
    const taken = take(wire, chunk);
    wire = taken.wire;
    for (const [i, message] of taken.messages.entries()) {
      if (ended !== null) return;
      // The next message is not written yet, so whatever follows a done came before it was asked for. A
      // good child never does this: it speaks only when it has read a message.
      const more = i + 1 < taken.messages.length || wire.since > 0;
      if (message.kind === 'done' && more) {
        end('spoke when nobody asked');
        return;
      }
      const { turns: to, verdict } = heard(turns, message, listed);
      settle(to);
      act(verdict);
    }
    if (taken.end !== null) end(taken.end);
  };

  const put = (out: Outgoing): void => {
    if (ended === null) settle(sent(turns, out));
  };

  if (child === undefined) {
    ended = 'child ended';
    setImmediate(closed);
  } else {
    // A start that fails later gives `error` and then `close`, never `exit`, and without file handles
    // there is no stdin or stdout at all.
    child.on('error', ignore);
    child.once('close', closed);
    // A child that goes with input still waiting gives EPIPE here, which would stop minitui.
    child.stdin?.on('error', ignore);
    child.stdout?.on('error', ignore);
    child.stdout?.on('data', onData);
    // It can stay alive without its output, but it can never answer again.
    child.stdout?.on('close', () => {
      end('child ended');
    });
  }
  put({ kind: 'module' });
  put({ kind: 'load' });

  return {
    send(event) {
      if (ended !== null) return;
      // An event JSON refuses throws here, at its caller. Later it would throw while the child's answer is read.
      JSON.stringify(event);
      put({ kind: 'event', event });
    },
    list() {
      put({ kind: 'folder' });
    },
    end() {
      end('stopped');
    },
  };
}

/** Throws `EngineFolderError` for a folder no app is given, or when an installed file is missing. Nothing has started then. */
export const startWith =
  (deps: EngineDeps): StartApp =>
  (args, cb) => {
    const folder = openFolder(args.folder);
    const { engine, child } = deps.assets();
    const bytesOf = writer(engine, args.code, folder);
    return converse(launch(deps.spawn, child), bytesOf, folder.files.length, cb);
  };

export const startApp: StartApp = startWith({ spawn: nodeSpawn, assets: engineAssets });
