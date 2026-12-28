import {
  closeSync,
  ftruncateSync,
  futimesSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FILE_KINDS, type FileKind, type FolderShape } from '@minitui/types';

// A folder to try an app on before the person's own: the same kinds, months and size, and nothing that is theirs.

interface MadeUp {
  readonly kind: FileKind;
  readonly name: string;
  readonly size: number;
  readonly time: number;
}

/** Enough to show an app that sorts slowly: names beyond Latin letters take a second from about 15,000 on. */
const MOST = 20_000;
const WORDS = ['file', 'photo', 'фото', '写真', 'şəkil', 'Été'];
/** How much of a file is written: what an app can read of it, and more. */
const FILLED = 8192;

/** At most MOST in all, and one at least of each kind there is; the largest kind gives way. */
function kindsOf(shape: FolderShape): readonly FileKind[] {
  const counts = FILE_KINDS.map((kind) => ({ kind, count: shape.types[kind] ?? 0 }))
    .filter(({ count }) => count > 0)
    .sort((a, b) => a.count - b.count);
  const all = counts.reduce((sum, { count }) => sum + count, 0);
  let room = Math.min(all, MOST);
  return counts.flatMap(({ kind, count }, i) => {
    const last = i === counts.length - 1;
    const some = last ? room : Math.max(1, Math.floor((count * Math.min(all, MOST)) / all));
    room -= some;
    return Array.from({ length: some }, () => kind);
  });
}

const monthNo = (month: string | null): number => {
  const [year = 2025, at = 1] = (month ?? '2025-01').split('-').map(Number);
  return year * 12 + at - 1;
};

/** From half to one and a half times the middle, in pairs that make up two middles; the last takes what is left. */
function sizesOf(bytes: number, count: number): readonly number[] {
  const middle = bytes / Math.max(1, count);
  const sizes = Array.from({ length: Math.max(0, count - 1) }, (_, i) => {
    const share = (((i >> 1) * 7919) % 10_007) / 10_007;
    return Math.floor(middle * (i % 2 === 0 ? 0.5 + share : 1.5 - share));
  });
  return count === 0 ? [] : [...sizes, bytes - sizes.reduce((sum, size) => sum + size, 0)];
}

/** The files without the disk. A shape without months is given January 2025. */
export function madeUpFiles(shape: FolderShape): readonly MadeUp[] {
  const kinds = kindsOf(shape);
  const last = kinds.length - 1;
  const from = monthNo(shape.oldest);
  const span = monthNo(shape.newest) - from;
  const sizes = sizesOf(shape.bytes, kinds.length);
  return kinds.map((kind, i) => {
    const month = from + (last === 0 ? 0 : Math.round((i / last) * span));
    const ending = kind === 'other' ? '' : `.${kind}`;
    return {
      kind,
      name: `${WORDS[i % WORDS.length] ?? 'file'}-${String(i + 1).padStart(5, '0')}${ending}`,
      size: sizes[i] ?? 0,
      time: Date.UTC(Math.floor(month / 12), month % 12, 1 + ((i * 11) % 28), i % 24, i % 60),
    };
  });
}

const text = (line: (n: number) => string): string =>
  Array.from({ length: 400 }, (_, i) => `${line(i + 1)}\n`).join('');
const day = (n: number): string => String((n % 28) + 1).padStart(2, '0');
const TEXT: Readonly<Partial<Record<FileKind, string>>> = {
  txt: text((n) => `made up line ${n}`),
  md: `# Made up\n\n${text((n) => `made up line ${n}`)}`,
  csv: `date,name,amount\n${text((n) => `2025-01-${day(n)},made up ${n},${n}.50`)}`,
  // blanks behind it, so that the start of the file can be parsed however much of it is read
  json: `{"made":"up"}${' '.repeat(FILLED)}`,
  html: text((n) => `<p>made up line ${n}</p>`),
  js: text((n) => `// made up line ${n}`),
  py: text((n) => `# made up line ${n}`),
};
const START: ReadonlyMap<FileKind, Buffer> = new Map(
  FILE_KINDS.map((kind) => [kind, Buffer.from(TEXT[kind] ?? 'MADE UP').subarray(0, FILLED)]),
);

/** In the month that is not over, no later than now: a real folder has no such file. */
function notAhead(time: number, now: number): number {
  const monthOf = (at: number): string => new Date(at).toISOString().slice(0, 7);
  return monthOf(time) === monthOf(now) ? Math.min(time, now) : time;
}

function make(path: string, { kind, size, time }: MadeUp): void {
  const file = openSync(path, 'wx', 0o600);
  try {
    writeSync(file, START.get(kind) ?? Buffer.alloc(0));
    ftruncateSync(file, size); // shorter, or longer by what takes no room on most disks
    // as a date, because Node reads a number below 0 as now
    const at = new Date(notAhead(time, Date.now()));
    futimesSync(file, at, at);
  } finally {
    closeSync(file);
  }
}

export interface MadeUpFolder {
  readonly path: string;
  /** Can be called again. */
  remove(): void;
}

/** The caller removes it, however the trial ends. Throws when the disk does not take it, and leaves nothing then. */
export function makeFolder(shape: FolderShape): MadeUpFolder {
  const path = mkdtempSync(join(tmpdir(), 'minitui-made-up-'));
  const remove = (): void => {
    rmSync(path, { recursive: true, force: true });
  };
  try {
    for (const file of madeUpFiles(shape)) make(join(path, file.name), file);
  } catch (error) {
    remove();
    throw error;
  }
  return { path, remove };
}
