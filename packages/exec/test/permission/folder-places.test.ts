import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openWith } from '../../src/exec/engine/folder.js';
import { isSecretFile, refusalOf } from '../../src/permission/folder-places.js';
import { HOME_SECRET_DIRS, storeDir } from '../../src/permission/secret-paths.js';
import type { Host } from '../../src/permission/shell/host.js';

const WIDE = 'is too wide';
const SECRET = 'can hold secrets';

let base: string; // everything a test makes is under it
let home: string;

const make = (...paths: readonly string[]): void => {
  for (const path of paths) mkdirSync(path, { recursive: true });
};
const hostOf = (at: string, platform = 'linux'): Host => ({
  home: at,
  platform,
  store: storeDir({}, at),
});

/** What the door says to a path, asked where every start of an app asks it. */
function answer(path: string, at: string = home): unknown {
  try {
    openWith((spellings) => refusalOf(spellings, hostOf(at)))(path);
    return 'open';
  } catch (err) {
    return err instanceof Error && 'why' in err ? err.why : err;
  }
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'places-')));
  home = join(base, 'homes', 'me');
  make(
    join(home, 'Pictures'),
    join(home, '.config', 'x'),
    join(home, '.configuration'),
    join(storeDir({}, home), 'apps'),
    ...HOME_SECRET_DIRS.map((dir) => join(home, dir, 'inner')),
  );
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('refusalOf: a folder as it is', () => {
  it('the home folder, the folder that holds homes and the root are too wide', () => {
    expect([home, join(base, 'homes'), '/'].map((path) => answer(path))).toEqual([
      WIDE,
      WIDE,
      WIDE,
    ]);
    expect(refusalOf(['/home'], hostOf(home))).toBe(WIDE);
    expect(refusalOf([`${home}/`], hostOf(home))).toBe(WIDE);
  });

  it('settings, secret folders and the data folder are refused, with all that is in them', () => {
    const closed = ['.config', '.config/x', '.local/share/minitui', '.local/share/minitui/apps'];
    const listed = HOME_SECRET_DIRS.flatMap((dir) => [dir, `${dir}/inner`]);
    for (const path of [...closed, ...listed]) {
      expect([path, answer(join(home, path))]).toEqual([path, SECRET]);
    }
  });

  it('what the system says of running programs is refused', () => {
    expect(refusalOf(['/proc'], hostOf(home))).toBe(SECRET);
    expect(refusalOf(['/proc/self'], hostOf(home))).toBe(SECRET);
    expect(refusalOf(['/processes'], hostOf(home))).toBeNull();
  });

  // No place of this home is in the way here, so only the fixed list can say no.
  it('a secret folder is refused wherever it lies', () => {
    for (const path of ['/mnt/backup/.ssh', '/srv/credentials', '/work/app/.env', '/x/talk.key']) {
      expect([path, refusalOf([path], hostOf(home))]).toEqual([path, SECRET]);
    }
  });

  it('ordinary folders open, also one whose name only begins like a secret one', () => {
    expect([answer(join(home, 'Pictures')), answer(join(home, '.configuration'))]).toEqual([
      'open',
      'open',
    ]);
  });

  it('a path that only passes by a secret folder is the folder it ends at', () => {
    expect(answer(`${home}/.ssh/../Pictures`)).toBe('open');
    expect(answer(`${home}/Pictures/../.ssh`)).toBe(SECRET);
  });

  it('capitals count as the system counts them', () => {
    expect(refusalOf([`${home}/.CONFIG`], hostOf(home, 'darwin'))).toBe(SECRET);
    expect(refusalOf([home.toUpperCase()], hostOf(home, 'darwin'))).toBe(WIDE);
    expect(refusalOf([`${home}/.CONFIG`], hostOf(home, 'linux'))).toBeNull();
  });
});

describe('refusalOf: links', () => {
  const link = (to: string, name: string): string => {
    const at = join(base, name);
    symlinkSync(to, at);
    return at;
  };

  it('a link to a secret folder or to the home, also in the middle of a path', () => {
    expect(answer(link(join(home, '.ssh'), 'to-ssh'))).toBe(SECRET);
    const toHome = link(home, 'to-home');
    expect(answer(toHome)).toBe(WIDE);
    expect(answer(join(toHome, '.config', 'x'))).toBe(SECRET);
    expect(answer(join(toHome, 'Pictures'))).toBe('open');
  });

  it('a link inside a secret folder is refused by the path that was given', () => {
    symlinkSync(join(home, 'Pictures'), join(home, '.ssh', 'pictures'));
    expect(answer(join(home, '.ssh', 'pictures'))).toBe(SECRET);
  });

  it('where a secret folder leads when it is itself a link', () => {
    make(join(home, 'keys', 'inner'));
    rmSync(join(home, '.aws'), { recursive: true });
    symlinkSync(join(home, 'keys'), join(home, '.aws'));
    expect(answer(join(home, 'keys', 'inner'))).toBe(SECRET);
  });

  it('where the data folder leads when it is kept elsewhere', () => {
    const moved = join(base, 'disk', 'data');
    make(join(moved, 'apps'));
    rmSync(storeDir({}, home), { recursive: true });
    symlinkSync(moved, storeDir({}, home));
    expect(answer(join(moved, 'apps'))).toBe(SECRET);
  });

  it('a home that is a link: the real one and what is in it', () => {
    const toHome = link(home, 'to-home');
    expect(answer(home, toHome)).toBe(WIDE);
    expect(answer(join(base, 'homes'), toHome)).toBe(WIDE);
    expect(answer(join(home, '.config', 'x'), toHome)).toBe(SECRET);
    expect(answer(join(home, 'Pictures'), toHome)).toBe('open');
  });
});

describe('isSecretFile', () => {
  it.each([
    '.env',
    '.env.local',
    '.ENV',
    'id_rsa',
    'ID_RSA',
    'server.PEM',
    'cert.p12',
    '.netrc',
    '.npmrc',
    'credentials',
  ])('%s is one, whatever the case of its letters', (name) => {
    expect(isSecretFile(name)).toBe(true);
  });

  it.each(['id_rsa.pub', 'notes.txt', 'env', 'pem', 'my.env.txt', 'netrc'])(
    '%s is none',
    (name) => {
      expect(isSecretFile(name)).toBe(false);
    },
  );
});
