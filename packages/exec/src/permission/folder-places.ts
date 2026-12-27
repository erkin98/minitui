// Which folders an app may be given, and which files in them it is not told of. The places and the names are
// those of secret-paths.ts and of the hard floor; nothing here is a list of its own.
import { realpathSync } from 'node:fs';
import { posix, resolve, sep } from 'node:path';
import type { FolderRefusal } from '../errors.js';
import { checkHardFloor } from './hard-floor.js';
import {
  HOME_SECRET_DIRS,
  HOME_SECRET_FILES,
  isSecretFileName,
  SANDBOX_ONLY_READ_DENY,
  SYSTEM_SECRET_DIRS,
} from './secret-paths.js';
import { currentHost, foldCase, foldsCase, homeRoots, type Host } from './shell/host.js';

const NO_COMMAND = { raw: '', roots: [], hasSubstitution: false, parseError: false } as const;

const slashed = (path: string): string => posix.normalize(resolve(path).split(sep).join('/'));

/** The path, and where it leads when it is a link. */
function both(path: string): readonly string[] {
  try {
    return [path, realpathSync.native(path)];
  } catch {
    return [path];
  }
}

const isIn = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(`${folder}/`);

/** Why an app may not be given this folder, in any mode. Null when it may. */
export function refusalOf(
  spellings: readonly string[],
  host: Host = currentHost(),
): FolderRefusal | null {
  const form = (path: string): string =>
    foldsCase(host.platform) ? foldCase(slashed(path)) : slashed(path);
  const folders = spellings.map(form);
  const homes = both(host.home).flatMap((home) => [...homeRoots(home, host.platform)]);
  if (folders.some((folder) => ['/', ...homes.map(form)].includes(folder))) return 'is too wide';
  const closed = [
    ...SYSTEM_SECRET_DIRS,
    ...both(host.store),
    ...[...SANDBOX_ONLY_READ_DENY, ...HOME_SECRET_DIRS].flatMap((dir) =>
      both(`${host.home}/${dir}`),
    ),
  ].map(form);
  const secret = folders.some(
    (folder) =>
      closed.some((place) => isIn(folder, place)) ||
      checkHardFloor(NO_COMMAND, [folder], host).blocked,
  );
  return secret ? 'can hold secrets' : null;
}

/** Whether a file is secret by its name, wherever it lies. In any case: a stick can come from another system. */
export function isSecretFile(name: string): boolean {
  const small = name.toLowerCase();
  return isSecretFileName(small) || HOME_SECRET_FILES.includes(small);
}
