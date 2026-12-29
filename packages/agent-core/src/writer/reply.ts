import type { RedactionPolicy } from '../visibility/index.js';
import type { PickedFolder } from './contract.js';
import { filesIn } from './request.js';
import { cleaned, cut } from './text.js';

/** What a reply turned out to be. */
export type Reading =
  | { readonly kind: 'code'; readonly code: string; readonly guessed: string }
  | { readonly kind: 'needs-folder' | 'needs-lines' }
  | { readonly kind: 'unusable'; readonly why: string };

const MAX_GUESSED = 80;

const QUESTION = /^\s*NEEDS:\s*(folder|lines)\.?\s*$/i;
const GUESSED = /^GUESSED:[ \t]*(.*)$/m;
const PROGRAM = /^(?:js|javascript|mjs)\b/i;
const ONLY_PROGRAM = /^(?:js|javascript|mjs)$/i;
const NAMED_PROGRAM = /^(?:js|javascript|mjs)(?:\s+\S+\.[cm]?js)?$/i;
const FENCE_FIRST = /^[ \t]*(`{3,})/;
const DRAWS = /\bdraw\s*\(/;

interface Block {
  readonly mark: string;
  readonly code: string;
  /** Where its code starts, and where the line that closes it ends. */
  readonly from: number;
  readonly end: number;
}

const unusable = (why: string): Reading => ({ kind: 'unusable', why });

// The block that opens in this line: its mark, empty when it has none, and the length of its fence. At the start
// of a line any words can follow the fence. Inside a line it opens one only as the last thing there, and not when
// it closes three backticks before it: a sentence can name a word, or a fence, in backticks.
function openedBy(line: string): { readonly mark: string; readonly fence: number } | null {
  const [before = '', ...parts] = line.split(/`{3,}/);
  const mark = parts.at(-1)?.trim();
  if (mark === undefined || mark.includes('`')) return null;
  const opened = { mark, fence: line.match(/`{3,}/g)?.at(-1)?.length ?? 0 };
  if (parts.length === 1 && before.trim() === '') return opened;
  return (mark === '' || ONLY_PROGRAM.test(mark)) && parts.length % 2 === 1 ? opened : null;
}

interface Line {
  readonly from: number;
  readonly next: number;
  /** The length of the fence it starts with, 0 without one. */
  readonly fence: number;
  /** The block that would open here, and whether its mark is a program's. */
  readonly opened: { readonly mark: string; readonly fence: number } | null;
  readonly program: boolean;
}

function linesOf(text: string): readonly Line[] {
  let next = 0;
  return text.split('\n').map((line) => {
    const from = next;
    next += line.length + 1;
    const opened = openedBy(line);
    const fence = FENCE_FIRST.exec(line)?.[1]?.length ?? 0;
    return { from, next, fence, opened, program: PROGRAM.test(opened?.mark ?? '') };
  });
}

// For each line, the longest fence that can close a block from there on.
function closingFrom(lines: readonly Line[]): readonly number[] {
  let longest = 0;
  return lines
    .toReversed()
    .map(({ fence }) => (longest = Math.max(longest, fence)))
    .toReversed();
}

// Whether the line is only text of the open block: it starts with no fence, or with a shorter one. A program that
// starts there is text only of another program. Any other block was then never closed, or is a wrapper around the
// whole reply, and must not hide the program.
const isTextOf = (open: Line, line: Line): boolean =>
  line.fence < (open.opened?.fence ?? 0) && (line.fence === 0 || !line.program || open.program);

// The blocks that are closed. A fence opens one only when a later line can close it. The words behind a closing
// fence do not matter, unless they are the mark of a program that can be closed itself. Inside a line a program opens only where no block is open, or a text the app
// holds would be taken for the app.
function blocksIn(text: string): readonly Block[] {
  const lines = linesOf(text);
  const closing = closingFrom(lines);
  const blocks: Block[] = [];
  let open: Line | null = null;
  for (const [i, line] of lines.entries()) {
    if (open !== null && isTextOf(open, line)) continue;
    const closable = line.opened !== null && (closing[i + 1] ?? 0) >= line.opened.fence;
    if (open !== null && !(line.program && closable)) {
      const code = text.slice(open.next, line.from - 1).replace(/\r$/, '');
      blocks.push({ mark: open.opened?.mark ?? '', code, from: open.next, end: line.next });
      open = null;
    } else if (closable) {
      open = line;
    }
  }
  return blocks;
}

// The app among the blocks: marked as a program, with the name of a file or without, or else with more words after the mark, as a
// sentence can have, or else without a mark. Of several the last that draws, because a model that thinks better
// of its first one writes a second, and also shows a line of the app again to say what can be changed in it.
function appIn(blocks: readonly Block[]): Block | undefined {
  const kinds = [
    blocks.filter(({ mark }) => NAMED_PROGRAM.test(mark)),
    blocks.filter(({ mark }) => PROGRAM.test(mark)),
    blocks.filter(({ mark }) => mark === ''),
  ];
  const kind = kinds.find((found) => found.length > 0);
  return kind?.findLast(({ code }) => DRAWS.test(code)) ?? kind?.at(-1);
}

// The line about the guess that belongs to the app: the nearest text before it that has one, and only then the
// text after it. What stands inside a block is not such a line.
function guessFor(app: Block, blocks: readonly Block[], reply: string): string {
  const texts = [...blocks.map(({ from }) => from), reply.length].map((to, i) =>
    reply.slice(blocks[i - 1]?.end ?? 0, to),
  );
  const at = blocks.indexOf(app) + 1;
  const nearest = [...texts.slice(0, at).reverse(), ...texts.slice(at)];
  return nearest.map((text) => GUESSED.exec(text)?.[1]).find((line) => line !== undefined) ?? '';
}

// A question the person cannot answer, or has answered, goes back to the model as a failed reply: asked again
// as a question it could go round for ever, each round a paid call.
function questionIn(text: string, folder: PickedFolder | null): Reading | null {
  switch (QUESTION.exec(text)?.[1]?.toLowerCase()) {
    case 'folder':
      return folder === null
        ? { kind: 'needs-folder' }
        : unusable('a folder was already picked; reply with the program');
    case 'lines':
      if (folder === null) {
        return unusable(
          'no folder is picked, so there are no lines to show; ask for the folder if the program needs one',
        );
      }
      return folder.lines === 'not asked' && filesIn(folder.shape) > 0
        ? { kind: 'needs-lines' }
        : unusable('no more lines can be shown; reply with the program');
    default:
      return null;
  }
}

/**
 * Reads the model's reply. `ended` says whether the model finished it or it was cut off; `folder` is what was
 * sent with the request, which decides whether a question can still be asked. The reasons of an unusable reply
 * are written for the model: it is told them when it tries again.
 */
export function readReply(args: {
  readonly text: string;
  readonly ended: 'stop' | 'cut';
  readonly folder: PickedFolder | null;
  readonly policy: RedactionPolicy;
}): Reading {
  const { text, ended, folder, policy } = args;
  const question = questionIn(text, folder);
  if (question !== null) return question;
  if (ended === 'cut') return unusable('the reply was cut off because it was too long');
  const blocks = blocksIn(text);
  const app = appIn(blocks);
  if (app === undefined) return unusable('the reply had no fenced js code block');
  const { code } = app;
  if (code.trim() === '') return unusable('the code block was empty');
  const guessed = cleaned(guessFor(app, blocks, text), policy);
  // A question put in a block is still a question, and no program is that one line.
  return (
    questionIn(code, folder) ?? {
      kind: 'code',
      code,
      guessed: cut(guessed.replace(/\s+/g, ' ').trim(), MAX_GUESSED),
    }
  );
}
