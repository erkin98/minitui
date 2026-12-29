import { CONSENT_FORBIDDEN } from '@minitui/sanitizer';
import type { FileKind } from '@minitui/types';
import type { RedactionPolicy } from '../visibility/index.js';
import { redactAround } from '../visibility/redaction.js';
import { cut } from './text.js';

const MAX_LINES = 12;
const MAX_LINE = 200;
const MAX_TEXT = 1200;

// What is written out so that the person sees it: CONSENT_FORBIDDEN, and the characters that draw as nothing and
// are ordinary text to it, such as the variation selectors (a sentence can be hidden in a run of them). A tab has
// a mark of its own, and a line end is one.
const MARKED = new RegExp(
  `(?![\\t\\n])(?:${CONSENT_FORBIDDEN.source}|\\p{Default_Ignorable_Code_Point})`,
  'gu',
);

// A control character other than a tab or a line end. A file that holds one is not shown at all: cleaned up, a
// colour code or a page break can leave a letter in front of a key, or an empty byte beside each of its letters
// (a text in UTF-16), and then no pattern finds the key while a person still reads it.
const NOT_PLAIN_TEXT = /[^\P{Cc}\t\n\r]/u;

const codeOf = (char: string): string =>
  `<U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}>`;

const visible = (line: string): string => line.replace(MARKED, codeOf).replaceAll('\t', '<tab>');

/**
 * The first lines of one of the person's files, in the one form that is both shown to the person and sent to
 * the model. Only `from` makes one, so whoever holds it holds a text that can be shown as it is, without any
 * secret of a form the program knows. It says nothing about consent: it is handed on only after the person saw
 * it and said yes, and that yes is the last guard for a secret of another form.
 */
export class FileLines {
  readonly #text: string;

  private constructor(
    readonly kind: FileKind,
    text: string,
  ) {
    this.#text = text;
  }

  get text(): string {
    return this.#text;
  }

  /** Null when there is nothing to show: no text, or a file NOT_PLAIN_TEXT refuses, as any in UTF-16 with a key. */
  static from(kind: FileKind, raw: string, policy: RedactionPolicy): FileLines | null {
    if (NOT_PLAIN_TEXT.test(raw)) return null;
    // Secrets go before anything is cut: a cut through one would leave its first half in place. They are looked for
    // around the marks as well, because a person reads a key with one inside, and so does the model.
    const lines = redactAround(raw.replaceAll('\r\n', '\n'), policy, MARKED)
      .split('\n')
      .slice(0, MAX_LINES)
      .map((line) => cut(visible(line), MAX_LINE));
    const text = cut(lines.join('\n'), MAX_TEXT);
    return text.trim() === '' ? null : new FileLines(kind, text);
  }
}
