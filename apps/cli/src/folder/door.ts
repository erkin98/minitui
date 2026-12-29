// The door between a folder the person picked and everything that wants to know of it: the person sees its path and
// its files, the model its shape and the lines the person said yes to, the app what startApp gives it.
import { isAbsolute } from 'node:path';
import { FileLines, type RedactionPolicy } from '@minitui/agent-core';
import { EngineFolderError, openFolder, type Folder } from '@minitui/exec';
import { CONSENT_FORBIDDEN } from '@minitui/sanitizer';
import type { FolderShape } from '@minitui/types';
import { kindOf, shapeOf } from './shape.js';
import { HIDDEN_NAME, NO_FOLDER, refusalWords } from './words.js';

export interface OpenDoor {
  readonly kind: 'open';
  /** Where the folder really is. It is what is shown, kept with an app and given to `startApp`. */
  readonly path: string;
  readonly shape: FolderShape;
  /** How many files are not in `files` because their names are those of secret files. */
  readonly leftOut: number;
  /** For the person alone, to pick from. Raw: a name is cleaned before it is drawn, and is never sent. */
  readonly files: Folder['files'];
  /** Null when the file with this number has no lines to show. They go to the model only after a yes. */
  firstLines(i: number): FileLines | null;
}
export type Door = OpenDoor | { readonly kind: 'refused'; readonly why: string };

/**
 * A text that goes on, up to where it can be trusted: without its last line, or without its last word when no other
 * line has text. A key that is cut there has no form any pattern knows.
 */
function whole(text: string): string {
  const lines = text.slice(0, text.lastIndexOf('\n') + 1);
  // U+FEFF is a blank to `\s`, and can stand inside a key
  return lines.trim() === '' ? text.replace(/(?<!\S)[\S\ufeff]+$/, '') : lines;
}

function textOf({
  bytes,
  cut,
}: {
  readonly bytes: Uint8Array;
  readonly cut: boolean;
}): string | null {
  try {
    // The app gets the mark at the start of a file, so the model sees it too. With `stream` a letter that was
    // cut in two at the end is left out and is no error.
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes, {
      stream: cut,
    });
    return cut ? whole(text) : text;
  } catch {
    return null;
  }
}

/** The one way to a folder, a stored one included: that is only text from a file, and is judged again each time. */
export function openDoor(path: string, policy: RedactionPolicy): Door {
  if (!isAbsolute(path)) return { kind: 'refused', why: NO_FOLDER };
  try {
    const folder = openFolder(path);
    if (CONSENT_FORBIDDEN.test(folder.path)) {
      return { kind: 'refused', why: HIDDEN_NAME };
    }
    return {
      kind: 'open',
      path: folder.path,
      shape: shapeOf(folder.files),
      leftOut: folder.leftOut,
      files: folder.files,
      firstLines(i) {
        const start = folder.start(i);
        const text = start === null ? null : textOf(start);
        return text === null
          ? null
          : FileLines.from(kindOf(folder.files[i]?.name ?? ''), text, policy);
      },
    };
  } catch (error) {
    if (error instanceof EngineFolderError) return { kind: 'refused', why: refusalWords(error) };
    throw error;
  }
}
