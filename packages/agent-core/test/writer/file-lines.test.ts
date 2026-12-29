import { describe, it, expect } from 'vitest';
import { FileLines } from '../../src/writer/file-lines.js';
import type { RedactionPolicy } from '../../src/visibility/index.js';

const KEY = 'odd.key-0123456789abcdef';
const policy: RedactionPolicy = { extraSecretPatterns: [/odd\.key-[0-9a-f]+/] };
const textOf = (raw: string): string | undefined => FileLines.from('txt', raw, policy)?.text;
const char = (code: number): string => String.fromCodePoint(code);

describe('the first lines of a file', () => {
  it('are kept as they stand, with the kind of the file', () => {
    const lines = FileLines.from('csv', 'Date;Amount\n01/03;12,50', policy);
    expect(lines?.kind).toBe('csv');
    expect(lines?.text).toBe('Date;Amount\n01/03;12,50');
  });

  it('are at most twelve', () => {
    const raw = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
    expect(textOf(raw)?.split('\n')).toEqual(raw.split('\n').slice(0, 12));
  });

  it('are cut at 200 characters each and 1,200 together, never inside a character', () => {
    expect(textOf('x'.repeat(500))).toBe('x'.repeat(200));
    expect(textOf('😀'.repeat(300))).toBe('😀'.repeat(200));
    const line = '😀'.repeat(200);
    const together = textOf(Array.from({ length: 12 }, () => line).join('\n')) ?? '';
    expect(together).toBe(
      [...Array.from({ length: 12 }, () => line).join('\n')].slice(0, 1200).join(''),
    );
  });

  it('are nothing when there is no text to show', () => {
    expect(FileLines.from('txt', '', policy)).toBeNull();
    expect(FileLines.from('txt', ' \n\n  \r\n', policy)).toBeNull();
  });

  // Cleaned up instead, each of these can stand where no pattern finds the key behind it any more.
  it('are nothing for a file with any control character but a tab or a line end', () => {
    const codes = [...Array.from({ length: 32 }, (_, i) => i), 0x7f];
    codes.push(...Array.from({ length: 32 }, (_, i) => 0x80 + i));
    const refused = codes.filter(
      (code) => FileLines.from('txt', `a${char(code)}b`, policy) === null,
    );
    expect(refused).toEqual(codes.filter((code) => ![0x09, 0x0a, 0x0d].includes(code)));
    expect(textOf(`k${char(27)}[33m${KEY}`)).toBeUndefined();
  });

  it('are nothing for a file in UTF-16, where a key would have an empty byte beside each letter', () => {
    const raw = Buffer.from(`${char(0xfeff)}token ${KEY}`, 'utf16le').toString('utf8');
    expect(FileLines.from('txt', raw, policy)).toBeNull();
  });
});

describe('what a person could not see in them', () => {
  it('is written out: characters that draw as nothing or turn the reading direction', () => {
    const unseen = [
      0xfeff, 0x202e, 0x200b, 0xfe0f, 0xe0101, 0x034f, 0x3164, 0x2028, 0x2029, 0x2800, 0xe000,
    ];
    for (const code of unseen) {
      const name = code.toString(16).toUpperCase().padStart(4, '0');
      expect(textOf(`a${char(code)}b`)).toBe(`a<U+${name}>b`);
    }
  });

  it('is written out for a tab, which is the layout in many files, and for a lone carriage return', () => {
    expect(textOf('name\tprice')).toBe('name<tab>price');
    expect(textOf('one\rtwo')).toBe('one<U+000D>two');
  });

  it('leaves no mark for a Windows line end', () => {
    expect(textOf('one\r\ntwo\r\n')).toBe('one\ntwo\n');
  });

  it('leaves ordinary letters of any language alone', () => {
    for (const plain of ['Əlifba, çörək', 'Größe 5 €', '東京 タワー', 'हिन्दी']) {
      expect(textOf(plain)).toBe(plain);
    }
  });
});

describe('what must not leave with them', () => {
  it('is hidden in any form the program knows a key by, whatever stands in front of it', () => {
    expect(textOf(`k ${KEY} end`)).toBe('k [redacted-secret] end');
    const known = `sk-ant-api03-${'A1b2'.repeat(8)}`;
    const marks = [0xfeff, 0x202e, 0x200b, 0xfe0f, 0x2028, 0x2800, 0x3164].map(char);
    for (const before of ['', 'id ', '"', '\t', '\r', '\r\n', ...marks]) {
      const text = textOf(`a${before === '' ? ' ' : before}${known} end`) ?? '';
      expect(text).toContain('[redacted-secret] end');
      expect(text).not.toContain('api03');
    }
  });

  it('is hidden when a character nobody can see stands inside it', () => {
    const known = `sk-ant-api03-${'A1b2'.repeat(8)}`;
    for (const secret of [KEY, known]) {
      for (const mark of [0x200b, 0xad, 0x2060, 0xfeff, 0xfe0f].map(char)) {
        for (const at of [3, 9, 20]) {
          expect(textOf(`id ${secret.slice(0, at)}${mark}${secret.slice(at)} end`)).toBe(
            'id [redacted-secret] end',
          );
        }
      }
    }
  });

  it('is hidden around any other mark inside it', () => {
    const known = `sk-ant-api03-${'A1b2'.repeat(8)}`;
    for (const mark of [0x2800, 0xe000, 0x2028, 0x0d, 0x378, 0xd800].map(char)) {
      for (const secret of [KEY, known]) {
        for (const at of [3, 15, 22]) {
          expect(textOf(`id ${secret.slice(0, at)}${mark}${secret.slice(at)} end`)).toBe(
            'id [redacted-secret] end',
          );
        }
        expect(textOf(`a${mark}b ${secret} ${mark} end`)).toContain(' [redacted-secret] <U+');
      }
      expect(textOf(`a${mark}b and no key`)).toContain('<U+');
    }
    // Two marks, one of them right before a key that needs the edge of a word.
    const two = `id${char(0xe0a0)}ghp_${'aB3'.repeat(10)}\npassword: hunt${char(0x2028)}er2hu`;
    expect(textOf(two)).toBe('id<U+E0A0>[redacted-secret]\npassword: [redacted-secret]');
    // A tab stands between two fields and a line end between two lines: both are seen as a gap.
    expect(textOf('token: 17\tseventeen')).toBe('token: 17<tab>seventeen');
    expect(textOf('token: 17\nseventeen')).toBe('token: 17\nseventeen');
  });

  it('is hidden when it runs over several lines, and the lines around it stay', () => {
    const key = [
      '-----BEGIN PRIVATE KEY-----',
      'Zm9vYmFy',
      'YmF6cXV4',
      '-----END PRIVATE KEY-----',
    ];
    expect(textOf(['before', ...key, 'after'].join('\n'))).toBe('before\n[redacted-secret]\nafter');
    expect(textOf(['before', ...key, 'after'].join('\r\n'))).toBe(
      'before\n[redacted-secret]\nafter',
    );
  });

  it('is the path of the home folder, which holds the name of the person, and of the temporary one', () => {
    const folders = { homeDir: '/home/ana', tmpDir: '/tmp' };
    const lines = FileLines.from('txt', 'from /tmp/a.txt to /home/ana/a.txt', folders);
    expect(lines?.text).toBe('from $TMPDIR/a.txt to ~/a.txt');
  });

  it('is hidden before the cut, so no part of a key is left at the end of a line', () => {
    for (let before = 176; before <= 200; before += 1) {
      const text = textOf(`${'x'.repeat(before)}${KEY} tail`) ?? '';
      expect(text).not.toContain('odd');
    }
    const fiveLines = `${'y'.repeat(200)}\n`.repeat(5);
    for (let before = 150; before <= 195; before += 1) {
      expect(textOf(`${fiveLines}${'y'.repeat(before)}${KEY}`)).not.toContain('odd');
    }
  });
});
