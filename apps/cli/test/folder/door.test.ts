import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import type { RedactionPolicy } from '@minitui/agent-core';
import { EngineFolderError } from '@minitui/exec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDoor, type OpenDoor } from '../../src/folder/door.js';
import { leftOutWords, NO_LINES, refusalWords } from '../../src/folder/words.js';

let base: string;
let dir: string; // the picked folder
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'door-')));
  dir = join(base, 'picked');
  mkdirSync(dir);
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const put = (name: string, text: string | Buffer): void => {
  writeFileSync(join(dir, name), text);
};
function open(path: string = dir, policy: RedactionPolicy = {}): OpenDoor {
  const door = openDoor(path, policy);
  if (door.kind === 'refused') throw new Error(door.why);
  return door;
}
const why = (path: string): string => {
  const door = openDoor(path, {});
  return door.kind === 'refused' ? door.why : 'open';
};
/** The lines of a file as they are shown and sent; null when there is nothing to show. */
function linesOf(text: string | Buffer, policy: RedactionPolicy = {}): string | null {
  put('file.csv', text);
  const door = open(dir, policy);
  return door.firstLines(door.files.findIndex((f) => f.name === 'file.csv'))?.text ?? null;
}

describe('openDoor: a folder an app may have', () => {
  it('gives the real path, what the model may know, the files, and how many were left out', () => {
    put('a.csv', '1;2');
    put('.env', 'KEY=1');
    symlinkSync(dir, join(base, 'link'));
    const door = open(join(base, 'link'));
    expect(door).toMatchObject({ kind: 'open', path: dir, leftOut: 1 });
    expect(door.files.map((f) => f.name)).toEqual(['a.csv']);
    expect(door.shape).toMatchObject({ types: { csv: 1 }, bytes: 3 });
  });

  it('a name with ordinary letters, marks and signs of any language opens', () => {
    const name = 'Şəkillər ❤️ 写真 (2025)';
    mkdirSync(join(base, name));
    expect(open(join(base, name)).path).toBe(join(base, name));
  });
});

describe('openDoor: a folder no app may have', () => {
  it('a missing folder, a file, a secret folder and the root each have their words', () => {
    put('file', '');
    mkdirSync(join(base, '.ssh'));
    expect(why(join(base, 'missing'))).toBe('There is no such folder.');
    expect(why(join(dir, 'file'))).toBe('That is not a folder.');
    expect(why(join(base, '.ssh'))).toContain('keys or passwords');
    put('id_rsa', ''); // a file, so the words are of a place and not of a folder
    expect(why(join(dir, 'id_rsa'))).toMatch(/^That place can hold keys or passwords/);
    expect(why('/')).toContain('Pick a folder inside this one');
  });

  it('a folder that cannot be read', (ctx) => {
    ctx.skip(process.getuid?.() === 0, 'root may read everything');
    chmodSync(dir, 0o000);
    try {
      expect(why(dir)).toBe('That folder cannot be read.');
    } finally {
      chmodSync(dir, 0o700);
    }
  });

  // A stored folder is only text from a file, and minitui may be started anywhere.
  it('a path that does not start at the root, though it leads to a folder', () => {
    expect(why(relative(process.cwd(), dir))).toBe('There is no such folder.');
    expect(why('')).toBe('There is no such folder.');
  });

  it('a folder whose real path holds something that cannot be seen, also behind a plain link', () => {
    const hidden = join(base, 'pay\u202etxt');
    mkdirSync(join(hidden, 'plain name'), { recursive: true });
    symlinkSync(hidden, join(base, 'plain'));
    for (const path of [hidden, join(base, 'plain'), join(hidden, 'plain name')]) {
      expect(why(path)).toBe('The path of that folder has characters that cannot be shown.');
    }
  });
});

describe('refusalWords', () => {
  const REFUSALS = [
    'cannot be listed',
    'holds too much',
    'can hold secrets',
    'is too wide',
  ] as const;

  it('each refusal has words of its own, and none of them holds the path', () => {
    const cause = new Error(`EACCES: permission denied, scandir '${base}'`);
    const words = REFUSALS.map((refusal) =>
      refusalWords(new EngineFolderError(refusal, { cause })),
    );
    expect(new Set(words).size).toBe(REFUSALS.length);
    for (const text of words) expect(text).not.toMatch(/EACCES|door-|\//);
  });
});

describe('leftOutWords', () => {
  it('counts one and many', () => {
    expect(leftOutWords(1)).toMatch(/^1 file left out: by its name/);
    expect(leftOutWords(3)).toMatch(/^3 files left out: by their names/);
  });
});

describe('firstLines: a whole file', () => {
  it('gives its lines and its kind, never its name', () => {
    put('Pay Müller.csv', 'day;sum\n1;2\n');
    const lines = open().firstLines(0);
    expect(lines).toMatchObject({ kind: 'csv', text: 'day;sum\n1;2\n' });
    put('Zettel.md', '# a');
    const door = open();
    const at = door.files.findIndex((f) => f.name === 'Zettel.md');
    expect(door.firstLines(at)).toMatchObject({ kind: 'md', text: '# a' });
  });

  it('the last line stays, with or without an end', () => {
    expect(linesOf('a\nb')).toBe('a\nb');
    expect(linesOf('one line')).toBe('one line');
    expect(linesOf('x'.repeat(4096))).toBe('x'.repeat(200));
  });

  it('a mark at the start of the file is shown, because the app gets it too', () => {
    expect(linesOf('\ufeffDate,Sum\n1,2\n')).toBe('<U+FEFF>Date,Sum\n1,2\n');
  });

  it("the person's own key is hidden", () => {
    const policy = { extraSecretPatterns: [/odd\.key-[0-9a-f]+/] };
    expect(linesOf('id;odd.key-0123abcd;1\n', policy)).not.toContain('0123abcd');
  });
});

describe('firstLines: a file that goes on behind the first 4,096 bytes', () => {
  const LONG = 'x'.repeat(5000);

  it('the line that was cut is left out, also behind Windows line ends', () => {
    expect(linesOf(`a\nb\n${LONG}`)).toBe('a\nb\n');
    expect(linesOf(`a\r\nb\r\n${LONG}`)).toBe('a\nb\n');
  });

  it('an empty line in front does not count as another line', () => {
    expect(linesOf(`\n${'word '.repeat(1000)}`)).toMatch(/^\n(word )+/);
  });

  it('a letter that was cut in two is no error', () => {
    expect(linesOf(`a ${'é '.repeat(3000)}`)).toMatch(/^a (é )+/);
    expect(linesOf(`${'é'.repeat(100)} ${'é'.repeat(3000)}`)).toBe(`${'é'.repeat(100)} `);
  });

  it('one long line without a blank gives nothing', () => {
    expect(linesOf(LONG)).toBeNull();
    expect(linesOf(`[${'"abc",'.repeat(1000)}1]`)).toBeNull();
  });

  // Only 200 letters of a line are shown, so the end of the 4,096 bytes can be seen only when what stands before
  // it shrinks: here one long secret does.
  it('a key that was cut at the end is not there, half of it neither', () => {
    const key = `ghp_${'a1B2'.repeat(9)}`;
    const text = linesOf(`token=${'a'.repeat(4000)} ${'z'.repeat(70)} ${key}${LONG}`);
    expect(text).toContain('zzz');
    expect(text).not.toContain('ghp_');
  });

  // U+FEFF is a blank to `\s`, and the pattern for the key reads over it.
  it('half of a key with an unseen mark in it is not there', () => {
    const text = linesOf(
      `token=${'a'.repeat(4000)} ${'w '.repeat(33)}ghp_a1B2c3D4e5F6\ufeff${LONG}`,
    );
    expect(text).toContain('w w');
    expect(text).not.toContain('ghp_');
  });

  // The end of the block is never read, so what hides it is the pattern for a key block without an end.
  it('a private key that goes on behind the end is not there', () => {
    const lines = Array.from({ length: 300 }, (_, i) => `MIIEpAIBAAKCAQEA${String(i)}`).join('\n');
    const file = `name\n-----BEGIN RSA PRIVATE KEY-----\n${lines}\n-----END RSA PRIVATE KEY-----\n`;
    expect(file.indexOf('-----END')).toBeGreaterThan(4096);
    const text = linesOf(file);
    expect(text).toContain('name');
    expect(text).not.toContain('MIIE');
  });
});

describe('firstLines: a file with no text to show', () => {
  it.each([
    ['empty', Buffer.alloc(0)],
    ['blank', Buffer.from(' \n \r\n')],
    ['not UTF-8', Buffer.from([0x61, 0xff, 0x62])],
    ['UTF-16', Buffer.from('key', 'utf16le')],
    ['holding a control character', Buffer.from('a\u001b[31mb')],
  ])('%s', (_, bytes) => {
    expect(linesOf(bytes)).toBeNull();
  });

  it('a number without a file, and a file that another was put in the place of', () => {
    put('listed.txt', 'mine');
    writeFileSync(join(base, 'other'), 'BAIT');
    const door = open();
    expect(door.firstLines(1)).toBeNull();
    symlinkSync(join(base, 'other'), join(base, 'link'));
    renameSync(join(base, 'link'), join(dir, 'listed.txt'));
    expect(door.firstLines(0)).toBeNull();
  });
});

describe('the words for a file without lines', () => {
  const file = (text: string | Buffer) => (): void => {
    put('file.csv', text);
  };
  it.each([
    ['It may be empty', file(''), undefined],
    ['not plain text', file(Buffer.from([0x61, 0xff, 0x62])), undefined],
    ['begin with empty lines', file(`${'\n'.repeat(5000)}1;2\n`), undefined],
    ['a very long one', file(`${'x'.repeat(5000)}\n1;2\n`), undefined],
    [
      'changed since the folder was opened',
      file('1;2\n'),
      () => {
        writeFileSync(join(base, 'saved again'), '1;3\n');
        renameSync(join(base, 'saved again'), join(dir, 'file.csv'));
      },
    ],
    [
      'closed to you',
      file('1;2\n'),
      () => {
        chmodSync(join(dir, 'file.csv'), 0o000);
      },
    ],
  ] satisfies [string, () => void, (() => void) | undefined][])(
    'say "%s", and such a file has none',
    (words, before, after) => {
      before();
      const door = open();
      after?.();
      if (words === 'closed to you' && process.getuid?.() === 0) return; // root may read everything
      expect(door.firstLines(0)).toBeNull();
      expect(NO_LINES).toContain(words);
    },
  );
});
