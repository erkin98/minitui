import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it as base } from 'vitest';
import type { EngineEnd } from '../../src/exec/engine/contract.js';
import { Bench, gone, host, until, type Run } from '../exec/engine/session-doubles.js';

// Apps that eat time or memory, through the real session, child and engine. Several keep a processor core
// busy until the limit ends them, so nothing here runs side by side.

const it = base.extend<{ bench: Bench }>({
  bench: async ({ task: _ }, use) => {
    const bench = new Bench();
    await use(bench);
    await bench.close();
  },
});

const HOG = readFileSync(
  fileURLToPath(new URL('../fixtures/engine/hog.js', import.meta.url)),
  'utf8',
);
const ATTACKS = [...HOG.matchAll(/^ {2}(\w+)\(\) \{/gm)].map((m) => m[1] ?? '');

/** Run on for ever, or for minutes. */
const ENDLESS = ['loop', 'generator', 'regex', 'regex2', 'sparse', 'finalize', 'drawflood'];
/** Break the engine itself. */
const BREAKING = ['deepjson', 'deepstr', 'deepcode'];
/** Give an answer: a value, an error of the language, or "out of memory". A slow machine may end them first. */
const ANSWERED = ATTACKS.filter((a) => !ENDLESS.includes(a) && !BREAKING.includes(a));

async function loaded(bench: Bench): Promise<Run> {
  const run = bench.open({ code: HOG, folder: folderOf(bench) });
  await until('the app', () => run.dones.length === 2 || run.ends.length > 0);
  expect(run.frames[0]?.text).toMatch(/^hog ready /);
  return run;
}

function folderOf(bench: Bench): string {
  const dir = join(bench.tmp, 'picked');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'a.txt'), 'text');
  return dir;
}

/**
 * What came of one attack: the frame the app drew for it, or why it was ended. Told apart by its own number,
 * because the answers of files an earlier attack asked for may still be coming in.
 */
async function outcome(run: Run, what: string): Promise<{ drew?: string; end?: EngineEnd }> {
  const id = run.dones.length;
  const event = { type: 'key', key: 'a', id, what } as const;
  run.session.send(event);
  await until(what, () => run.dones.some((d) => d.tag === id) || run.ends.length > 0);
  const drew = run.frames.find((f) => f.tag === id)?.text;
  const end = run.ends[0];
  return { ...(drew === undefined ? {} : { drew }), ...(end === undefined ? {} : { end }) };
}

function expectGone(run: Run): void {
  const pid = run.bench.spawned.at(-1)?.child.pid;
  expect(pid !== undefined && gone(pid)).toBe(true);
  expect(run.bench.folders()).toEqual([]);
}

describe('an app that eats time or memory', () => {
  it('there are 28 ways, and each is in one group', () => {
    expect(ATTACKS).toHaveLength(28);
    expect(ATTACKS).toEqual(expect.arrayContaining([...ENDLESS, ...BREAKING]));
    expect(ANSWERED).toHaveLength(18);
  });

  it.for(ENDLESS)('%s is ended by the time limit', async (what, { bench }) => {
    const run = await loaded(bench);
    expect(await outcome(run, what)).toEqual({ end: 'deadline' });
    expectGone(run);
  });

  it('an endless loop at load is ended too', async ({ bench }) => {
    const run = bench.open({ code: `draw('never sent'); for (;;);` });
    expect(await run.ended()).toBe('deadline');
    expect(run.frames).toEqual([]);
    expectGone(run);
  });

  it.for(BREAKING)('%s breaks the engine, which is not used again', async (what, { bench }) => {
    const run = await loaded(bench);
    const { drew, end } = await outcome(run, what);
    expect(drew).toBeUndefined();
    expect(['module error', 'deadline']).toContain(end);
    expectGone(run);
  });

  // One app for as long as it lasts: a new one only after an end, or when its memory is full.
  it('all the others come to an end by themselves', async ({ bench }) => {
    let run = await loaded(bench);
    for (const what of ANSWERED) {
      const { drew, end } = await outcome(run, what);
      if (end === undefined) expect(drew).toMatch(/^(\w+ (returned|threw) |app error: )/);
      else expect([what, end]).toEqual([what, 'deadline']);
      if (end === undefined && !drew?.startsWith('app error')) continue;
      run.session.end();
      await run.ended();
      expectGone(run);
      run = await loaded(bench);
    }
  }, 60_000);
});

describe('memory', () => {
  // Two limits hold this, 40 MB for the app's own data and 64 for the module as a whole, and either is
  // enough: this goes red when both are gone. The module's own is tested with the engine's files.
  it('an app may use 30 MB and not 45, and goes on after it was refused', async ({ bench }) => {
    const run = bench.open({
      code: `on((e) => { const kept = new Uint8Array(Number(e.key) * 2 ** 20); draw('has ' + kept.length / 2 ** 20); });`,
    });
    for (const [id, key] of ['30', '45', '30'].entries())
      run.session.send({ type: 'key', key, id });
    await until('three answers', () => run.dones.length === 5 || run.ends.length > 0);
    expect(run.frames.map((f) => f.text)).toEqual([
      'has 30',
      'app error: InternalError: out of memory',
      'has 30',
    ]);
  });
});

describe('questions', () => {
  it('a good app may read sixteen files on each of ten ticks', async ({ bench }) => {
    const run = bench.open({
      folder: folderOf(bench),
      code: `let n = 0; on((e) => {
        if (e.type === 'tick') for (let i = 0; i < 16; i++) ask('{"op":"read","i":0}');
        if (e.type === 'file') draw(String(++n));
      });`,
    });
    for (let i = 0; i < 10; i++) run.session.send({ type: 'tick' });
    await until('all files', () => run.frames.length === 160 || run.ends.length > 0);
    expect(run.ends).toEqual([]);
  });

  it('an endless chain of questions ends', async ({ bench }) => {
    const run = bench.open({
      folder: folderOf(bench),
      code: `on(() => { ask('{"op":"read","i":0}'); draw('asked'); });`,
    });
    await until('the app', () => run.dones.length === 2);
    run.session.send({ type: 'tick' });
    expect(await run.ended()).toBe('too many questions');
    // The tick, and the 64 files it was allowed.
    expect(run.frames).toHaveLength(65);
  });
});

describe('when minitui is killed while its app is stuck', () => {
  const FILES = new URL('../../engine/', import.meta.url).href;
  const program = (limit: string): string => `
    import { readFileSync } from 'node:fs';
    const read = (name) => readFileSync(new URL(name, ${JSON.stringify(FILES)}));
    const child = read('child.mjs').toString('utf8')
      .replace('const LIMIT_MS = 5000;', ${JSON.stringify(limit)});
    const session = startWith({
      spawn: (c, a, o) => { const p = spawn(c, a, o); print('pid ' + p.pid); return p; },
      assets: () => ({ engine: read('engine.wasm'), child }),
    })({ code: "on(() => { for (;;); }); draw('up');", folder: null }, {
      onFrame() {
        session.send({ type: 'tick' });
        setTimeout(() => process.kill(process.pid, 'SIGKILL'), 200);
      },
      onDone() {},
      onEnd() { print('ended'); },
    });`;

  it('the closed process ends by itself', async ({ bench }) => {
    const got = await host(bench, program('const LIMIT_MS = 1000;'));
    expect(got.out).toMatch(/^pid \d+\n$/);
    expect(got.left).toEqual([]);
  });

  it('it is its own limit that ends it: with a long one it lives on', async ({ bench }) => {
    const got = await host(bench, program('const LIMIT_MS = 60000;'));
    expect(got.out).toMatch(/^pid \d+\n$/);
    expect(got.left).toHaveLength(1);
  });
});
