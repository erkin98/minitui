import { ErrorNameSchema, FILE_KINDS, type FileKind, type FolderShape } from '@minitui/types';
import type { ProviderMessage } from '../provider/provider-types.js';
import type { FailedReply, PickedFolder, WriteRequest } from './contract.js';

// The words around what the person typed. A model writes a different app for a different sentence, so none is
// changed by the way; the tests hold the whole text of each kind of request.

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

// Only a year and a month pass: any other text in a date's place is left out.
function monthOf(date: string | null): string | null {
  const parts = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(date ?? '');
  const name = MONTHS[Number(parts?.[2]) - 1];
  return name === undefined ? null : `${name} ${parts?.[1]}`;
}

function sizeWords(bytes: number): string {
  if (!Number.isFinite(bytes)) return '';
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} B`;
}

// A number that is not one is nothing: whatever else stands in its place is never printed.
const amount = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);

// Read by the names of the list and never by the names in the object, so a name that got in there stays there.
const kindsIn = (shape: FolderShape): readonly (readonly [FileKind, number])[] =>
  FILE_KINDS.map((kind) => [kind, amount(shape.types[kind] ?? 0)] as const)
    .filter(([, count]) => count > 0)
    .toSorted(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));

/** How many files a folder holds. */
export const filesIn = (shape: FolderShape): number =>
  kindsIn(shape).reduce((sum, [, count]) => sum + count, 0);

/** The words the model is given for a folder; the screen shows the person the same ones. */
export function folderWords(shape: FolderShape): string {
  const files = filesIn(shape);
  if (files === 0) return '0 files (an empty folder). No names.';
  const kinds = kindsIn(shape)
    .map(([kind, count]) => `${count} ${kind}`)
    .join(', ');
  const months = new Set([monthOf(shape.oldest), monthOf(shape.newest)].filter((m) => m !== null));
  const facts = [`${files} files (${kinds})`, [...months].join(' to '), sizeWords(shape.bytes)];
  return `${facts.filter((fact) => fact !== '').join(', ')}. No names.`;
}

// At least three of the mark, and more than any run of it in the text, so that nothing in the text ends the block.
function fenceFor(mark: '~' | '`', text: string): string {
  let longest = 2;
  let run = 0;
  for (const char of text) {
    run = char === mark ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return mark.repeat(longest + 1);
}

function lineWords(lines: PickedFolder['lines']): string {
  if (lines === 'not asked') return 'You have not been shown any lines of a file.\n';
  if (lines === 'said no') return 'The person said no to showing you lines of a file.\n';
  const file = lines.kind === 'other' ? 'file' : `${lines.kind} file`;
  const fence = fenceFor('~', lines.text);
  return (
    `The person showed you the first lines of one ${file}. ` +
    '<tab> stands for a tab, <U+...> for a character that cannot be seen, ~ for the home folder, ' +
    '$TMPDIR for the temporary one and [redacted-secret] for something that was hidden. ' +
    'A long line is cut off, and the lines in the file can end with \\r\\n. ' +
    'These are only the first lines: later lines and other files can have missing, extra or different fields. ' +
    'Read the files when the program runs, and never put these lines into the program as data.\n' +
    `${fence}\n${lines.text}\n${fence}\n`
  );
}

const folderPart = (folder: PickedFolder | null): string =>
  folder === null
    ? 'No folder has been picked.\n'
    : `The person picked a folder. What it holds: ${folderWords(folder.shape)}\n${lineWords(folder.lines)}`;

const listed = (wishes: readonly string[], from: number): string =>
  wishes.map((wish, i) => `${from + i + 1}. ${wish}\n`).join('');

// The wishes are told apart by whether the code holds them already: given as one list, the model did the old
// ones a second time and so undid them.
function changePart(request: Extract<WriteRequest, { readonly kind: 'change' }>): string {
  const { code, done, want, realError } = request;
  const kept =
    done.length === 0
      ? ''
      : '\nAlready in the program above, asked for earlier and done: keep them and do not apply them again. ' +
        "Where the program differs from the problem's first words, it is because of these:\n" +
        listed(done, 0);
  const wanted =
    want.length === 1
      ? '\nWhat the person wants now:\n'
      : '\nWhat the person wants now, oldest first (the earlier of these could not be built before, ' +
        'so they are not in the program yet):\n';
  const error =
    realError === null
      ? ''
      : "\nWhen the program ran on the person's own folder it stopped with an error of the class " +
        `${ErrorNameSchema.parse(realError)}. The message is withheld, because it can hold a file name.\n`;
  const fence = fenceFor('`', code);
  return (
    `\nThe program as it is now:\n${fence}js\n${code}\n${fence}\n${kept}${wanted}${listed(want, done.length)}${error}` +
    '\nReply with the whole corrected program.\n'
  );
}

/** The request as the model reads it; the prompt it works from is sent beside it. */
export function messagesFor(
  request: WriteRequest,
  repair: FailedReply | null,
): readonly ProviderMessage[] {
  const asked: ProviderMessage = {
    role: 'user',
    content:
      `The problem, in the person's words:\n${request.problem}\n\n${folderPart(request.folder)}` +
      (request.kind === 'change' ? changePart(request) : ''),
  };
  if (repair === null) return [asked];
  const failed: ProviderMessage = {
    role: 'user',
    content: `That reply failed: ${repair.failure}\n\nReply with the whole corrected program.`,
  };
  // A message without text is not one the model API takes.
  if (repair.reply.trim() === '') return [asked, failed];
  return [asked, { role: 'assistant', content: repair.reply }, failed];
}
