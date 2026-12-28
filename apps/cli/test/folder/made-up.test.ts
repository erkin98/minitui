import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FILE_KINDS, type FileKind, type FolderShape } from '@minitui/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDoor } from '../../src/folder/door.js';
import { madeUpFiles, makeFolder } from '../../src/folder/made-up.js';
import { shapeOf } from '../../src/folder/shape.js';

const MIXED: FolderShape = {
  types: { json: 3, csv: 2, jpg: 40, txt: 1, md: 1, html: 1, js: 1, py: 1, other: 1 },
  oldest: '2024-02',
  newest: '2025-11',
  bytes: 1_234_567,
};
const EMPTY: FolderShape = { types: {}, oldest: null, newest: null, bytes: 0 };
/** As many files as a folder may hold, and one of each kind among them. */
const CROWDED: FolderShape = {
  types: Object.fromEntries(FILE_KINDS.map((kind) => [kind, kind === 'jpg' ? 49_971 : 1])),
  oldest: '2020-01',
  newest: '2025-12',
  bytes: 90_000_000_001,
};

describe('madeUpFiles', () => {
  it.each([
    ['a mixed folder', MIXED],
    ['one file', { types: { csv: 1 }, oldest: '2025-02', newest: '2025-02', bytes: 7 }],
    ['fewer bytes than files', { ...MIXED, bytes: 5 }],
    ['an empty folder', EMPTY],
  ] satisfies [string, FolderShape][])(
    '%s: the shape of the files is the one given',
    (_, shape) => {
      expect(shapeOf(madeUpFiles(shape))).toEqual(shape);
    },
  );

  it('of 50,000 files 20,000 are made, each kind still among them, with the months and the size', () => {
    const files = madeUpFiles(CROWDED);
    expect(files).toHaveLength(20_000);
    const { types, ...rest } = shapeOf(files);
    expect(Object.keys(types).sort()).toEqual([...FILE_KINDS].sort());
    expect(rest).toEqual({ oldest: '2020-01', newest: '2025-12', bytes: 90_000_000_001 });
  });

  it('several kinds keep their proportion when files are left out', () => {
    const { types } = shapeOf(madeUpFiles({ ...MIXED, types: { jpg: 30_000, csv: 10_000 } }));
    expect(types).toEqual({ jpg: 15_000, csv: 5_000 });
  });

  it('every name is there once, and some have letters beyond Latin-1', () => {
    const names = madeUpFiles(CROWDED).map((file) => file.name);
    expect(new Set(names).size).toBe(names.length);
    const beyond = names.filter((name) => [...name].some((c) => (c.codePointAt(0) ?? 0) > 0xff));
    expect(beyond.length).toBeGreaterThan(9_000);
  });

  // An app that looks for files of the same size takes all of them for one group otherwise, and runs out of time.
  it('few files share a size, none is negative, and they add up for any count', () => {
    const sizes = madeUpFiles(CROWDED).map((file) => file.size);
    expect(new Set(sizes).size).toBeGreaterThan(9_000);
    const middle = CROWDED.bytes / sizes.length;
    expect(Math.min(...sizes)).toBeGreaterThan(0.49 * middle);
    expect(Math.max(...sizes)).toBeLessThan(1.51 * middle + sizes.length);
    for (const count of [1, 2, 3, 7, 100, 3_179, 3_576]) {
      for (const bytes of [0, 1, count - 1, 90_000_000_000]) {
        const files = madeUpFiles({ ...EMPTY, types: { jpg: count }, bytes });
        expect(Math.min(...files.map((file) => file.size))).toBeGreaterThanOrEqual(0);
        expect(files.reduce((sum, file) => sum + file.size, 0)).toBe(bytes);
      }
    }
  });

  it('the days of a month are spread over it', () => {
    const shape = { ...EMPTY, types: { jpg: 60 }, oldest: '2025-03', newest: '2025-03' };
    const days = madeUpFiles(shape).map((file) => new Date(file.time).getUTCDate());
    expect(new Set(days).size).toBe(28);
  });

  it('is the same each time, so that a trial can be repeated', () => {
    expect(madeUpFiles(MIXED)).toEqual(madeUpFiles(MIXED));
  });

  it('a folder whose files have no month is dated all the same', () => {
    const files = madeUpFiles({ ...MIXED, oldest: null, newest: null });
    expect(shapeOf(files)).toMatchObject({ oldest: '2025-01', newest: '2025-01' });
  });
});

describe('makeFolder', () => {
  // Everything is made in a temp folder of the test's own, so that a test that fails leaves nothing behind.
  let base: string;
  const NAME = process.platform === 'win32' ? 'TEMP' : 'TMPDIR';
  const before = process.env[NAME];
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'made-up-test-'));
    process.env[NAME] = base;
  });
  afterEach(() => {
    if (before === undefined) delete process.env[NAME];
    else process.env[NAME] = before;
    rmSync(base, { recursive: true, force: true });
  });

  it('on the disk an app may have it, and it has the shape that was given', () => {
    const { path } = makeFolder(MIXED);
    expect(openDoor(path, {})).toMatchObject({ kind: 'open', leftOut: 0, shape: MIXED });
  });

  it('a month before 1970 is on the disk as it was given', () => {
    const shape = { ...EMPTY, types: { txt: 3 }, oldest: '1969-11', newest: '2020-12', bytes: 30 };
    expect(openDoor(makeFolder(shape).path, {})).toMatchObject({ shape });
  });

  it('in the month that is not over no file is later than now', () => {
    const month = new Date().toISOString().slice(0, 7);
    const shape = { ...EMPTY, types: { jpg: 60 }, oldest: month, newest: month, bytes: 60_000 };
    const door = openDoor(makeFolder(shape).path, {});
    if (door.kind === 'refused') throw new Error(door.why);
    expect(door.shape).toEqual(shape);
    expect(Math.max(...door.files.map((file) => file.time))).toBeLessThanOrEqual(Date.now());
  });

  it('leaves no file open', (ctx) => {
    ctx.skip(process.platform !== 'linux', 'needs the /proc file system of Linux');
    const { path } = makeFolder(MIXED);
    const held = readdirSync('/proc/self/fd').flatMap((fd) => {
      try {
        return [readlinkSync(`/proc/self/fd/${fd}`)];
      } catch {
        return []; // the one that listed the folder is closed by now
      }
    });
    expect(held.filter((target) => target.startsWith(path))).toEqual([]);
  });

  it('only the person can open the folder and the files', (ctx) => {
    ctx.skip(process.platform === 'win32', 'Windows has no such modes');
    const { path } = makeFolder(MIXED);
    expect(statSync(path).mode & 0o777).toBe(0o700);
    for (const name of readdirSync(path)) {
      expect(statSync(join(path, name)).mode & 0o777).toBe(0o600);
    }
  });

  it('a text can be read as what its ending says', () => {
    const { path } = makeFolder(MIXED);
    const textOf = (kind: FileKind): string => {
      const name = readdirSync(path).find((n) => n.endsWith(`.${kind}`));
      if (name === undefined) throw new Error(`no ${kind} file`);
      return readFileSync(join(path, name)).subarray(0, 4096).toString('utf8');
    };
    expect(JSON.parse(textOf('json'))).toEqual({ made: 'up' });
    const [head, ...rows] = textOf('csv').split('\n').slice(0, -1);
    expect(head).toBe('date,name,amount');
    expect(rows.length).toBeGreaterThan(50);
    for (const row of rows) expect(row).toMatch(/^2025-01-\d\d,made up \d+,\d+\.50$/);
    for (const kind of ['txt', 'md', 'html', 'js', 'py'] as const) {
      expect(textOf(kind)).toContain('made up line 50');
      expect(textOf(kind)).not.toContain('\0');
    }
  });

  it('files that are large take no room', (ctx) => {
    ctx.skip(process.platform !== 'linux', 'other systems may give a file its full size');
    const { path } = makeFolder({ ...EMPTY, types: { mp4: 2, csv: 1 }, bytes: 30_000_000_000 });
    const files = readdirSync(path).map((name) => statSync(join(path, name)));
    expect(files.reduce((sum, file) => sum + file.size, 0)).toBe(30_000_000_000);
    expect(files.reduce((sum, file) => sum + file.blocks * 512, 0)).toBeLessThan(200_000);
  });

  it('remove takes it away, and again does no harm', () => {
    const folder = makeFolder(MIXED);
    folder.remove();
    expect(existsSync(folder.path)).toBe(false);
    expect(() => {
      folder.remove();
    }).not.toThrow();
    expect(readdirSync(base)).toEqual([]);
  });

  it('one that cannot be finished throws and leaves nothing', () => {
    // The first file gets 2 bytes; the second would get 8.5, which Node refuses on every system.
    const shape = { ...EMPTY, types: { txt: 1, mp4: 1 }, bytes: 10.5 };
    expect(madeUpFiles(shape).map((file) => file.size)).toEqual([2, 8.5]);
    expect(() => makeFolder(shape)).toThrow();
    expect(readdirSync(base)).toEqual([]);
  });
});
