import { describe, it, expect } from 'vitest';
import { redact } from '../src/visibility/redaction.js';
import { shippedRedact } from './helpers/shipped-redaction.js';

const SECRET = '[redacted-secret]';
const none = { homeDir: '/nowhere', tmpDir: '/nowhere-else' };

/** Whether `now` can be made from `before` by hiding more: each piece one can read stands in it, in this order. */
function hidesAtLeast(before: string, now: string): boolean {
  const pieces = before.split(SECRET);
  let piece = 0;
  let from = 0;
  for (const seen of now.split(SECRET)) {
    let at = (pieces[piece] ?? '').indexOf(seen, from);
    while (at < 0 && piece < pieces.length - 1) {
      piece += 1;
      at = (pieces[piece] ?? '').indexOf(seen);
    }
    if (at < 0) return false;
    from = at + seen.length;
  }
  return true;
}

// The same numbers at every run, so a text that fails can be looked at again.
function numbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

type Pick = <T>(list: readonly [T, ...T[]]) => T;
const letters = (next: (below: number) => number, length: number): string =>
  Array.from({ length }, () => 'abcXYZ019'.charAt(next(9))).join('');

const NAMES = [
  'password',
  'secret',
  'token',
  'api_key',
  'db_pass',
  'passwd',
  'aws_secret_access_key',
  'client_secret_key',
  'clientSecret',
  'SecretAccessKey',
  'authorization',
  'private_key',
  'AccountKey',
  '_authToken',
  'note',
] as const;

// One line as a file, a log or a tool writes it. A name can stand there with nothing behind it.
function lineOf(next: (below: number) => number, pick: Pick): string {
  const value = pick<() => string>([
    () => `sk-ant-${letters(next, 24)}`,
    () => `sk-${letters(next, 22)}`,
    () => `sk-or-v1-${letters(next, 24)}`,
    () => `ghp_${letters(next, 22)}`,
    () => `eyJ${letters(next, 22)}`,
    () => letters(next, 4),
    () => letters(next, 12),
    () => `${letters(next, 16)}+/==`,
    () => '',
    () => '-----BEGIN PRIVATE KEY-----',
    () => `glpat-${letters(next, 20)}`,
    () => `${letters(next, 12)}/${letters(next, 12)}`,
    () => 'QQQ-123456',
  ])();
  const name = pick(NAMES);
  const short = letters(next, 1 + next(4));
  return pick([
    `${name}: ${value}`,
    `${name}=${value}`,
    `${name} = "${value}"`,
    `"${name}": "${value}"`,
    `{\\"${name}\\":\\"${value}\\"}`,
    `Authorization: Bearer ${value}`,
    `authorization: Basic ${value}`,
    `Bearer ${value}`,
    `https://user:${value}@host/a`,
    `https://${value}@host/a`,
    `${name}://${pick(['', 'u', 'me'])}:${short}@h`,
    `${name}=x://u:${short}@h`,
    `${name}: "${value} ${short} ${value}"`,
    `x\\n${name}: ${value}`,
    `log("${name}:", x); y({ ${pick(NAMES)}: "${value}" })`,
    `https://ab-${pick(['xoxb-0123456789', value])}@h`,
    `${name}: "${pick([',', '+', ')', ''])}${short} ${value} ${short}${pick(['', '\\\\'])}"`,
    JSON.stringify(JSON.stringify({ [name]: `${short} ${value}${pick(['', '\\', '"x y z'])}` })),
    JSON.stringify(`${name}="${short} ${value} ${short}"`),
    '-----BEGIN PGP PRIVATE KEY BLOCK-----',
    '-----END PGP PRIVATE KEY BLOCK-----',
    '-----END PRIVATE KEY-----',
    `password=${value}`,
    value,
    `${name}:`,
    'the request failed',
  ]);
}

describe('no text shows more than it did before the search was widened', () => {
  const PLAIN = [''] as const;
  const UNSEEN = ['', '\u200B', '\u200D', '\u00AD', '\uFE0F'] as const;
  it.each([
    ['as it is', none, PLAIN],
    [
      "with a key of the person's own in it",
      { ...none, extraSecretPatterns: [/QQQ-[0-9]+/] },
      PLAIN,
    ],
    ['with characters nobody can see', none, UNSEEN],
    ['with both', { ...none, extraSecretPatterns: [/\bQQQ-[0-9]+\b/] }, UNSEEN],
    ['with characters the search uses itself', none, ['\uFDD0', '\uFDD1', '\uFDD2']],
  ] as const)('%s', (_name, policy, marks) => {
    const next = numbers(7);
    const pick: Pick = (list) => list[next(list.length)] ?? list[0];
    const worse: string[] = [];
    for (let i = 0; i < 6000; i += 1) {
      const joint = pick(['\n', '\n  ', ' ', ', ', ';', '\\n', '']);
      const plain = Array.from({ length: 1 + next(6) }, () => lineOf(next, pick)).join(joint);
      const at = next(plain.length + 1);
      const text = `${plain.slice(0, at)}${marks[next(marks.length)] ?? ''}${plain.slice(at)}`;
      const extra = 'extraSecretPatterns' in policy ? policy.extraSecretPatterns : [];
      if (!hidesAtLeast(shippedRedact(text, extra), redact(text, policy))) worse.push(text);
    }
    expect(worse.slice(0, 3)).toEqual([]);
  });

  it('would say so if one did', () => {
    expect(hidesAtLeast(`a ${SECRET} b`, 'a key b')).toBe(false);
    expect(hidesAtLeast(`a ${SECRET} b c`, `a ${SECRET} c`)).toBe(true);
    expect(hidesAtLeast('a b', `a ${SECRET}`)).toBe(true);
  });
});
