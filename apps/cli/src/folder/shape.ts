// What may be said of a folder: kinds from a closed list, months and a size. A name is read here and goes no further.
import type { Folder } from '@minitui/exec';
import { FileKindSchema, type FileKind, type FolderShape } from '@minitui/types';

const ALIAS: Readonly<Record<string, FileKind>> = { jpeg: 'jpg', htm: 'html' };

export function kindOf(name: string): FileKind {
  const ending = /[^.]\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  return FileKindSchema.catch('other').parse(ALIAS[ending] ?? ending);
}

/** Null for a time that has no year of four digits: a damaged disk can hold any number. */
function monthOf(time: number): string | null {
  const date = new Date(time);
  const month = Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 7);
  return /^\d{4}-\d{2}$/.test(month) ? month : null;
}

/** All the model may know of a folder before the person shows it lines of a file. */
export function shapeOf(files: Folder['files']): FolderShape {
  const types: Partial<Record<FileKind, number>> = {};
  for (const { name } of files) {
    const kind = kindOf(name);
    types[kind] = (types[kind] ?? 0) + 1;
  }
  const months = [...new Set(files.map((file) => monthOf(file.time)))]
    .filter((month) => month !== null)
    .sort();
  return {
    types,
    oldest: months[0] ?? null,
    newest: months.at(-1) ?? null,
    bytes: files.reduce((sum, file) => sum + file.size, 0),
  };
}
