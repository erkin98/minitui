import { describe, it, expect } from 'vitest';
import type { FolderShape } from '@minitui/types';
import { FileLines } from '../../src/writer/file-lines.js';
import { readReply } from '../../src/writer/reply.js';
import type { PickedFolder } from '../../src/writer/contract.js';

const KEY = 'odd.key-0123456789abcdef';
const policy = { extraSecretPatterns: [/odd\.key-[0-9a-f]+/] };
const shape: FolderShape = { types: { csv: 2 }, oldest: null, newest: null, bytes: 10 };
const lines = FileLines.from('csv', 'a;b', policy);
if (lines === null) throw new Error('the test file has text');

const block = (code: string, language = 'js'): string => `\`\`\`${language}\n${code}\n\`\`\``;
const read = (
  text: string,
  folder: PickedFolder | null = null,
  ended: 'stop' | 'cut' = 'stop',
): ReturnType<typeof readReply> => readReply({ text, ended, folder, policy });

describe('a reply with an app in it', () => {
  it('gives the program and the line that says what was guessed', () => {
    expect(read(`GUESSED: a tip calculator\n${block('draw("hi")\non(() => {})')}`)).toEqual({
      kind: 'code',
      code: 'draw("hi")\non(() => {})',
      guessed: 'a tip calculator',
    });
  });

  it.each(['js', 'javascript', 'mjs', '', 'js  ', '  js', 'JavaScript', 'js app.js'])(
    'is found in a block marked "%s"',
    (language) => {
      expect(read(block('draw(1)', language))).toMatchObject({ kind: 'code', code: 'draw(1)' });
    },
  );

  it('is found with Windows line ends and with words around it', () => {
    const text = `Here it is.\r\nGUESSED: tips\r\n\`\`\`js\r\ndraw(1)\r\n\`\`\`\r\nHave fun.`;
    expect(read(text)).toEqual({ kind: 'code', code: 'draw(1)', guessed: 'tips' });
  });

  it('is the last of several programs, however long the others are', () => {
    const text = `${block('first() // and a long comment')}\nor better\n${block('second()')}`;
    expect(read(text)).toMatchObject({ code: 'second()' });
    const indented = `${block('first()')}\n  \`\`\`js\nsecond()\n  \`\`\``;
    expect(read(indented)).toMatchObject({ code: 'second()' });
  });

  it('is the block marked as a program, whatever other blocks stand beside it', () => {
    const app = block('draw(1)');
    for (const other of [
      block('up/down move', ''),
      block('10 15 20', 'text'),
      block('{}', 'json'),
    ]) {
      expect(read(`${app}\nThe keys:\n${other}`)).toMatchObject({ code: 'draw(1)' });
      expect(read(`A sample:\n${other}\nThe program:\n${app}`)).toMatchObject({ code: 'draw(1)' });
    }
  });

  it('is found behind fences that open nothing or are never closed', () => {
    const fence = '```';
    for (const before of [
      `Use ${fence}draw${fence} to draw.`,
      `It calls ${fence}draw${fence}`,
      `GUESSED: tips ${fence}`,
      `${fence}text\n10 15`,
    ]) {
      expect(read(`${before}\n${block('draw(1)')}`)).toMatchObject({ code: 'draw(1)' });
    }
    expect(read(`${block('draw(1)')}\nIt uses ${fence}draw${fence}\nBye.\n${fence}`)).toMatchObject(
      {
        code: 'draw(1)',
      },
    );
  });

  it('is the last unmarked block when no block is marked as a program', () => {
    const text = `${block('10 15', '')}\nThe program:\n${block('draw(1)', '')}\n${block('ls', 'bash')}`;
    expect(read(text)).toMatchObject({ code: 'draw(1)' });
    for (const sample of [block('10 15', 'text'), block('{"draw(": 1}', 'json')]) {
      const after = `${sample}\nThe program:\n${block('draw(1)', '')}`;
      expect(read(after)).toMatchObject({ code: 'draw(1)' });
    }
  });

  const FENCE = '```';

  // Each of these words stands in a line of its own above the app.
  it.each([
    ['the mark of a program and more words', `GUESSED: finds the ${FENCE}js blocks`],
    ['the mark of a program at the end', `GUESSED: finds ${FENCE}js`],
    ['a program named in a sentence', `Use ${FENCE}js${FENCE} fences.`],
    ['a word at the end of a sentence', `It calls ${FENCE}draw${FENCE}`],
    ['a word in a sentence', `Use ${FENCE}draw${FENCE} to draw.`],
    ['a word at the start', `${FENCE}draw${FENCE} is called.`],
    ['a fence at the start, then a word', `${FENCE} opens a block, \`draw\` a screen.`],
  ])('is not mistaken for fences inside a sentence: %s', (_name, sentence) => {
    expect(read(`${sentence}\n${block('draw(1)')}`)).toMatchObject({ code: 'draw(1)' });
    if (!sentence.endsWith('js')) {
      expect(read(`${sentence}\n${block('draw(1)', '')}`)).toMatchObject({ code: 'draw(1)' });
    }
  });

  it('is found when the fence that opens it ends a sentence', () => {
    for (const language of ['js', 'JavaScript', '']) {
      expect(read(`Here: ${block('draw(1)', language)}`)).toMatchObject({ code: 'draw(1)' });
    }
  });

  it('is whole when it works with fences itself', () => {
    const code = `if (line.startsWith('${FENCE}js')) count++;\nconst end = '${FENCE}';\nconst text = \`a ${FENCE}js\nb\`;\ndraw(count)`;
    for (const language of ['js', '']) {
      expect(read(block(code, language))).toMatchObject({ kind: 'code', code });
      expect(read(`Here: ${block(code, language)}`)).toMatchObject({ kind: 'code', code });
    }
  });

  it('is whole in a longer fence, whatever fences it holds', () => {
    const code = `/*\n${FENCE}\nls\n${FENCE}\n*/\ndraw(1)`;
    const sample = `/*\n${FENCE}js\ndraw(2)\n${FENCE}\n*/\ndraw(1)`;
    expect(read(`\`${FENCE}js\n${sample}\n\`${FENCE}`)).toMatchObject({ code: sample });
    for (const language of ['js', '']) {
      const text = `\`${FENCE}${language}\n${code}\n\`${FENCE}\nIt lists files.`;
      expect(read(text)).toMatchObject({ kind: 'code', code });
    }
  });

  it('is closed by a fence with any words behind it, a mark too', () => {
    for (const words of ['done', 'js', ' javascript ends']) {
      for (const language of ['js', '']) {
        expect(read(`${FENCE}${language}\ndraw(1)\n${FENCE}${words}`)).toMatchObject({
          code: 'draw(1)',
        });
      }
    }
  });

  it('is found under the name of a file, after a sample', () => {
    const text = `${block('draw("a sample")')}\nThe program:\n${block('draw(1)', 'js app.js')}`;
    expect(read(text)).toMatchObject({ code: 'draw(1)' });
  });

  it('is found behind a longer fence that nothing closes', () => {
    for (const before of [`\`${FENCE}`, `\`${FENCE}text\n10 15`, `Four: \`${FENCE}`]) {
      for (const language of ['js', '']) {
        const text = `${before}\n${block('draw(1)', language)}\nBye.`;
        expect(read(text)).toMatchObject({ code: 'draw(1)' });
      }
    }
  });

  it('is found when the whole reply stands in a longer fence', () => {
    for (const language of ['', 'markdown']) {
      const reply = `GUESSED: tips\n${block('draw(1)')}\nHave fun.`;
      expect(read(`\`${FENCE}${language}\n${reply}\n\`${FENCE}`)).toMatchObject({
        code: 'draw(1)',
        guessed: 'tips',
      });
    }
  });

  it('is not lost to a sentence after it that starts with the mark of a program', () => {
    for (const rest of ['Bye.', 'Call draw(2) to see more.']) {
      const text = `${block('draw(1)')}\n${FENCE}js blocks are supported.\n${rest}\n${FENCE}`;
      expect(read(text)).toMatchObject({ code: 'draw(1)' });
    }
  });

  it('is the last block that draws, not a line of it shown again', () => {
    const app = 'const N = 5;\ndraw(N)';
    for (const language of ['js', '']) {
      for (const line of ['const N = 1;', 'const drawn = N;']) {
        const text = `${block(app, language)}\nFor speed:\n${block(line, language)}`;
        expect(read(text)).toMatchObject({ code: app });
      }
    }
  });

  it('is the one written after one that was never closed', () => {
    expect(read(`${FENCE}js\ndraw(\nAgain:\n${block('draw(1)')}`)).toMatchObject({
      code: 'draw(1)',
    });
  });

  // Quoting, trimming or hiding anything in a program breaks it.
  it('comes back as it was written', () => {
    const code = [
      '  const token = words[0].trim();',
      'draw(`a ${token} b`, "```");',
      `const key = '${KEY}';`,
      '',
    ].join('\n');
    expect(read(block(code))).toMatchObject({ kind: 'code', code });
    const long = `${code}\n`.repeat(500);
    expect(long.length).toBeGreaterThan(50_000);
    expect(read(block(long))).toMatchObject({ kind: 'code', code: long });
  });

  it('needs no line about the guess', () => {
    expect(read(block('draw(1)'))).toMatchObject({ kind: 'code', guessed: '' });
  });
});

describe('the line that says what was guessed', () => {
  const guessed = (line: string): string | undefined => {
    const reading = read(`GUESSED: ${line}\n${block('draw(1)')}`);
    return reading.kind === 'code' ? reading.guessed : undefined;
  };

  it('is one line of at most 80 characters, never cut inside one', () => {
    expect(guessed('  many \t words   here  ')).toBe('many words here');
    expect(guessed('😀'.repeat(100))).toBe('😀'.repeat(80));
  });

  it('is the one that stands before the program that was taken', () => {
    const text = `GUESSED: a clock\n${block('draw(1)')}\nBetter:\nGUESSED: a timer\n${block('draw(2)')}`;
    expect(read(text)).toMatchObject({ code: 'draw(2)', guessed: 'a timer' });
    const once = `GUESSED: a clock\n${block('draw(1)')}\nBetter:\n${block('draw(2)')}`;
    expect(read(once)).toMatchObject({ code: 'draw(2)', guessed: 'a clock' });
    expect(read(`${block('draw(1)')}\nGUESSED: a clock`)).toMatchObject({ guessed: 'a clock' });
    const keys = `${once.slice(0, once.indexOf('Better'))}GUESSED: the keys\n${block('j k', 'text')}`;
    expect(read(keys)).toMatchObject({ code: 'draw(1)', guessed: 'a clock' });
  });

  it('is never a line of a program', () => {
    const text = block('const t = `\nGUESSED: 5 letters`;\ndraw(t)');
    expect(read(text)).toMatchObject({ kind: 'code', guessed: '' });
    expect(read(`${text}\nBetter:\n${block('draw(2)')}`)).toMatchObject({ guessed: '' });
  });

  it('is the first such line, and empty when nothing follows', () => {
    expect(read(`GUESSED: one\nGUESSED: two\n${block('draw(1)')}`)).toMatchObject({
      guessed: 'one',
    });
    expect(guessed('')).toBe('');
    expect(read(`I GUESSED: no\n${block('draw(1)')}`)).toMatchObject({ guessed: '' });
  });

  it('has its keys hidden before it is cut', () => {
    for (let before = 60; before <= 80; before += 1) {
      expect(guessed(`${'x'.repeat(before)} ${KEY}`)).not.toContain('od');
    }
  });

  it('holds no escape code and no key', () => {
    const esc = String.fromCharCode(27);
    expect(guessed(`${esc}]52;c;QQ==${String.fromCharCode(7)}${esc}[31mred${esc}[0m ${KEY}`)).toBe(
      'red [redacted-secret]',
    );
  });
});

describe('a reply that asks', () => {
  it.each([
    'NEEDS: folder',
    '  needs:   FOLDER \n',
    '\nNEEDS: folder',
    'NEEDS: folder.',
    block('NEEDS: folder', ''),
  ])('for a folder: %j', (text) => {
    expect(read(text)).toEqual({ kind: 'needs-folder' });
  });

  it('for a folder when one was picked is told so, since asking again would never end', () => {
    const empty = { shape: { ...shape, types: {} }, lines: 'not asked' } as const;
    const others = (['not asked', 'said no', lines] as const).map((said) => ({
      shape,
      lines: said,
    }));
    for (const folder of [empty, ...others]) {
      expect(read('NEEDS: folder', folder)).toEqual({
        kind: 'unusable',
        why: 'a folder was already picked; reply with the program',
      });
    }
  });

  it('for the lines of a file is a question while nobody has answered it', () => {
    const oneFile: PickedFolder = { shape: { ...shape, types: { csv: 1 } }, lines: 'not asked' };
    for (const text of ['NEEDS: lines', 'NEEDS: lines.', block('NEEDS: lines')]) {
      expect(read(text, oneFile)).toEqual({ kind: 'needs-lines' });
      expect(read(text, oneFile, 'cut').kind).toBe(
        text.startsWith('N') ? 'needs-lines' : 'unusable',
      );
    }
  });

  it('for lines without a folder is sent to ask for the folder first', () => {
    expect(read('NEEDS: lines')).toEqual({
      kind: 'unusable',
      why: 'no folder is picked, so there are no lines to show; ask for the folder if the program needs one',
    });
  });

  it.each<readonly [string, PickedFolder]>([
    ['the folder is empty', { shape: { ...shape, types: {} }, lines: 'not asked' }],
    ['the lines were shown', { shape, lines }],
    ['the person said no', { shape, lines: 'said no' }],
  ])('for the lines of a file is told so when %s', (_when, folder) => {
    expect(read('NEEDS: lines', folder)).toEqual({
      kind: 'unusable',
      why: 'no more lines can be shown; reply with the program',
    });
  });

  it('is a question only when it says nothing else', () => {
    expect(read(`NEEDS: folder\n${block('draw(1)')}`)).toMatchObject({ kind: 'code' });
    expect(read('I think it NEEDS: folder')).toMatchObject({ kind: 'unusable' });
  });

  it('is a question also when the reply was cut', () => {
    expect(read('NEEDS: folder', null, 'cut')).toEqual({ kind: 'needs-folder' });
  });
});

describe('a reply without an app', () => {
  it.each([
    ['', 'the reply had no fenced js code block'],
    ['GUESSED: x\ndraw(1)', 'the reply had no fenced js code block'],
    ['```python\nprint(1)\n```', 'the reply had no fenced js code block'],
    ['```js\ndraw(1)', 'the reply had no fenced js code block'],
    ['```js\n  \n```', 'the code block was empty'],
    ['```js\n```', 'the code block was empty'],
  ])('says why: %j', (text, why) => {
    expect(read(text)).toEqual({ kind: 'unusable', why });
  });

  it('is one that was cut, even with a whole block in it: the block may be half of the app', () => {
    for (const text of [block('draw(1)'), '```js\ndraw(1)', '']) {
      expect(read(text, null, 'cut')).toEqual({
        kind: 'unusable',
        why: 'the reply was cut off because it was too long',
      });
    }
  });
});

// A pattern that looked for whole blocks took 1.7 s for blanks after a fence, and half a second for fences that
// nothing closes. Most rows hold a fence that can close a block, or a reader may give up before it searches.
describe('a hostile reply of 60 KB', () => {
  const FENCE = '```';
  const closed = (text: string): string => `${text}\n${FENCE}`;
  it.each([
    ['blanks after a fence', closed(`${FENCE}${' '.repeat(60_000)}`)],
    ['blanks after a fence, then its mark', closed(`${FENCE}${' '.repeat(60_000)}\``)],
    ['blanks after a mark', closed(`${FENCE}js${' '.repeat(60_000)}\``)],
    ['tabs and blanks after many fences', closed(`${FENCE}${' \t'.repeat(500)}`.repeat(60))],
    ['fences that open', `${FENCE}\n`.repeat(15_000)],
    ['fences that open, marked', closed(`${FENCE}js\n`.repeat(10_000))],
    ['fences inside lines', closed(`a${FENCE}\n`.repeat(12_000))],
    ['programs that never end', closed(`a${FENCE}js\n`.repeat(8_600))],
    [
      'an app, then programs that never end',
      `${block('draw(1)')}\n${`a${FENCE}js\n`.repeat(8_600)}`,
    ],
    [
      'an unmarked app, then programs that never end',
      `${block('draw(1)', '')}\n${`a${FENCE}js\n`.repeat(8_600)}`,
    ],
    ['lines of blanks', closed(`${FENCE}\n${`\n${' '.repeat(50)}`.repeat(1_100)}`)],
    ['blanks after the guess', `GUESSED:${' '.repeat(60_000)}\n${block('draw(1)')}`],
    ['a guess of one long line', `GUESSED: ${'sk-ant- '.repeat(7_000)}\n${block('draw(1)')}`],
    ['many blocks and a guess', `${`${FENCE}js\ndraw(1)\n${FENCE}\n`.repeat(3_400)}GUESSED: x`],
    ['words after many fences', closed(`${FENCE}js x`.repeat(9_000))],
    ['blanks in a question', `NEEDS:${' '.repeat(60_000)}x`],
  ])('is read within 200 ms: %s', (_name, text) => {
    const started = performance.now();
    read(text);
    expect(performance.now() - started).toBeLessThan(200);
  });
});
