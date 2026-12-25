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
const SCOPED_PACKAGE = /@[a-z0-9-]+\/[a-z0-9._-]+/gi;

// How `git commit -v` ends the message: the diff follows, and git cuts it off after this check has run.
const SCISSORS = '# ------------------------ >8 ------------------------\n';
const SCISSORS_NOTE = '# Do not modify or remove the line above.\n';

export function problems(whole) {
  const [message = ''] = whole.split(SCISSORS + SCISSORS_NOTE);
  const lines = message.split('\n').filter((line) => !line.startsWith('#'));
  const subject = (lines.find((line) => line.trim() !== '') ?? '').trimEnd();
  const out = [];
  if (!GITS_OWN.test(subject)) {
    if (!SUBJECT.test(subject))
      out.push(`subject is not "<type>(<scope>): <what>" with type one of ${TYPES}: ${subject}`);
    if (subject.length >= 70) out.push(`subject is ${subject.length} characters; keep it under 70`);
  }
  const hit = TRACE.exec(lines.join('\n').replace(SCOPED_PACKAGE, ''));
  if (hit)
    out.push(
      `message names an AI tool or attribution ("${hit[0]}"); describe the change, not who wrote it`,
    );
  return out;
}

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
  [`feat: add a file\n${SCISSORS}${SCISSORS_NOTE}+const key = anthropic("x");\n`, 0],
  [`feat: add what Claude suggested\n${SCISSORS}${SCISSORS_NOTE}+const a = 1;\n`, 1],
  // given with -m, git keeps what stands below the first line alone
  [`feat: add a file\n${SCISSORS}Generated with a tool\n`, 1],
];

let broken = false;
for (const [message, want] of CONTROLS) {
  const got = problems(message).length > 0 ? 1 : 0;
  if (got !== want) {
    console.error(
      `check-commit-msg control broken: ${JSON.stringify(message.split('\n')[0])} should ${want ? 'fail' : 'pass'}`,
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
