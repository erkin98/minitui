import { describe, it, expect } from 'vitest';
import {
  redact,
  redactDeep,
  redactOwn,
  type RedactionPolicy,
} from '../src/visibility/redaction.js';

const policy: RedactionPolicy = { homeDir: '/home/alice', tmpDir: '/tmp' };

describe('redact', () => {
  it('replaces a secret-shaped token (sk-... API key)', () => {
    const out = redact('using key sk-abc123DEF456ghi789JKL012mno', policy);
    expect(out).not.toContain('sk-abc123DEF456ghi789JKL012mno');
    expect(out).toContain('[redacted-secret]');
  });

  it('replaces an Anthropic sk-ant- API key (hyphenated — the generic sk- rule cannot span the dashes)', () => {
    // The pinned provider's real key format is `sk-ant-api03-…` with hyphens/underscores
    // in the token. This is the positive control proving the gate fires on the provider's
    // OWN format — the generic /\bsk-[A-Za-z0-9]{20,}\b/ stops at the first dash after
    // `ant` and would leave this credential unredacted.
    const key = 'sk-ant-api03-aB3-xY7_zK9pQ2wE5rT8yU1iO4pA6sD0fG3hJ5kL8_nM2-bV6cX9AA';
    const out = redact(`using ${key} now`, policy);
    expect(out).toContain('[redacted-secret]');
    expect(out).not.toContain(key);
  });

  it('replaces an AWS access key id', () => {
    expect(redact('AKIAIOSFODNN7EXAMPLE here', policy)).toContain('[redacted-secret]');
  });

  it('replaces a bearer token', () => {
    const out = redact('Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cC.payload.sig', policy);
    expect(out).toContain('[redacted-secret]');
    expect(out).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cC.payload.sig');
  });

  it('collapses an absolute home path to ~', () => {
    expect(redact('failed to read /home/alice/.ssh/id_rsa', policy)).toBe(
      'failed to read ~/.ssh/id_rsa',
    );
  });

  it('collapses an absolute tmp path to $TMPDIR', () => {
    expect(redact('wrote /tmp/minitui-xyz/list.txt', policy)).toBe(
      'wrote $TMPDIR/minitui-xyz/list.txt',
    );
  });

  it('collapses a home path containing a regex metacharacter (e.g. a period in the username)', () => {
    const p: RedactionPolicy = { homeDir: '/home/j.r.smith', tmpDir: '/tmp' };
    expect(redact('failed to read /home/j.r.smith/.ssh/id_rsa', p)).toBe(
      'failed to read ~/.ssh/id_rsa',
    );
  });

  it('honors an extra secret pattern from the host', () => {
    const p: RedactionPolicy = { ...policy, extraSecretPatterns: [/COMPANY-[0-9]{6}/g] };
    expect(redact('token COMPANY-123456 ok', p)).toContain('[redacted-secret]');
  });

  it('returns a new string and never mutates input intent', () => {
    const input = 'no secrets here at all';
    expect(redact(input, policy)).toBe(input);
  });
});

describe('redactDeep', () => {
  it('redacts every string leaf of a nested structure immutably', () => {
    const input = {
      cmd: 'cat /home/alice/.aws/credentials',
      nested: { key: 'sk-abc123DEF456ghi789JKL012mno', n: 7, ok: true },
      list: ['/tmp/x', 'plain'],
    };
    const out = redactDeep(input, policy);
    expect(out.cmd).toBe('cat ~/.aws/credentials');
    expect(out.nested.key).toBe('[redacted-secret]');
    expect(out.nested.n).toBe(7);
    expect(out.nested.ok).toBe(true);
    expect(out.list[0]).toBe('$TMPDIR/x');
    expect(out.list[1]).toBe('plain');
    // original untouched (immutability invariant)
    expect(input.nested.key).toBe('sk-abc123DEF456ghi789JKL012mno');
  });
});

// Every token below is generated filler: no row holds anything that looks like a live credential.
const SECRET = '[redacted-secret]';
const rep = (unit: string, times: number): string => unit.repeat(times);

// One sample per rule that ONLY that rule covers (so removing the rule turns its row red), and one
// look-alike per rule that must come back unchanged.
const RULES: ReadonlyArray<
  readonly [name: string, token: string, text: (t: string) => string, lookalike: string]
> = [
  ['an Anthropic key', `sk-ant-api03-${rep('Ab1_', 10)}`, (t) => `using ${t} now`, 'sk-ant-short'],
  ['a generic sk- key', `sk-${rep('abcdef', 5)}`, (t) => `key ${t} end`, 'sk-abc123'],
  [
    'an sk- key with hyphens',
    `sk-or-v1-${rep('0a1b2c3d', 8)}`,
    (t) => `key ${t} end`,
    'sk-learn-contrib-imbalanced-learn',
  ],
  [
    'an sk- key with a hyphen after twenty letters',
    `sk-${rep('ab12', 5)}-TAIL98765`,
    (t) => `key ${t} end`,
    'sk-abc-123',
  ],
  ['a gsk_ key', `gsk_${rep('aB3d', 13)}`, (t) => `key ${t} end`, 'gsk_short'],
  ['an hf_ token', `hf_${rep('aBcD', 8)}`, (t) => `key ${t} end`, 'hf_hub_download_the_files'],
  ['an AWS access key id', `AKIA${rep('ABCDEFGH12345678', 1)}`, (t) => `id ${t} here`, 'AKIA1234'],
  ['a GitHub ghp_ token', `ghp_${rep('a1', 15)}`, (t) => `token ${t} ok`, 'ghp_short'],
  ['a Slack token', 'xoxb-1234567890-abcdefgh', (t) => `slack ${t} ok`, 'xoxb-123'],
  [
    'a Bearer credential',
    `Bearer ${rep('abcdefghij', 2)}`,
    (t) => `request used ${t} ok`,
    'Bearer short',
  ],
  ['a JWT', `eyJ${rep('abcdefghij', 3)}`, (t) => `token ${t} here`, 'eyJshort'],
  [
    'a Stripe live key',
    `sk_live_${rep('abcdefghij', 3)}`,
    (t) => `stripe ${t} ok`,
    'sk_live_short',
  ],
  ['a Google API key', `AIza${rep('a', 35)}`, (t) => `google ${t} ok`, 'AIzashort'],
  ['an npm token', `npm_${rep('a', 36)}`, (t) => `npm ${t} ok`, 'npm_short'],
  [
    'a password= value shorter than eight characters',
    'hunter2',
    (t) => `run --password=${t} now`,
    'reset your password later',
  ],
  [
    'a URL password',
    'p4ssw0rd',
    (t) => `fetch https://alice:${t}@host.example.invalid/x`,
    'https://host.example.invalid/x',
  ],
  [
    'an sk-proj- key',
    `sk-proj-${rep('AbC_', 8)}`,
    (t) => `OPENAI_API_KEY is ${t}`,
    'sk-proj-short',
  ],
  ['an sk-svcacct- key', `sk-svcacct-${rep('AbC_', 8)}`, (t) => `key ${t} ok`, 'sk-svcacct-short'],
  ['an sk-admin- key', `sk-admin-${rep('AbC_', 8)}`, (t) => `key ${t} ok`, 'sk-admin-short'],
  [
    'a github_pat_ token',
    `github_pat_${rep('A1b2', 10)}`,
    (t) => `token ${t} ok`,
    'github_pat_docs',
  ],
  [
    'a URL password with an empty user',
    'p4ssw0rd',
    (t) => `redis://:${t}@cache.example.invalid:6379/0`,
    'redis://cache.example.invalid:6379/0',
  ],
  [
    'a lowercase bearer after authorization:',
    rep('tokentoken', 3),
    (t) => `authorization: bearer ${t}`,
    'the bearer responsibilities are documented',
  ],
  [
    'a Basic credential after Authorization:',
    'dXNlcjpwYXNzd29yZDEyMw==',
    (t) => `Authorization: Basic ${t}`,
    'Basic configuration instructions follow',
  ],
  [
    'a credential after authorization=',
    rep('tokentoken', 3),
    (t) => `authorization=basic ${t}`,
    'authorization header is optional',
  ],
  ['an api_key assignment', 's3cr3tvalue99', (t) => `api_key = "${t}"`, 'the api key is rotated'],
  ['a token: value', 'abcd1234efgh', (t) => `token: ${t}`, 'max_tokens: 4096'],
  ['a SECRET= value', 'hunter2hunter2', (t) => `SECRET=${t}`, 'secrets are kept elsewhere'],
  [
    'a JSON password field',
    'correcthorsebattery',
    (t) => `{"password": "${t}"}`,
    '{"password_hint": "the usual"}',
  ],
  [
    'an AWS secret access key',
    'wJalrXUtnFEMIK7MDENG+/bPxRfiCY',
    (t) => `aws_secret_access_key = ${t}`,
    'secret_access_policy = everyone-may-read',
  ],
  [
    'a client secret key',
    'wJalrXUtnFEMIK7MDENG',
    (t) => `client_secret_key=${t}`,
    'secret_keyboard=mechanical',
  ],
  ['a _PASS name', 'hunter2hunter2', (t) => `DB_PASS=${t}`, 'PASS: packages/exec/test'],
  ['a -pass name', 'hunter2hunter2', (t) => `db-pass: ${t}`, 'by-passing: the-old-road'],
  [
    'a joined secret key',
    'wJalrXUtnFEMIK7MDENG',
    (t) => `clientSecretKey: "${t}"`,
    'clientSecretKeys: "asked-at-start"',
  ],
  [
    'an sk- key whose first digit comes late',
    `sk-live-abcdefghijklmnop-${rep('0a1b', 3)}`,
    (t) => `key ${t} end`,
    'sk-abcdefghijklmnopqrs-tuv',
  ],
  [
    'a passwd value',
    'hunter2hunter2',
    (t) => `passwd: ${t}`,
    'cat: /etc/passwd: Permission denied',
  ],
  [
    'an AWS key as its command line prints it',
    'wJalrXUtnFEMIK7MDENG',
    (t) => `"SecretAccessKey": "${t}"`,
    '"SecretAccessKeyId": "a-plain-name"',
  ],
  [
    'a joined name in quotes',
    'wJalrXUtnFEMIK7MDENG',
    (t) => `{"accessToken":"${t}"}`,
    'const accessToken = getAccessTokenFromStore()',
  ],
  [
    'a joined name in single quotes',
    'wJalrXUtnFEMIK7MDENG',
    (t) => `clientSecret: '${t}'`,
    'clientSecret: string | undefined',
  ],
  [
    'a joined password',
    'wJalrXUtnFEMIK7MDENG',
    (t) => `dbPassword = "${t}"`,
    'dbPasswords = "asked-at-start"',
  ],
  [
    'a joined API key',
    'wJalrXUtnFEMIK7MDENG',
    (t) => `"openaiApiKey": "${t}"`,
    'openaiApiKeys: "asked-at-start"',
  ],
  [
    'a Basic header in JSON',
    'dXNlcjpwYXNzd29yZA==',
    (t) => `{"Authorization":"Basic ${t}"}`,
    '{"Authorization":"Basic"}',
  ],
  [
    'a header in single quotes',
    'dXNlcjpwYXNzd29yZA==',
    (t) => `Authorization: 'Basic ${t}'`,
    "Authorization: 'required'",
  ],
  [
    'a lower-case bearer in JSON',
    'abcdefghijklmnop',
    (t) => `{"authorization":"bearer ${t}"}`,
    '"authorization": "the bearer pays"',
  ],
  [
    'a password in JSON inside JSON',
    'hunter2hunter2',
    (t) => JSON.stringify({ r: JSON.stringify({ password: t }) }),
    JSON.stringify({ r: JSON.stringify({ password: 'short' }) }),
  ],
  [
    'a joined name in JSON inside JSON',
    'wJalrXUtnFEMIK7MDENG',
    (t) => JSON.stringify({ r: JSON.stringify({ clientSecret: t }) }),
    JSON.stringify({ r: JSON.stringify({ clientSecret: 'none' }) }),
  ],
  [
    'a Bearer credential with a slash in it',
    'AAAAAAAAAAAA/BBBBBBBBBBBB',
    (t) => `Authorization: Bearer ${t}`,
    'Bearer a/b',
  ],
  [
    'the end of one without its header',
    '/BBBBBBBBBBBB',
    (t) => `sent as Bearer AAAAAAAAAAAA${t} ok`,
    'Bearer of news/letters',
  ],
  [
    'the end of such a credential',
    '/BBBBBBBBBBBB',
    (t) => `Authorization: Bearer AAAAAAAAAAAA${t}`,
    'and/or both',
  ],
  [
    'an npm login token',
    'wJalrXUtnFEMIK7MDENG',
    (t) => `//registry.example.invalid/:_authToken=${t}`,
    '_authToken=short',
  ],
  ['an npm login', 'wJalrXUtnFEMIK7MDENG', (t) => `_auth=${t}`, 'with_auth=required-by-default'],
  ['a GitLab token', 'glpat-wJalrXUtnFEMIK7MDENG', (t) => `git ${t} ok`, 'glpat-short'],
  [
    'an Azure account key',
    'wJalrXUtnFEMIK7MDENG==',
    (t) => `AccountName=a;AccountKey=${t};EndpointSuffix=x`,
    'AccountKeys=asked-at-start',
  ],
  [
    'a private_key value',
    'wJalrXUtnFEMIK7MDENG',
    (t) => `private_key=${t}`,
    'private_keyboard=mechanical',
  ],
  [
    'an access-key value',
    'wJalrXUtnFEMIK7MDENG',
    (t) => `access-key: ${t}`,
    'access_key:\n  other_name: a',
  ],
  [
    'an access_key in JSON inside JSON',
    'wJalrXUtnFEMIK7MDENG',
    (t) => JSON.stringify({ r: JSON.stringify({ access_key: t }) }),
    JSON.stringify({ r: JSON.stringify({ access_key: 'none' }) }),
  ],
  [
    'a secretKey in quotes',
    'wJalrXUtnFEMIK7MDENG',
    (t) => `"secretKey": "${t}"`,
    'secretKey: string | undefined',
  ],
  [
    'an accessKey in quotes',
    'wJalrXUtnFEMIK7MDENG',
    (t) => `accessKey: '${t}'`,
    'const accessKey = getAccessKey()',
  ],
  ['a prefixed environment name', 'deploy-12345678', (t) => `DEPLOY_TOKEN=${t}`, 'token: short'],
  [
    'a URL user part of twenty or more characters',
    '0123456789abcdef0123456789abcdef01234567',
    (t) => `git clone https://${t}@github.com/owner/repo.git`,
    'git clone ssh://git@github.com/owner/repo.git',
  ],
];

describe('every secret rule bites and leaves its look-alike alone', () => {
  it.each(RULES)('redacts %s', (_name, token, text) => {
    const out = redact(text(token), policy);
    expect(out).toContain(SECRET);
    expect(out).not.toContain(token);
  });

  it.each(RULES)('leaves the look-alike of %s unchanged', (_name, _token, _text, lookalike) => {
    expect(redact(lookalike, policy)).toBe(lookalike);
  });
});

describe('a credential behind a header or a secret-named key', () => {
  it('keeps the header and the key, and replaces only the credential', () => {
    expect(redact(`authorization: bearer ${rep('tokentoken', 3)}`, policy)).toBe(
      `authorization: bearer ${SECRET}`,
    );
    expect(redact('api_key = "s3cr3tvalue99"', policy)).toBe(`api_key = "${SECRET}"`);
  });

  it('redacts the credential after a header padded with twenty blanks', () => {
    const token = rep('tokentoken', 3);
    const out = redact(`Authorization:${rep(' ', 20)}Basic${rep(' ', 20)}${token}`, policy);
    expect(out).toContain(SECRET);
    expect(out).not.toContain(token);
  });
});

describe('a URL user part', () => {
  it('hides a part of twenty characters and keeps one of nineteen', () => {
    expect(redact('https://aaaaaaaaaaaaaaaaaaaa@h.example.invalid/x', policy)).toBe(
      `https://${SECRET}@h.example.invalid/x`,
    );
    expect(redact('https://aaaaaaaaaaaaaaaaaaa@h.example.invalid/x', policy)).toBe(
      'https://aaaaaaaaaaaaaaaaaaa@h.example.invalid/x',
    );
  });

  it('keeps plain user names visible', () => {
    for (const url of ['ssh://git@github.com/o/r.git', 'https://alice@example.invalid/x']) {
      expect(redact(url, policy)).toBe(url);
    }
  });
});

describe('the work of one redact call is linear in its text', () => {
  // Each subject is about 200 KB, a hundred times a large tool output. Measured with the forward-matched
  // header rule: under 6 ms each, 13 ms at worst beside other work and under coverage; with a header rule
  // that looks back over the blanks before every position, 18 to 53 s for the blank runs. The bound is one
  // second: about eighty times the worst time seen under load, and the old rule is ten to fifty times over it.
  const K = 200_000;
  const subjects: ReadonlyArray<readonly [name: string, text: string]> = [
    ['a run of blanks', `a${rep(' ', K)}b`],
    ['a run of newlines', rep('\n', K)],
    ['tabs and newlines', rep('\t\n', K / 2)],
    ['an authorization header then blanks', `authorization:${rep(' ', K)}`],
    ['a bearer header then blanks', `authorization: bearer${rep(' ', K)}x`],
    ['a secret-named key then blanks', `api_key${rep(' ', K / 2)}:${rep(' ', K / 2)}`],
    ['a password= value of 200 KB', `password=${rep('x', K)}`],
    ['a URL user with no @', `://u:${rep('x', K)}`],
    ['a URL user part of 200 KB then @', `://${rep('x', K)}@h`],
    ['a URL user part of 200 KB with no @', `://${rep('x', K)}`],
    ['many scheme markers', rep('://aaaaaaaaaaaaaaaaaaaaaa', K / 25)],
    ['a PEM block with no END', `-----BEGIN PRIVATE KEY-----${rep('A', K)}`],
    ['the home directory repeated', rep('/home/alice/', K / 12)],
    ['starts of sk- keys', rep('sk-', K / 3)],
    ['a name, then backslashes', `password${rep('\\', K)}`],
    ['headers that open a quote', rep('authorization"', K / 14)],
    ['a name with nothing behind it, many times', rep('password: \n', K / 11)],
    ['an npm login of 200 KB', `_auth=${rep('x', K)}`],
    ['an Azure key of 200 KB', `AccountKey=${rep('x', K)}`],
    ['joined names', rep('aSecretToken', K / 12)],
    ['nothing but unseen characters', rep('\u200B', K)],
    ['an unseen character after each letter', rep('a\u200B', K / 2)],
    ['a quote that never closes', `password: "${rep('a ', K / 2)}`],
    ['the same, with backslashes', `password: "${rep('\\', K)}`],
    ['many values in quotes', rep('password: "a b c d e" ', K / 22)],
    ['many opening quotes', rep('password: "a ', K / 13)],
    ['line ends that are written out', rep('\\n', K / 2)],
    ['short addresses under a name', rep('token://', K / 8)],
    ['many keys with one inside', rep(`sk-ant-${rep('ab', 6)}\u200B${rep('ab', 6)} `, K / 32)],
  ];
  it.each(subjects)('redacts %s within one second', (_name, text) => {
    const started = performance.now();
    redact(text, policy);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('a PEM private key', () => {
  const block = [
    '-----BEGIN RSA PRIVATE KEY-----',
    rep('Zm9vYmFyYmF6', 4),
    '-----END RSA PRIVATE KEY-----',
  ];

  it('is redacted from the BEGIN line through the END line', () => {
    const out = redact(`before\n${block.join('\n')}\nafter`, policy);
    expect(out).toBe(`before\n${SECRET}\nafter`);
  });

  it('is redacted to the end of the text when the block is cut off', () => {
    const out = redact(`before\n${block[0]}\n${block[1]}`, policy);
    expect(out).toBe(`before\n${SECRET}`);
  });

  it('is redacted in the form PGP writes, whole or cut off', () => {
    const pgp = [
      '-----BEGIN PGP PRIVATE KEY BLOCK-----',
      rep('Zm9vYmFyYmF6', 4),
      '-----END PGP PRIVATE KEY BLOCK-----',
    ];
    expect(redact(`before\n${pgp.join('\n')}\nafter`, policy)).toBe(`before\n${SECRET}\nafter`);
    expect(redact(`before\n${pgp[0]}\n${pgp[1]}`, policy)).toBe(`before\n${SECRET}`);
  });

  it('is redacted right behind a key that can hold hyphens itself', () => {
    const key = `sk-or-v1-${rep('0a1b2c3d', 4)}`;
    // Two finds that touch are one.
    expect(redact(`${key}${block.join('\n')} end`, policy)).toBe(`${SECRET} end`);
    const other = `sk-ant-api03-${rep('0a1b2c3d', 4)}`;
    expect(redact(`${other}${block.join('\n')} end`, policy)).toBe(`${SECRET} end`);
  });

  it('is redacted to the end when it is cut off and a whole one of another form follows', () => {
    const pgp = '-----BEGIN PGP PRIVATE KEY BLOCK-----\nx\n-----END PGP PRIVATE KEY BLOCK-----';
    expect(redact(`${block[0]}\n${block[1]}\n${pgp}\nlogin hunter2`, policy)).toBe(SECRET);
  });

  it('leaves a PUBLIC KEY block alone', () => {
    const pub = [
      '-----BEGIN PUBLIC KEY-----',
      rep('Zm9vYmFyYmF6', 4),
      '-----END PUBLIC KEY-----',
    ].join('\n');
    expect(redact(pub, policy)).toBe(pub);
  });
});

describe('host patterns bite on every occurrence, whatever their flags', () => {
  it.each(['', 'g', 'y', 'gy', 'i'])('flags "%s"', (flags) => {
    const pattern = new RegExp('COMPANY-[0-9]{6}', flags);
    pattern.lastIndex = 0;
    const text = 'COMPANY-111111 and COMPANY-222222 and COMPANY-333333 end';
    const out = redact(text, { ...policy, extraSecretPatterns: [pattern] });
    expect(out).toBe(`${SECRET} and ${SECRET} and ${SECRET} end`);
    // the caller's object is left as it was
    expect(pattern.flags).toBe(flags);
    expect(pattern.lastIndex).toBe(0);
  });

  it('hides all that a pattern with a group named keep finds', () => {
    const own = { ...policy, extraSecretPatterns: [/(?<keep>COMPANY-)[0-9]{6}/] };
    expect(redact('a COMPANY-123456 b', own)).toBe(`a ${SECRET} b`);
  });

  it('hides the whole key where a general form covers only its first part', () => {
    const key = `ghp_${rep('ab12', 5)}-XYZ98765`;
    const own = { ...policy, extraSecretPatterns: [new RegExp(key)] };
    expect(redact(`key ${key} end`, policy)).toBe(`key ${SECRET}-XYZ98765 end`);
    expect(redact(`key ${key} end`, own)).toBe(`key ${SECRET} end`);
    expect(redact(`key sk-${rep('ab12', 5)}-TAIL98765 end`, policy)).toBe(`key ${SECRET} end`);
    expect(redact(String.raw`clientSecret: "ab\cdefghij" end`, policy)).toBe(
      `clientSecret: "${SECRET}" end`,
    );
  });

  it('hides the whole of a longer secret where the pattern finds only a part of it', () => {
    const digits = { ...policy, extraSecretPatterns: [/[0-9]{7}/] };
    expect(redact(`a ghp_${rep('Ab', 7)}1234567${rep('Cd', 7)} b`, digits)).toBe(`a ${SECRET} b`);
    const key = `sk-ant-${rep('ab12', 6)}`;
    const own = { ...policy, extraSecretPatterns: [new RegExp(key)] };
    expect(redact(`a ${key}_more-of-it b`, own)).toBe(`a ${SECRET} b`);
  });

  it('hides the end of its own find when a general form covers the start', () => {
    const own = { ...policy, extraSecretPatterns: [/Ab-tail9/] };
    expect(redact(`a ghp_${rep('Ab', 10)}-tail9 b`, own)).toBe(`a ${SECRET} b`);
  });

  it('leaves no credential behind that stands right after its own key', () => {
    const own = { ...policy, extraSecretPatterns: [/own-key-[0-9]+/] };
    const basic = 'authorization: Basic dXNlcjpodW50ZXIy';
    expect(redact(`token=own-key-123456;${basic}`, own)).toBe(`token=${SECRET} Basic ${SECRET}`);
    expect(redact(`Authorization: Bearer own-key-123456,${basic}`, own)).not.toContain('dXNl');
  });

  it('hides a key of its own and one of a general form, whichever comes first', () => {
    const own = { ...policy, extraSecretPatterns: [/COMPANY-[0-9]{6}/] };
    const general = `sk-ant-${rep('ab12', 6)}`;
    expect(redact(`COMPANY-111111 ${general} COMPANY-222222 end`, own)).toBe(
      `${SECRET} ${SECRET} ${SECRET} end`,
    );
  });

  it('matches case-insensitively when the pattern says so', () => {
    const out = redact('company-111111 and COMPANY-222222', {
      ...policy,
      extraSecretPatterns: [/COMPANY-[0-9]{6}/i],
    });
    expect(out).toBe(`${SECRET} and ${SECRET}`);
  });
});

describe('a name with nothing behind it', () => {
  it.each([
    ['a block of YAML', 'secret:\n  password: hunter2hunter2'],
    ['a block under a name that was added later', 'db_pass:\n  password: hunter2hunter2'],
    ['an empty entry', 'aws_session_token =\naws_secret_access_key = hunter2hunter2'],
    ['a value on the next line', 'password:\n  hunter2hunter2'],
    ['the same under a later name', 'db-pass:\n  hunter2hunter2'],
  ])('does not take the next name for its value: %s', (_name, text) => {
    expect(redact(text, policy)).not.toContain('hunter2');
  });
});

describe('a value in quotes', () => {
  it.each([
    ['in groups of four', 'SMTP_PASSWORD="abcd efgh ijkl mnop"', `SMTP_PASSWORD=${SECRET}"`],
    ['a phrase', "password: 'correct horse battery'", `password: '${SECRET}'`],
    ['with the other quote in it', `"password": "it'sMyPass99"`, `"password": "${SECRET}"`],
    ['with its own quote in it', String.raw`"token": "ab\"cd efgh ij"`, `"token": "${SECRET}"`],
    [
      'in JSON inside JSON',
      String.raw`{\"api_key\":\"abcd efgh ij\"}`,
      String.raw`{\"api_key\":\"${SECRET}\"}`,
    ],
    ['under a name in one word', '"clientSecret": "ab cd ef gh"', `"clientSecret": "${SECRET}"`],
    [
      'inside a string of JSON, under a name without quotes',
      String.raw`{"out":"DB_PASS=\"abcd efgh ijkl\""}`,
      String.raw`{"out":"DB_PASS=\"${SECRET}\""}`,
    ],
    [
      'the same under a name in one word',
      String.raw`{"code":"const dbPassword = \"ab cd ef gh\""}`,
      String.raw`{"code":"const dbPassword = \"${SECRET}\""}`,
    ],
    [
      'in JSON inside JSON, with its own quote in it',
      JSON.stringify(JSON.stringify({ token: 'abcdefgh"ijkl mnop' })),
      JSON.stringify(JSON.stringify({ token: SECRET })),
    ],
    [
      'in JSON inside JSON, with a backslash at its end',
      JSON.stringify(JSON.stringify({ token: 'ab cd ef gh\\' })),
      JSON.stringify(JSON.stringify({ token: SECRET })),
    ],
    ['two on a line', 'password="a b c d e" x="1 2 3 4 5"', `password=${SECRET}" x="1 2 3 4 5"`],
  ])('is hidden up to its closing quote: %s', (_name, text, expected) => {
    expect(redact(text, policy)).toBe(expected);
  });

  // A text can be cut off in the middle of a value: then its first word is still hidden.
  it.each([
    ['in JSON inside JSON', String.raw`{\"password\":\"`, 'hunter2hunter2'],
    ['the same under a name in one word', String.raw`{\"clientSecret\":\"`, 'hunter2hunter2'],
    ['with a backslash in it', 'clientSecret: "', String.raw`ab\cdefghij`],
    ['in code inside a string of JSON', String.raw`{"code":"const apiKey = \"`, 'abcd1234efgh'],
  ])('is hidden when its end was cut off: %s', (_name, before, value) => {
    expect(redact(`${before}${value}`, policy)).toBe(`${before}${SECRET}`);
  });

  // The quote behind `token:` closes a label. Taken for one that opens a value, it must not cost the name after it.
  it.each([
    ['a name in one word', 'clientSecret: "abcd1234efgh"'],
    ['a later name', 'db_pass: "abcd1234efgh"'],
    ['a key of its own form', '"glpat-abcd1234efgh5678"'],
  ])('is hidden behind a label in quotes: %s', (_name, code) => {
    expect(redact(`log("token:", cfg); init({ ${code} })`, policy)).not.toContain('1234');
  });

  it('is left alone when it is short, or its quote does not close on its line', () => {
    for (const text of ['password: "a b c d"', 'token: "one two\nthree four"']) {
      expect(redact(text, policy)).toBe(text);
    }
  });
});

describe('a secret behind a line end that is written out, as in JSON', () => {
  it.each([
    ['a name', 'token: abcd1234efgh', `token: ${SECRET}`],
    ['a name in capitals', 'SECRET=abcd1234efgh', `SECRET=${SECRET}`],
    ['a name that was added later', 'private_key=abcd1234efgh', `private_key=${SECRET}`],
    ['an Anthropic key', `sk-ant-api03-${rep('Ab12', 8)}`, SECRET],
    ['a GitHub token', `ghp_${rep('Ab12', 6)}`, SECRET],
    ['an AWS key id', 'AKIAABCDEFGHIJKLMNOP', SECRET],
  ])('is found: %s', (_name, text, expected) => {
    for (const end of ['\\n', '\\t', '\\r\\n']) {
      expect(redact(`{"log":"started${end}${text}"}`, policy)).toBe(
        `{"log":"started${end}${expected}"}`,
      );
    }
    // With a character nobody can see inside it as well.
    const split = `${text.slice(0, -4)}\u200B${text.slice(-4)}`;
    expect(redact(`{"log":"started\\n${split}"}`, policy)).toBe(`{"log":"started\\n${expected}"}`);
  });

  it.each([
    ['an empty entry', String.raw`aws_session_token =\naws_secret_access_key = hunter2hunter2`],
    ['a name with nothing behind it', String.raw`secret:\npassword: hunter2hunter2`],
    ['with Windows line ends', String.raw`secret:\r\npassword: hunter2hunter2`],
    ['a value on the next line', String.raw`private_key:\nhunter2hunter2`],
    ['the same behind another line', String.raw`x\nprivate_key:\nhunter2hunter2`],
  ])('is not taken for the value of an empty name before it: %s', (_name, text) => {
    expect(redact(`{"file":"${text}"}`, policy)).not.toContain('hunter2');
  });

  it('is hidden whole also when it holds such a sign itself', () => {
    expect(redact(String.raw`password: ab\nefghijk`, policy)).toBe(`password: ${SECRET}`);
  });

  it('is no reason to touch a text without one', () => {
    const text = String.raw`C:\new\folder\table.txt and "a\nb\tc"`;
    expect(redact(text, policy)).toBe(text);
  });
});

describe('a key with characters inside that nobody can see', () => {
  const own = 'odd.key-0123456789abcdef';
  const dirs = { ...policy, extraSecretPatterns: [/odd\.key-[0-9a-f]+/] };
  const unseen = [0x200b, 0x200d, 0x2060, 0xfeff, 0xad, 0xfe0f, 0x3164, 0xe0101].map((code) =>
    String.fromCodePoint(code),
  );

  it('is hidden whole, and what stands around it stays', () => {
    for (const key of [own, `sk-ant-api03-${rep('Ab1_', 10)}Z`]) {
      for (const mark of unseen) {
        for (let at = 1; at < key.length; at += 1) {
          const split = `${key.slice(0, at)}${mark}${key.slice(at)}`;
          expect(redact(`a${mark}b ${split} c${mark}d`, dirs)).toBe(
            `a${mark}b ${SECRET} c${mark}d`,
          );
        }
        expect(redact(`x ${[...key].join(mark)} y`, dirs)).toBe(`x ${SECRET} y`);
        expect(redact(`x${mark} ${key}${mark} y`, dirs)).toBe(`x${mark} ${SECRET}${mark} y`);
      }
    }
  });

  it('keeps the header in front of it', () => {
    const [mark = ''] = unseen;
    expect(redact(`${mark}api_key = "s3cr3t${mark}value99"`, policy)).toBe(
      `${mark}api_key = "${SECRET}"`,
    );
  });

  it('is found by a host pattern with a word edge, and by one that names such a character', () => {
    const [mark = ''] = unseen;
    const edged = { ...policy, extraSecretPatterns: [/\bCOMPANY-[0-9]{6}\b/] };
    expect(redact(`COMPANY-123456${mark}ok`, edged)).toBe(`${SECRET}${mark}ok`);
    const named = { ...policy, extraSecretPatterns: [/k\u200Dey-[0-9]+/] };
    expect(redact('a k\u200Dey-123 b', named)).toBe(`a ${SECRET} b`);
  });

  it('is hidden when the character stands in its name or beside it', () => {
    const [mark = ''] = unseen;
    expect(redact(`password:${mark} hunter2hunter2`, policy)).toBe(`password:${mark} ${SECRET}`);
    expect(redact(`api${mark}_key = "s3cr3tvalue99"`, policy)).toBe(`api${mark}_key = "${SECRET}"`);
  });

  it('is hidden in its place beside characters that are none, which the search uses itself', () => {
    const text = (key: string): string => `\uFDD1a\uFDD0b\uFDD1 ${key} c\uFDD1`;
    expect(redact(text(own), dirs)).toBe(text(SECRET));
    expect(redact(text('password=ab'), policy)).toBe(text(`password=${SECRET}`));
    // What stands before a key in an address is hidden with it, as the first search did.
    const address = 'https://abc-xoxb-0123456789@h';
    expect(redact(text(address), policy)).toBe(text(`https://${SECRET}@h`));
    // Also when the text holds all of them, so that none is left to search with.
    const all = Array.from({ length: 32 }, (_, i) => String.fromCharCode(0xfdd0 + i)).join('');
    expect(redact(`${all} password=ab ${all}`, policy)).toBe(`${all} password=${SECRET} ${all}`);
  });

  it('is no reason to touch a text without a key', () => {
    // The last ones: icon fonts use the first, and the second is no character at all.
    const text = '\u{1F469}\u200D\u{1F4BB} \u2764\uFE0F co\u00ADoperate \uE000 \uFDD0 \uD83D';
    expect(redact(text, dirs)).toBe(text);
  });
});

describe('redactOwn, for what the model must get as it is but for the key', () => {
  const own = { homeDir: '/home/alice', extraSecretPatterns: [/odd\.key-[0-9a-f]+/y] };
  const key = 'odd.key-0123456789abcdef';

  it('takes the key out, also with characters inside that nobody can see', () => {
    for (const mark of ['', '\u200B', '\u00AD', '\uFE0F']) {
      const split = `${key.slice(0, 12)}${mark}${key.slice(12)}`;
      expect(redactOwn(`a ${split} b ${split}`, own)).toBe(`a ${SECRET} b ${SECRET}`);
    }
  });

  it('leaves everything else, a line that looks like a secret too', () => {
    const code = [
      `const token = "abcdefghij"; // sk-ant-${rep('ab12', 6)}`,
      "open('/home/alice/a.txt', 'co\u00ADop \u{1F469}\u200D\u{1F4BB}');",
    ].join('\n');
    expect(redactOwn(code, own)).toBe(code);
    expect(redactOwn(`${code}${key}`, own)).toBe(`${code}${SECRET}`);
    expect(redactOwn(code, {})).toBe(code);
  });
});

describe('a configured directory collapses only as a whole path prefix', () => {
  const dirs: RedactionPolicy = { homeDir: '/home/alice', tmpDir: '/tmp' };

  it.each([
    '/var/tmp/x.log',
    '/tmpfs/data',
    '/tmp-old/data',
    'https://example.invalid/tmp/x',
    '/home/alice2/x',
    '/srv/home/alice/x',
  ])('leaves %s alone', (text) => {
    expect(redact(text, dirs)).toBe(text);
  });

  it.each([
    ['/tmp/x', '$TMPDIR/x'],
    ['wrote /tmp', 'wrote $TMPDIR'],
    ['"/tmp/x"', '"$TMPDIR/x"'],
    ['--out=/tmp/x', '--out=$TMPDIR/x'],
    ['cd /home/alice', 'cd ~'],
  ])('collapses %s', (text, expected) => {
    expect(redact(text, dirs)).toBe(expected);
  });

  it('a short home such as /home/al leaves /home/alice/a.mp4 alone', () => {
    expect(redact('/home/alice/a.mp4', { homeDir: '/home/al', tmpDir: '/tmp' })).toBe(
      '/home/alice/a.mp4',
    );
  });

  it('ignores trailing separators on the configured directory', () => {
    expect(redact('read /home/alice/x', { homeDir: '/home/alice//', tmpDir: '/tmp/' })).toBe(
      'read ~/x',
    );
  });

  it.each(['', '/', '//'])('a home or temp of %j collapses nothing', (dir) => {
    const text = 'a /usr/bin/x and /etc/y and /';
    expect(redact(text, { homeDir: dir, tmpDir: dir })).toBe(text);
  });

  it('puts a temp directory under home to the temp label', () => {
    expect(
      redact('wrote /home/alice/tmp/x', { homeDir: '/home/alice', tmpDir: '/home/alice/tmp' }),
    ).toBe('wrote $TMPDIR/x');
  });
});

describe('redactDeep is total', () => {
  it('returns [circular] for a value already on the walk and does not loop', () => {
    const cyclic: Record<string, unknown> = { name: '/home/alice/x' };
    cyclic.self = cyclic;
    const out = redactDeep(cyclic, policy);
    expect(out.name).toBe('~/x');
    expect(out.self).toBe('[circular]');
  });

  it('keeps a value that appears twice but is not a cycle', () => {
    const shared = { path: '/home/alice/x' };
    const out = redactDeep({ a: shared, b: shared }, policy);
    expect(out.a.path).toBe('~/x');
    expect(out.b.path).toBe('~/x');
  });

  it('redacts object keys as well as values', () => {
    const token = `sk-${rep('abc123', 5)}`;
    const out = redactDeep({ '/home/alice/x': 1, [token]: 2 }, policy);
    expect(Object.keys(out).sort()).toEqual([SECRET, '~/x'].sort());
  });
});
