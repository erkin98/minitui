import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureParserReady } from '../../src/permission/shell/parser.js';
import { parseShellCommand } from '../../src/permission/shell/roots.js';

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
