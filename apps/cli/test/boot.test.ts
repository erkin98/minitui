import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LEAVE_WAIT_MS,
  createFileDiagnostics,
  detectEnv,
  openLogFile,
  registerTerminalRestore,
  type ProcessPort,
  type TerminatingSignal,
} from '../src/boot.js';

describe('detectEnv: interactive', () => {
  it('is interactive only when both streams are terminals', () => {
    expect(detectEnv({ env: {}, stdoutIsTTY: true, stdinIsTTY: true }).isInteractive).toBe(true);
    expect(detectEnv({ env: {}, stdoutIsTTY: true, stdinIsTTY: false }).isInteractive).toBe(false);
    expect(detectEnv({ env: {}, stdoutIsTTY: false, stdinIsTTY: true }).isInteractive).toBe(false);
    expect(detectEnv({ env: {}, stdoutIsTTY: false, stdinIsTTY: false }).isInteractive).toBe(false);
  });
});

describe('detectEnv: platform-aware log path', () => {
  it('linux: an absolute XDG_STATE_HOME wins', () => {
    const env = detectEnv({ env: { XDG_STATE_HOME: '/xdg/state' }, platform: 'linux' });
    expect(env.logPath).toBe('/xdg/state/minitui/minitui.log');
  });

  it('linux: without XDG_STATE_HOME the log goes under ~/.local/state', () => {
    const env = detectEnv({ env: {}, platform: 'linux' });
    expect(env.logPath).toMatch(/\.local\/state\/minitui\/minitui\.log$/);
  });

  it('linux: an empty or relative XDG_STATE_HOME is ignored, so the log never lands in the working directory', () => {
    for (const bad of ['', 'state', './state']) {
      const env = detectEnv({ env: { XDG_STATE_HOME: bad }, platform: 'linux' });
      expect(env.logPath).toMatch(/\.local\/state\/minitui\/minitui\.log$/);
    }
  });

  it('darwin: ~/Library/Logs, never XDG-shaped', () => {
    const env = detectEnv({ env: { XDG_STATE_HOME: '/xdg/state' }, platform: 'darwin' });
    expect(env.logPath).toMatch(/Library\/Logs\/minitui\/minitui\.log$/);
  });

  it('win32: %LOCALAPPDATA%, with the Windows separator', () => {
    const env = detectEnv({
      env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' },
      platform: 'win32',
    });
    expect(env.logPath).toBe('C:\\Users\\u\\AppData\\Local\\minitui\\minitui.log');
  });

  it('win32: a missing or empty LOCALAPPDATA falls back under the home directory', () => {
    for (const env of [{}, { LOCALAPPDATA: '' }]) {
      expect(detectEnv({ env, platform: 'win32' }).logPath).toMatch(
        /AppData\\Local\\minitui\\minitui\.log$/,
      );
    }
  });
});

const tmp = (): string => mkdtempSync(join(tmpdir(), 'minitui-boot-'));

describe('openLogFile', () => {
  it('appends lines and writes with 0600 permissions, creating the directory', () => {
    const path = join(tmp(), 'sub', 'minitui.log');
    const log = openLogFile(path);
    log.write('first');
    log.write('second');
    log.close();
    expect(readFileSync(path, 'utf8')).toBe('first\nsecond\n');
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('tightens a log file that already exists with looser permissions', () => {
    const path = join(tmp(), 'minitui.log');
    writeFileSync(path, '', { mode: 0o644 });
    const log = openLogFile(path);
    log.write('first');
    log.close();
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('fails silent on an unwritable path and never throws', () => {
    const blocker = join(tmp(), 'a-file');
    writeFileSync(blocker, '');
    const log = openLogFile(join(blocker, 'sub', 'minitui.log'));
    expect(() => log.write('x')).not.toThrow();
    expect(() => log.close()).not.toThrow();
  });
});

describe('createFileDiagnostics', () => {
  const lines = (path: string): unknown[] =>
    readFileSync(path, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as unknown);

  it('writes one JSON line per record, with the meta omitted when absent', () => {
    const path = join(tmp(), 'minitui.log');
    const log = openLogFile(path);
    const diag = createFileDiagnostics(log);
    diag.warn('queue drop', { dropped: 3 });
    diag.debug('discovery skipped');
    log.close();
    expect(lines(path)).toEqual([
      { level: 'warn', msg: 'queue drop', meta: { dropped: 3 } },
      { level: 'debug', msg: 'discovery skipped' },
    ]);
  });

  it('is total over the meta: a bigint, a cycle and a throwing toJSON still land as a record', () => {
    const path = join(tmp(), 'minitui.log');
    const log = openLogFile(path);
    const diag = createFileDiagnostics(log);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    diag.warn('big', { n: 5n });
    diag.warn('cycle', { cyclic });
    diag.warn('throws', {
      toJSON: () => {
        throw new Error('boom');
      },
    });
    log.close();
    const written = lines(path);
    expect(written).toHaveLength(3);
    expect(written[0]).toEqual({ level: 'warn', msg: 'big', meta: { n: '5n' } });
    expect(written[1]).toEqual({
      level: 'warn',
      msg: 'cycle',
      meta: { cyclic: { self: '[circular]' } },
    });
    expect(written[2]).toEqual('[unserialisable]');
  });

  it('passes every finished line through the scrub, so a secret in the meta never reaches the file', () => {
    const path = join(tmp(), 'minitui.log');
    const log = openLogFile(path);
    const diag = createFileDiagnostics(log, (line) => line.replaceAll('sk-secret', '[redacted]'));
    diag.warn('call failed', { detail: { header: 'Bearer sk-secret' } });
    log.close();
    const text = readFileSync(path, 'utf8');
    expect(text).not.toContain('sk-secret');
    expect(text).toContain('[redacted]');
    // the same record without the scrub carries it: the row above can fail
    const bare = join(tmp(), 'bare.log');
    const bareLog = openLogFile(bare);
    createFileDiagnostics(bareLog).warn('call failed', { detail: { header: 'Bearer sk-secret' } });
    bareLog.close();
    expect(readFileSync(bare, 'utf8')).toContain('sk-secret');
  });

  it('never throws when the log writer is the fail-closed no-op', () => {
    const blocker = join(tmp(), 'a-file');
    writeFileSync(blocker, '');
    const diag = createFileDiagnostics(openLogFile(join(blocker, 'x.log')));
    expect(() => diag.warn('x', { a: 1 })).not.toThrow();
  });
});

// A real implementation of the process port that records what the restore registered and lets a test
// fire each event by hand.
function fakeProcess(): {
  proc: ProcessPort;
  fireExit: () => void;
  fireSignal: (signal: TerminatingSignal) => void;
  fireCrash: (reason: unknown) => void;
  events: string[];
  signals: TerminatingSignal[];
  exits: number[];
} {
  const events: string[] = [];
  const exitListeners: Array<() => void> = [];
  const signalListeners = new Map<TerminatingSignal, Array<() => void>>();
  const crashListeners: Array<(reason: unknown) => void> = [];
  const signals: TerminatingSignal[] = [];
  const exits: number[] = [];
  const proc: ProcessPort = {
    onExit: (listener) => {
      exitListeners.push(listener);
    },
    onSignal: (signal, listener) => {
      signals.push(signal);
      signalListeners.set(signal, [...(signalListeners.get(signal) ?? []), listener]);
    },
    onCrash: (listener) => {
      crashListeners.push(listener);
    },
    ignoreOutputErrors: () => {
      events.push('quiet');
    },
    raise: (signal) => {
      events.push(`raise:${signal}`);
    },
    exit: (code) => {
      events.push(`exit:${code}`);
      exits.push(code);
    },
  };
  return {
    proc,
    fireExit: () => exitListeners.forEach((listener) => listener()),
    fireSignal: (signal) => signalListeners.get(signal)?.forEach((listener) => listener()),
    fireCrash: (reason) => crashListeners.forEach((listener) => listener(reason)),
    events,
    signals,
    exits,
  };
}

const ESC = String.fromCharCode(27);
const identity = (text: string): string => text;

// An action that ends when the row says so.
function pending(): { promise: Promise<void>; end: () => void; fail: () => void } {
  let end = (): void => {};
  let fail = (): void => {};
  const promise = new Promise<void>((resolve, reject) => {
    end = resolve;
    fail = () => reject(new Error('the action failed'));
  });
  return { promise, end, fail };
}

const turn = (): Promise<void> => new Promise<void>((resolve) => setImmediate(resolve));

// The way out over the fake process, with everything it does in one list.
function leaving(over: { formatCrash?: (text: string) => string } = {}) {
  const fake = fakeProcess();
  const err: string[] = [];
  const term = registerTerminalRestore({
    out: { write: (s) => fake.events.push(s === `${ESC}[?25h` ? 'terminal' : s) },
    err: {
      write: (s) => {
        err.push(s);
        fake.events.push('text');
      },
    },
    proc: fake.proc,
    formatCrash: over.formatCrash ?? identity,
  });
  return { ...fake, term, err };
}

describe('leave', () => {
  it('shows the cursor exactly once and does not leave an alternate screen it never entered', async () => {
    const { term, events } = leaving();
    await term.leave();
    await term.leave();
    expect(events).toEqual(['quiet', 'terminal']);
  });

  it('leaves the alternate screen only when the renderer marked it entered', async () => {
    const { term, events } = leaving();
    term.markAltScreen(true);
    await term.leave();
    expect(events).toEqual(['quiet', `${ESC}[?1049l${ESC}[?25h`]);
  });

  it('runs the hook once, after output errors are ignored and before the terminal is touched', async () => {
    const { term, events } = leaving();
    term.onBeforeExit(() => void events.push('stop'));
    await term.leave();
    await term.leave();
    expect(events).toEqual(['quiet', 'stop', 'terminal']);
  });

  it('gives the terminal back at once and settles only when the action has ended', async () => {
    const { term, events } = leaving();
    const action = pending();
    term.onBeforeExit(() => action.promise);
    const left = term.leave().then(() => events.push('left'));
    await turn();
    expect(events).toEqual(['quiet', 'terminal']);
    action.end();
    await left;
    expect(events).toEqual(['quiet', 'terminal', 'left']);
  });

  it('settles as soon as the action fails', async () => {
    const { term } = leaving();
    const action = pending();
    term.onBeforeExit(() => action.promise);
    const start = performance.now();
    const left = term.leave();
    action.fail();
    await expect(left).resolves.toBeUndefined();
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('waits two and a half seconds for an action that never ends, and no longer', async () => {
    expect(LEAVE_WAIT_MS).toBe(2500);
    const { term } = leaving();
    term.onBeforeExit(() => new Promise<void>(() => {}));
    const start = performance.now();
    await term.leave();
    const waited = performance.now() - start;
    expect(waited).toBeGreaterThan(2400);
    expect(waited).toBeLessThan(4000);
  });

  it('still gives the terminal back when the hook throws', async () => {
    const { term, events } = leaving();
    term.onBeforeExit(() => {
      throw new Error('stop failed');
    });
    await term.leave();
    expect(events).toEqual(['quiet', 'terminal']);
  });

  it('swallows a failing write, since stdout may be closed', async () => {
    const term = registerTerminalRestore({
      out: {
        write: () => {
          throw new Error('EPIPE');
        },
      },
      proc: fakeProcess().proc,
      formatCrash: identity,
    });
    await expect(term.leave()).resolves.toBeUndefined();
  });
});

describe('a terminating signal', () => {
  it('is listened to for all three', () => {
    expect([...leaving().signals].sort()).toEqual(['SIGHUP', 'SIGINT', 'SIGTERM']);
  });

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    '%s: stops the run, gives the terminal back, waits, then sends the same signal',
    async (signal) => {
      const { term, events, fireSignal } = leaving();
      const action = pending();
      term.onBeforeExit(() => {
        events.push('stop');
        return action.promise;
      });
      fireSignal(signal);
      await turn();
      expect(events).toEqual(['quiet', 'stop', 'terminal']);
      action.end();
      await turn();
      expect(events).toEqual(['quiet', 'stop', 'terminal', `raise:${signal}`]);
    },
  );

  it('ends at once when nothing runs, as before the run is built', async () => {
    const { events, fireSignal } = leaving();
    fireSignal('SIGINT');
    await turn();
    expect(events).toEqual(['quiet', 'terminal', 'raise:SIGINT']);
  });

  it.each(['SIGTERM', 'SIGHUP'] as const)('a repeated %s changes nothing', async (signal) => {
    const { term, events, fireSignal } = leaving();
    const action = pending();
    term.onBeforeExit(() => action.promise);
    fireSignal(signal);
    fireSignal(signal);
    fireSignal('SIGHUP');
    await turn();
    expect(events).toEqual(['quiet', 'terminal']);
    action.end();
    await turn();
    expect(events).toEqual(['quiet', 'terminal', `raise:${signal}`]);
  });

  it('a second Ctrl-C ends the wait at once', () => {
    const { term, events, fireSignal } = leaving();
    term.onBeforeExit(() => pending().promise);
    fireSignal('SIGINT');
    expect(events).toEqual(['quiet', 'terminal']);
    fireSignal('SIGINT');
    expect(events).toEqual(['quiet', 'terminal', 'raise:SIGINT']);
  });

  it('Ctrl-C ends the wait of the normal way out at once, and SIGTERM waits with it', async () => {
    const first = leaving();
    first.term.onBeforeExit(() => pending().promise);
    void first.term.leave();
    first.fireSignal('SIGINT');
    expect(first.events).toEqual(['quiet', 'terminal', 'raise:SIGINT']);

    const second = leaving();
    const action = pending();
    second.term.onBeforeExit(() => action.promise);
    void second.term.leave();
    second.fireSignal('SIGTERM');
    await turn();
    expect(second.events).toEqual(['quiet', 'terminal']);
    action.end();
    await turn();
    expect(second.events).toEqual(['quiet', 'terminal', 'raise:SIGTERM']);
  });

  it('ends with 1 when the system cannot send the signal again', async () => {
    const fake = fakeProcess();
    registerTerminalRestore({
      out: { write: () => {} },
      proc: {
        ...fake.proc,
        raise: () => {
          throw new Error('ENOSYS');
        },
      },
      formatCrash: identity,
    });
    fake.fireSignal('SIGHUP');
    await turn();
    expect(fake.exits).toEqual([1]);
  });

  it('after the exit event nothing is written twice', () => {
    const { events, fireExit, fireSignal } = leaving();
    fireExit();
    fireSignal('SIGTERM');
    expect(events).toEqual(['quiet', 'terminal']);
  });
});

describe('a crash', () => {
  const sanitise = (text: string): string => text.replaceAll(ESC, '?').slice(0, 200);

  it('gives the terminal back, writes the formatted stack, waits, then exits 1', async () => {
    const { term, events, err, fireCrash } = leaving({ formatCrash: sanitise });
    const action = pending();
    term.onBeforeExit(() => action.promise);
    fireCrash(new Error(`bad ${ESC}[2J message`));
    await turn();
    expect(events).toEqual(['quiet', 'terminal', 'text']);
    expect(err[0]).toContain('bad ?[2J message');
    expect(err[0]?.endsWith('\n')).toBe(true);
    action.end();
    await turn();
    expect(events).toEqual(['quiet', 'terminal', 'text', 'exit:1']);
  });

  it('a second one during the wait is cleaned and written, and changes nothing else', async () => {
    const { term, events, err, fireCrash } = leaving({ formatCrash: sanitise });
    const action = pending();
    term.onBeforeExit(() => action.promise);
    fireCrash(new Error('first'));
    fireCrash(new Error(`second ${ESC}[2J`));
    expect(err).toHaveLength(2);
    expect(err[1]).toContain('second ?[2J');
    action.end();
    await turn();
    expect(events).toEqual(['quiet', 'terminal', 'text', 'text', 'exit:1']);
  });

  it('one during the wait for a signal leaves the status to the signal', async () => {
    const { term, events, fireCrash, fireSignal } = leaving();
    const action = pending();
    term.onBeforeExit(() => action.promise);
    fireSignal('SIGTERM');
    fireCrash(new Error('late'));
    action.end();
    await turn();
    expect(events).toEqual(['quiet', 'terminal', 'text', 'raise:SIGTERM']);
  });

  it('one during the normal way out ends with 1', async () => {
    const { term, events, fireCrash } = leaving();
    const action = pending();
    term.onBeforeExit(() => action.promise);
    void term.leave();
    fireCrash(new Error('late'));
    action.end();
    await turn();
    expect(events).toEqual(['quiet', 'terminal', 'text', 'exit:1']);
  });

  it('only the injected formatter keeps a terminal escape out of stderr', () => {
    const run = (formatCrash: (text: string) => string): string => {
      const { err, fireCrash } = leaving({ formatCrash });
      fireCrash(new Error(`hostile ${ESC}[2J`));
      return err.join('');
    };
    expect(run(sanitise)).not.toContain(ESC);
    expect(run(identity)).toContain(ESC);
  });

  it('formats a reason that is no Error with String()', () => {
    const { err, fireCrash } = leaving();
    fireCrash('plain reason');
    expect(err).toEqual(['plain reason\n']);
  });

  it('uses a fixed line when the reason cannot be turned into text, or the formatter throws', async () => {
    const first = leaving();
    first.fireCrash({
      toString: () => {
        throw new Error('no text');
      },
    });
    const second = leaving({
      formatCrash: () => {
        throw new Error('format failed');
      },
    });
    second.fireCrash(new Error('x'));
    await turn();
    for (const one of [first, second]) {
      expect(one.err).toEqual(['unexpected failure\n']);
      expect(one.exits).toEqual([1]);
    }
  });

  it('still exits 1 when stderr is closed', async () => {
    const fake = fakeProcess();
    registerTerminalRestore({
      out: { write: () => {} },
      err: {
        write: () => {
          throw new Error('EPIPE');
        },
      },
      proc: fake.proc,
      formatCrash: identity,
    });
    expect(() => fake.fireCrash(new Error('x'))).not.toThrow();
    await turn();
    expect(fake.exits).toEqual([1]);
  });
});
