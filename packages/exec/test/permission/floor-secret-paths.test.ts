import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import type { PermissionRequest } from '@minitui/types';
import { createEngine } from '../../src/permission/engine.js';
import { ensureParserReady } from '../../src/permission/shell/parser.js';
import { parseShellCommand } from '../../src/permission/shell/roots.js';
import { checkHardFloor } from '../../src/permission/hard-floor.js';
import {
  ENV_FILE_NAME,
  HOME_SECRET_DIRS,
  HOME_SECRET_FILES,
  SANDBOX_ONLY_READ_DENY,
  SECRET_FILE_NAMES,
  SECRET_SUFFIXES,
  isSecretFileName,
  storeDir,
} from '../../src/permission/secret-paths.js';

beforeAll(async () => {
  await ensureParserReady();
});

const linuxHost = {
  home: '/home/erkin',
  platform: 'linux',
  store: storeDir({}, '/home/erkin'),
} as const;

const blocked = (command: string): boolean =>
  checkHardFloor(parseShellCommand(command, linuxHost), undefined, linuxHost).blocked;

let counter = 0;
async function yoloVerdict(command: string): Promise<'allow' | 'deny' | 'ask'> {
  const request: PermissionRequest = {
    id: `sp${counter++}`,
    descriptor: { danger: false, resourceTemplate: command, summaryTemplate: command },
    resolvedCommand: command,
    resolvedPaths: [],
  };
  const engine = createEngine({ initialRules: { rules: [] }, mode: 'yolo', host: linuxHost });
  const pending = engine.check(request);
  const iter = engine.requests[Symbol.asyncIterator]();
  const first = await Promise.race([
    pending.then((d) => ({ asked: false as const, kind: d.kind })),
    iter.next().then(() => ({ asked: true as const, kind: 'ask' as const })),
  ]);
  if (first.asked) {
    engine.disposeAll('drain');
    await pending.catch(() => {});
  }
  return first.kind;
}

let savedXdg: string | undefined;
beforeEach(() => {
  savedXdg = process.env.XDG_DATA_HOME;
});
afterEach(() => {
  if (savedXdg === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = savedXdg;
});

describe('storeDir', () => {
  it('ignores a relative value', () => {
    expect(storeDir({ XDG_DATA_HOME: 'rel' }, '/home/u')).toBe('/home/u/.local/share/minitui');
  });
  it('uses an absolute value', () => {
    expect(storeDir({ XDG_DATA_HOME: '/x' }, '/home/u')).toBe('/x/minitui');
  });
  it('falls back to the home path when the value is empty or unset', () => {
    expect(storeDir({ XDG_DATA_HOME: '' }, '/home/u')).toBe('/home/u/.local/share/minitui');
    expect(storeDir({}, '/home/u')).toBe('/home/u/.local/share/minitui');
  });
});

describe('the store directory is a secret location for the floor', () => {
  it('denies a write and a copy under YOLO', async () => {
    expect(await yoloVerdict('echo x > ~/.local/share/minitui/grants.json')).toBe('deny');
    expect(await yoloVerdict('cp a ~/.local/share/minitui/grants.json')).toBe('deny');
  });
  it.each([
    ['echo x > ~/.local/share/minitui/grants.json'],
    ['echo x > $HOME/.local/share/minitui/grants.json'],
    ['echo x > ${HOME}/.local/share/minitui/grants.json'],
    ['echo x > /home/erkin/.local/share/minitui/grants.json'],
    ['cp a /home/erkin/.local/share/minitui/grants.json'],
    ['cat ~/.local/share/minitui/x/../grants.json'],
    ['dd of=~/.local/share/minitui/grants.json'],
    ['ls ~/.local/share/minitui'],
    ['cat ~/.local/share/other/../minitui/grants.json'],
  ])('blocks %s', (command) => {
    expect(blocked(command)).toBe(true);
  });
  // The store directory is a value of the host, not of the process environment: these rows hand the
  // floor a host whose store was derived from a variable, and write nothing to `process.env`.
  const onHost = (host: { home: string; platform: string; store: string }, command: string) =>
    checkHardFloor(parseShellCommand(command, host), undefined, host).blocked;
  it('follows an absolute store on the host', () => {
    const host = { ...linuxHost, store: storeDir({ XDG_DATA_HOME: '/x' }, linuxHost.home) };
    expect(onHost(host, 'echo x > /x/minitui/grants.json')).toBe(true);
    expect(onHost(host, 'echo x > ~/.local/share/minitui/grants.json')).toBe(false);
  });
  it('keeps the store under the home when the variable it came from was relative', () => {
    const host = { ...linuxHost, store: storeDir({ XDG_DATA_HOME: 'rel' }, linuxHost.home) };
    expect(onHost(host, 'echo x > ~/.local/share/minitui/grants.json')).toBe(true);
  });
  it('ignores the process environment: a host with the default store is floored there only', () => {
    process.env.XDG_DATA_HOME = '/elsewhere';
    const host = { ...linuxHost, store: storeDir({}, linuxHost.home) };
    expect(onHost(host, 'echo x > ~/.local/share/minitui/grants.json')).toBe(true);
    expect(onHost(host, 'echo x > /elsewhere/minitui/grants.json')).toBe(false);
  });
  it('the engine reads the store from its injected host, not from the process environment', async () => {
    process.env.XDG_DATA_HOME = '/elsewhere';
    expect(await yoloVerdict('echo x > ~/.local/share/minitui/grants.json')).toBe('deny');
  });
  it('leaves a sibling directory and the parent alone', () => {
    expect(blocked('ls ~/.local/share')).toBe(false);
    expect(blocked('ls ~/.local/share/minitui-other')).toBe(false);
    expect(blocked('ls ~/.local/share/minitui/../x')).toBe(false);
  });
  it('folds case for the store directory on a host that folds', () => {
    const darwin = {
      home: '/Users/T',
      platform: 'darwin',
      store: storeDir({}, '/Users/T'),
    } as const;
    const floor = (command: string) =>
      checkHardFloor(parseShellCommand(command, darwin), undefined, darwin).blocked;
    expect(floor('cat /users/t/.local/share/minitui/grants.json')).toBe(true);
    expect(floor('cat ~/.local/share/MINITUI/grants.json')).toBe(true);
    expect(blocked('cat /home/ERKIN/.local/share/MINITUI/grants.json')).toBe(false);
  });
});

describe('home secret locations the floor names', () => {
  it.each([
    ['cat ~/.kube/config'],
    ['cat ~/.docker/config.json'],
    ['cat ~/.azure/x'],
    ['cat ~/.config/gh/hosts.yml'],
    ['cat ~/.git-credentials'],
    ['cat ~/.netrc'],
    ['cat ~/.npmrc'],
    ['cat ~/.gnupg/x'],
    ['cat ~/.net*'],
    ['dd if=.netrc of=/tmp/x'],
    ['cat ~/.confi?/gh/hosts.yml'],
    ['cat ~/.config/g*/hosts.yml'],
  ])('blocks %s', (command) => {
    expect(blocked(command)).toBe(true);
  });
  it.each([
    ['ls ~/.config'],
    ['cat ~/.config/foo'],
    ['ls ~/.con*'],
    ['cat ~/.confi?/other'],
    ['ls ~/.config/*'],
  ])('does not block %s (the config directory is a sandbox-only read deny)', (command) => {
    expect(blocked(command)).toBe(false);
  });
});

describe('secret locations on a host that folds case', () => {
  const darwin = {
    home: '/Users/t',
    platform: 'darwin',
    store: storeDir({}, '/Users/t'),
  } as const;
  const onDarwin = (command: string) =>
    checkHardFloor(parseShellCommand(command, darwin), undefined, darwin).blocked;
  it.each([
    ['cat ~/.SSH/config'],
    ['cat ~/.Config/GH/hosts.yml'],
    ['cat ~/.GIT-Credentials'],
    ['cat ~/.NetRC'],
    ['cat ~/ID_RSA'],
    ['cat ~/.ENV.Local'],
    ['cat x.PEM'],
    ['dd if=.ENV of=/tmp/x'],
    ['cat $HOME/.SSH/config'],
    ['cat ~/.SS?/known_hosts'],
    ['cat ~/.\u017fsh/config'],
    ['cat ~/.\u017fs?/config'],
    ['cat ~/.\u212aube/config'],
  ])('blocks %s on darwin', (command) => {
    expect(onDarwin(command)).toBe(true);
  });
  it('keeps the case-sensitive verdict on a host that does not fold', () => {
    expect(blocked('cat ~/.SSH/config')).toBe(false);
    expect(blocked('cat x.PEM')).toBe(false);
    expect(blocked('cat ~/.\u017fsh/config')).toBe(false);
  });
});

describe('the lists', () => {
  it('names the home directories', () => {
    expect([...HOME_SECRET_DIRS]).toEqual([
      '.ssh',
      '.aws',
      '.gnupg',
      '.kube',
      '.docker',
      '.azure',
      '.config/gh',
    ]);
  });
  it('names the home files', () => {
    expect([...HOME_SECRET_FILES]).toEqual([
      '.netrc',
      '.npmrc',
      '.git-credentials',
      '.pgpass',
      '.pypirc',
      '.vault-token',
    ]);
  });
  it('names the secret file names, the env name and the secret endings', () => {
    expect([...SECRET_FILE_NAMES]).toEqual([
      'id_rsa',
      'id_ed25519',
      'id_ecdsa',
      'id_dsa',
      'credentials',
    ]);
    expect(ENV_FILE_NAME).toBe('.env');
    expect([...SECRET_SUFFIXES]).toEqual(['.pem', '.p12', '.pfx', '.key']);
  });
  it('names the sandbox-only read deny', () => {
    expect([...SANDBOX_ONLY_READ_DENY]).toEqual(['.config']);
  });
  it.each([
    ['id_rsa'],
    ['id_ed25519'],
    ['id_ecdsa'],
    ['id_dsa'],
    ['.env'],
    ['.env.local'],
    ['credentials'],
    ['x.pem'],
    ['x.p12'],
    ['x.pfx'],
    ['x.key'],
    ['if=id_rsa'],
    ['a=b=.env'],
  ])('a secret file name matches %s', (name) => {
    expect(isSecretFileName(name)).toBe(true);
  });
  it.each([
    ['id_rsa.pub.txt'],
    ['id_ecdsa.pub'],
    ['environment'],
    ['.envx'],
    ['credentials.json'],
    ['pem'],
    ['x.keys'],
    ['x.pemx'],
  ])('no secret file name matches %s', (name) => {
    expect(isSecretFileName(name)).toBe(false);
  });
});

describe('basename secrets keep their verdicts', () => {
  it.each([
    ['cat id_rsa'],
    ['cat a/id_ed25519'],
    ['cat .env'],
    ['cat x/.env.local'],
    ['cat ~/credentials'],
    ['cat k/x.pem'],
    ['dd if=.env of=/tmp/x'],
    ['cat ~/id_rs?'],
    ['cat ~/.en?'],
    ['cat ~/credential?'],
    ['cat ~/id_ed2551?'],
  ])('blocks %s', (command) => {
    expect(blocked(command)).toBe(true);
  });
  it.each([['cat environment'], ['cat credentials.json'], ['cat a.pemx']])(
    'does not block %s',
    (command) => {
      expect(blocked(command)).toBe(false);
    },
  );
});

// The same command in default mode with a grant for its command word: the grant lifts an ask, never the floor.
async function grantedVerdict(command: string, word: string): Promise<'allow' | 'deny' | 'ask'> {
  const request: PermissionRequest = {
    id: `sg${counter++}`,
    descriptor: { danger: false, resourceTemplate: command, summaryTemplate: command },
    resolvedCommand: command,
    resolvedPaths: [],
  };
  const engine = createEngine({
    initialRules: { rules: [{ pattern: word, effect: 'allow', layer: 'user' }] },
    mode: 'default',
    host: linuxHost,
  });
  const pending = engine.check(request);
  const iter = engine.requests[Symbol.asyncIterator]();
  const first = await Promise.race([
    pending.then((d) => ({ asked: false as const, kind: d.kind })),
    iter.next().then(() => ({ asked: true as const, kind: 'ask' as const })),
  ]);
  if (first.asked) {
    engine.disposeAll('drain');
    await pending.catch(() => {});
  }
  return first.kind;
}

describe('more secret file names are floored in every mode', () => {
  it.each([
    ['cat /tmp/x/id_ecdsa'],
    ['cat /tmp/x/id_dsa'],
    ['cat /tmp/x/server.p12'],
    ['cat /tmp/x/a.pfx'],
    ['cat /tmp/x/tls.key'],
    ['cat ~/.pgpass'],
    ['cat ~/.pypirc'],
    ['cat ~/.vault-token'],
  ])('denies %s under YOLO and under a grant for cat', async (command) => {
    expect(await yoloVerdict(command)).toBe('deny');
    expect(await grantedVerdict(command, 'cat')).toBe('deny');
  });
  it('reads a name attached to an assignment, and refuses nothing it did not name before', () => {
    expect(blocked('dd if=id_rsa of=/tmp/x')).toBe(true);
    expect(blocked('cat a=b=.env')).toBe(true);
    expect(blocked('cat id_ecdsa.pub')).toBe(false);
    expect(blocked('cat x.keys')).toBe(false);
    expect(blocked('cat .envx')).toBe(false);
  });
  it('lets a command with no secret name through under a grant (control)', async () => {
    expect(await grantedVerdict('cat notes.txt', 'cat')).toBe('allow');
  });
});

// The floor's reason for a command it denies under YOLO. Called only once the verdict is known to be a
// deny, so the check never waits on a person.
async function yoloReason(command: string): Promise<string | undefined> {
  const engine = createEngine({ initialRules: { rules: [] }, mode: 'yolo', host: linuxHost });
  const decision = await engine.check({
    id: `sr${counter++}`,
    descriptor: { danger: false, resourceTemplate: command, summaryTemplate: command },
    resolvedCommand: command,
    resolvedPaths: [],
  });
  return decision.kind === 'deny' ? decision.reason : undefined;
}

// An assignment's value reaches the floor for every root that owns it, the root of a redirect with no
// command included: the file such a redirect writes or reads is the value the shell substitutes.
describe('a variable-held secret path on a bare redirect is denied in every mode', () => {
  it.each([
    ['X=~/.ssh/id_rsa; > $X', '>'],
    ['X=~/.ssh/id_rsa; >> $X', '>>'],
    ['X=~/.ssh/id_rsa; < $X', '<'],
    ['X=~/.ssh/id_rsa && > $X', '>'],
    ['A=1; X=~/.ssh/id_rsa; > $X', '>'],
  ])('denies %s under YOLO and under a grant for the operator', async (command, operator) => {
    expect(await yoloVerdict(command)).toBe('deny');
    expect(await grantedVerdict(command, operator)).toBe('deny');
    expect(await yoloReason(command)).toBe('touching a secret file is never permitted');
  });
  it('keeps the verdicts of the controls', async () => {
    expect(await yoloVerdict('X=/tmp/ok; > $X')).toBe('ask');
    expect(await yoloVerdict('> ~/.ssh/id_rsa')).toBe('deny');
  });
});

// The floor reads a word as text, and a shell or a program reads more than one name out of it. Each of
// these names a place the plain form of which is refused above.
describe('a secret place in another spelling is refused under YOLO', () => {
  it.each([
    // the same path with an empty, a dot or a climbing component
    ['cat ~/.config//gh/hosts.yml'],
    ['cat ~/.config/./gh/hosts.yml'],
    ['cat ~/.config/x/../gh/hosts.yml'],
    // a name behind `:`, `,` or `@`
    ['git show HEAD:.env'],
    ['git show :.env'],
    ['git show HEAD:config//.env'],
    ['docker run -v ~/.ssh:/x img'],
    ['docker run -v ~/app/.env:/x img'],
    ['docker run -v /certs/server.key:/x img'],
    ['docker run --mount type=bind,source=/h/.ssh,target=/x img'],
    ['cp a:.aws/credentials b'],
    ['cp h:.ssh/id_rsa x'],
    ['ffmpeg -i file:.env x.mp4'],
    ['zip x @.env'],
    // a name attached to the letters of a short option
    ['file -f.env'],
    ['date -f.env'],
    ['tar -C.ssh -cf x .'],
    ['tar -xf.env'],
    ['tar -cfid_rsa x'],
    ['grep -hf.env x'],
    ['cmd -abcdefgh.env'],
    // the store directory, with the home written another way or inside a longer word
    ['cat ~erkin/.local/share/minitui/grants.json'],
    ['cat "${HOME}/.local/share//minitui/x"'],
    ['cat ~/.local/./share/minitui/x'],
    ['cat x:$HOME/.local/share/minitui/x'],
    ['file -bf$HOME/.local/share/minitui/x'],
    ['cat /proc/self/root$HOME/.local/share/minitui/x'],
    ['cat /proc/self/root/home/erkin/.local/share/minitui'],
    ['cat x:/home/erkin/.local/share/minitui/a/../b'],
    ['cat /proc/self/root/home/erkin/.local//share/minitui'],
    ['cat /proc/self/root/home/erkin/.local/./share/minitui'],
    [`node -e "read('/home/erkin/.local/share/minitui/x');'/../../../..'"`],
  ])('%s', async (command) => {
    expect(await yoloVerdict(command)).toBe('deny');
  });

  // Recorded cost: a harmless word that reads like one of the names above. The floor cannot be overridden.
  it.each([
    ['git show HEAD:.env.example'],
    ['docker build -t app:.env .'],
    ['git commit -m "fix:.env"'],
    ['gcc -I.docker x.c'],
    ['make -C.docker'],
    ['ls -I.docker'],
    ['fd -E.docker x'],
    ['grep -e.env x'],
  ])('refuses the harmless %s too', async (command) => {
    expect(await yoloVerdict(command)).toBe('deny');
  });

  it.each([
    ['cat a:credentials'],
    ['cat x-credentials'],
    ['cat x:~/.local/share/minitui-other/x'],
    ['cat /x/home/erkin/.local/share/minitui.bak'],
    ['cat /x/home/erkin/.local/share/minitui/../other'],
  ])('lets %s through', async (command) => {
    expect(await yoloVerdict(command)).toBe('allow');
  });
});

// Ordinary commands with `:`, `,`, `@`, attached options, git options and long lists of paths. Their
// verdicts were recorded before the spellings above were refused.
describe('ordinary commands keep their verdict under YOLO', () => {
  it.each([
    'git log --oneline -5',
    'git show HEAD:src/index.ts',
    'git diff main..dev -- a.ts',
    'git log --author=ann@example.org',
    'git checkout -b fix/x',
    'git --no-pager log',
    'git show v1.2:README.md',
    'git rebase origin/main',
    'git log --format=%h:%s',
    'git push origin HEAD:main',
    'npm run test:unit',
    'npm run build:prod',
    'npm install @types/node@22',
    'pnpm --filter @minitui/cli test',
    'npx tsc -p tsconfig.json',
    'yarn add react@18.2.0',
    'docker run -v /data:/data -p 8080:80 nginx:1.25',
    'docker compose -f docker-compose.yml up',
    'docker build -t app:latest .',
    'docker exec web ls /app',
    'ls -la',
    'ls -la ~/Videos',
    'cp -r a b',
    'mv a.txt b.txt',
    'tar -czf out.tar.gz src',
    'tar -xzf a.tgz -C out',
    'unzip a.zip -d out',
    'zip -r a.zip src',
    'grep -rn "key:" src',
    'grep -nE "a|b" f.txt',
    "rg -g '!dist' foo",
    "find . -name '*.ts'",
    'sed -n 1,20p f.txt',
    "awk -F: '{print $1}' f.csv",
    'cut -d, -f1 f.csv',
    'sort -t, -k2 f.csv',
    'head -n 5 f',
    'tail -f app.log',
    'wc -l f',
    'ffmpeg -i a.mp4 -c:v copy b.mp4',
    'ffmpeg -ss 00:01:00 -i a.mp4 -t 5 b.mp4',
    'ffmpeg -i a.mp4 -vf scale=1280:720 b.mp4',
    'ffmpeg -i a.mp4 -map 0:v:0 -map 0:a:0 b.mp4',
    'ffprobe -v error -show_entries stream=codec_name a.mp4',
    'date +%H:%M:%S',
    'chmod 644 f',
    'chown ann:staff f',
    'du -sh .',
    'df -h',
    'ps aux',
    'kill 123',
    'echo "a: b, c"',
    'echo user@example.org',
    "printf '%s\\n' a:b",
    'mkdir -p a/b',
    'touch a',
    'node -e "1"',
    'python3 -m http.server 8000',
    'python3 x.py --opt=a,b,c',
    'pytest -k "a and b"',
    'cargo build --release',
    'go test ./...',
    'make -j4 all',
    'gcc -O2 -I./include x.c -o x',
    'javac -cp lib/a.jar:lib/b.jar X.java',
    'java -Xmx2g -jar app.jar',
    'psql -h localhost -p 5432 -U ann db',
    'sqlite3 a.db ".tables"',
    "jq '.a.b' f.json",
    "xmllint --xpath '//a' f.xml",
    'convert a.png -resize 50% b.png',
    'diff -u a b',
    'patch -p1 -i fix.diff',
    'rsync -av src/ dst/',
    'cat notes:today.txt',
    'less README.md',
    'stat -c %s f',
    'basename a/b.txt .txt',
    'code .',
    'git --no-pager log --oneline -5',
    'git --no-optional-locks status',
    'npm run build:credentials',
    'chown web:credentials x',
    'rsync -a a:credentials/ b',
    'java -Dcredentials=x X',
    'git commit -m "update .env"',
    'ls ~/.config',
    'ls -la ~/.config/foo',
    'cat ~/.local/share/other/x',
    'ls ~/.local/share/minitui-other',
    'ls >out 2>&1',
    'make >/dev/null 2>&1',
    `java -cp ${Array.from({ length: 66 }, (_, k) => `/opt/lib/a${k}.jar`).join(':')} Main`,
  ])('allows %s', async (command) => {
    expect(await yoloVerdict(command)).toBe('allow');
  });
  it.each(['TZ=UTC date', 'env FOO=bar ls', 'ls -t *.mp4'])('asks for %s', async (command) => {
    expect(await yoloVerdict(command)).toBe('ask');
  });
});
