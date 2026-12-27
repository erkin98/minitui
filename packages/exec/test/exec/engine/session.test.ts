import { spawn as nodeSpawn } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it as base } from 'vitest';
import type { EngineEnd, EngineEvent, EngineSession } from '../../../src/exec/engine/contract.js';
import { startApp } from '../../../src/exec/engine/session.js';
import type { SpawnFn } from '../../../src/exec/spawn-opts.js';
import {
  Bench,
  block,
  gone,
  host,
  hostile,
  inTemp,
  raw,
  until,
  type Run,
} from './session-doubles.js';

const it = base.extend<{ bench: Bench }>({
  bench: async ({ task: _ }, use) => {
    const bench = new Bench();
    await use(bench);
    await bench.close();
  },
});

/** Something small in the child's place, where only its being there matters. Node warns from the eleventh listener on. */
const small: SpawnFn = (_, __, options) => nodeSpawn('/bin/sleep', ['60'], options);
const key = (id: number): EngineEvent => ({ type: 'key', key: 'a', id });
const TICK: EngineEvent = { type: 'tick' };
const tagsOf = (run: Run): unknown[] => run.dones.map((d) => d.tag);
const ready = (run: Run): Promise<void> => until('the app is loaded', () => run.dones.length >= 2);

/** Ended once, for this reason, with the process gone and no folder left. */
async function expectEnd(run: Run, why: EngineEnd): Promise<void> {
  expect(await run.ended()).toBe(why);
  for (const { child } of run.bench.spawned) {
    if (child.pid === undefined) continue;
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    expect(gone(child.pid)).toBe(true);
  }
  expect(run.bench.folders()).toEqual([]);
  // Whatever was still on its way has had its turn of the event loop after these.
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  expect(run.ends).toEqual([why]);
}

function picked(bench: Bench, files: Readonly<Record<string, string>>): string {
  const dir = join(bench.tmp, 'picked');
  mkdirSync(dir);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

describe('a good app', () => {
  it('starts, draws and answers in order, each with its tag', async ({ bench }) => {
    const run = bench.open({ code: `on(e => { if (e.key) draw('got ' + e.key); }); draw('hi');` });
    run.session.send(key(7));
    run.session.send(TICK);
    run.session.send(TICK); // the very same object is a message of its own
    run.session.send({ type: 'size', cols: 80, rows: 24 });
    await until('six answers', () => run.dones.length === 6);
    expect(run.frames).toEqual([
      { text: 'hi', tag: 'load' },
      { text: 'got a', tag: 7 },
    ]);
    expect(run.dones).toEqual([
      { hadFrame: false, tag: 'module' },
      { hadFrame: true, tag: 'load' },
      { hadFrame: true, tag: 7 },
      { hadFrame: false, tag: 'tick' },
      { hadFrame: false, tag: 'tick' },
      { hadFrame: false, tag: 'size' },
    ]);
    run.session.end();
    await expectEnd(run, 'stopped');
  });

  it('gets the folder list and the files it asks for, and a failed answer for one that is gone', async ({
    bench,
  }) => {
    const folder = picked(bench, { 'a.txt': 'text of a' });
    const run = bench.open({
      folder,
      code: `on(e => {
        if (e.type === 'folder') draw(e.files.map(f => f.name + ' ' + f.size + ' ' + typeof f.time).join());
        if (e.type === 'tick') ask('{"op":"read","i":0}');
        if (e.type === 'file') draw(JSON.stringify(e));
      });`,
    });
    run.session.list();
    run.session.send(TICK);
    await until('the file', () => tagsOf(run).includes('file'));
    renameSync(join(folder, 'a.txt'), join(folder, 'b.txt'));
    run.session.send(TICK);
    await until('the second answer', () => run.frames.length === 3);
    expect(run.frames).toEqual([
      { text: 'a.txt 9 number', tag: 'folder' },
      { text: '{"type":"file","i":0,"text":"text of a"}', tag: 'file' },
      { text: '{"type":"file","i":0,"text":"","failed":true}', tag: 'file' },
    ]);
  });

  it('takes the largest list there can be, copies it and sorts it on a key', async ({ bench }) => {
    const folder = picked(bench, { first: '' });
    for (let i = 1; i < 50_000; i++) {
      linkSync(
        join(folder, 'first'),
        join(folder, `IMG_20240101_${String(i).padStart(6, '0')}.jpg`),
      );
    }
    const run = bench.open({
      folder,
      code: `let all = [];
        on(e => {
          if (e.type === 'folder') { all = e.files.map((f, i) => ({ ...f, i })); draw('listed ' + all.length); }
          if (e.type === 'key') { all = [...all].sort((a, b) => a.name < b.name ? 1 : -1); draw('sorted ' + all.length); }
        });`,
    });
    run.session.list();
    run.session.send(key(1));
    await until('the sorted list', () => run.frames.length === 2 || run.ends.length > 0);
    expect(run.ends).toEqual([]);
    expect(run.frames.map((frame) => frame.text)).toEqual(['listed 50000', 'sorted 50000']);
  });

  it('neither sees a secret file in the folder nor gets it by a number', async ({ bench }) => {
    const folder = picked(bench, { '.env': 'KEY=1', 'a.txt': 'text of a', id_rsa: 'KEY=2' });
    const run = bench.open({
      folder,
      code: `on(e => {
        if (e.type === 'folder') draw(e.files.map(f => f.name).join());
        if (e.type === 'tick') for (let i = 0; i < 3; i++) ask(JSON.stringify({ op: 'read', i }));
        if (e.type === 'file') draw(e.i + ' ' + e.text);
      });`,
    });
    run.session.list();
    run.session.send(TICK);
    await until('a file', () => tagsOf(run).includes('file'));
    run.session.send(key(1)); // answered after every file that was asked for
    await until('the key', () => tagsOf(run).includes(1));
    expect(run.frames.map((frame) => frame.text)).toEqual(['a.txt', '0 text of a']);
  });

  it('gets an empty list when no folder was picked', async ({ bench }) => {
    const run = bench.open({ code: `on(e => draw(JSON.stringify(e)));` });
    run.session.list();
    await until('the list', () => run.frames.length === 1);
    expect(run.frames[0]?.text).toBe('{"type":"folder","files":[]}');
  });

  it('gets an event exactly as the caller gave it, extra fields included', async ({ bench }) => {
    const run = bench.open({ code: `on(e => draw(JSON.stringify(e)));` });
    const event = { type: 'tick', what: 'extra' } as const;
    run.session.send(event);
    await until('the frame', () => run.frames.length === 1);
    expect(run.frames[0]?.text).toBe('{"type":"tick","what":"extra"}');
  });

  it('gets colours through and nothing else', async ({ bench }) => {
    const run = bench.open({
      code: String.raw`draw('\x1b[31mred\x1b[0m\x1b[2J\x1b]8;;https://a.test\x07link\x1b]8;;\x07\x1b]0;title\x07\r\nback\rover\ttab');`,
    });
    await until('the frame', () => run.frames.length === 1);
    const esc = String.fromCharCode(27);
    // A carriage return would let an app write over what stands to the left of it on the same row.
    expect(run.frames[0]?.text).toBe(`${esc}[31mred${esc}[0mlink\nback over tab`);
  });

  it('is started by startApp with the real files and the real spawn', async ({ bench }) => {
    const frames: string[] = [];
    const ends: EngineEnd[] = [];
    const cb = {
      onFrame: (text: string) => frames.push(text),
      onDone: () => {},
      onEnd: (why: EngineEnd) => ends.push(why),
    };
    const session = inTemp(bench.tmp, () => startApp({ code: `draw('hi')`, folder: null }, cb));
    await until('a frame', () => frames.length === 1);
    session.end();
    await until('the end', () => ends.length === 1);
    expect(ends).toEqual(['stopped']);
    expect(bench.folders()).toEqual([]);
  });
});

// The last frame of a turn is the one minitui gets, so an error has to be drawn after whatever still waits.
describe('an app that stops with an error', () => {
  /** The frames of an app that got one tick, or as many as asked for. */
  const framesOf = async (bench: Bench, code: string, ticks = 1): Promise<string[]> => {
    const run = bench.open({ code });
    for (let i = 0; i < ticks; i++) run.session.send(TICK);
    await until('the last answer', () => run.dones.length === 2 + ticks);
    return run.frames.map((frame) => frame.text);
  };
  const LATER = `async function later() { await 0; draw('good'); }`;

  it('shows it in place of what a promise draws, in a handler', async ({ bench }) => {
    const boom = `throw new Error('boom');`;
    for (const before of [
      '',
      `draw('good');`,
      `Promise.resolve().then(() => draw('good'));`,
      'later();',
    ]) {
      const frames = await framesOf(bench, `${LATER} on(() => { ${before} ${boom} });`);
      expect([before, ...frames]).toEqual([before, 'app error: Error: boom']);
    }
  });

  it('shows it while loading', async ({ bench }) => {
    const code = `${LATER} on(() => {}); later(); throw new Error('boom');`;
    expect(await framesOf(bench, code)).toEqual(['app error: Error: boom']);
  });

  it('goes on after it, and draws in a promise as before', async ({ bench }) => {
    const code = `${LATER} let n = 0; on(() => { later(); if (++n < 3) throw new Error('n' + n); });`;
    expect(await framesOf(bench, code, 3)).toEqual([
      'app error: Error: n1',
      'app error: Error: n2',
      'good',
    ]);
  });

  it('makes the text of the error at once, so what that starts stays in the same turn', async ({
    bench,
  }) => {
    const value = `{ toString() { Promise.resolve().then(() => draw('late')); return 'text'; } }`;
    const code = `let n = 0; on(() => { if (++n === 1) throw ${value}; draw('tick ' + n); });`;
    expect(await framesOf(bench, code, 2)).toEqual(['app error: text', 'tick 2']);
  });

  it('shows nothing for what the contract names', async ({ bench }) => {
    for (const body of [
      `throw { toString() { throw 1; } };`,
      `Promise.reject(new Error('boom'));`,
      `Promise.resolve().then(() => { throw new Error('boom'); });`,
    ]) {
      expect([body, ...(await framesOf(bench, `on(() => { ${body} });`))]).toEqual([body]);
    }
  });
});

describe('the process', () => {
  it('has the closing flags, an empty environment and a working folder of its own', async ({
    bench,
  }) => {
    // macOS puts one name of its own into every process.
    const child =
      hostile(`const names = Object.keys(process.env).filter((n) => n !== '__CF_USER_TEXT_ENCODING');
      say(msg('D', JSON.stringify(names)), DONE);`);
    const run = bench.open({ child });
    const other = bench.open({ child });
    run.session.send(TICK);
    await until('its environment', () => run.frames.length === 1);
    expect(run.frames[0]?.text).toBe('[]');
    const [first, second] = bench.spawned;
    expect(first?.command).toBe(process.execPath);
    expect(first?.args).toEqual([
      '--permission',
      '--no-experimental-sqlite',
      '--max-old-space-size=128',
      '--disallow-code-generation-from-strings',
      '--input-type=module',
      '-e',
      child,
    ]);
    expect(first?.options).toMatchObject({ env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
    expect(first?.options.cwd).not.toBe(second?.options.cwd);
    expect(bench.folders()).toHaveLength(2);
    run.session.end();
    await run.ended();
    expect(existsSync(first?.options.cwd ?? '')).toBe(false);
    expect(existsSync(second?.options.cwd ?? '')).toBe(true);
    other.session.end();
    await expectEnd(other, 'stopped');
  });

  it('is killed even when it ignores the end of its input and a polite signal', async ({
    bench,
  }) => {
    const run = bench.open({
      child: raw(`setInterval(() => {}, 1000); process.on('SIGTERM', () => {});
        process.stdin.on('end', () => {}); hear(() => say(DONE));`),
    });
    await ready(run);
    run.session.end();
    await expectEnd(run, 'stopped');
    expect(bench.spawned[0]?.child.signalCode).toBe('SIGKILL');
  });

  it('shares one exit listener between twelve sessions and drops the closed ones', async ({
    bench,
  }) => {
    const before = process.listenerCount('exit');
    const runs = Array.from({ length: 12 }, () => bench.open({ spawn: small }));
    expect(process.listenerCount('exit')).toBe(before + 1);
    for (const run of runs) run.session.end();
    for (const run of runs) await run.ended();
    expect(process.listenerCount('exit')).toBe(before);
    expect(bench.folders()).toEqual([]);
  });
});

describe('a start that fails', () => {
  it('throws for a folder that cannot be listed, before anything is started', ({ bench }) => {
    const before = process.listenerCount('exit');
    expect(() => bench.open({ folder: join(bench.tmp, 'missing') })).toThrow(
      expect.objectContaining({ name: 'EngineFolderError' }),
    );
    expect(bench.spawned).toEqual([]);
    expect(bench.folders()).toEqual([]);
    expect(process.listenerCount('exit')).toBe(before);
  });

  it('throws for a folder no app may be given, before anything is started', ({ bench }) => {
    const folder = join(bench.tmp, '.ssh');
    mkdirSync(folder);
    expect(() => bench.open({ folder })).toThrow(
      expect.objectContaining({ name: 'EngineFolderError', why: 'can hold secrets' }),
    );
    expect(bench.spawned).toEqual([]);
    expect(bench.folders()).toEqual([]);
  });

  it('throws for a folder that holds too much, before anything is started', ({ bench }) => {
    const folder = picked(bench, { first: '' });
    for (let i = 0; i < 50_000; i++) linkSync(join(folder, 'first'), join(folder, String(i)));
    expect(() => bench.open({ folder })).toThrow('the folder holds too much');
    expect(bench.spawned).toEqual([]);
  });

  it('throws for a broken installation, after the folder was checked, and leaves no folder', ({
    bench,
  }) => {
    const assets = () => {
      throw new Error('engine.wasm is missing');
    };
    expect(() => bench.open({ assets })).toThrow('engine.wasm is missing');
    expect(() => bench.open({ assets, folder: join(bench.tmp, 'missing') })).toThrow(
      'the folder cannot be listed',
    );
    expect(bench.folders()).toEqual([]);
  });

  /** Nothing may be called during the start, and what the caller does before the end is harmless. */
  async function expectFailedStart(run: Run): Promise<void> {
    expect(run.ends).toEqual([]);
    run.session.send(TICK);
    run.session.list();
    await expectEnd(run, 'child ended');
    expect(run.dones).toEqual([]);
    run.session.send(TICK);
    run.session.end();
    expect(run.ends).toHaveLength(1);
  }

  it('ends once, later, when the program is not there', async ({ bench }) => {
    const run = bench.open({
      spawn: (_, args, options) => nodeSpawn('/nowhere/node', args, options),
    });
    await expectFailedStart(run);
  });

  it('ends once, later, when spawn itself throws', async ({ bench }) => {
    // A zero byte in an argument: refused by spawn on every system.
    const run = bench.open({ child: 'a\0b' });
    expect(bench.spawned).toEqual([]);
    await expectFailedStart(run);
  });

  it('ends once, later, when there is no place for a working folder', async ({ bench }) => {
    const run = bench.open({ tmp: join(bench.tmp, 'missing') });
    await expectFailedStart(run);
  });

  it('ends once, later, when no file handles are left', async ({ bench }) => {
    const got = await host(
      bench,
      `const held = [];
      try { for (;;) held.push(openSync('/dev/null')); } catch { /* none left */ }
      let returned = false;
      const session = start(IDLE, { onEnd: (why) => print('end ' + why + ' ' + returned) });
      session.send({ type: 'tick' });
      returned = true;
      for (const fd of held) closeSync(fd);
      print('stdin ' + typeof spawned[0].child.stdin);`,
      256,
    );
    expect(got).toMatchObject({ code: 0, err: '', out: 'stdin undefined\nend child ended true\n' });
    expect(bench.folders()).toEqual([]);
  });
});

describe('one message at a time', () => {
  it('writes the next message only when the one before is answered', async ({ bench }) => {
    // The child holds each answer back and says how much more input came meanwhile.
    const run = bench.open({
      child: raw(`let held = null;
        process.stdin.on('data', (d) => {
          acc = Buffer.concat([acc, d]);
          if (held !== null || acc.length < 5 || acc.length < 5 + acc.readUInt32LE(0)) return;
          const size = 5 + acc.readUInt32LE(0);
          const type = String.fromCharCode(acc[4]);
          held = setTimeout(() => {
            const more = acc.length - size;
            acc = Buffer.alloc(0);
            held = null;
            say(msg('D', type + more), DONE);
          }, 60);
        });`),
    });
    for (let id = 1; id <= 5; id++) run.session.send(key(id));
    await until('seven answers', () => run.dones.length === 7);
    expect(run.frames.map((f) => f.text)).toEqual(['W0', 'A0', 'E0', 'E0', 'E0', 'E0', 'E0']);
    expect(tagsOf(run)).toEqual(['module', 'load', 1, 2, 3, 4, 5]);
  });

  it('reads a file only when the turn of its answer comes', async ({ bench }) => {
    const folder = picked(bench, { 'a.txt': 'old', 'b.txt': 'old' });
    const run = bench.open({
      folder,
      code: `on(e => {
        if (e.type === 'tick') { ask('{"op":"read","i":0}'); ask('{"op":"read","i":1}'); }
        if (e.type === 'file') draw(e.i + e.text);
      });`,
      on: {
        onDone(_, tag) {
          if (tag !== 'tick') return;
          for (const name of ['a.txt', 'b.txt']) writeFileSync(join(folder, name), 'new');
        },
      },
    });
    run.session.send(TICK);
    await until('two files', () => run.frames.length === 2);
    const byIndex = [...run.frames.map((f) => f.text)].sort();
    // The first is read as its message is written, just before the callback; the second after it.
    expect(byIndex).toEqual(['0old', '1new']);
  });

  it('answers forty keys at once that read sixteen files each', async ({ bench }) => {
    const run = bench.open({
      folder: picked(bench, { 'a.txt': 'x' }),
      code: `let n = 0; on(e => {
        if (e.type === 'key') for (let i = 0; i < 16; i++) ask('{"op":"read","i":0}');
        if (e.type === 'file') draw(++n + '');
      });`,
    });
    for (let id = 0; id < 40; id++) run.session.send(key(id));
    await until('all files', () => run.frames.length === 640 || run.ends.length > 0);
    expect(run.ends).toEqual([]);
    expect(run.frames.at(-1)?.text).toBe('640');
  });
});

// Side by side, because they only wait: nothing here keeps a processor busy.
describe.concurrent('the time limit', () => {
  it('ends an app that does not answer an event within a second', async ({ bench }) => {
    const run = bench.open({ child: hostile('') });
    await ready(run);
    const start = performance.now();
    run.session.send(TICK);
    await expectEnd(run, 'deadline');
    expect(performance.now() - start).toBeGreaterThan(1000);
  });

  it('gives the app three seconds to load', async ({ bench }) => {
    let loading = 0;
    const run = bench.open({
      child: raw(`hear((type) => type === 'W' && say(DONE));`),
      on: { onDone: () => (loading = performance.now()) },
    });
    await expectEnd(run, 'deadline');
    expect(performance.now() - loading).toBeGreaterThan(2990);
    expect(tagsOf(run)).toEqual(['module']);
  });

  it('leaves an app alone that nobody asks anything', async ({ bench }) => {
    const run = bench.open({ child: raw('hear(() => say(DONE));') });
    run.session.send(TICK);
    await until('the answer', () => run.dones.length === 3);
    const answered = performance.now();
    await until('more than the limit', () => performance.now() - answered > 1300);
    expect(run.ends).toEqual([]);
  });

  it('counts from when a message is written, not from when it was sent', async ({ bench }) => {
    const run = bench.open({ child: hostile(`setTimeout(() => say(DONE), 500);`) });
    for (let id = 1; id <= 4; id++) run.session.send(key(id));
    await until('all keys', () => run.dones.length === 6 || run.ends.length > 0);
    expect(run.ends).toEqual([]);
  });

  it('is not stretched by an answer that drips in and never finishes', async ({ bench }) => {
    const run = bench.open({
      child: hostile(`say(msg('D', '', 60000)); setInterval(() => say('x'), 10);`),
    });
    await ready(run);
    run.session.send(TICK);
    await expectEnd(run, 'deadline');
    expect(run.frames).toEqual([]);
  });
});

// One after another: each stops this whole process for a while.
describe('a busy minitui', () => {
  /** Keeps minitui busy right after the second key was written, for longer than its limit of 1,000 ms. */
  async function busyAfterFirstKey(
    bench: Bench,
    app: { code: string } | { child: string },
    busyMs = 1300,
    frameMs = 0,
  ) {
    const run = bench.open({
      ...app,
      on: {
        onDone: (_, tag) => tag === 1 && block(busyMs),
        onFrame: (_, tag) => tag === 2 && block(frameMs),
      },
    });
    run.session.send(key(1));
    run.session.send(key(2));
    await until('both keys', () => run.dones.length === 4 || run.ends.length > 0);
    expect(run.ends).toEqual([]);
  }

  it('does not end a good app whose answer waited while minitui was busy', async ({ bench }) => {
    await busyAfterFirstKey(bench, { code: `on(() => draw('x'));` });
  });

  it('does not end a good app that needs a moment more after minitui was stopped for a while', async ({
    bench,
  }) => {
    // As after a computer slept: the time is over at once, and the child has not had it either.
    await busyAfterFirstKey(bench, {
      child: hostile(
        `if (body.includes('"id":2')) setTimeout(() => say(DONE), 1700); else say(DONE);`,
      ),
    });
  });

  it('still ends an app that never answers after such a stop', async ({ bench }) => {
    const run = bench.open({
      child: hostile(`if (!body.includes('"id":2')) say(DONE);`),
      on: { onDone: (_, tag) => tag === 1 && block(1300) },
    });
    run.session.send(key(1));
    run.session.send(key(2));
    const start = performance.now();
    await expectEnd(run, 'deadline');
    expect(performance.now() - start).toBeLessThan(5000);
  });

  // The child ends itself after five seconds. With all three given again it would do so first, and the
  // reason would no longer say that the app was stuck.
  it('is still the one that ends an app stuck at load, after such a stop', async ({ bench }) => {
    const run = bench.open({ code: `for (;;);`, on: { onDone: () => block(3100) } });
    await expectEnd(run, 'deadline');
    expect(tagsOf(run)).toEqual(['module']);
  });

  // Only just over the limit, so the time is not given again: these need the second look.
  const JUST_OVER = 1020;

  it('does not end it when that answer is larger than the pipe', async ({ bench }) => {
    const code = `on(() => {
      draw('z'.repeat(60000));
      for (let i = 0; i < 16; i++) ask('{"op":"read","i":0' + ' '.repeat(60000) + '}');
    });`;
    await busyAfterFirstKey(bench, { code }, JUST_OVER);
  });

  it('reads the pipe before the second look decides, when minitui was busy again', async ({
    bench,
  }) => {
    // The frame is read first and drawing it takes long; the done comes while it is being drawn.
    const answer = `if (body.includes('"id":2')) { say(msg('D', 'x')); setTimeout(() => say(DONE), 1200); }
      else say(DONE);`;
    await busyAfterFirstKey(bench, { child: hostile(answer) }, JUST_OVER, 600);
  });
});

describe('a child that is taken over', () => {
  const endsOnTick: readonly (readonly [string, string, EngineEnd])[] = [
    ['an unknown type', `say(msg('Z'));`, 'bad message'],
    ['a length of 4 GB', `say(msg('D', '', 0xffffffff));`, 'bad message'],
    ['a frame over 64 KB', `say(msg('D', 'x'.repeat(65537)), DONE);`, 'bad message'],
    ['a broken engine', `say(msg('X', 'reason'), DONE);`, 'module error'],
    [
      'a question too many for two events',
      `say(...Array(129).fill(msg('Q', '{}')), DONE);`,
      'too many questions',
    ],
    [
      'a flood of long questions',
      `const on = () => process.stdout.write(msg('Q', 'x'.repeat(60000)), on); on();`,
      'too much output',
    ],
    ['silence', ``, 'deadline'],
    ['a closed output', `closeSync(1); setInterval(() => {}, 1000);`, 'child ended'],
    ['its own exit', `process.exit(0);`, 'child ended'],
    ['its own exit, half a message sent', `writeSync(1, 'abc'); process.exit(0);`, 'child ended'],
    ['a broken engine and its exit', `writeSync(1, msg('X')); process.exit(1);`, 'module error'],
    ['a second done', `say(DONE, DONE);`, 'spoke when nobody asked'],
    ['a frame after the done', `say(DONE, msg('D', 'late'));`, 'spoke when nobody asked'],
    ['one byte after the done', `say(DONE, 'x');`, 'spoke when nobody asked'],
    ['an unknown type after the done', `say(DONE, msg('Z'));`, 'spoke when nobody asked'],
  ];
  it.for(endsOnTick)('ends on %s', async ([, onEvent, why], { bench }) => {
    const run = bench.open({ child: hostile(onEvent) });
    await ready(run);
    run.session.send(TICK);
    // One more waits, so that bytes sent too early would find a message to belong to.
    run.session.send(TICK);
    await expectEnd(run, why);
    expect(run.frames.every((f) => f.text !== 'late')).toBe(true);
    expect(run.dones).toHaveLength(2);
  });

  const idle: readonly (readonly [string, string])[] = [
    ['a whole answer', `say(msg('D', 'late'), DONE)`],
    ['half a message', `say('x')`],
    ['a flood', `say(Buffer.alloc(3000000))`],
  ];
  it.for(idle)('ends on %s when nobody asked', async ([, late], { bench }) => {
    const run = bench.open({ child: hostile('', `setTimeout(() => ${late}, 100);`) });
    await expectEnd(run, 'spoke when nobody asked');
    expect(run.frames).toEqual([]);
  });

  it('ends when its output closes while no message is with it', async ({ bench }) => {
    const run = bench.open({
      child: hostile('', `setTimeout(() => closeSync(1), 50); setInterval(() => {}, 1000);`),
    });
    await expectEnd(run, 'child ended');
  });

  it('may send a frame of exactly 64 KB', async ({ bench }) => {
    const run = bench.open({ child: hostile(`say(msg('D', 'x'.repeat(65536)), DONE);`) });
    run.session.send(TICK);
    await until('the answer', () => run.dones.length === 3 || run.ends.length > 0);
    expect(run.ends).toEqual([]);
    expect(run.frames.map((f) => f.text.length)).toEqual([65536]);
  });

  it('gets one frame drawn, and is ended, for 400,000 frames in one answer', async ({ bench }) => {
    const run = bench.open({
      child: hostile(
        `const many = Buffer.alloc(2000000); for (let i = 4; i < many.length; i += 5) many[i] = 68;
         say(many, DONE);`,
      ),
    });
    run.session.send(TICK);
    await expectEnd(run, 'bad message');
    expect(run.frames).toHaveLength(1);
  });

  it('is heard to its last byte when it leaves right after answering', async ({ bench }) => {
    const run = bench.open({
      child: hostile(`writeSync(1, Buffer.concat([msg('D', 'bye'), DONE])); process.exit(0);`),
    });
    await ready(run);
    run.session.send(TICK);
    block(200); // it is gone before its output is read
    await expectEnd(run, 'child ended');
    expect(run.frames.map((f) => f.text)).toEqual(['bye']);
    expect(run.dones).toHaveLength(3);
  });

  it('cannot hold the end back with a process of its own that keeps the output open', async ({
    bench,
  }) => {
    // Node refuses it such a process, so this one is started for it, by a shell in its place.
    const run = bench.open({
      spawn: (_, __, options) =>
        nodeSpawn('/bin/sh', ['-c', 'sleep 60 & echo $! >pid; exec sleep 60'], options),
    });
    const at = join(bench.tmp, bench.folders()[0] ?? '', 'pid');
    await until('its process', () => existsSync(at) && readFileSync(at, 'utf8').endsWith('\n'));
    const pid = Number(readFileSync(at, 'utf8'));
    try {
      run.session.end();
      await expectEnd(run, 'stopped');
    } finally {
      if (!gone(pid)) process.kill(pid, 'SIGKILL');
    }
  });
});

describe('a callback', () => {
  const GOOD = `on(() => draw('x')); draw('hi');`;

  it('may end the app from inside a frame, and hears nothing more but the end', async ({
    bench,
  }) => {
    const run: Run = bench.open({
      child: hostile(`say(msg('D', '1'), DONE, 'junk');`),
      on: { onFrame: () => run.session.end() },
    });
    run.session.send(TICK);
    await expectEnd(run, 'stopped');
    expect(run.frames.map((f) => f.text)).toEqual(['1']);
    expect(run.dones).toHaveLength(2);
  });

  it('may end the app from inside a done', async ({ bench }) => {
    const run: Run = bench.open({ code: GOOD, on: { onDone: () => run.session.end() } });
    await expectEnd(run, 'stopped');
    expect(tagsOf(run)).toEqual(['module']);
    expect(run.frames).toEqual([]);
  });

  it('may send from inside a frame and from inside a done', async ({ bench }) => {
    let sent = 0;
    const next = (): void => {
      if (sent < 6) run.session.send(key(++sent));
    };
    const run: Run = bench.open({
      code: GOOD,
      on: { onFrame: next, onDone: (_, tag) => tag !== 'module' && next() },
    });
    await until('six keys', () => run.dones.length === 8 || run.ends.length > 0);
    expect(run.ends).toEqual([]);
    expect(tagsOf(run)).toEqual(['module', 'load', 1, 2, 3, 4, 5, 6]);
  });

  it('may use the session after the end, and nothing happens', async ({ bench }) => {
    const refused = { type: 'tick', what: 1n } as const;
    const poke = (session: EngineSession): void => {
      session.send(TICK);
      session.send(refused);
      session.list();
      session.end();
    };
    const run: Run = bench.open({ code: GOOD, on: { onEnd: () => poke(run.session) } });
    await ready(run);
    // Between the kill and the close as well.
    bench.spawned[0]?.child.on('exit', () => poke(run.session));
    run.session.end();
    poke(run.session);
    await expectEnd(run, 'stopped');
    poke(run.session);
    expect(run.dones).toHaveLength(2);
    expect(run.ends).toHaveLength(1);
  });

  it('gets the error for an event that is no JSON at once, and the session goes on', async ({
    bench,
  }) => {
    const run = bench.open({ code: GOOD });
    const event = { type: 'tick', what: 1n } as const;
    const send = (): void => {
      run.session.send(event);
    };
    expect(send).toThrow(TypeError); // while the engine is still starting, and the event would wait
    await ready(run);
    expect(send).toThrow(TypeError);
    run.session.send(key(1));
    await until('the key', () => run.dones.length === 3);
    expect(tagsOf(run)).toEqual(['module', 'load', 1]);
  });

  it('hears the end when the working folder cannot be removed', async ({ bench, skip }) => {
    skip(process.getuid?.() === 0, 'root may remove everything');
    const run = bench.open({ code: GOOD });
    await ready(run);
    chmodSync(bench.tmp, 0o500);
    try {
      run.session.end();
      expect(await run.ended()).toBe('stopped');
      expect(bench.folders()).toHaveLength(1);
    } finally {
      chmodSync(bench.tmp, 0o700);
    }
  });

  it('gets the first reason, whoever ends the app after that', async ({ bench }) => {
    const run = bench.open({ child: hostile(`say(msg('Z'));`) });
    await ready(run);
    bench.spawned[0]?.child.on('exit', () => run.session.end());
    run.session.send(TICK);
    await expectEnd(run, 'bad message');
  });
});

describe('minitui itself', () => {
  it('leaves no process and no folder when it quits, and prints no warning for twelve sessions', async ({
    bench,
  }) => {
    const got = await host(
      bench,
      `for (let i = 0; i < 12; i++) start(SMALL);
      setTimeout(() => {
        print('folders ' + spawned.filter((s) => existsSync(s.options.cwd)).length);
        process.exit(3);
      }, 50);`,
    );
    expect(got).toMatchObject({ code: 3, err: '', left: [] });
    expect(got.out).toContain('folders 12');
    expect(bench.folders()).toEqual([]);
  });

  it('stops on a callback that throws, and still leaves nothing behind', async ({ bench }) => {
    const got = await host(
      bench,
      `start(IDLE, { onDone() { throw new Error('of the caller'); } });`,
    );
    expect(got.err).toContain('of the caller');
    expect(got).toMatchObject({ code: 1, left: [] });
    expect(got.out).toMatch(/^pid \d+\n$/);
    expect(bench.folders()).toEqual([]);
  });

  it('lives on when a child leaves with input still waiting', async ({ bench }) => {
    const child = raw(`hear((type) => {
      say(DONE);
      if (type === 'A') { process.stdin.pause(); setTimeout(() => process.exit(0), 300); }
    });`);
    const got = await host(
      bench,
      `const session = start(${JSON.stringify(child)}, {
        onDone: (_, tag) => tag === 'load' && session.send({ type: 'tick', pad: 'x'.repeat(5e6) }),
        onEnd: (why) => print('end ' + why),
      });`,
    );
    expect(got).toMatchObject({ code: 0, err: '', left: [] });
    expect(got.out).toContain('end child ended');
  });

  it('lives on when reading the output fails', async ({ bench }) => {
    const got = await host(
      bench,
      `start(IDLE, {
        onDone: (_, tag) => tag === 'load' && spawned[0].child.stdout.destroy(new Error('read failed')),
        onEnd: (why) => print('end ' + why),
      });`,
    );
    expect(got).toMatchObject({ code: 0, err: '', left: [] });
    expect(got.out).toContain('end child ended');
  });

  it('has nothing left to wait for once a session has ended', async ({ bench }) => {
    // A timer left over, or set by a message sent after the end, would keep minitui from stopping by itself.
    const got = await host(
      bench,
      `let from = 0;
      const onEnd = () => { from = performance.now(); };
      const waiting = start(IDLE, { onDone: () => waiting.end(), onEnd });
      const idle = start(IDLE, {
        onDone(_, tag) { if (tag === 'load') { idle.end(); idle.send({ type: 'tick' }); } },
        onEnd,
      });
      process.on('exit', () => print('waited ' + Math.round(performance.now() - from)));`,
    );
    expect(got).toMatchObject({ code: 0, err: '', left: [] });
    expect(Number(/waited (\d+)/.exec(got.out)?.[1])).toBeLessThan(900);
  });
});
