// The one folder the person picked, as the app sees it: a list made once, and the start of a listed file.
import { isUtf8 } from 'node:buffer';
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  type BigIntStats,
} from 'node:fs';
import { join } from 'node:path';
import { EngineFolderError } from '../../errors.js';

export interface Listed {
  readonly name: string;
  /** In bytes. */
  readonly size: number;
  /** Last changed, in whole milliseconds since 1970. */
  readonly time: number;
}

export type FileAnswer =
  | { readonly type: 'file'; readonly i: number; readonly text: string }
  | { readonly type: 'file'; readonly i: number; readonly text: ''; readonly failed: true };

export interface Folder {
  readonly files: readonly Listed[];
  /** The start of the file with this number in `files`. Never throws and never waits for a writer. */
  read(i: number): FileAnswer;
}

/** A listed file and which file on the disk it is, whatever its name points at later. */
interface Bound {
  readonly listed: Listed;
  readonly id: string;
}

const MAX_BYTES = 4096;
/**
 * What one message can carry so that an app still has the room and the time to copy and sort it: with 120,000
 * photos it runs out of memory. A folder over it is refused and not cut, or its totals would be wrong.
 */
const MAX_ENTRIES = 50_000;
const MAX_LIST_BYTES = 10 * 1024 * 1024;
const tooMuch = (): EngineFolderError => new EngineFolderError('the folder holds too much');

// Windows has neither flag. Without O_NONBLOCK, opening a named pipe waits until something writes to it.
const { O_NOFOLLOW, O_NONBLOCK }: Partial<typeof constants> = constants;
const READ_FLAGS = constants.O_RDONLY | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0);

const idOf = (stat: BigIntStats): string => `${String(stat.dev)}:${String(stat.ino)}`;

/** Null for anything but a plain file, and for an entry that is gone by now. */
function bind(folder: string, name: string): Bound | null {
  try {
    const stat = lstatSync(join(folder, name), { bigint: true });
    if (!stat.isFile()) return null;
    return {
      listed: { name, size: Number(stat.size), time: Number(stat.mtimeMs) },
      id: idOf(stat),
    };
  } catch {
    return null;
  }
}

function list(folder: string): readonly Bound[] {
  const entries = readdirSync(folder, { encoding: 'buffer' });
  if (entries.length > MAX_ENTRIES) throw tooMuch();
  const files = entries.flatMap((raw) => {
    // Decoding a name that is not UTF-8 gives another name, and that one may exist.
    const bound = isUtf8(raw) ? bind(folder, raw.toString('utf8')) : null;
    return bound === null ? [] : [bound];
  });
  // Measured as it is sent: a control character in a name takes six bytes there.
  if (Buffer.byteLength(JSON.stringify(files.map((file) => file.listed))) > MAX_LIST_BYTES) {
    throw tooMuch();
  }
  return files;
}

/** Null when the path no longer leads to the listed file. Checked on the open file, which cannot be swapped. */
function startOf(path: string, id: string): string | null {
  const fd = openSync(path, READ_FLAGS);
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || idOf(stat) !== id) return null;
    const bytes = Buffer.alloc(MAX_BYTES);
    return bytes.toString('utf8', 0, readSync(fd, bytes, 0, MAX_BYTES, 0));
  } finally {
    closeSync(fd);
  }
}

function textOf(folder: string, file: Bound | undefined): string | null {
  if (file === undefined) return null;
  try {
    return startOf(join(folder, file.listed.name), file.id);
  } catch {
    return null;
  }
}

function bindFolder(path: string): { readonly folder: string; readonly bound: readonly Bound[] } {
  try {
    // The system's own answer: it follows a link before `..`, and refuses an empty path.
    const real = realpathSync.native(path, { encoding: 'buffer' });
    if (!isUtf8(real)) throw new Error('its real path is not UTF-8');
    const folder = real.toString('utf8');
    const bound = list(folder);
    // A folder may give its names and still refuse every file. That is not an empty folder.
    accessSync(folder, constants.X_OK);
    return { folder, bound };
  } catch (cause) {
    if (cause instanceof EngineFolderError) throw cause;
    throw new EngineFolderError('the folder cannot be listed', { cause });
  }
}

/** Lists the folder once, following no links in it. Throws `EngineFolderError` when it cannot be listed or holds too much. */
export function openFolder(path: string | null): Folder {
  const { folder, bound } = path === null ? { folder: '', bound: [] } : bindFolder(path);
  return {
    files: bound.map((file) => file.listed),
    read(i) {
      const text = textOf(folder, bound[i]);
      return text === null
        ? { type: 'file', i, text: '', failed: true }
        : { type: 'file', i, text };
    },
  };
}
