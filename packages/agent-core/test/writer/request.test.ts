import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { FolderShape } from '@minitui/types';
import { FileLines } from '../../src/writer/file-lines.js';
import { filesIn, folderWords, messagesFor } from '../../src/writer/request.js';
import type { FailedReply, PickedFolder, WriteRequest } from '../../src/writer/contract.js';

interface Expected {
  readonly name: string;
  readonly request: WriteRequest;
  readonly repair: FailedReply | null;
  readonly messages: readonly { readonly role: string; readonly content: string }[];
}

// The words the prototype sent when real models wrote the checked apps, made by the prototype's own code and not
// by the code under test. Two sentences are newer than those runs: that a folder's names are not told, and that
// no line of a file was shown.
const EXPECTED = JSON.parse(
  readFileSync(new URL('./expected/requests.json', import.meta.url), 'utf8'),
) as readonly Expected[];

const shape: FolderShape = { types: { csv: 2 }, oldest: '2025-01', newest: '2025-02', bytes: 2100 };
const build = (folder: PickedFolder | null, problem = 'my books'): WriteRequest => ({
  kind: 'build',
  problem,
  folder,
  size: { cols: 100, rows: 24 },
});
const sent = (request: WriteRequest, repair: FailedReply | null = null): string =>
  messagesFor(request, repair)
    .map((m) => m.content)
    .join('\n');

describe('what the model is told', () => {
  it('has every kind of request to compare with', () => {
    expect(EXPECTED).toHaveLength(12);
  });

  it.each(EXPECTED)('is word for word the checked text: $name', ({ request, repair, messages }) => {
    expect(messagesFor(request, repair)).toEqual(messages);
  });

  it('leaves out a failed reply that was blank, and still says what failed', () => {
    const repair = { reply: ' \n', failure: 'the reply had no fenced js code block' };
    const messages = messagesFor(build(null), repair);
    expect(messages).toEqual([
      ...messagesFor(build(null), null),
      {
        role: 'user',
        content:
          'That reply failed: the reply had no fenced js code block\n\nReply with the whole corrected program.',
      },
    ]);
  });
});

describe('what the model is told of a file', () => {
  const shownLines = (kind: 'csv' | 'other', raw: string): FileLines => {
    const lines = FileLines.from(kind, raw, {});
    if (lines === null) throw new Error('the test file has text');
    return lines;
  };
  // Written out by hand: a sentence that is missing here is one an app gets wrong.
  const WITH_LINES = `The problem, in the person's words:
my books

The person picked a folder. What it holds: 2 files (2 csv), Jan 2025 to Feb 2025, 2 KB. No names.
The person showed you the first lines of one csv file. <tab> stands for a tab, <U+...> for a character that cannot be seen, ~ for the home folder, $TMPDIR for the temporary one and [redacted-secret] for something that was hidden. A long line is cut off, and the lines in the file can end with \\r\\n. These are only the first lines: later lines and other files can have missing, extra or different fields. Read the files when the program runs, and never put these lines into the program as data.
~~~
  Date<tab>Amount
01/03<tab>12,50

~~~
`;
  const lines = shownLines('csv', '  Date\tAmount\n01/03\t12,50\n');

  it('is the lines the person was shown, letter for letter, and how to read them', () => {
    expect(sent(build({ shape, lines }))).toBe(WITH_LINES);
    expect(WITH_LINES).toContain(`~~~\n${lines.text}\n~~~`);
  });

  it('is that nobody asked, or that the person said no, when there are none', () => {
    const start = WITH_LINES.slice(0, WITH_LINES.indexOf('The person showed'));
    expect(sent(build({ shape, lines: 'not asked' }))).toBe(
      `${start}You have not been shown any lines of a file.\n`,
    );
    expect(sent(build({ shape, lines: 'said no' }))).toBe(
      `${start}The person said no to showing you lines of a file.\n`,
    );
  });

  it('is the same for a change and for a repair', () => {
    for (const answer of [lines, 'said no'] as const) {
      const first = sent(build({ shape, lines: answer }));
      const change: WriteRequest = {
        kind: 'change',
        problem: 'my books',
        folder: { shape, lines: answer },
        size: { cols: 100, rows: 24 },
        code: 'draw("hi")',
        done: [],
        want: ['make it red'],
        realError: null,
      };
      expect(sent(change).startsWith(`${first}\nThe program as it is now:`)).toBe(true);
      const repaired = messagesFor(change, { reply: 'BAD', failure: 'app error: X' });
      expect(repaired[0]?.content).toBe(sent(change));
    }
  });

  it('names no kind for a file outside the list', () => {
    const other = sent(build({ shape, lines: shownLines('other', 'abc') }));
    expect(other).toContain('the first lines of one file.');
  });

  it('stays in its place when the file holds the marks that close it', () => {
    const markdown = shownLines('other', 'a\n~~~\nb\n~~~~~\nc');
    expect(sent(build({ shape, lines: markdown }))).toContain(
      `\n~~~~~~\n${markdown.text}\n~~~~~~\n`,
    );
  });
});

describe('the program a change is asked for', () => {
  it('stands in a fence longer than any it holds', () => {
    const code = '/*\n````\nls\n````\n*/\ndraw(1)';
    const text = sent({
      ...build(null),
      kind: 'change',
      code,
      done: [],
      want: ['red'],
      realError: null,
    });
    expect(text).toContain(`\n\`\`\`\`\`js\n${code}\n\`\`\`\`\`\n`);
  });
});

describe('what the model is told of a folder', () => {
  const NAME = 'CANARY-holiday.jpg';

  // Read from text, as a caller in another package could have built it: the types are gone by then.
  it.each([
    ['a kind', `{"csv":2,"${NAME}":9}`, 'null', 'null'],
    ['a count', `{"csv":2,"jpg":"${NAME}"}`, 'null', 'null'],
    ['a count, in quotes', '{"csv":2,"jpg":"20240131"}', 'null', 'null'],
    ['a count, without an end', '{"csv":2,"jpg":1e999}', 'null', 'null'],
    ['the dates', '{"csv":2}', `"${NAME}"`, '"2025-13"'],
    ['the dates, around real ones', '{"csv":2}', '"x2025-01"', `"2025-01-${NAME}"`],
    ['a field of its own', '{"csv":2}', 'null', `null,"names":["${NAME}"]`],
  ])('never holds a name that stands in the place of %s', (_place, types, oldest, newest) => {
    const json = `{"types":${types},"oldest":${oldest},"newest":${newest},"bytes":2100}`;
    const text = sent(build({ shape: JSON.parse(json) as FolderShape, lines: 'not asked' }));
    expect(text).not.toContain('CANARY');
    expect(text).toContain('What it holds: 2 files (2 csv), 2 KB. No names.');
  });

  it('never holds a name that stands in the place of the size, and then gives no size', () => {
    const json = `{"types":{"csv":2},"oldest":null,"newest":null,"bytes":"${NAME}"}`;
    const text = sent(build({ shape: JSON.parse(json) as FolderShape, lines: 'not asked' }));
    expect(text).not.toContain('CANARY');
    expect(text).toContain('What it holds: 2 files (2 csv). No names.');
  });

  it('never holds a name that stands in the place of an error', () => {
    const stored = JSON.parse(`{"realError":"${NAME}"}`) as { realError: 'Error' };
    const text = sent({
      ...build(null),
      kind: 'change',
      code: 'draw(1)',
      done: [],
      want: ['red'],
      ...stored,
    });
    expect(text).not.toContain('CANARY');
    expect(text).toContain('an error of the class Error.');
  });

  it('would show a name the person typed, so the check above can fail', () => {
    expect(sent(build(null, `open ${NAME}`))).toContain(NAME);
  });

  it('counts its files from their kinds', () => {
    expect(filesIn({ ...shape, types: { jpg: 3, txt: 1 } })).toBe(4);
    expect(filesIn({ ...shape, types: {} })).toBe(0);
  });

  it.each([
    [999, '999 B'],
    [1000, '1 KB'],
    [1500, '2 KB'],
    [1e6, '1.0 MB'],
    [1e9, '1.0 GB'],
  ])('gives a size of %d bytes as %s', (bytes, words) => {
    expect(folderWords({ ...shape, bytes })).toContain(`, ${words}. No names.`);
  });

  it('gives one month once and two months as a span', () => {
    expect(folderWords(shape)).toBe('2 files (2 csv), Jan 2025 to Feb 2025, 2 KB. No names.');
    expect(folderWords({ ...shape, newest: '2025-01' })).toContain('(2 csv), Jan 2025, 2 KB');
  });
});
