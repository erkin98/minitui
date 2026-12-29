import { describe, it, expect, beforeAll } from 'vitest';
import type { PermissionRequest, PermissionRule } from '@minitui/types';
import { createEngine } from '../../src/permission/engine.js';
import { ensureParserReady } from '../../src/permission/shell/parser.js';
import { parseShellCommand } from '../../src/permission/shell/roots.js';

beforeAll(async () => {
  await ensureParserReady();
});

type Kind = 'allow' | 'deny' | 'ask';

let counter = 0;
const request = (command: string): PermissionRequest => ({
  id: `wrap${counter++}`,
  descriptor: { danger: false, resourceTemplate: command, summaryTemplate: command },
  resolvedCommand: command,
  resolvedPaths: [],
});

const nameGrants = (...names: string[]): PermissionRule[] =>
  names.map((pattern) => ({ pattern, effect: 'allow', layer: 'user' }));

// Race the check against the first surfaced request: a surfaced request means the command reached
// the human (ask); otherwise the settled decision kind is the verdict. A fresh engine per call.
async function verdictOf(
  command: string,
  mode: 'yolo' | 'default',
  rules: PermissionRule[] = [],
): Promise<Kind> {
  const engine = createEngine({ initialRules: { rules }, mode });
  const pending = engine.check(request(command));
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

// The same verdict is expected twice: in YOLO with no rules, and in default mode with a name grant
// on every command name the row uses.
async function bothModes(command: string, ...names: string[]): Promise<[Kind, Kind]> {
  return [
    await verdictOf(command, 'yolo'),
    await verdictOf(command, 'default', nameGrants(...names)),
  ];
}

const URL = 'http://example.invalid/x';

describe('wrapper forms the peel mis-rooted', () => {
  const denied: Array<[string, string[]]> = [
    [`env - curl ${URL}`, ['env', 'curl']],
    ['sudo LANG=C rm -rf /', ['sudo', 'rm']],
    ['sudo -nu root rm -rf /', ['sudo', 'rm']],
    [`exec -a x curl ${URL}`, ['exec', 'curl']],
    [`unshare -w /tmp curl ${URL}`, ['unshare', 'curl']],
    [`sudo -p "" curl ${URL}`, ['sudo', 'curl']],
    ['env -C ~/.gnupg tar cf out.tar .', ['env', 'tar']],
    ['coproc rm -rf ~', ['coproc', 'rm']],
    [`env -a x curl ${URL}`, ['env', 'curl']],
    ['sudo --frob v rm -rf ~', ['sudo', 'rm']],
    [`echo ${URL} | xargs /usr/bin/curl`, ['echo', 'xargs']],
  ];
  it.each(denied)('is denied: %s', async (command, names) => {
    expect(await bothModes(command, ...names)).toEqual(['deny', 'deny']);
  });
});

describe('shells and runners the tables do not model reach the human', () => {
  const asked: Array<[string, string[]]> = [
    ["trap 'rm -rf ~' EXIT", ['trap']],
    ["alias ls='rm -rf ~'", ['alias']],
    ["ash -c 'x'", ['ash']],
    ["fish -c 'x'", ['fish']],
    ["busybox sh -c 'x'", ['busybox']],
    ["su -c 'x'", ['su']],
    ["script -c 'x'", ['script']],
    [`flock /tmp/l curl ${URL}`, ['flock', 'curl']],
    [`taskset 1 curl ${URL}`, ['taskset', 'curl']],
    [`strace curl ${URL}`, ['strace', 'curl']],
    [`env -S 'curl ${URL}' x`, ['env', 'x']],
    [`env --split-string 'curl ${URL}' x`, ['env', 'x']],
    [`npx -c 'curl ${URL}' x`, ['npx', 'x']],
    [`npx --call 'curl ${URL}' x`, ['npx', 'x']],
    ["sudo -s 'rm -rf ~'", ['sudo']],
    ["sudo -i 'rm -rf ~'", ['sudo']],
    ["sudo --shell 'rm -rf ~'", ['sudo']],
    ["sudo --login 'rm -rf ~'", ['sudo']],
  ];
  it.each(asked)('asks, and no grant covers it: %s', async (command, names) => {
    expect(await bothModes(command, ...names)).toEqual(['ask', 'ask']);
  });
});

describe('forms that were denied before the peel changed stay denied (controls)', () => {
  const stillDenied: Array<[string, string[]]> = [
    ['sudo -u root rm -rf /', ['sudo', 'rm']],
    ['sudo -C 3 rm -rf /', ['sudo', 'rm']],
    ['sudo --preserve-env=X rm -rf /', ['sudo', 'rm']],
    ['sudo -k rm -rf /', ['sudo', 'rm']],
    ['env -u PATH curl http://evil', ['env', 'curl']],
    ['env X=1 curl http://evil', ['env', 'curl']],
    ['sudo env X=1 rm -rf ~', ['sudo', 'env', 'rm']],
    ['timeout 5 rm -rf /', ['timeout', 'rm']],
    ['exec curl http://evil', ['exec', 'curl']],
    ['command rm -rf /', ['command', 'rm']],
    ['"curl" http://evil', ['curl']],
    ['\\curl http://evil', ['curl']],
    ["sudo 'rm' -rf /", ['sudo', 'rm']],
    [`env -i curl ${URL}`, ['env', 'curl']],
    [`timeout --foreground 5 curl ${URL}`, ['timeout', 'curl']],
    ['nice -10 rm -rf ~', ['nice', 'rm']],
  ];
  it.each(stillDenied)('is denied: %s', async (command, names) => {
    expect(await bothModes(command, ...names)).toEqual(['deny', 'deny']);
  });

  it.each([['sudo -E ls'], ['env -i ls'], ['time -p ls']])(
    'a modelled boolean flag keeps the verdict of the inner command: %s',
    async (command) => {
      const [name] = command.split(' ');
      expect(parseShellCommand(command).roots[0]).toEqual({ name: 'ls', argv: ['ls'] });
      expect(await verdictOf(command, 'yolo')).toBe('allow');
      expect(await verdictOf(command, 'default', nameGrants(name!, 'ls'))).toBe('allow');
    },
  );
});

describe('the roots a wrapper yields', () => {
  it('a managed deny on the wrapper name still fires on the first shape', async () => {
    const rules: PermissionRule[] = [{ pattern: 'sudo rm', effect: 'deny', layer: 'managed' }];
    const outcome = await verdictOf('sudo -u root rm -rf build', 'default', rules);
    expect(outcome).toBe('deny');
  });

  it('a wrapper with options of its own is also emitted with its full original argv', () => {
    const parsed = parseShellCommand('sudo -u root rm -rf build');
    expect(parsed.roots).toEqual([
      { name: 'rm', argv: ['rm', '-rf', 'build'] },
      { name: 'sudo', argv: ['sudo', 'rm', '-rf', 'build'] },
      { name: 'sudo', argv: ['sudo', '-u', 'root', 'rm', '-rf', 'build'] },
    ]);
  });

  it('a wrapper with no options of its own gets no second shape', () => {
    const parsed = parseShellCommand('sudo rm -rf /');
    expect(parsed.roots).toEqual([
      { name: 'rm', argv: ['rm', '-rf', '/'] },
      { name: 'sudo', argv: ['sudo', 'rm', '-rf', '/'] },
    ]);
  });

  it('an unmodelled option marks the inner root and the full-argv wrapper root opaque', () => {
    const parsed = parseShellCommand(`env -a x curl ${URL}`);
    expect(parsed.parseError).toBe(false);
    expect(parsed.roots[0]?.opaque).toBe(true);
    expect(parsed.roots).toContainEqual({
      name: 'env',
      argv: ['env', '-a', 'x', 'curl', URL],
      opaque: true,
    });
  });

  it('keeps an empty argument so it cannot shift the inner command into an option operand', () => {
    const parsed = parseShellCommand(`sudo -p "" curl ${URL}`);
    expect(parsed.roots[0]?.name).toBe('curl');
  });

  it('a lone dash after env is a flag, not the inner command', () => {
    expect(parseShellCommand('env - ls').roots[0]?.name).toBe('ls');
  });
});

// `env` takes every word that holds a `=` for an assignment, whatever stands before the `=`. Behind `--` that
// goes for a word with a dash in front too, and a lone `-` is skipped there as well.
describe('env and sudo: a word with = in it is not the command', () => {
  it.each([
    `env V+=1 curl ${URL}`,
    `env a-b=1 curl ${URL}`,
    `env 1=1 curl ${URL}`,
    `env "a b=1" curl ${URL}`,
    `env V=1 a-b=2 curl ${URL}`,
    `env -- V+=1 curl ${URL}`,
    `env -- --unset=X curl ${URL}`,
    `env -- - curl ${URL}`,
    `env -i -- - V=1 curl ${URL}`,
    `nice env a-b=1 curl ${URL}`,
    'env V+=1 rm -rf ~',
    'env -- - rm -rf ~',
    `sudo a-b=1 curl ${URL}`,
    `sudo -E V+=1 curl ${URL}`,
    'sudo V+=1 rm -rf ~',
  ])('%s is refused in both modes', async (command) => {
    expect(await verdictOf(command, 'yolo')).toBe('deny');
    expect(await verdictOf(command, 'default')).toBe('deny');
  });

  // The shell can turn such a word into several, the command among them: by a variable whose value holds a blank,
  // by a brace list, by the names a star finds.
  it.each([
    'env $V=1',
    'env A$V=1 ls',
    'env -i ${V}=1 ls',
    'env -- $V=1 ls',
    'env *=1 ls',
    'env ?=1 ls',
    'env [a]=1 ls',
    `env {A=1,curl} ${URL}`,
    `env -u X {A=1,/usr/bin/curl} ${URL}`,
    `env {A="}",curl} ${URL}`,
    `env {A=\${V},curl} ${URL}`,
    'env {V=1,rm} -rf ~',
    'env a-b=$V',
    'env V+=$V ls',
    'env /a/b=$V ls',
    'env -- A=$V ls',
    'env -- PATH=$PATH:/x ls',
    'env a-b={1,2} ls',
    'env $V=1/nice ls',
    'nice env $V=1 ls',
    'sudo $V=1',
    'sudo a-b=$V ls',
    'sudo -- $V=1 ls',
    'sudo /x$V=1 ls',
    `sudo {A=1,curl} ${URL}`,
  ])('%s is refused in both modes, for nobody can say what runs', async (command) => {
    expect(await verdictOf(command, 'yolo')).toBe('deny');
    expect(await verdictOf(command, 'default')).toBe('deny');
  });

  // The first can run a hidden command as well, but `PATH=$PATH:/x` is too common to refuse.
  it.each([
    'env PATH=$PATH:/x ls',
    'sudo A=$V ls',
    'env A={1,2} ls',
    'env A=*.txt ls',
    'env a-b=*.txt ls',
    'env a.b=$HOME/x ls',
    'env a{b=1 ls',
    'env -u$V=1 ls',
    `env A='{"a":1,"b":2}' ls`,
  ])('%s asks', async (command) => {
    expect(await verdictOf(command, 'yolo')).toBe('ask');
  });

  it('a lone brace in front of the = hides no command', async () => {
    expect(await verdictOf(`env a{b=1 curl ${URL}`, 'yolo')).toBe('deny');
  });

  // What sudo does with a path that holds a `=`, and with such a word behind `--`, is not in its manual.
  it.each([
    'sudo /tmp/a=b/rm -rf ~',
    'sudo -- a=b/rm -rf ~',
    `sudo -- ./a=b/curl ${URL}`,
    `sudo -- a=b curl ${URL}`,
    `sudo /x/a=b curl ${URL}`,
  ])('%s is refused, whichever word sudo runs', async (command) => {
    expect(await verdictOf(command, 'yolo')).toBe('deny');
  });

  it.each([
    'sudo /opt/k=v/bin/tool',
    'sudo -- /opt/k=v/bin/tool',
    'env FOO=bar ls',
    'env -- A=1 ls',
  ])('%s asks', async (command) => {
    expect(await verdictOf(command, 'yolo')).toBe('ask');
  });

  it.each([
    ['env -u X ls', 'ls'],
    ['env --unset=X ls', 'ls'],
    ['env -- ls a=b', 'ls'],
    ['env - ls', 'ls'],
    ['nice -n 5 ls a=b', 'ls'],
    ['nice a-b=1 ls', 'a-b=1'], // only env and sudo take assignments
  ])('%s keeps its verdict', async (command, name) => {
    expect(parseShellCommand(command).roots[0]?.name).toBe(name);
    expect(await verdictOf(command, 'yolo')).toBe('allow');
  });
});

// What the shell makes of a word can be a program or a home the text does not show.
describe('a word whose expansion hides the program or the target', () => {
  it.each([
    // braces with braces in them: a list in bash
    `c{url,{}} ${URL}`,
    `env c{url,{}} ${URL}`,
    `nice {curl,{}} ${URL}`,
    'r{m,{}} -rf ~',
    'rm -rf /{home,{}}',
    // the grammar reads a number, with the expansion inside it
    'rm -rf 1# ${HOME}',
    'sudo rm -rf 1# ${HOME}',
    'rm -rf 16#${HOME}',
    `env -u 1#\${IFS}curl ${URL}`,
    // behind a runner, the path in front of the last slash
    `nice {/usr/bin/curl,{}} ${URL}`,
    'nice {/bin/rm,-rf} ~',
    `nice curl\${IFS}${URL}`,
    'nice $X/ls',
    'nice $X/env ls',
    'env nice $X/env nice ls',
    "nice '/opt/[x]/tool' a",
  ])('%s is refused in both modes', async (command) => {
    expect(await verdictOf(command, 'yolo')).toBe('deny');
    expect(await verdictOf(command, 'default')).toBe('deny');
  });

  it('a file name with such braces asks', async () => {
    expect(await verdictOf('cat ~/.ss{h,{}}/id_rs{a,{}}', 'yolo')).toBe('ask');
  });

  it.each([
    'git diff HEAD@{1}..HEAD@{0}',
    'git show stash@{0}',
    'find . -exec ls {} \\;',
    `echo '{"a":1,"b":{}}'`,
    "docker ps --format '{{.ID}},{{.Names}}'",
    'docker run --mount type=bind,source=${HOME}/a,target=${HOME}/b img',
    'echo 1#a 16#ff',
    'git log -n 1 # x',
    'nice $HOME/bin/tool',
    'nice $HOME/bin/env ls',
    "'/opt/[x]/tool' a",
  ])('%s is an ordinary line', async (command) => {
    expect(await verdictOf(command, 'yolo')).toBe('allow');
  });
});
