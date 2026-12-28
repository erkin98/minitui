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
import { isSecretFile, refusalOf } from '../../permission/folder-places.js';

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

/** The start of a file, as bytes. `cut` says that the file goes on. */
export interface Start {
  readonly bytes: Buffer;
  readonly cut: boolean;
}

export interface Folder {
  /** Where the folder really is, with every link followed. Empty when no folder was picked. */
  readonly path: string;
  readonly files: readonly Listed[];
  /** How many files are not in `files` because their names are those of secret files. */
  readonly leftOut: number;
  /**
   * Null for a file that cannot be read or is no longer the listed one, as far as the disk tells: it can give the
   * number of a deleted file to a new one. Never throws.
   */
  start(i: number): Start | null;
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
const tooMuch = (): EngineFolderError => new EngineFolderError('holds too much');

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

interface Contents {
  readonly bound: readonly Bound[];
  readonly leftOut: number;
}

function list(folder: string): Contents {
  const entries = readdirSync(folder, { encoding: 'buffer' });
  if (entries.length > MAX_ENTRIES) throw tooMuch();
  const all = entries.flatMap((raw) => {
    // Decoding a name that is not UTF-8 gives another name, and that one may exist.
    const bound = isUtf8(raw) ? bind(folder, raw.toString('utf8')) : null;
    return bound === null ? [] : [bound];
  });
  const files = all.filter((file) => !isSecretFile(file.listed.name));
  // Measured as it is sent: a control character in a name takes six bytes there.
  if (Buffer.byteLength(JSON.stringify(files.map((file) => file.listed))) > MAX_LIST_BYTES) {
    throw tooMuch();
  }
  return { bound: files, leftOut: all.length - files.length };
}

/** Null when the path no longer leads to the listed file. Checked on the open file, which cannot be swapped. */
function startOf(path: string, id: string): Start | null {
  const fd = openSync(path, READ_FLAGS);
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || idOf(stat) !== id) return null;
    const bytes = Buffer.alloc(MAX_BYTES + 1);
    let length = 0;
    // One read may give less than there is, on a network disk for example.
    for (let got = -1; got !== 0 && length < bytes.length; length += got) {
      got = readSync(fd, bytes, length, bytes.length - length, length);
    }
    return { bytes: bytes.subarray(0, Math.min(length, MAX_BYTES)), cut: length > MAX_BYTES };
  } finally {
    closeSync(fd);
  }
}

function readStart(folder: string, file: Bound | undefined): Start | null {
  if (file === undefined) return null;
  try {
    return startOf(join(folder, file.listed.name), file.id);
  } catch {
    return null;
  }
}

type Refusal = typeof refusalOf;

function bindFolder(path: string, refusal: Refusal): Contents & { readonly folder: string } {
  try {
    // The system's own answer: it follows a link before `..`, and refuses an empty path.
    const real = realpathSync.native(path, { encoding: 'buffer' });
    if (!isUtf8(real)) throw new Error('its real path is not UTF-8');
    const folder = real.toString('utf8');
    // Here and nowhere else, so every start of an app is judged, on the path that is listed next.
    const why = refusal([path, folder]);
    if (why !== null) throw new EngineFolderError(why);
    const contents = list(folder);
    // A folder may give its names and still refuse every file. That is not an empty folder.
    accessSync(folder, constants.X_OK);
    return { folder, ...contents };
  } catch (cause) {
    if (cause instanceof EngineFolderError) throw cause;
    throw new EngineFolderError('cannot be listed', { cause });
  }
}

/** With another rule than minitui's own. For its tests, which need folders that only the system can make. */
export const openWith =
  (refusal: Refusal) =>
  (path: string | null): Folder => {
    const { folder, bound, leftOut } =
      path === null ? { folder: '', bound: [], leftOut: 0 } : bindFolder(path, refusal);
    const start = (i: number): Start | null => readStart(folder, bound[i]);
    return {
      path: folder,
      files: bound.map((file) => file.listed),
      leftOut,
      start,
      read(i) {
        const text = start(i)?.bytes.toString('utf8');
        return text === undefined
          ? { type: 'file', i, text: '', failed: true }
          : { type: 'file', i, text };
      },
    };
  };

/**
 * Lists the folder once, following no links in it. Throws `EngineFolderError` when it cannot be listed, holds too much
 * or is not for an app, in every mode.
 */
export const openFolder = openWith(refusalOf);
