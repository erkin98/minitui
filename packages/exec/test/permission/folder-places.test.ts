import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openWith } from '../../src/exec/engine/folder.js';
import { isSecretFile, refusalOf, type Person } from '../../src/permission/folder-places.js';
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

/** So that the home and the settings of whoever runs the tests are in no row. */
const NOBODY = { account: null, config: undefined };

/** What the door says to a path, asked where every start of an app asks it. */
function answer(path: string, at: string = home, person: Person = NOBODY): unknown {
  try {
    openWith((spellings) => refusalOf(spellings, hostOf(at), person))(path);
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
    expect(refusalOf(['/home'], hostOf(home), NOBODY)).toBe(WIDE);
    expect(refusalOf([`${home}/`], hostOf(home), NOBODY)).toBe(WIDE);
  });

  it('settings, secret folders and the data folder are refused, with all that is in them', () => {
    const closed = ['.config', '.config/x', '.local/share/minitui', '.local/share/minitui/apps'];
    const listed = HOME_SECRET_DIRS.flatMap((dir) => [dir, `${dir}/inner`]);
    for (const path of [...closed, ...listed]) {
      expect([path, answer(join(home, path))]).toEqual([path, SECRET]);
    }
  });

  it('what the system says of running programs is refused', () => {
    expect(refusalOf(['/proc'], hostOf(home), NOBODY)).toBe(SECRET);
    expect(refusalOf(['/proc/self'], hostOf(home), NOBODY)).toBe(SECRET);
    expect(refusalOf(['/processes'], hostOf(home), NOBODY)).toBeNull();
  });

  // No place of this home is in the way here, so only the fixed list can say no.
  it('a secret folder is refused wherever it lies', () => {
    for (const path of ['/mnt/backup/.ssh', '/srv/credentials', '/work/app/.env', '/x/talk.key']) {
      expect([path, refusalOf([path], hostOf(home), NOBODY)]).toEqual([path, SECRET]);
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
    expect(refusalOf([`${home}/.CONFIG`], hostOf(home, 'darwin'), NOBODY)).toBe(SECRET);
    expect(refusalOf([home.toUpperCase()], hostOf(home, 'darwin'), NOBODY)).toBe(WIDE);
    expect(refusalOf([`${home}/.CONFIG`], hostOf(home, 'linux'), NOBODY)).toBeNull();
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
    for (const dir of ['.ssh', '.config', '.local/share/minitui']) {
      symlinkSync(join(home, 'Pictures'), join(home, dir, 'pictures'));
      expect([dir, answer(join(home, dir, 'pictures'))]).toEqual([dir, SECRET]);
    }
  });

  it('a link to a secret folder that is in no home', () => {
    make(join(base, 'disk', '.ssh'), join(base, 'disk', 'credentials'));
    expect(answer(link(join(base, 'disk', '.ssh'), 'plain'))).toBe(SECRET);
    expect(answer(link(join(base, 'disk', 'credentials'), 'other'))).toBe(SECRET);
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

  it('where the data folder leads when `XDG_DATA_HOME` puts it outside the home', () => {
    const moved = join(base, 'disk', 'data');
    make(join(moved, 'apps'));
    const store = link(moved, 'store');
    const say = (path: string): unknown => refusalOf([path], { ...hostOf(home), store }, NOBODY);
    expect([say(join(store, 'apps')), say(join(moved, 'apps')), say(join(base, 'disk'))]).toEqual([
      SECRET,
      SECRET,
      null,
    ]);
  });

  it('a home that is a link: the real one and what is in it', () => {
    const toHome = link(home, 'to-home');
    expect(answer(home, toHome)).toBe(WIDE);
    expect(answer(join(base, 'homes'), toHome)).toBe(WIDE);
    expect(answer(join(home, '.config', 'x'), toHome)).toBe(SECRET);
    expect(answer(join(home, 'Pictures'), toHome)).toBe('open');
  });
});

describe('refusalOf: whose home and whose settings', () => {
  it('the home the system knows is closed as well as the one of HOME', () => {
    const other = join(base, 'homes', 'elsewhere');
    make(other);
    const person = { account: home, config: undefined };
    const say = (path: string): unknown => answer(path, other, person);
    expect([say(home), say(other), say(join(base, 'homes'))]).toEqual([WIDE, WIDE, WIDE]);
    for (const path of ['.config/x', '.local/share/minitui/apps', '.ssh/inner']) {
      expect([path, say(join(home, path))]).toEqual([path, SECRET]);
    }
    expect(say(join(home, 'Pictures'))).toBe('open');
  });

  it.each(['', 'relative'])('a HOME of %j leaves the home the system knows', (value) => {
    const say = (path: string): unknown =>
      refusalOf([path], hostOf(value), { account: home, config: undefined });
    expect([say(home), say(join(home, '.config')), say(join(home, 'Pictures'))]).toEqual([
      WIDE,
      SECRET,
      null,
    ]);
  });

  it.each(['', 'relative'])(
    'with a HOME of %j and no other home every folder is refused',
    (value) => {
      expect(refusalOf(['/srv/photos'], hostOf(value), NOBODY)).toBe(SECRET);
    },
  );

  it('settings kept in another place are closed there, also behind a link', () => {
    const settings = join(base, 'disk', 'settings');
    make(join(settings, 'gh'), join(base, 'disk', 'photos'));
    const toSettings = join(base, 'to-settings');
    symlinkSync(settings, toSettings);
    const say = (config: string | undefined, path: string): unknown =>
      answer(path, home, { account: null, config });
    expect(say(settings, join(settings, 'gh'))).toBe(SECRET);
    expect(say(toSettings, join(settings, 'gh'))).toBe(SECRET);
    expect(say(settings, join(base, 'disk', 'photos'))).toBe('open');
    expect(say(settings, join(home, '.config'))).toBe(SECRET);
    expect(say('disk/settings', join(settings, 'gh'))).toBe('open');
    expect(say('', join(settings, 'gh'))).toBe('open');
    // taken from where minitui stands, a relative one would close what the person is working in
    const here = join(process.cwd(), 'photos');
    expect(refusalOf([here], hostOf(home), { account: null, config: '.' })).toBeNull();
  });

  // Everything above is asked with a made-up person; this is what the product asks.
  it('minitui itself knows the home of the account, whatever HOME holds', () => {
    const before = process.env.HOME;
    const account = userInfo().homedir;
    try {
      for (const value of ['', 'relative', '/no/such/home']) {
        process.env.HOME = value;
        expect([value, refusalOf([account]), refusalOf([join(account, '.config')])]).toEqual([
          value,
          WIDE,
          SECRET,
        ]);
      }
    } finally {
      if (before === undefined) delete process.env.HOME;
      else process.env.HOME = before;
    }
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
