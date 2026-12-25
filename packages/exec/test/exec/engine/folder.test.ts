import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, type TestContext } from 'vitest';
import { EngineFolderError } from '../../../src/errors.js';
import { openFolder, type FileAnswer, type Folder } from '../../../src/exec/engine/folder.js';

const BAIT = 'BAIT';
const isRoot = process.getuid?.() === 0;
const ROOT = 'root may read everything, so a permission cannot stop it';
const PROC = 'needs the /proc file system of Linux';

let base: string; // everything a test makes is under it
let dir: string; // the picked folder

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'folder-')));
  dir = join(base, 'picked');
  mkdirSync(dir);
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const put = (name: string, text = name): void => {
  writeFileSync(join(dir, name), text);
};
const names = (folder: Folder): string[] => folder.files.map((f) => f.name).sort();
const readNamed = (folder: Folder, name: string): FileAnswer =>
  folder.read(folder.files.findIndex((f) => f.name === name));
const failed = (i: number): FileAnswer => ({ type: 'file', i, text: '', failed: true });

/** Makes a named pipe, or skips the test where the command for it is missing. */
function pipe(at: string, ctx: TestContext): void {
  try {
    execFileSync('mkfifo', [at]);
  } catch (err) {
    ctx.skip(
      err instanceof Error && 'code' in err && err.code === 'ENOENT',
      'the mkfifo command is missing',
    );
    throw err;
  }
}

/** `caf` and one Latin-1 byte: not UTF-8, and decoded it becomes `caf\ufffd`, which is another name. */
const latin1In = (parent: string): Buffer =>
  Buffer.concat([Buffer.from(`${parent}/caf`), Buffer.from([0xe9])]);

/** Makes something under such a name, or skips the test on a system whose disks may refuse it. */
function orSkip(make: () => void, ctx: TestContext): void {
  try {
    make();
  } catch (err) {
    ctx.skip(process.platform !== 'linux', 'this disk takes only names that are UTF-8');
    throw err;
  }
}

/** What this process holds open under a path. By target: other descriptors come and go meanwhile. */
function heldUnder(path: string): string[] {
  return readdirSync('/proc/self/fd').flatMap((fd) => {
    try {
      const target = readlinkSync(`/proc/self/fd/${fd}`);
      return target.startsWith(path) ? [target] : [];
    } catch {
      return []; // the descriptor that listed the folder is already closed
    }
  });
}

describe('openFolder: the listing', () => {
  it('no folder is an empty list, and every number fails', () => {
    const folder = openFolder(null);
    expect(folder.files).toStrictEqual([]);
    expect(folder.read(0)).toStrictEqual(failed(0));
  });

  it('gives the name, the size in bytes and the time in whole milliseconds, and nothing else', () => {
    put('é.txt', 'éé');
    utimesSync(join(dir, 'é.txt'), 1.0019, 1.0019);
    expect(openFolder(dir).files).toStrictEqual([{ name: 'é.txt', size: 4, time: 1001 }]);
  });

  it('an empty folder is an empty list', () => {
    expect(openFolder(dir).files).toStrictEqual([]);
  });

  it('leaves out folders, what is in them, and links of every kind', () => {
    put('plain');
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'sub', 'inner'), BAIT);
    writeFileSync(join(base, 'outside'), BAIT);
    symlinkSync(join(base, 'outside'), join(dir, 'to-a-file'));
    symlinkSync(join(dir, 'plain'), join(dir, 'to-a-listed-file'));
    symlinkSync(join(dir, 'sub'), join(dir, 'to-a-folder'));
    symlinkSync(join(dir, 'gone'), join(dir, 'to-nothing'));
    symlinkSync('to-itself', join(dir, 'to-itself'));
    expect(names(openFolder(dir))).toEqual(['plain']);
  });

  it('leaves out a named pipe', (ctx) => {
    put('plain');
    pipe(join(dir, 'pipe'), ctx);
    expect(names(openFolder(dir))).toEqual(['plain']);
  });

  it('leaves out a socket', async (ctx) => {
    put('plain');
    const server = createServer();
    const refused = await new Promise<string | null>((settle) => {
      server.once('error', (err) => {
        settle(err.message);
      });
      server.listen(join(dir, 's'), () => {
        settle(null);
      });
    });
    ctx.skip(refused !== null, `a socket cannot be made here: ${refused ?? ''}`);
    try {
      expect(lstatSync(join(dir, 's')).isSocket()).toBe(true);
      expect(names(openFolder(dir))).toEqual(['plain']);
    } finally {
      await new Promise((closed) => server.close(closed));
    }
  });

  it('leaves out a device', (ctx) => {
    ctx.skip(!existsSync('/dev/null'), 'this system has no /dev/null');
    expect(names(openFolder('/dev'))).not.toContain('null');
  });

  it('leaves out a name that is not UTF-8 and keeps the others', (ctx) => {
    put('a');
    put('z');
    orSkip(() => {
      writeFileSync(latin1In(dir), BAIT);
    }, ctx);
    expect(names(openFolder(dir))).toEqual(['a', 'z']);
  });

  it('a name that is not UTF-8 does not stand in for the file its broken spelling names', (ctx) => {
    put('caf\ufffd', 'the real one');
    orSkip(() => {
      writeFileSync(latin1In(dir), BAIT);
    }, ctx);
    const folder = openFolder(dir);
    expect(names(folder)).toEqual(['caf\ufffd']);
    expect(folder.read(0)).toStrictEqual({ type: 'file', i: 0, text: 'the real one' });
  });

  // The descriptor that lists this folder is itself in the list, and is closed before it is looked at.
  it('leaves out a file that is gone before it is looked at and keeps the others', (ctx) => {
    ctx.skip(process.platform !== 'linux', PROC);
    const own = '/proc/self/fdinfo';
    const oneIsGone = (): boolean => readdirSync(own).some((fd) => !existsSync(join(own, fd)));
    expect(Array.from({ length: 20 }, oneIsGone)).toContain(true);
    expect(names(openFolder(own))).toEqual(expect.arrayContaining(['0', '1', '2']));
  });

  it('keeps names that look like something else as they are', () => {
    const odd = [' ', '-rf', '..a', '.hidden', '__proto__', 'a\\b', 'line\nbreak', '\u001b[31mred'];
    for (const name of odd) put(name);
    const folder = openFolder(dir);
    expect(names(folder)).toEqual([...odd].sort());
    for (const name of odd) expect(readNamed(folder, name)).toMatchObject({ text: name });
  });

  it('is made once: a file added later is not seen and moves no number', () => {
    put('b');
    const folder = openFolder(dir);
    put('a');
    put('c');
    expect(names(folder)).toEqual(['b']);
    expect(folder.read(0)).toStrictEqual({ type: 'file', i: 0, text: 'b' });
    expect(folder.read(1)).toStrictEqual(failed(1));
  });
});

describe('openFolder: a folder that cannot be listed', () => {
  function refusal(path: string): unknown {
    try {
      openFolder(path);
    } catch (err) {
      return err;
    }
    return undefined;
  }

  it.each([
    ['is missing', () => join(base, 'missing'), 'ENOENT'],
    ['has no name', () => '', 'ENOENT'],
    ['holds a zero character', () => `${dir}\0`, 'ERR_INVALID_ARG_VALUE'],
  ])('a path that %s throws, with the cause', (_, path, code) => {
    const err = refusal(path());
    expect(err).toBeInstanceOf(EngineFolderError);
    expect(err).toMatchObject({ name: 'EngineFolderError', cause: { code } });
  });

  /** Many names for one empty file: a link is made faster than a file. */
  const links = (count: number, name: (i: number) => string): void => {
    put('first', '');
    for (let i = 1; i < count; i++) linkSync(join(dir, 'first'), join(dir, name(i)));
  };
  const TOO_MUCH = { name: 'EngineFolderError', message: 'the folder holds too much' };

  it('more than 50,000 entries throw, folders counted, before any of them is looked at', () => {
    links(50_000, String);
    expect(refusal(dir)).toBeUndefined();
    mkdirSync(join(dir, 'one more'));
    expect(refusal(dir)).toMatchObject(TOO_MUCH);
  });

  it('a list over 10 MiB throws, measured as it is sent', () => {
    // a control character is one byte in a name and six in the list
    const long = (i: number): string => '\u0001'.repeat(240) + String(i).padStart(6, '0');
    links(6900, long);
    expect(refusal(dir)).toBeUndefined();
    for (let i = 6900; i < 7200; i++) linkSync(join(dir, 'first'), join(dir, long(i)));
    expect(refusal(dir)).toMatchObject(TOO_MUCH);
  });

  it('a file throws', () => {
    put('file');
    expect(refusal(join(dir, 'file'))).toMatchObject({
      name: 'EngineFolderError',
      cause: { code: 'ENOTDIR' },
    });
  });

  // Its broken spelling names the twin, so going on would list a folder nobody picked.
  it('a link to a folder whose own path is not UTF-8 throws', (ctx) => {
    mkdirSync(join(base, 'caf\ufffd'));
    writeFileSync(join(base, 'caf\ufffd', 'twin'), BAIT);
    orSkip(() => {
      mkdirSync(latin1In(base));
    }, ctx);
    symlinkSync(latin1In(base), join(base, 'link'));
    expect(refusal(join(base, 'link'))).toBeInstanceOf(EngineFolderError);
  });

  it('a named pipe throws and does not wait', (ctx) => {
    pipe(join(dir, 'pipe'), ctx);
    expect(refusal(join(dir, 'pipe'))).toBeInstanceOf(EngineFolderError);
  });

  // 0o400 gives the names and none of the files: an empty list there would say the folder is empty.
  it.for([
    ['nothing', 0o000],
    ['being entered', 0o100],
    ['being listed', 0o400],
  ] as const)('a folder that permits only %s throws', ([, mode], ctx) => {
    ctx.skip(isRoot, ROOT);
    put('file');
    chmodSync(dir, mode);
    try {
      expect(refusal(dir)).toMatchObject({ name: 'EngineFolderError', cause: { code: 'EACCES' } });
    } finally {
      chmodSync(dir, 0o700);
    }
  });
});

describe('read: the listed file', () => {
  it('gives the first 4,096 bytes', () => {
    put('exact', 'a'.repeat(4096));
    put('longer', 'a'.repeat(4096) + BAIT);
    const folder = openFolder(dir);
    expect(readNamed(folder, 'exact')).toMatchObject({ text: 'a'.repeat(4096) });
    expect(readNamed(folder, 'longer')).toMatchObject({ text: 'a'.repeat(4096) });
  });

  it('an empty file is read, not failed', () => {
    put('empty', '');
    expect(openFolder(dir).read(0)).toStrictEqual({ type: 'file', i: 0, text: '' });
  });

  it('counts bytes and not characters, and marks a character that is cut or broken', () => {
    put('cut', `a${'é'.repeat(3000)}`);
    writeFileSync(join(dir, 'raw'), Buffer.from([0x61, 0xff, 0x00, 0x62]));
    const folder = openFolder(dir);
    expect(readNamed(folder, 'cut')).toMatchObject({ text: `a${'é'.repeat(2047)}\ufffd` });
    expect(readNamed(folder, 'raw')).toMatchObject({ text: 'a\ufffd\0b' });
  });

  it('reads the listed file as it is now', () => {
    put('notes', 'before');
    const folder = openFolder(dir);
    put('notes', 'after');
    expect(folder.read(0)).toStrictEqual({ type: 'file', i: 0, text: 'after' });
  });

  it.each([-1, 1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 32])(
    'the number %d names no file and fails',
    (i) => {
      put('only');
      expect(openFolder(dir).read(i)).toStrictEqual(failed(i));
    },
  );

  it('a folder given as a relative path stays the same folder when the process moves', () => {
    put('file', 'right');
    mkdirSync(join(base, 'elsewhere', 'picked'), { recursive: true });
    writeFileSync(join(base, 'elsewhere', 'picked', 'file'), BAIT);
    const before = process.cwd();
    try {
      process.chdir(base);
      const folder = openFolder(relative(base, dir));
      process.chdir(join(base, 'elsewhere'));
      expect(folder.read(0)).toStrictEqual({ type: 'file', i: 0, text: 'right' });
    } finally {
      process.chdir(before);
    }
  });

  it('a folder picked through a link stays the same folder when the link moves', () => {
    put('file', 'right');
    mkdirSync(join(base, 'other'));
    writeFileSync(join(base, 'other', 'file'), BAIT);
    const link = join(base, 'link');
    symlinkSync(dir, link);
    const folder = openFolder(link);
    rmSync(link);
    symlinkSync(join(base, 'other'), link);
    expect(folder.read(0)).toStrictEqual({ type: 'file', i: 0, text: 'right' });
  });

  // `link/..` is the folder above the link's target, not the folder that holds the link.
  it('a path that goes up from a link is the folder the system finds there', () => {
    put('right');
    mkdirSync(join(dir, 'sub'));
    mkdirSync(join(base, 'at', 'link-holder'), { recursive: true });
    writeFileSync(join(base, 'at', 'link-holder', 'wrong'), BAIT);
    symlinkSync(join(dir, 'sub'), join(base, 'at', 'link-holder', 'link'));
    const folder = openFolder(`${base}/at/link-holder/link/..`);
    expect(names(folder)).toEqual(['right']);
    expect(folder.read(0)).toStrictEqual({ type: 'file', i: 0, text: 'right' });
  });
});

describe('read: a file that is no longer the one listed', () => {
  let outside: string;
  let listed: string;
  beforeEach(() => {
    outside = join(base, 'outside');
    listed = join(dir, 'listed');
    writeFileSync(outside, BAIT);
    put('listed');
  });

  it('swapped for a link to another file', () => {
    const folder = openFolder(dir);
    symlinkSync(outside, join(base, 'link'));
    renameSync(join(base, 'link'), listed);
    expect(folder.read(0)).toStrictEqual(failed(0));
  });

  // The link leads to the listed file itself, so only the refusal to follow links can stop it.
  it('swapped for a link to where the same file now is', () => {
    const folder = openFolder(dir);
    renameSync(listed, join(base, 'moved'));
    symlinkSync(join(base, 'moved'), listed);
    expect(folder.read(0)).toStrictEqual(failed(0));
  });

  it('swapped for another file', () => {
    const folder = openFolder(dir);
    renameSync(outside, listed);
    expect(folder.read(0)).toStrictEqual(failed(0));
  });

  it('swapped for a second name of another file', () => {
    const folder = openFolder(dir);
    rmSync(listed);
    linkSync(outside, listed);
    expect(folder.read(0)).toStrictEqual(failed(0));
  });

  it('two listed files that trade names', () => {
    put('second');
    const folder = openFolder(dir);
    renameSync(listed, join(base, 'held'));
    renameSync(join(dir, 'second'), listed);
    renameSync(join(base, 'held'), join(dir, 'second'));
    expect(readNamed(folder, 'listed')).toMatchObject({ text: '', failed: true });
    expect(readNamed(folder, 'second')).toMatchObject({ text: '', failed: true });
  });

  it('swapped for a named pipe, and does not wait', (ctx) => {
    const folder = openFolder(dir);
    pipe(join(base, 'pipe'), ctx);
    renameSync(join(base, 'pipe'), listed);
    expect(folder.read(0)).toStrictEqual(failed(0));
    if (process.platform === 'linux') expect(heldUnder(base)).toEqual([]);
  });

  // Many disks give the number of a removed file to the next one made, so the number alone may match.
  it('replaced by a named pipe that may have been given its number', (ctx) => {
    for (let n = 0; n < 10; n += 1) {
      rmSync(listed);
      put('listed');
      const folder = openFolder(dir);
      rmSync(listed);
      pipe(listed, ctx);
      expect(folder.read(0)).toStrictEqual(failed(0));
    }
  });

  it('swapped for a folder', () => {
    const folder = openFolder(dir);
    rmSync(listed);
    mkdirSync(listed);
    expect(folder.read(0)).toStrictEqual(failed(0));
  });

  it('deleted', () => {
    const folder = openFolder(dir);
    rmSync(listed);
    expect(folder.read(0)).toStrictEqual(failed(0));
  });

  it('the whole folder swapped for a link to one with the same names', () => {
    const folder = openFolder(dir);
    mkdirSync(join(base, 'twin'));
    writeFileSync(join(base, 'twin', 'listed'), BAIT);
    renameSync(dir, join(base, 'away'));
    symlinkSync(join(base, 'twin'), dir);
    expect(folder.read(0)).toStrictEqual(failed(0));
  });

  it('a file without the permission to read it is listed and fails', (ctx) => {
    ctx.skip(isRoot, ROOT);
    chmodSync(listed, 0o000);
    const folder = openFolder(dir);
    expect(names(folder)).toEqual(['listed']);
    expect(folder.read(0)).toStrictEqual(failed(0));
  });

  // The start of a process's own memory opens and then cannot be read: a real error after the open.
  it('a file that opens and then gives an error', (ctx) => {
    ctx.skip(process.platform !== 'linux', PROC);
    const folder = openFolder('/proc/self');
    const i = folder.files.findIndex((f) => f.name === 'mem');
    expect(i).toBeGreaterThanOrEqual(0);
    expect(folder.read(i)).toStrictEqual(failed(i));
    expect(heldUnder(`/proc/${String(process.pid)}/mem`)).toEqual([]);
  });

  it('leaves nothing open, whatever the answer was', (ctx) => {
    ctx.skip(process.platform !== 'linux', PROC);
    for (const name of ['other', 'folder', 'link', 'gone']) put(name);
    const folder = openFolder(dir);
    for (const name of ['other', 'folder', 'link', 'gone']) rmSync(join(dir, name));
    renameSync(outside, join(dir, 'other'));
    mkdirSync(join(dir, 'folder'));
    symlinkSync(listed, join(dir, 'link'));

    const answers = folder.files.map((_, i) => folder.read(i));
    expect(answers.filter((a) => !('failed' in a))).toHaveLength(1);
    expect(heldUnder(base)).toEqual([]);

    const fd = openSync(listed, 'r');
    try {
      expect(heldUnder(base)).toEqual([listed]);
    } finally {
      closeSync(fd);
    }
  });
});
