import { EngineFolderError, type FolderRefusal } from '@minitui/exec';

// What the person reads at the folder door, in minitui's own words: never a path, nor anything out of a file.

/** Asked when the model needs a folder. */
export const FOLDER_QUESTION = 'Which folder has the files?';
/** Stands with the lines of a file while the person decides whether the model gets them. */
export const LINES_WARNING =
  'The model gets these lines and nothing else of the file. If you say no, the app may read the file wrongly and show wrong totals as if they were right.';
/** For a file `firstLines` gives null for. */
export const NO_LINES =
  'No lines of that file can be shown. It may be empty, closed to you, changed since the folder was opened, not plain text, or begin with empty lines or a very long one. Pick another one, or say no.';
export const leftOutWords = (count: number): string =>
  count === 1
    ? '1 file left out: by its name it holds a key or a password'
    : `${count} files left out: by their names they hold keys or passwords`;

export const NO_FOLDER = 'There is no such folder.';
export const HIDDEN_NAME = 'The path of that folder has characters that cannot be shown.';
const REFUSED: Readonly<Record<FolderRefusal, string>> = {
  'cannot be listed': 'That folder cannot be read.',
  'holds too much':
    'That folder holds more than 50,000 files and folders, or too many long names. Pick a smaller one.',
  'can hold secrets': 'That place can hold keys or passwords, so no app may read it.',
  'is too wide': 'Pick a folder inside this one: the files that lie here can hold passwords.',
};

/** For a refusal at the door, and for one at the start of an app, which lists the folder again. */
export function refusalWords(error: EngineFolderError): string {
  const { cause } = error;
  const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
  if (code === 'ENOENT') return NO_FOLDER;
  if (code === 'ENOTDIR') return 'That is not a folder.';
  return REFUSED[error.why];
}
