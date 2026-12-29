import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { afterAll, describe, it, expect } from 'vitest';
import { createAppStore, type AppStore, type Kept } from '../../src/apps/store.js';
import {
  FIRST,
  VersionNoSchema,
  changeOf,
  linesOf,
  named,
  newest,
  type KeptApp,
  type Written,
} from '../../src/apps/version.js';
import type { Job } from '../support/save-apps.js';

const base = mkdtempSync(join(tmpdir(), 'minitui-apps-'));
afterAll(() => {
  rmSync(base, { recursive: true });
});
const KEY = 'odd-key-42';
const no = (v: number) => VersionNoSchema.parse(v);

const written = (code: string, over: Partial<Written> = {}): Written => ({
  code,
  guessed: 'a guess',
  prompt: 'PROMPT-sized.md',
  promptHash: 'abc',
  model: 'claude-sonnet-5-5',
  folder: null,
  ...over,
});
function freshStore(hideKey = (text: string) => text.replaceAll(KEY, '[hidden]')) {
  const root = join(mkdtempSync(join(base, 'one-')), 'apps');
  let time = Date.parse('2026-12-24T10:00:00Z');
  const store = createAppStore({ root, hideKey, now: () => new Date((time += 1000)) });
  return { root, store };
}
function appOf(kept: Kept): KeptApp {
  if (kept.kind !== 'kept') throw new Error(kept.why);
  return kept.app;
}
const ask = (store: AppStore, app: KeptApp, line: string, at = newest(app).v) =>
  store.change({
    app,
    change: changeOf({ app, at, notBuilt: [], line }),
    written: written(line),
  });
/** An app `p` with this many versions; the code of the first is `one`, that of each other its line. */
async function appWith(count: number) {
  const { root, store } = freshStore();
  let app = appOf(await store.keep({ problem: 'p', written: written('one') }));
  for (let v = 2; v <= count; v += 1) app = appOf(await ask(store, app, `line ${String(v)}`));
  return { root, store, app, dir: join(root, 'p') };
}
function rewrite(file: string, from: string, to: string): void {
  const text = readFileSync(file, 'utf8');
  if (!text.includes(from)) throw new Error(`${from} is not in ${file}`);
  writeFileSync(
    file,
    text.replace(from, () => to),
  );
}
/** All files under a folder, with what they hold. */
const filesOf = (dir: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((file) => [file.slice(dir.length + 1), readFileSync(file, 'utf8')]),
  );
const isEmptyFact = { kind: 'not-kept', why: 'something a version needs is empty' };
const isChanged = { kind: 'not-kept', why: 'its folder was changed since it was opened' };

describe('keeping an app', () => {
  it('makes a folder with its name, and another one when the same words come again', async () => {
    const { root, store } = freshStore();
    const one = appOf(await store.keep({ problem: 'Tip calculator', written: written('1') }));
    const two = appOf(await store.keep({ problem: 'tip calculator!', written: written('2') }));
    expect([one.name, two.name]).toEqual(['tip-calculator', 'tip-calculator-2']);
    expect(await store.open(one.name)).toEqual({ kind: 'open', app: one, at: 1, code: '1' });
    expect(await store.open(two.name)).toEqual({ kind: 'open', app: two, at: 1, code: '2' });
    expect(readdirSync(join(root, one.name)).sort()).toEqual(['v1.js', 'v1.json']);
  });

  it('stores what is known of the first version', async () => {
    const { root, store } = freshStore();
    await store.keep({ problem: 'Tip calculator', written: written('1', { folder: '/data' }) });
    const file = join(root, 'tip-calculator', 'v1.json');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      v: 1,
      problem: 'Tip calculator',
      guessed: 'a guess',
      prompt: 'PROMPT-sized.md',
      promptHash: 'abc',
      model: 'claude-sonnet-5-5',
      folder: '/data',
      date: '2026-12-24T10:00:01.000Z',
    });
  });

  it("leaves the person's own key out of every file and name", async () => {
    const { root, store } = freshStore();
    const key = { guessed: `for ${KEY}` };
    const app = appOf(await store.keep({ problem: `log in ${KEY}`, written: written('a', key) }));
    const change = changeOf({ app, at: FIRST, notBuilt: [`not ${KEY}`], line: `use ${KEY}` });
    const next = appOf(await store.change({ app, change, written: written('b', key) }));
    expect(next.name).toBe('log-in-hidden');
    expect(linesOf(next, no(2))).toEqual(['not [hidden]', 'use [hidden]']);
    expect(JSON.stringify(filesOf(root))).not.toContain(KEY);
  });

  it.skipIf(process.platform === 'win32')('makes what only the person can open', async () => {
    const { root, dir } = await appWith(1);
    const paths = [root, dir, join(dir, 'v1.js'), join(dir, 'v1.json')];
    const modes = paths.map((path) => statSync(path).mode & 0o777);
    expect(modes).toEqual([0o700, 0o700, 0o600, 0o600]);
  });

  it('writes nothing when a fact is missing', async () => {
    const { root, store } = freshStore();
    expect(await store.keep({ problem: '', written: written('a') })).toEqual(isEmptyFact);
    const unnamed = written('a', { model: '' });
    expect(await store.keep({ problem: 'p', written: unnamed })).toEqual(isEmptyFact);
    expect(existsSync(root)).toBe(false);
  });
});

describe('changing an app', () => {
  it('stores only what was asked for, on the version it was typed on', async () => {
    const { store, app, dir } = await appWith(2);
    const three = appOf(await ask(store, app, 'dark', FIRST));
    const four = appOf(await ask(store, three, 'bigger', no(2)));
    const stored = ['v2.json', 'v3.json', 'v4.json'].map((file): unknown =>
      JSON.parse(readFileSync(join(dir, file), 'utf8')),
    );
    expect(stored).toMatchObject([
      { v: 2, from: 1, lines: ['line 2'] },
      { v: 3, from: 1, lines: ['dark'] },
      { v: 4, from: 2, lines: ['bigger'] },
    ]);
    expect(linesOf(four, no(4))).toEqual(['line 2', 'bigger']);
  });

  it('keeps the model, the guess and the folder of each version', async () => {
    const { store, app } = await appWith(1);
    const change = changeOf({ app, at: FIRST, notBuilt: [], line: 'x' });
    const other = { model: 'another', guessed: 'better', folder: '/data' };
    await store.change({ app, change, written: written('b', other) });
    expect(await store.open('p')).toMatchObject({
      app: { versions: [{ model: 'claude-sonnet-5-5', guessed: 'a guess', folder: null }, other] },
    });
  });

  it('gives back what the disk holds, also what another window saved', async () => {
    const { store, app } = await appWith(1);
    await ask(store, app, 'the other window');
    const mine = appOf(await ask(store, app, 'mine'));
    expect(mine.versions.map(({ v }) => v)).toEqual([1, 2, 3]);
    expect(await store.open('p')).toEqual({ kind: 'open', app: mine, at: 3, code: 'mine' });
  });

  it('leaves nothing beside the versions in the folder', async () => {
    const { dir } = await appWith(2);
    expect(readdirSync(dir).sort()).toEqual(['v1.js', 'v1.json', 'v2.js', 'v2.json']);
  });

  it('writes nothing for an empty line, or for a version that is not there', async () => {
    const { store, app, dir } = await appWith(1);
    const before = filesOf(dir);
    expect(await ask(store, app, '')).toEqual(isEmptyFact);
    expect(await ask(store, app, 'x', no(7))).toEqual({
      kind: 'not-kept',
      why: 'the version it starts from is missing',
    });
    expect(filesOf(dir)).toEqual(before);
  });
});

describe('opening an app', () => {
  it('gives the newest of many versions, or the one asked for, and writes nothing', async () => {
    const { store, root } = await appWith(12);
    const before = filesOf(root);
    expect(await store.open('p')).toMatchObject({ kind: 'open', at: 12, code: 'line 12' });
    expect(await store.open('p', no(2))).toMatchObject({ kind: 'open', at: 2, code: 'line 2' });
    expect(await store.open('p', no(13))).toEqual({ kind: 'none' });
    expect((await store.list()).apps).toHaveLength(1);
    expect(filesOf(root)).toEqual(before);
  });

  it('finds nothing at a path, nor at a name that is not there', async () => {
    const { store, dir } = await appWith(1);
    const long = 'p'.repeat(300); // longer than a folder's name can be
    for (const name of ['../apps/p', 'x/../p', './p', dir, '', '.', '..', 'q', long]) {
      expect([name, await store.open(name)]).toEqual([name, { kind: 'none' }]);
    }
  });

  it('reads a version of a later prompt, with a field it does not know', async () => {
    const { store, dir } = await appWith(2);
    const from = '"prompt": "PROMPT-sized.md"';
    rewrite(join(dir, 'v2.json'), from, '"prompt": "PROMPT-later.md", "stars": 5');
    expect(await store.open('p')).toMatchObject({ kind: 'open', at: 2 });
  });

  it('reads a file that an editor gave a mark at its start and other line ends', async () => {
    const { store, dir } = await appWith(1);
    const file = join(dir, 'v1.json');
    writeFileSync(file, `\uFEFF${readFileSync(file, 'utf8').replaceAll('\n', '\r\n')}`);
    expect(await store.open('p')).toMatchObject({ kind: 'open', at: 1 });
  });
});

describe('what a save that was cut off leaves behind', () => {
  it('is no app and no version, and is not written over', async () => {
    const { store, root, app, dir } = await appWith(1);
    mkdirSync(join(root, 'empty'));
    mkdirSync(join(root, 'only-code'));
    writeFileSync(join(root, 'only-code', 'v1.js'), 'half');
    writeFileSync(join(dir, 'v2.js'), 'half');
    writeFileSync(join(dir, '.tmp-1'), 'ha');
    expect(await store.list()).toEqual({ apps: [app], broken: [] });
    expect(await store.open('only-code')).toEqual({ kind: 'none' });
    expect(newest(appOf(await ask(store, app, 'x'))).v).toBe(3);
    expect(readFileSync(join(dir, 'v2.js'), 'utf8')).toBe('half');
    expect(await store.open('p')).toMatchObject({ kind: 'open', at: 3, code: 'x' });
  });
});

describe('files changed by hand', () => {
  const second = (dir: string): string => join(dir, 'v2.json');
  it.each<[string, (dir: string) => void, string]>([
    [
      'the first facts are gone',
      (dir) => {
        unlinkSync(join(dir, 'v1.json'));
      },
      'v1.json is missing',
    ],
    [
      'the facts between two versions are gone',
      (dir) => {
        unlinkSync(second(dir));
      },
      'v2.json is missing',
    ],
    [
      'half a file',
      (dir) => {
        writeFileSync(second(dir), '{ "v": 2, "from"');
      },
      'v2.json is damaged',
    ],
    [
      'another number in the file',
      (dir) => {
        rewrite(second(dir), '"v": 2', '"v": 7');
      },
      'v2.json is damaged',
    ],
    [
      'a version made from itself',
      (dir) => {
        rewrite(second(dir), '"from": 1', '"from": 2');
      },
      'v2.json is damaged',
    ],
    [
      'a folder in the place of a file',
      (dir) => {
        unlinkSync(second(dir));
        mkdirSync(second(dir));
      },
      'v2.json cannot be read',
    ],
  ])('damage an app and leave the others alone: %s', async (_name, spoil, why) => {
    const { store, app, dir } = await appWith(3);
    const other = appOf(await store.keep({ problem: 'q', written: written('q') }));
    spoil(dir);
    expect(await store.open('p')).toEqual({ kind: 'broken', why });
    expect(await store.list()).toEqual({ apps: [other], broken: [{ name: 'p', why }] });
    expect(await ask(store, app, 'x')).toEqual({ kind: 'not-kept', why });
  });

  it('take away the newest version with its facts, and an app with its only ones', async () => {
    const { store, dir } = await appWith(2);
    unlinkSync(join(dir, 'v2.json'));
    expect(await store.open('p')).toMatchObject({ kind: 'open', at: 1, code: 'one' });
    unlinkSync(join(dir, 'v1.json'));
    expect(await store.open('p')).toEqual({ kind: 'none' });
    expect(await store.list()).toEqual({ apps: [], broken: [] });
  });

  it('close one version when its code is gone, and no other code takes its place', async () => {
    const { store, app, dir } = await appWith(1);
    await ask(store, app, 'the other window');
    unlinkSync(join(dir, 'v2.js'));
    expect(newest(appOf(await ask(store, app, 'mine'))).v).toBe(3);
    expect(await store.open('p')).toMatchObject({ kind: 'open', at: 3, code: 'mine' });
    expect(await store.open('p', no(2))).toEqual({ kind: 'broken', why: 'v2.js is missing' });
  });

  it.each([1, 2])('put no change into another app of that name (%i versions)', async (count) => {
    const { store, app, dir } = await appWith(count);
    rmSync(dir, { recursive: true });
    expect(await ask(store, app, 'late')).toEqual(isChanged);
    expect(existsSync(dir)).toBe(false);
    const other = appOf(await store.keep({ problem: 'P!', written: written('new') }));
    expect(other.name).toBe('p');
    expect(await ask(store, app, 'late')).toEqual(isChanged);
    expect(await store.open('p')).toEqual({ kind: 'open', app: other, at: 1, code: 'new' });
  });

  it('stop a change when a text was rewritten since the app was opened', async () => {
    const { store, app, dir } = await appWith(2);
    rewrite(join(dir, 'v1.json'), '"problem": "p"', '"problem": "another"');
    expect(await ask(store, app, 'x')).toEqual(isChanged);
  });

  it('can give an app another name, a copy, or a link to its folder', async () => {
    const { store, root, dir } = await appWith(2);
    const elsewhere = join(root, '..', 'elsewhere');
    cpSync(dir, elsewhere, { recursive: true });
    cpSync(dir, join(root, 'p (copy)'), { recursive: true });
    symlinkSync(elsewhere, join(root, 'linked'));
    symlinkSync(join(elsewhere, 'v1.js'), join(root, 'to-a-file'));
    symlinkSync(join(root, 'gone'), join(root, 'to-nothing'));
    renameSync(dir, join(root, 'My App'));
    const { apps, broken } = await store.list();
    expect(apps.map(({ name }) => name).sort()).toEqual(['My App', 'linked', 'p (copy)']);
    expect(broken).toEqual([]);
    for (const { name } of apps) {
      expect(await store.open(name)).toMatchObject({ kind: 'open', at: 2 });
    }
  });

  it('can give a folder a name that cannot be shown, and the list says so', async () => {
    const { store, root, dir, app } = await appWith(1);
    cpSync(dir, join(root, 'x\u202Ey'), { recursive: true });
    cpSync(dir, join(root, '.hidden'), { recursive: true });
    mkdirSync(join(root, 'no app\u202E'));
    expect(await store.list()).toEqual({
      apps: [app],
      broken: [{ name: null, why: 'its folder has a name minitui cannot use' }],
    });
  });
});

describe('the list', () => {
  it('is empty at first, then has the app that was changed last at the top', async () => {
    const { store, root } = freshStore();
    expect(await store.list()).toEqual({ apps: [], broken: [] });
    const a = appOf(await store.keep({ problem: 'a', written: written('a') }));
    await store.keep({ problem: 'b', written: written('b') });
    await store.keep({ problem: 'c', written: written('c') });
    await ask(store, a, 'x');
    writeFileSync(join(root, 'a file'), '');
    const { apps, broken } = await store.list();
    expect(apps.map(({ name }) => name)).toEqual(['a', 'c', 'b']);
    expect(broken).toEqual([]);
  });

  it('has the damaged apps too, so that the name of one does not mean another', async () => {
    const { store, dir } = await appWith(1);
    await store.keep({ problem: 'p for a bar', written: written('x') });
    writeFileSync(join(dir, 'v1.json'), '');
    const { apps, broken } = await store.list();
    const names = [...apps, ...broken].flatMap(({ name }) => name ?? []);
    expect(named(names, 'p')).toEqual(['p']);
    expect(await store.open('p')).toEqual({ kind: 'broken', why: 'v1.json is damaged' });
  });
});

describe('when the disk or the caller fails', () => {
  const canOpenAll = process.platform === 'win32' || process.getuid?.() === 0;

  it.skipIf(canOpenAll)('says why nothing was kept, and leaves nothing half done', async () => {
    const { store, root, app, dir } = await appWith(1);
    const before = filesOf(root);
    const refused = { kind: 'not-kept', why: 'EACCES' };
    chmodSync(dir, 0o500);
    chmodSync(root, 0o500);
    try {
      expect(await store.keep({ problem: 'q', written: written('q') })).toEqual(refused);
      expect(await ask(store, app, 'x')).toEqual(refused);
    } finally {
      chmodSync(root, 0o700);
      chmodSync(dir, 0o700);
    }
    expect(filesOf(root)).toEqual(before);
  });

  it.skipIf(canOpenAll)('gives no empty list when the apps cannot be read', async () => {
    const { store, root } = await appWith(1);
    chmodSync(root, 0o000);
    try {
      await expect(store.list()).rejects.toThrow('EACCES');
      expect(await store.open('p')).toEqual({ kind: 'broken', why: 'EACCES' });
    } finally {
      chmodSync(root, 0o700);
    }
  });

  it('keeps nothing when the key cannot be hidden, and does not reject', async () => {
    const { store, root } = freshStore(() => {
      throw new Error(`no pattern for ${KEY}`);
    });
    expect(await store.keep({ problem: 'p', written: written('a') })).toEqual({
      kind: 'not-kept',
      why: 'an unknown error',
    });
    expect(existsSync(root)).toBe(false);
  });
});

/** Starts these windows as threads, lets them go at the same moment, and gives how each ended. */
async function windows(jobs: readonly Omit<Job, 'gate'>[]): Promise<readonly unknown[]> {
  const gate = new SharedArrayBuffer(4);
  const file = fileURLToPath(new URL('../support/save-apps.ts', import.meta.url));
  // The way tsx loads a TypeScript file in a thread on Node 22 as well.
  const execArgv = ['--require', 'tsx/cjs'];
  const threads = jobs.map((job) => {
    const thread = new Worker(`require(${JSON.stringify(file)})`, {
      eval: true,
      execArgv,
      workerData: { ...job, gate },
    });
    const online = new Promise((resolve) => thread.once('online', resolve));
    const end = new Promise<unknown>((resolve) => {
      thread.once('error', resolve);
      thread.once('exit', resolve);
    });
    return { online, end };
  });
  await Promise.all(threads.map(({ online }) => online));
  Atomics.store(new Int32Array(gate), 0, 1);
  Atomics.notify(new Int32Array(gate), 0);
  return Promise.all(threads.map(({ end }) => end));
}

describe('two windows at once', () => {
  const both = (root: string, save: Job['save'], count: number) =>
    windows(['A', 'B'].map((tag) => ({ root, save, tag, count, endAfter: null })));

  it('lose no version, and each has its own code', async () => {
    const { store, root, dir } = await appWith(1);
    expect(await both(root, 'changes', 50)).toEqual([0, 0]);
    const opened = await store.open('p');
    if (opened.kind !== 'open') throw new Error(opened.kind);
    const [, ...later] = opened.app.versions;
    expect(later).toHaveLength(100);
    for (const { v, lines } of later) {
      expect([readFileSync(join(dir, `v${String(v)}.js`), 'utf8')]).toEqual(lines);
    }
  });

  it('never share a folder, however many apps have the same words', async () => {
    const { store, root } = await appWith(1);
    expect(await both(root, 'apps', 20)).toEqual([0, 0]);
    const { apps, broken } = await store.list();
    expect(broken).toEqual([]);
    expect(apps.map(({ versions }) => versions.length)).toEqual(Array(41).fill(1));
    const codes = apps.map(({ name }) => readFileSync(join(root, name, 'v1.js'), 'utf8'));
    expect(new Set(codes).size).toBe(41);
  });
});

describe('a window that ends in the middle of a save', () => {
  // A change flushes its folder after the code and after the facts. A first save flushes two folders above it before.
  it.each([
    ['changes', 1, 1],
    ['changes', 2, 2],
    ['apps', 1, 1],
    ['apps', 2, 1],
    ['apps', 3, 1],
    ['apps', 4, 2],
  ] as const)('damages nothing: %s, after flush %i', async (save, endAfter, count) => {
    const { store, root, app } = await appWith(1);
    expect(await windows([{ root, save, count: 1, tag: 'x', endAfter }])).toEqual([9]);
    const { apps, broken } = await store.list();
    expect(broken).toEqual([]);
    expect(apps.flatMap(({ versions }) => versions)).toHaveLength(count);
    for (const { name, versions } of apps) {
      for (const { v } of versions) {
        expect(await store.open(name, v)).toMatchObject({ kind: 'open', at: v });
      }
    }
    await ask(store, app, 'after');
    expect(await store.open('p')).toMatchObject({ kind: 'open', code: 'after' });
  });
});
