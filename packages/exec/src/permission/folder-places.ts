// Which folders an app may be given, and which files in them it is not told of. The places and the names are
// those of secret-paths.ts and of the hard floor; nothing here is a list of its own.
import { realpathSync } from 'node:fs';
import { userInfo } from 'node:os';
import { isAbsolute, posix, resolve, sep } from 'node:path';
import type { FolderRefusal } from '../errors.js';
import { checkHardFloor } from './hard-floor.js';
import {
  HOME_SECRET_DIRS,
  HOME_SECRET_FILES,
  isSecretFileName,
  SANDBOX_ONLY_READ_DENY,
  storeDir,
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

/** What the system and the environment say of the person, apart from `HOME`, which can be empty or wrong. */
export interface Person {
  /** The home the system keeps for the account. Null when it knows none. */
  readonly account: string | null;
  /** `XDG_CONFIG_HOME`: where settings are kept instead of `~/.config`. Counts only as an absolute path. */
  readonly config: string | undefined;
}

function currentPerson(): Person {
  const config = process.env.XDG_CONFIG_HOME;
  try {
    return { account: userInfo().homedir, config };
  } catch {
    return { account: null, config };
  }
}

const isIn = (path: string, folder: string): boolean =>
  path === folder || path.startsWith(`${folder}/`);

/** Why an app may not be given this folder, in any mode. Null when it may. */
export function refusalOf(
  spellings: readonly string[],
  host: Host = currentHost(),
  person: Person = currentPerson(),
): FolderRefusal | null {
  const homes = [host.home, person.account ?? ''].filter((home) => isAbsolute(home));
  // Without a home nobody can say which folders are the person's own.
  if (homes.length === 0) return 'can hold secrets';
  const form = (path: string): string =>
    foldsCase(host.platform) ? foldCase(slashed(path)) : slashed(path);
  const folders = spellings.map(form);
  const wide = homes.flatMap(both).flatMap((home) => [...homeRoots(home, host.platform)]);
  if (folders.some((folder) => ['/', ...wide.map(form)].includes(folder))) return 'is too wide';
  const config = person.config ?? '';
  const closed = [
    ...SYSTEM_SECRET_DIRS,
    ...both(host.store),
    ...(isAbsolute(config) ? both(config) : []),
    ...homes.flatMap((home) =>
      [
        storeDir({}, home),
        ...[...SANDBOX_ONLY_READ_DENY, ...HOME_SECRET_DIRS].map((dir) => `${home}/${dir}`),
      ].flatMap(both),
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
