import { z } from 'zod';

// What minitui knows of an app the model writes and of the folder it reads. Both lists are closed because
// the model is told values from them: a name of the person's file can then never travel in their place.

/** The kinds of files a folder is described by; every file outside the list is 'other'. */
export const FILE_KINDS = [
  'jpg',
  'png',
  'gif',
  'heic',
  'webp',
  'mp4',
  'mov',
  'mkv',
  'webm',
  'avi',
  'mp3',
  'wav',
  'flac',
  'm4a',
  'pdf',
  'txt',
  'md',
  'csv',
  'json',
  'docx',
  'xlsx',
  'pptx',
  'zip',
  'tar',
  'gz',
  'iso',
  'js',
  'py',
  'html',
  'other',
] as const;
export const FileKindSchema = z.enum(FILE_KINDS);
export type FileKind = z.infer<typeof FileKindSchema>;

/** The names of errors an app can stop with that are worth telling the model. */
export const ERROR_NAMES = [
  'Error',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'EvalError',
  'URIError',
  'InternalError',
  'AggregateError',
] as const;
/** Reads the name an app's error came with. An app can name its error anything, so any other text is 'Error'. */
export const ErrorNameSchema = z.enum(ERROR_NAMES).catch('Error');
export type ErrorName = z.infer<typeof ErrorNameSchema>;

/** The area an app draws in, in characters. */
export interface Size {
  readonly cols: number;
  readonly rows: number;
}

/** What may be said of a folder without a word on what is in it: never a name, never a content. */
export interface FolderShape {
  /** How many files there are of each kind; a kind that is missing has none. */
  readonly types: Readonly<Partial<Record<FileKind, number>>>;
  /** The month of the oldest and of the newest file, written YYYY-MM. */
  readonly oldest: string | null;
  readonly newest: string | null;
  readonly bytes: number;
}
