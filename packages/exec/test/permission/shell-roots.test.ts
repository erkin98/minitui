import { describe, it, expect, beforeAll } from 'vitest';
import { createEngine } from '../../src/permission/engine.js';
import { ensureParserReady, setParseBudgetMsForTest } from '../../src/permission/shell/parser.js';
import { parseShellCommand } from '../../src/permission/shell/roots.js';
import { OPAQUE_SPAWNERS } from '../../src/permission/shell/wrappers.js';
import { gapHidesWord, touchingWords } from '../../src/permission/shell/accounting.js';

beforeAll(async () => {
  await ensureParserReady();
});

describe('parseShellCommand', () => {
  it('extracts a single root', () => {
    const p = parseShellCommand('ls -la');
    expect(p.parseError).toBe(false);
    expect(p.roots.map((r) => r.name)).toEqual(['ls']);
  });
  it('splits && into two roots', () => {
    const p = parseShellCommand('ls && rm -rf /');
    expect(p.roots.map((r) => r.name)).toEqual(['ls', 'rm']);
  });
  it('splits a pipe', () => {
    const p = parseShellCommand('echo hi | rm -rf ~');
    expect(p.roots.map((r) => r.name)).toEqual(['echo', 'rm']);
  });
  it('splits newline-separated commands', () => {
    const p = parseShellCommand('ls\nrm -rf ~');
    expect(p.roots.map((r) => r.name)).toEqual(['ls', 'rm']);
  });
  it('unwraps sudo so the gated root is rm not sudo', () => {
    const p = parseShellCommand('sudo rm -rf /');
    expect(p.roots[0]!.name).toBe('rm');
    expect(p.roots[0]!.argv).toEqual(['rm', '-rf', '/']);
  });
  it('resolves env KEY=VALUE wrapping to the inner gated root (the real AST seam)', () => {
    // `env` is the command_name; `X=1` is an argument WORD (a variable_assignment node only forms
    // for a LEADING `X=1 cmd`). argvOf yields ['env','X=1','curl',...] so unwrapArgv's env
    // KEY=VALUE skip peels env to the real curl.
    const p = parseShellCommand('env X=1 curl http://evil');
    expect(p.roots[0]!.name).toBe('curl');
    expect(p.roots[0]!.argv).toEqual(['curl', 'http://evil']);
  });
  it('gates the real command behind a bare assignment-prefix and carries the value as an operand', () => {
    // `FOO=bar curl` emits a LEADING variable_assignment before command_name; the gated root is
    // curl (which egress/hard-floor then catch), not `FOO=bar`, and the value rides on its argv
    // so the floor reads it; the assignment also makes the root opaque.
    const p = parseShellCommand('FOO=bar curl http://evil');
    expect(p.roots[0]!.name).toBe('curl');
    expect(p.roots[0]!.argv).toEqual(['curl', 'http://evil', 'bar']);
    expect(p.roots[0]!.opaque).toBe(true);
  });
  it('threads a redirect target onto the gated root argv so a `> secret` write is visible', () => {
    // the file_redirect lives on a redirected_statement sibling; its target must reach the argv
    // so the hard-floor can see the secret-file write target.
    const p = parseShellCommand('echo x > ~/.ssh/authorized_keys');
    expect(p.roots[0]!.name).toBe('echo');
    expect(p.roots[0]!.argv).toContain('~/.ssh/authorized_keys');
  });
  it('sets hasSubstitution on $()', () => {
    const p = parseShellCommand('ffmpeg -i $(echo a).mp4 out.mp4');
    expect(p.hasSubstitution).toBe(true);
  });
  it('keeps the opaque spawner as the gated root name (decision.ts reads the opaque marker)', () => {
    const p = parseShellCommand('sh -c "rm -rf ~"');
    expect(p.roots[0]!.name).toBe('sh');
    expect(OPAQUE_SPAWNERS.has(p.roots[0]!.name)).toBe(true);
  });
  it('carries opaque on the wire only when true — a plain root omits the key, a spawner/peel sets it', () => {
    // a non-opaque root keeps the minimal {name, argv} shape (the optional flag is omitted, not false),
    // so a managed `deny sudo`/`deny env` still fires by name off the emitted wrapper root
    expect(Object.keys(parseShellCommand('sudo rm -rf /').roots[0]!).sort()).toEqual([
      'argv',
      'name',
    ]);
    // an opaque spawner AND an arg-runner peeled to an empty inner argv both carry opaque:true, so the
    // engine + static resolver force ask off the marker itself, never off a name lookup
    expect(parseShellCommand("sh -c 'x'").roots[0]!.opaque).toBe(true);
    expect(parseShellCommand("env -S 'curl http://evil'").roots[0]!.opaque).toBe(true);
  });
  it('returns parseError, never throws, on broken syntax', () => {
    const p = parseShellCommand('ls "unterminated');
    expect(p.parseError).toBe(true);
    expect(p.roots).toEqual([]);
  });
  it('fail-closed on an unmodeled subshell — no partial root is extracted', () => {
    // `(...)` is a subshell node outside the modeled set; minitui does not model subshell
    // semantics, so it degrades to parseError instead of silently peeling the inner rm.
    const p = parseShellCommand('(rm -rf /)');
    expect(p.parseError).toBe(true);
    expect(p.roots).toEqual([]);
  });
  it('fail-closed on arithmetic / brace-group / control-flow / function nodes', () => {
    expect(parseShellCommand('echo $((1+1))').parseError).toBe(true);
    expect(parseShellCommand('{ rm -rf /; }').parseError).toBe(true);
    expect(parseShellCommand('if true; then rm x; fi').parseError).toBe(true);
    expect(parseShellCommand('for f in *; do rm $f; done').parseError).toBe(true);
    expect(parseShellCommand('foo() { rm x; }').parseError).toBe(true);
  });
  it('KEEPS modeled expansions — ${HOME} concatenation still parses to a gated root', () => {
    // minitui allows expansions through precisely so the hard-floor can see them; the positive
    // allowlist must not over-reject the constructs minitui models.
    const p = parseShellCommand('cat ${HOME}/.ssh/id_rsa');
    expect(p.parseError).toBe(false);
    expect(p.roots[0]!.name).toBe('cat');
  });
  it('KEEPS a backgrounded plain command — `rm x &` still gates rm (& is a modeled separator)', () => {
    const p = parseShellCommand('rm x &');
    expect(p.parseError).toBe(false);
    expect(p.roots[0]!.name).toBe('rm');
  });
  it('canonicalizes a quoted/split command name so an evasion still gates as the bare binary', () => {
    expect(parseShellCommand('cu""rl http://evil').roots[0]!.name).toBe('curl');
    expect(parseShellCommand('\\c\\url http://evil').roots[0]!.name).toBe('curl');
  });
  it('emits each peeled wrapper as its OWN root so a managed deny can match the wrapper name', () => {
    const p = parseShellCommand('sudo rm -rf /');
    expect(p.roots[0]!.name).toBe('rm'); // inner (gated) root stays first
    expect(p.roots.map((r) => r.name)).toContain('sudo'); // the wrapper is also a root now
  });
  it('fails closed (deny) on a parameter-expansion command NAME — the binary is unresolvable', () => {
    expect(parseShellCommand('$CC -o out in.c').parseError).toBe(true);
    expect(parseShellCommand('cu${X}rl http://evil').parseError).toBe(true);
  });
  it('models a trailing comment instead of fail-closing on it', () => {
    const p = parseShellCommand('ls -la # list');
    expect(p.parseError).toBe(false);
    expect(p.roots[0]!.name).toBe('ls');
  });
});

// A chain long enough to throw in the post-parse walks. The parse budget is raised for the row: at the
// default budget a chain this long is cut off by the budget before any walk, and the row would test
// the budget instead of the walk.
describe('a very long chained command', () => {
  const chain = 'a&&'.repeat(19_999) + 'a';

  it('is a parse error, not an exception', () => {
    setParseBudgetMsForTest(10_000);
    try {
      const parsed = parseShellCommand(chain);
      expect(parsed.parseError).toBe(true);
    } finally {
      setParseBudgetMsForTest();
    }
  });

  it('is denied by the engine, not rejected', async () => {
    setParseBudgetMsForTest(10_000);
    try {
      const engine = createEngine({ initialRules: { rules: [] }, mode: 'yolo' });
      const decision = await engine.check({
        id: 'chain',
        descriptor: { danger: false, resourceTemplate: chain, summaryTemplate: chain },
        resolvedCommand: chain,
        resolvedPaths: [],
      });
      expect(decision.kind).toBe('deny');
    } finally {
      setParseBudgetMsForTest();
    }
  });
});

describe('the root of a relative delete after a change of directory or root is opaque', () => {
  const rmRoot = (command: string) => parseShellCommand(command).roots.find((r) => r.name === 'rm');
  it.each([
    ['cd / && rm -rf home'],
    ['pushd / && rm -rf home'],
    ['chdir / && rm -rf home'],
    ['chdir /home; rm -rf erkin'],
    ['popd && rm -rf home'],
    ['rm -rf home; popd'],
    ['cd ~/.. && rm -rf alice'],
    ['cd / ; rm -rf -- home'],
    ['builtin cd / && rm -rf home'],
    ['rm -rf home; cd /'],
    ['env -C / rm -rf home'],
    ['env --chdir=/ rm -rf home'],
    ['env --chdir / rm -rf home'],
    ['sudo -D / rm -rf home'],
    ['sudo --chdir=/ rm -rf home'],
    ['unshare --wd=/ rm -rf home'],
    ['unshare -w / rm -rf home'],
    ['sudo -R / rm -rf home'],
    ['sudo --chroot=/ rm -rf home'],
    ['unshare -R / rm -rf home'],
    ['unshare --root=/ rm -rf home'],
  ])('marks the rm of %s opaque', (command) => {
    expect(rmRoot(command)?.opaque).toBe(true);
  });
  it.each([
    ['rm -rf build'],
    ['env -i rm -rf build'],
    ['sudo -u root rm -rf build'],
    ['sudo -C 3 rm -rf build'],
    ['cd / && ls home'],
    ['cd ~ && rm -rf /home'],
    ['cd ~ && rm -rf ~/build'],
  ])('leaves the rm of %s as it was', (command) => {
    expect(rmRoot(command)?.opaque).toBeUndefined();
  });
  it('marks only the wrapped root: env -C / ls home is not made opaque', () => {
    const roots = parseShellCommand('env -C / ls home').roots;
    expect(roots.find((r) => r.name === 'ls')?.opaque).toBeUndefined();
  });
});

// A line break inside an assignment value or a redirect target is one word the shell reads differently
// from the grammar, so the extractor refuses it in both branches, not only the engine's canonical check.
describe('a line break in an assignment value or a bare redirect target is a parse error', () => {
  it.each([["X='a\nb'; > f"], ["> 'a\nb'"], ["X='a\nb' ls"]])('refuses %j', (command) => {
    expect(parseShellCommand(command).parseError).toBe(true);
  });
});

// Under a changed root (`chroot NEWROOT`, `sudo -R`, `unshare -R`) the inner command reads every path
// inside the new root, so `/x` names NEWROOT/x: every rm operand, absolute or relative, is opaque.
describe('a changed root makes every rm operand opaque', () => {
  const rmRoot = (command: string) => parseShellCommand(command).roots.find((r) => r.name === 'rm');
  it.each([
    ['chroot / rm -rf home'],
    ['chroot /srv rm -rf ./x'],
    ['chroot /srv rm -rf /x'],
    ['sudo -R /srv rm -rf /x'],
    ['unshare -R /srv rm -rf /x'],
    ['chroot --userspec=u /srv rm -rf /x'],
  ])('marks the rm of %s opaque', (command) => {
    expect(rmRoot(command)?.opaque).toBe(true);
  });
  it('leaves a command other than rm under a changed root as it was', () => {
    const roots = parseShellCommand('chroot /srv ls x').roots;
    expect(roots.find((r) => r.name === 'ls')?.opaque).toBeUndefined();
  });
  it('leaves an absolute operand under a changed directory as it was', () => {
    expect(rmRoot('env -C /srv rm -rf /x')?.opaque).toBeUndefined();
  });
});

// Two entries of one argument list touch when no byte separates them. Plain spans, no parse tree.
describe('touchingWords', () => {
  const span = (startIndex: number, endIndex: number) => ({ startIndex, endIndex, type: 'word' });
  it('is true for a touching pair', () => {
    expect(touchingWords([span(0, 3), span(3, 5)])).toBe(true);
    expect(touchingWords([span(0, 2), span(3, 5), span(5, 6)])).toBe(true);
  });
  it('is false for entries a byte apart, for one entry and for none', () => {
    expect(touchingWords([span(0, 3), span(4, 5)])).toBe(false);
    expect(touchingWords([span(0, 3)])).toBe(false);
    expect(touchingWords([])).toBe(false);
  });
});

describe('redirect nodes are never compared with a neighbour', () => {
  it.each([['<in>out cmd'], ['2>/dev/null>out cmd a'], ['echo hi>out']])(
    'parses %s without a parse error',
    (command) => {
      expect(parseShellCommand(command).parseError).toBe(false);
    },
  );
});

// The grammar gives a command three anonymous children: the lone `$`, `==` and `=~`. The walk reads named
// children only, so each would vanish from argv and a wrapper option could then swallow the real command
// (`env -u $ curl x` read as `env -u curl x`). The accounting counts every child of a command, so such a
// token is a word no root owns: the command is a parse error.
describe("an anonymous token among a command's words is a parse error", () => {
  it.each([['echo $'], ['echo == x'], ['ls =~ y'], ['echo $"x"'], ['env -u $ curl x']])(
    'refuses %s',
    (command) => {
      expect(parseShellCommand(command).parseError).toBe(true);
    },
  );
  it.each([['echo a$'], ['echo "$"'], ['X=1 ls'], ['ls & echo']])(
    'parses %s as before',
    (command) => {
      expect(parseShellCommand(command).parseError).toBe(false);
    },
  );
});

// Between two consecutive entries of one list the source must hold only spaces and tabs. The grammar takes
// an escaped space (`\ `) as whitespace and gives it no node, though the shell passes it as a word, so a
// gap holding anything else means a word was dropped.
describe('gapHidesWord', () => {
  const span = (startIndex: number, endIndex: number) => ({ startIndex, endIndex, type: 'word' });
  it('passes a gap of spaces or tabs', () => {
    expect(gapHidesWord([span(0, 3), span(4, 5)], 'cat a')).toBe(false);
    expect(gapHidesWord([span(0, 3), span(5, 6)], 'cat\t\tb')).toBe(false);
  });
  it('refuses an escaped space, an empty gap and any other character', () => {
    expect(gapHidesWord([span(0, 3), span(4, 6), span(10, 14)], 'env -u \\  curl')).toBe(true);
    expect(gapHidesWord([span(0, 3), span(3, 5)], 'catab')).toBe(true);
    expect(gapHidesWord([span(0, 3), span(5, 6)], 'cat;xb')).toBe(true);
  });
  it('passes one entry and none', () => {
    expect(gapHidesWord([span(0, 3)], 'cat')).toBe(false);
    expect(gapHidesWord([], '')).toBe(false);
  });
});

describe('gapHidesWord next to a redirect', () => {
  const at = (startIndex: number, endIndex: number, type: string) => ({
    startIndex,
    endIndex,
    type,
  });
  it('allows an empty gap or spaces next to a redirect', () => {
    expect(gapHidesWord([at(0, 7, 'command'), at(7, 11, 'file_redirect')], 'echo hi>out')).toBe(
      false,
    );
    expect(
      gapHidesWord([at(0, 3, 'variable_assignment'), at(4, 8, 'file_redirect')], 'X=1 >out'),
    ).toBe(false);
  });
  it('refuses an escaped space next to a redirect', () => {
    expect(
      gapHidesWord([at(0, 7, 'command'), at(9, 19, 'file_redirect')], 'sudo -p \\ >/dev/null'),
    ).toBe(true);
  });
});

// A redirect's own spacing: its operator (with any descriptor) and then its destinations. Between the
// operator and the first destination the gap may be empty but holds only blanks; an escaped space there
// would turn the shell's argument into the redirect's target (`find . > \ -delete`).
describe('gapHidesWord inside a redirect', () => {
  const at = (startIndex: number, endIndex: number, type: string) => ({
    startIndex,
    endIndex,
    type,
  });
  it('allows the operator touching or a blank away from its target', () => {
    expect(gapHidesWord([at(0, 2, 'file_redirect'), at(2, 11, 'word')], '2>/dev/null')).toBe(false);
    expect(gapHidesWord([at(0, 1, 'file_redirect'), at(3, 6, 'word')], '>  out')).toBe(false);
  });
  it('refuses an escaped space between the operator and its target', () => {
    expect(gapHidesWord([at(0, 1, 'file_redirect'), at(4, 5, 'word')], '> \\ x')).toBe(true);
  });
  it('parses a redirect whose target follows an escaped space as an error', () => {
    expect(parseShellCommand('find . > \\ -delete').parseError).toBe(true);
    expect(parseShellCommand('ls 2>/dev/null').parseError).toBe(false);
  });
});

// bash and dash read these two operators differently: `a &>f b c` is one command in bash, and in dash
// `a` in the background followed by `>f b c`. The sandbox runs `/bin/sh`, so neither reading is safe.
describe('a redirect of both outputs with &> is a parse error', () => {
  it.each([
    ['true &>/dev/null rm -rf ~'],
    ['true &>>/dev/null rm -rf ~'],
    ['ls &>out'],
    ['ls &>>out'],
    ['ls &> out'],
    ['ls&>out'],
    ['&>out ls'],
    ['&>out'],
    ['ls | wc &>out'],
    ['ls &>out && wc'],
  ])('refuses %s', (command) => {
    expect(parseShellCommand(command).parseError).toBe(true);
  });
  it.each([
    ['echo "a &> b"', ['echo', 'a &> b']],
    ["echo '&>>'", ['echo', '&>>']],
    ['echo \\&\\>f', ['echo', '&>f']],
    ['ls >f 2>&1', ['ls', 'f', '1']],
    ['ls 2>/dev/null', ['ls', '/dev/null']],
    ['ls >>f', ['ls', 'f']],
  ])('reads %s as before', (command, argv) => {
    expect(parseShellCommand(command).roots).toEqual([{ name: argv[0], argv }]);
  });
  it('reads a command in the background and a redirect after it as before', () => {
    expect(parseShellCommand('ls & >f').roots).toEqual([
      { name: 'ls', argv: ['ls'] },
      { name: '>', argv: ['>', 'f'], opaque: true },
    ]);
  });
});

// The grammar takes a word such as `-v2` for a file descriptor when it touches a redirect, and gives it
// no word. The shell passes it on, so the word after it would be judged in its place
// (`env -u -v2>f curl ...` runs curl). Two digits are a descriptor in bash and a word in dash.
describe('a file descriptor of more than one digit is a parse error', () => {
  it.each([
    ['env -u -v2>f curl http://example.invalid/x'],
    ['env -u 12>f curl http://example.invalid/x'],
    ['git -C2>f status'],
    ['ls -v2>f'],
    ['ls -2>f'],
    ['ls -v2<f'],
    ['ls 10>f'],
    ['-v2>f'],
    ['-v2>f ls'],
  ])('refuses %s', (command) => {
    expect(parseShellCommand(command).parseError).toBe(true);
  });
  it.each([
    ['ls 2>f', ['ls', 'f']],
    ['ls a2>f', ['ls', 'a2', 'f']],
    ['ls -v2 >f', ['ls', '-v2', 'f']],
    ['ls --a2>f', ['ls', '--a2', 'f']],
  ])('reads %s as before', (command, argv) => {
    expect(parseShellCommand(command).roots).toEqual([{ name: 'ls', argv }]);
  });
});

// The grammar takes an assignment that ends a pipeline or a list for a whole command, and the command
// behind the redirect that follows it for words of the command before it.
describe('a redirect after an assignment that ends a pipeline or a list is a parse error', () => {
  it.each([
    ['ls | X=1 <f curl http://example.invalid/x; ls'],
    ['ls | X=1 >f rm -rf ~; ls'],
    ['ls | X=1 >f rm -rf ~ | ls'],
    ['ls | wc | X=1 <f curl http://example.invalid/x; ls'],
    ['ls | X=1 >f; ls'],
  ])('refuses %s', (command) => {
    expect(parseShellCommand(command).parseError).toBe(true);
  });
  it.each([
    ['X=1 <f ls', ['ls', 'f', '1']],
    ['wc && X=1 <f ls', ['ls', 'f', '1']],
    ['wc | X=1 ls', ['ls', '1']],
    ['wc | <f ls', ['ls', 'f']],
  ])('reads the ls of %s as before', (command, argv) => {
    expect(parseShellCommand(command).roots.find((r) => r.name === 'ls')?.argv).toEqual(argv);
  });
});

// bash takes `{name}` for a descriptor when it touches a redirect, so the command is the word after it;
// dash and the grammar take it for a word.
describe('a named descriptor before a redirect is a parse error', () => {
  it.each([
    ['env {a}>f curl http://example.invalid/x'],
    ['nice {a}>f rm -rf ~'],
    ['env {a}<f curl http://example.invalid/x'],
    ['exec {HOME}>f'],
    ['ls {fd}>&-'],
    ['ls;env {a}>f curl http://example.invalid/x'],
  ])('refuses %s', (command) => {
    expect(parseShellCommand(command).parseError).toBe(true);
  });
  it.each([
    ['ls ${HOME}>f', ['ls', '${HOME}', 'f']],
    ['ls {a} >f', ['ls', '{a}', 'f']],
    ['ls {}>f', ['ls', '{}', 'f']],
    ['ls x{a}>f', ['ls', 'x{a}', 'f']],
  ])('reads %s as before', (command, argv) => {
    expect(parseShellCommand(command).roots).toEqual([{ name: 'ls', argv }]);
  });
});

// The grammar joins braces that stand side by side into one word, which moves every word after them.
describe('two words read as one are a parse error', () => {
  it.each([['chroot --userspec } { curl http://example.invalid/x'], ['ls { {'], ['ls {  {}']])(
    'refuses %s',
    (command) => {
      expect(parseShellCommand(command).parseError).toBe(true);
    },
  );
  it.each([
    ['find . -exec ls {} +', ['find', '.', '-exec', 'ls', '{}', '+']],
    ['ls a\\ b', ['ls', 'a b']],
    ['ls "} {"', ['ls', '} {']],
    ['ls { x {', ['ls', '{', 'x', '{']],
  ])('reads %s as before', (command, argv) => {
    expect(parseShellCommand(command).roots).toEqual([{ name: argv[0], argv }]);
  });
});

// The grammar takes the word behind these redirects for a file, so no rule about the command would fire.
describe('a command read as the file of a redirect is a parse error', () => {
  it.each([
    ['>f 2>&1 curl http://example.invalid/x >g'],
    ['>f 2>&1 reboot >g'],
    ['<g >f rm -rf ~ 2>h'],
    ['ls; >f 2>&1 reboot >g'],
    ['env >&- reboot'],
    ['ls 2>&- a'],
    ['ls <&- a'],
  ])('refuses %s', (command) => {
    expect(parseShellCommand(command).parseError).toBe(true);
  });
  it.each([
    ['>f reboot', ['reboot', 'f']],
    ['>f 2>&1 reboot', ['reboot', 'f', '1']],
    ['>f 2>&1 ls a', ['ls', 'a', 'f', '1']],
    ['>f ls a 2>&1', ['ls', 'a', 'f', '1']],
    ['ls a >&-', ['ls', 'a']],
    ['ls a 2>&-', ['ls', 'a']],
  ])('reads %s as before', (command, argv) => {
    expect(parseShellCommand(command).roots).toEqual([{ name: argv[0], argv }]);
  });
  it('reads two redirects with no command as before', () => {
    expect(parseShellCommand('>f >g').roots).toEqual([
      { name: '>', argv: ['>', 'f', 'g'], opaque: true },
    ]);
  });
});

// The grammar leaves a `0` that touches a redirect as a word, where the shell takes it for the descriptor, so
// the word after it would be judged in its place.
describe('digits that touch a redirect are a parse error', () => {
  it.each(['>f', '<f', '>>f', '>|f', '<&0', '>&1', '<&-'])('refuses 0%s', (redirect) => {
    expect(
      parseShellCommand(`env -u 0${redirect} X curl http://example.invalid/x`).parseError,
    ).toBe(true);
  });
  it.each([['git 0</dev/null -c core.pager=x log'], ['ls;0>f ls'], ["env -u {a['x>y']}>f X ls"]])(
    'refuses %s',
    (command) => {
      expect(parseShellCommand(command).parseError).toBe(true);
    },
  );
  it.each([
    ['ls 0 >f', ['ls', '0', 'f']],
    ['ls a0>f', ['ls', 'a0', 'f']],
    ['ls "x"0>f', ['ls', 'x0', 'f']],
    ['ls 2>&1>f', ['ls', '1', 'f']],
    ['ls >&2>f', ['ls', '2', 'f']],
  ])('reads %s as before', (command, argv) => {
    expect(parseShellCommand(command).roots).toEqual([{ name: 'ls', argv }]);
  });
});
