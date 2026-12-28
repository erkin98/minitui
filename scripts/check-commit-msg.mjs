/* global console, process */
// Commit message gate, run by lefthook's commit-msg hook on the message file git passes:
//   node scripts/check-commit-msg.mjs <message file>
//   node scripts/check-commit-msg.mjs --self-test     (the controls alone; `pnpm lint` runs this)
// The subject is a conventional commit under 70 characters; the message carries no attribution to an
// AI tool. Merge, revert, fixup! and squash! subjects are git's own and pass. "agent" is not banned:
// minitui is an agent, and its tracked history and README use the word for the product. A scoped
// package name such as @anthropic-ai/sandbox-runtime is a dependency, not attribution, so it is removed
// before the word check. Controls run on every invocation, so a check that stops firing reds at once.
import { readFileSync } from 'node:fs';

const TYPES = 'feat|fix|refactor|docs|test|chore|perf|ci|build|style|revert';
const SUBJECT = new RegExp(`^(${TYPES})(\\([a-z0-9,-]+\\))?!?: \\S`);
const GITS_OWN = /^(Merge |Revert "|fixup! |squash! )/;
const TRACE = /\b(copilot|claude|gpt|anthropic|generated with|co-authored-by)\b/i;
// What no branch, file or commit is called: read in git's own comment lines as well.
const TRAILER = /\b(generated with|co-authored-by)\b/i;
const SCOPED_PACKAGE = /@[a-z0-9-]+\/[a-z0-9._-]+/gi;

// How `git commit -v` ends the message: git cuts off its own line and the diff behind it, after this check has run.
// Without the diff somebody typed the line, and with -m or -F git keeps it and what follows.
const SCISSORS = '# ------------------------ >8 ------------------------\n';
const SCISSORS_NOTE = '# Do not modify or remove the line above.\n';
const GITS_DIFF = new RegExp(`^${SCISSORS}${SCISSORS_NOTE}(?:#.*\\n)*diff --[^]*`, 'm');
// A comment line stays in the message with -m and -F, so it is read too, but for those in which git itself names
// files, branches and commits.
const GITS_COMMENT =
  /^#(?:\t| On branch | Your branch | HEAD detached | You are currently | {3,}(?:pick|reword|edit|squash|fixup|exec|drop|merge) )/;

export function problems(whole) {
  const all = whole.replace(GITS_DIFF, '').split('\n');
  const lines = all.filter((line) => !line.startsWith('#'));
  const subject = (lines.find((line) => line.trim() !== '') ?? '').trimEnd();
  const out = [];
  if (!GITS_OWN.test(subject)) {
    if (!SUBJECT.test(subject))
      out.push(`subject is not "<type>(<scope>): <what>" with type one of ${TYPES}: ${subject}`);
    if (subject.length >= 70) out.push(`subject is ${subject.length} characters; keep it under 70`);
  }
  const read = all.filter((line) => !GITS_COMMENT.test(line));
  const hit =
    TRACE.exec(read.join('\n').replace(SCOPED_PACKAGE, '')) ?? TRAILER.exec(all.join('\n'));
  if (hit)
    out.push(
      `message names an AI tool or attribution ("${hit[0]}"); describe the change, not who wrote it`,
    );
  return out;
}

const IGNORED = '# Everything below it will be ignored.\n';
const DIFF = 'diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n';
const CONTROLS = [
  ['fix(exec): judge a merge by its files\n\nBody text.\n', 0],
  ['fix(transport,renderer-core): sanitize local writes\n', 0],
  ['Merge pull request #16 from someone/branch\n', 0],
  ['feat: use @anthropic-ai/sandbox-runtime for the box\n', 0],
  ['the agent never parses a command\n', 1],
  ['feat: something\n\nCo-Authored-By: a bot <x@y>\n', 1],
  ['fix: ' + 'x'.repeat(70) + '\n', 1],
  ['feat: add a thing\n\nGenerated with a tool\n', 1],
  ['docs: note what Claude suggested\n', 1],
  [
    `feat: add a file\n${SCISSORS}${SCISSORS_NOTE}${IGNORED}${DIFF}+const key = anthropic("x");\n`,
    0,
  ],
  [`feat: add what Claude suggested\n${SCISSORS}${SCISSORS_NOTE}${IGNORED}${DIFF}`, 1],
  // -v with nothing to show
  [`feat: add a file\n${SCISSORS}${SCISSORS_NOTE}${IGNORED}`, 0],
  // typed, with no diff behind it: with -m or -F git keeps every line
  [`feat: add a file\n${SCISSORS}${SCISSORS_NOTE}Co-Authored-By: a bot <x@y>\n`, 1],
  [`feat: add a file\n\nsee ${SCISSORS}${SCISSORS_NOTE}${DIFF}Co-Authored-By: a bot <x@y>\n`, 1],
  // given with -m, git keeps what stands below the first line alone
  [`feat: add a file\n${SCISSORS}Generated with a tool\n`, 1],
  // a comment line stays in the message with -m and -F
  ['feat: add a file\n\n# Suggested by Claude\n', 1],
  ['feat: add a file\n\n#   Generated with a tool\n', 1],
  ['feat: add a file\n\n# On branch x, Co-Authored-By: a bot <x@y>\n', 1],
  // git's own comments name files, branches and commits
  ['feat: add a file\n\n# Changes to be committed:\n#\tmodified:   CLAUDE.md\n', 0],
  ["feat: add a file\n# On branch claude-x\n# Your branch is ahead of 'github/claude-x'.\n", 0],
  ['feat: add a file\n# HEAD detached at claude-x\n', 0],
  ["feat: add a file\n# You are currently rebasing branch 'claude-x' on 'abc'.\n", 0],
  ['feat: add a file\n#    pick 1234567 docs: shorten CLAUDE.md\n', 0],
];

let broken = false;
for (const [message, want] of CONTROLS) {
  const got = problems(message).length > 0 ? 1 : 0;
  if (got !== want) {
    console.error(
      `check-commit-msg control broken: ${JSON.stringify(message.slice(0, 100))} should ${want ? 'fail' : 'pass'}`,
    );
    broken = true;
  }
}
if (broken) process.exit(2);

const file = process.argv[2];
if (file === '--self-test') {
  console.log(`check-commit-msg: ${CONTROLS.length} controls OK`);
  process.exit(0);
}
if (!file) {
  console.error('usage: check-commit-msg.mjs <message file> | --self-test');
  process.exit(2);
}
const found = problems(readFileSync(file, 'utf8'));
for (const line of found) console.error(`commit message: ${line}`);
process.exit(found.length ? 1 : 0);
