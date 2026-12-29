import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hasBraceExpansion } from '../../src/permission/shell/operands.js';
import { ensureParserReady } from '../../src/permission/shell/parser.js';
import { parseShellCommand } from '../../src/permission/shell/roots.js';
import { ARG_RUNNERS } from '../../src/permission/shell/wrappers.js';

// What the host names must be what a shell runs. The other rows of this folder hold what their author
// expected of bash; these put made-up lines to the parser and to the two real shells, `/bin/sh` (which the
// sandbox runs) and `bash`. Every command in a line is one of four functions that only write down their
// own arguments, so nothing else can run. A command a shell ran and the parser did not name is a command
// no rule was asked about.

const NAMES = ['p', 'q', 'r', 's'] as const;
const WORDS = [
  'a',
  'b',
  '-v',
  '--',
  '7',
  '"c d"',
  "'e f'",
  'g\\;h',
  '"&>"',
  "'&>>'",
  '""',
  'k=1',
  '-v2',
  '{',
  '}',
];
const REDIRECTS = [
  '>f1',
  '> f1',
  '>>f2',
  '>|f1',
  '1>f1',
  '0>f1',
  '0<in',
  '2>f2',
  '2> f2',
  '2>&1',
  '>&2',
  '<in',
  '< in',
  '<&0',
  '2>/dev/null',
  '12>f1',
  '{x}>f1',
  '>&-',
  '2>&-',
  '<&-',
  '<in >f1',
  '>f1 2>&1',
];
const BOTH_REDIRECTS = ['&>f1', '&> f1', '&>>f2', '&>> f2'];
const CONNECTORS = [';', ' ; ', '&&', ' && ', '||', ' || ', '|', ' | ', '&', ' & ', '\n'];
const BLANKS = [' ', ' ', ' ', '  ', '\t'];
// The parser hands the floor the target of every redirect and the value of every assignment after the
// words of the command. No word above is one of them.
const THREADED: ReadonlySet<string> = new Set([
  'f1',
  'f2',
  'in',
  '/dev/null',
  '0',
  '1',
  '2',
  'val',
]);

// The same lines on every run: a small generator with a fixed start (mulberry32).
function numbersFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function madeUpLines(count: number): string[] {
  const next = numbersFrom(72);
  const pick = (from: readonly string[]): string => from[Math.floor(next() * from.length)] ?? '';
  const redirect = (): string => (next() < 0.12 ? pick(BOTH_REDIRECTS) : pick(REDIRECTS));
  const command = (): string => {
    let text = next() < 0.1 ? 'V=val ' : '';
    if (next() < 0.1) text += `${redirect()} `;
    text += pick(NAMES);
    let afterWord = true;
    for (let left = Math.floor(next() * 5); left > 0; left--) {
      // a redirect may touch the word before it (`a2>f1`, `-v2>f1`), but not another redirect
      const isRedirect = next() < 0.35;
      if (isRedirect) text += (afterWord && next() < 0.3 ? '' : pick(BLANKS)) + redirect();
      else text += pick(BLANKS) + pick(WORDS);
      afterWord = !isRedirect;
    }
    return text;
  };
  return Array.from({ length: count }, () => {
    let line = command();
    while (next() < 0.45) line += pick(CONNECTORS) + command();
    if (next() < 0.05) line += ' # q a';
    return next() < 0.05 ? `${line} &` : line;
  });
}

interface Ran {
  readonly line: string;
  readonly name: string;
  readonly args: readonly string[];
}

const quoted = (text: string): string => `'${text.replaceAll("'", "'\\''")}'`;

// Each line runs in a subshell of its own, which waits for what the line left in the background. A
// function writes its record with one write to a file of its own, so no redirect of the line hides it.
function ranBy(shell: string, folder: string, lines: readonly string[]): Ran[] {
  const log = join(folder, 'log');
  const script = join(folder, 'script');
  writeFileSync(join(folder, 'in'), '');
  writeFileSync(log, '');
  writeFileSync(
    script,
    [
      `note() { l=$T; for w; do l="$l|$w"; done; printf '%s\\n' "$l" >>${quoted(log)}; }`,
      ...NAMES.map((name) => `${name}() { note ${name} "$@"; }`),
      ...lines.map((line, at) => `( T=${at}; eval ${quoted(line)}; wait )`),
    ].join('\n'),
  );
  const run = spawnSync(shell, [script], { cwd: folder, stdio: 'ignore', timeout: 60_000 });
  if (run.error !== undefined) throw run.error;
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter((record) => record !== '')
    .map((record) => {
      const [at = '', name = '', ...args] = record.split('|');
      return { line: lines[Number(at)] ?? '', name, args };
    });
}

// Whether the parser named the command a shell ran: the same name and the same words, with nothing after
// them but what the parser threads on.
const named = ({ line, name, args }: Ran): boolean =>
  parseShellCommand(line).roots.some(
    (root) =>
      root.name === name &&
      args.every((arg, k) => root.argv[k + 1] === arg) &&
      root.argv.slice(args.length + 1).every((rest) => THREADED.has(rest)),
  );

describe.skipIf(process.platform === 'win32')('the parser against the real shells', () => {
  const lines = madeUpLines(2000);
  let folder = '';
  beforeAll(async () => {
    await ensureParserReady();
    folder = mkdtempSync(join(tmpdir(), 'minitui-shells-'));
  });
  afterAll(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it('puts enough lines to them, enough of which send both outputs to a file with &>', () => {
    const both = lines.filter((line) => /[^"']&>/.test(line));
    expect(both.length).toBeGreaterThanOrEqual(50);
    const read = lines.filter((line) => !parseShellCommand(line).parseError);
    expect(read.length).toBeGreaterThanOrEqual(1000);
  });

  it.each(['/bin/sh', 'bash'])(
    'every command %s runs is one the parser named',
    (shell) => {
      const read = lines.filter((line) => !parseShellCommand(line).parseError);
      const ran = ranBy(shell, folder, read);
      expect(ran.length).toBeGreaterThanOrEqual(1500);
      expect(ran.filter((one) => !named(one))).toEqual([]);
    },
    60_000,
  );

  it.each(['/bin/sh', 'bash'])('%s takes the home behind a 1# for a word of its own', (shell) => {
    const line = `HOME=${quoted(folder)}; p 1# \${HOME}`;
    expect(ranBy(shell, folder, [line]).map((one) => one.args)).toEqual([['1#', folder]]);
    expect(parseShellCommand(line).parseError).toBe(true);
  });

  // Where `/bin/sh` is bash (macOS, Fedora) both read the line alike, and the rows above cannot show why
  // `&>` is refused.
  it('two shells read &> differently, or /bin/sh is bash here', (test) => {
    const line = 'p a &>f1 q b';
    const words = (shell: string): string[] =>
      ranBy(shell, folder, [line])
        .map((one) => [one.name, ...one.args].join(' '))
        .sort();
    expect(words('bash')).toEqual(['p a q b']);
    if (words('/bin/sh').length === 1) test.skip('/bin/sh reads &> as bash does on this machine');
    expect(words('/bin/sh')).toEqual(['p a', 'q b']);
  });
});

// Every short text of these pieces, so that no form of a list is missing because nobody thought of it.
function allTexts(pieces: readonly string[], most: number): string[] {
  const all: string[] = [];
  let level = [''];
  for (let length = 1; length <= most; length++) {
    level = level.flatMap((text) => pieces.map((piece) => text + piece));
    all.push(...level);
  }
  return all;
}

describe.skipIf(spawnSync('bash', ['-c', ':']).status !== 0)('the brace check against bash', () => {
  it.each([
    [['{', '}', ',', 'a'], 6],
    [['{', '}', ',', '..', '1'], 5],
  ])('misses no list bash makes of %j, up to %i of them', (pieces, most) => {
    const texts = allTexts(pieces, most);
    const script =
      'while IFS= read -r t; do eval "set -- x$t"; [ "$#" = 1 ] && [ "$1" = "x$t" ]; echo $?; done';
    const run = spawnSync('bash', ['-c', script], { input: `${texts.join('\n')}\n` });
    const changed = run.stdout.toString().trim().split('\n');
    expect(changed).toHaveLength(texts.length);
    const lists = texts.filter((_, at) => changed[at] === '1');
    expect(lists.length).toBeGreaterThan(100);
    expect(lists.filter((text) => !hasBraceExpansion(`x${text}`))).toEqual([]);
  });
});

// The same question with wrappers in front of the command. The commands above are functions, which a wrapper
// that is a program cannot see, so here the command is a script that writes down the number of its line.
// A name no system has: after `env -i` a shell looks in its own default folders (`script` is a program there).
const PROBE = 'minitui-probe';
const WRAPPERS: Readonly<Record<string, readonly string[]>> = {
  env: ['-u X', '-u', '-i', '-', '-uX', '--unset=X', '-iu X', '-C .', '--', '-- -', '-- --x=1'],
  nice: ['-n 5', '-n', '-5', '--adjustment=5', '--adjustment 5', '-n5', '--'],
  timeout: ['-k 5', '-s INT', '--foreground', '-k5', '--signal=INT', '-v', '--'],
  stdbuf: ['-o L', '-oL', '-i 0', '--output=L', '-e 0', '--output L', '--'],
  time: ['-p', '--', 'V+=1'], // a keyword of bash, which reads the assignment
  command: ['-p', '--', '-v'],
  exec: ['-a z', '-c', '-l', '-cl', '-az', '--'],
  nohup: ['--'],
  builtin: ['--', 'command', 'exec'],
  coproc: ['N'],
};
// The wrappers the peel knows and this test does not run.
const NOT_RUN = {
  'need more rights': ['sudo', 'doas', 'chroot', 'unshare'],
  'start something else': ['docker', 'npx'],
  "change the session or the machine's load": ['setsid', 'ionice'],
};
const LOOSE_WORDS = [
  'V=1',
  'V+=1',
  'a-b=1',
  '1=1',
  '"a b=1"',
  "'V'=1",
  '=1',
  '--x=1',
  'X',
  '5',
  '0',
  '-',
  '--',
  '""',
  '"-u"',
  '~',
];
const LOOSE_REDIRECTS = [
  '>f1',
  '0>f1',
  '0<in',
  '<in',
  '2>f2',
  '>>f2',
  '0<&0',
  '2>&1',
  '0<&-',
  '3>f1',
  '2>&1>f1',
];

function wrappedLines(count: number, script: string): string[] {
  const next = numbersFrom(72);
  const pick = (from: readonly string[]): string => from[Math.floor(next() * from.length)] ?? '';
  return Array.from({ length: count }, (_, at) => {
    const parts: string[] = [];
    for (let left = 1 + Math.floor(next() * 2); left > 0; left--) {
      // `env` more often than the others: it has the most ways to hide a command
      const wrapper = next() < 0.35 ? 'env' : pick(Object.keys(WRAPPERS));
      parts.push(wrapper);
      for (let more = Math.floor(next() * 3); more > 0; more--) {
        const kind = next();
        if (kind < 0.5) parts.push(...pick(WRAPPERS[wrapper] ?? []).split(' '));
        else parts.push(pick(kind < 0.85 ? LOOSE_WORDS : LOOSE_REDIRECTS));
      }
      if (wrapper === 'timeout') parts.push('5');
    }
    // between an option and its value as well
    if (next() < 0.35) {
      parts.splice(1 + Math.floor(next() * parts.length), 0, pick(LOOSE_REDIRECTS));
    }
    // By its full path half of the time: `env -i` leaves no PATH to find it by.
    return `${parts.join(' ')} ${next() < 0.5 ? script : PROBE} ${at}`;
  });
}

// Whether the host knows that the script runs: a root names it, or it stands in a root that asks.
const accountedFor = (line: string): boolean =>
  parseShellCommand(line).roots.some(
    (root) =>
      root.name === PROBE ||
      (root.opaque === true && root.argv.some((word) => word.endsWith(PROBE))),
  );

describe.skipIf(process.platform === 'win32')('the peel against the real shells', () => {
  let folder = '';
  let lines: string[] = [];
  beforeAll(async () => {
    await ensureParserReady();
    folder = mkdtempSync(join(tmpdir(), 'minitui-shells-'));
    mkdirSync(join(folder, 'bin'));
    mkdirSync(join(folder, 'cwd'));
    writeFileSync(join(folder, 'cwd', 'in'), '');
    const script = join(folder, 'bin', PROBE);
    writeFileSync(script, `#!/bin/sh\necho "$1" >>${quoted(join(folder, 'log'))}\n`);
    chmodSync(script, 0o755);
    lines = wrappedLines(2000, script);
  });
  afterAll(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  it('runs every wrapper the peel knows, but for the ones named with a reason', () => {
    const known = [...Object.keys(WRAPPERS), ...Object.values(NOT_RUN).flat()];
    expect(known.sort()).toEqual([...ARG_RUNNERS].sort());
  });

  it.each(['/bin/sh', 'bash'])(
    'no script %s runs is hidden from the host',
    (shell) => {
      const read = lines.filter((line) => !parseShellCommand(line).parseError);
      const all = join(folder, 'all');
      writeFileSync(join(folder, 'log'), '');
      writeFileSync(all, read.map((line) => `( eval ${quoted(line)}; wait )`).join('\n'));
      const run = spawnSync(shell, [all], {
        cwd: join(folder, 'cwd'),
        stdio: 'ignore',
        timeout: 60_000,
        env: { PATH: `${join(folder, 'bin')}:/usr/bin:/bin`, HOME: folder },
      });
      if (run.error !== undefined) throw run.error;
      const ran = readFileSync(join(folder, 'log'), 'utf8').split('\n').filter(Boolean);
      expect(ran.length).toBeGreaterThanOrEqual(300);
      const hidden = ran.map((at) => lines[Number(at)] ?? at).filter((line) => !accountedFor(line));
      expect(hidden).toEqual([]);
    },
    90_000,
  );

  // Runs each line in bash and gives the numbers the script wrote down.
  function numbersRun(some: readonly string[]): string[] {
    writeFileSync(join(folder, 'log'), '');
    for (const line of some) {
      const run = spawnSync('bash', ['-c', line], {
        cwd: join(folder, 'cwd'),
        stdio: 'ignore',
        timeout: 10_000,
        env: { PATH: `${join(folder, 'bin')}:/usr/bin:/bin`, HOME: folder },
      });
      if (run.error !== undefined) throw run.error;
    }
    return readFileSync(join(folder, 'log'), 'utf8').split('\n').filter(Boolean);
  }

  it('a program that only the expansion of a word shows is refused, and does run', () => {
    const script = join(folder, 'bin', PROBE);
    const some = [
      `{${PROBE},{}} 1`,
      `nice {${script},{}} 2`,
      `nice ${PROBE}\${IFS}3`,
      `P='${PROBE} 4 '; nice $P/env ls`,
      `env -u 1#\${IFS}${PROBE} 5`,
    ];
    // a list or a value puts more words behind the number, or joins one to it
    expect(numbersRun(some).map((at) => at.slice(0, 1))).toEqual(['{', '{', '3', '4', '5']);
    expect(some.filter((line) => !parseShellCommand(line).parseError)).toEqual([]);
  });

  it('a word with a = that the shell turns into a program is refused, and does run it', () => {
    const some = [
      `P='${PROBE} 1'; env $P=1`,
      `P='A=1 ${PROBE} 2'; env $P=1`,
      `P='=1 ${PROBE} 3'; env A$P=1`,
      `env {A=1,${PROBE}} 4`,
      `env -i {A=1,${join(folder, 'bin', PROBE)}} 5`,
      `env -- {A=1,${PROBE}} 6`,
      `P='1 ${PROBE} 7'; env a-b=$P`,
      `P='1 ${PROBE} 8'; env -- A=$P`,
    ];
    expect(numbersRun(some).map((at) => at.slice(0, 1))).toEqual([...'12345678']);
    expect(some.filter((line) => !parseShellCommand(line).parseError)).toEqual([]);
  });
});
