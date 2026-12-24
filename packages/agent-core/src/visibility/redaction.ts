import { homedir, tmpdir } from 'node:os';

export interface RedactionPolicy {
  readonly homeDir?: string | undefined;
  readonly tmpDir?: string | undefined;
  readonly extraSecretPatterns?: readonly RegExp[] | undefined;
}

const SECRET = '[redacted-secret]';

// Built once at module scope (RegExp construction is not free per-call).
// Each pattern is GLOBAL so String.replace strips every occurrence.
// The search as it first shipped. It stays as it is, in this order: what was learned later stands in ADDED_PATTERNS
// and looks for itself, so that a new pattern can hide more and never less.
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g, // Anthropic API keys (sk-ant-api03-… — the hyphens/underscores the generic sk- rule cannot span)
  /\bsk-[A-Za-z0-9]{20,}\b/g, // OpenAI-style sk- API keys
  /\bsk-(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,}/g, // OpenAI project / service-account / admin keys (hyphens and underscores in the body)
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g, // GitHub fine-grained personal access tokens
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, // Slack tokens
  /\bBearer\s+[A-Za-z0-9._-]{12,}\b/g, // Authorization: Bearer ...
  // The credential after an authorization header, any case. Anchored on the header word and matched forward,
  // so the work is linear in the text; the header itself is kept (group `keep`).
  /(?<keep>authorization\s*[:=]\s*(?:bearer|basic)\s+)\S+/gi,
  /\beyJ[A-Za-z0-9._-]{20,}\b/g, // JWT (header starts eyJ)
  /\b[sr]k_live_[A-Za-z0-9]{20,}\b/g, // Stripe live secret/restricted keys
  /\bAIza[A-Za-z0-9_-]{35}\b/g, // Google API keys
  /\bnpm_[A-Za-z0-9]{36}\b/g, // npm automation tokens
  /-----BEGIN[A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END[A-Z ]*PRIVATE KEY-----|$)/g, // PEM private-key block, BEGIN through END (or the end of a cut-off text)
  /(?<=password=)\S+/gi, // password=... in command/url
  /(?<=:\/\/[^:@\s/]*:)[^@\s/]+(?=@)/g, // creds in user:pass@host urls (the user may be empty)
  // A value of eight or more characters assigned to a secret-named key: `api_key = "..."`, `token: ...`,
  // `SECRET=...`, `"password": "..."`, `DB_PASSWORD=...`. The key and the separator are kept (group `keep`).
  /(?<keep>(?<![A-Za-z0-9])(?:api[_-]?key|token|secret|password)\b["']?\s*[:=]\s*["']?)[^\s"']{8,}/gi,
  // A URL whose only credential is the user part: `https://<token>@host`. A user part of twenty or more
  // characters is too long to be a name; shorter ones (`git@host`, `alice@host`) stay visible. Matched forward
  // after `://` up to `@`, so the work is linear in the text.
  /(?<=:\/\/)[^:@\s/]{20,}(?=@)/g,
];

// Names of a secret, for the patterns below. `pass` counts only as the end of a longer name, because test
// runners print `PASS: name`, and `passwd` not as a file (`/etc/passwd: Permission denied`).
const NAME =
  '(?<![A-Za-z0-9])(?:api[_-]?key|token|secret(?:[_-](?:access[_-])?key)?|password|(?<!/)passwd|(?<=[A-Za-z0-9][_-])pass)\\b';

// What stands between a name and a value in quotes: a colon or an equals sign, with quotes that can have backslashes
// before them, as in a string of JSON. The name itself need not stand in quotes (`"KEY=\"...\""`).
const QUOTED = `(?:\\\\*["'])?\\s*[:=]\\s*\\\\*["']`;

const JOINED =
  '(?:(?<![A-Za-z0-9])(?:[Ss]ecret(?:Access)?Key|[Aa]ccessKey)|[a-z0-9](?:Secret(?:(?:Access)?Key)?|Token|Password|ApiKey))';

// A whole value in quotes, blanks and the other quote in it too, up to the quote that closes it on its line.
const quotedValues = (name: string, flags: string): readonly RegExp[] => [
  new RegExp(
    `(?<keep>${name}["']?\\s*[:=][^\\S\\n]*(?<quote>["']))(?:\\\\.|(?!\\k<quote>)[^\\\\\\n]){8,1000}(?=\\k<quote>)`,
    flags,
  ),
  // The same inside a string of JSON, where the quotes have backslashes before them: up to the first such quote, and
  // up to the first with no more backslashes than the opening one, because more belong to a quote in the value.
  ...['', '(?<!\\\\)'].map(
    (alone) =>
      new RegExp(
        `(?<keep>${name}(?:\\\\*["'])?\\s*[:=]\\s*(?<quote>\\\\+["']))(?:(?!${alone}\\k<quote>)[^\\n]){8,1000}${alone}(?=\\k<quote>)`,
        flags,
      ),
  ),
];
const WHOLE_VALUES = [...quotedValues(NAME, 'gi'), ...quotedValues(JOINED, 'g')];

const ADDED_PATTERNS: readonly RegExp[] = [
  // A private-key block as PEM or PGP writes it, whole or cut off. It stands first, because a key with hyphens in it
  // right before the block would else take its first line along.
  /-----BEGIN[A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END[A-Z ]*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  /\bsk-(?=[A-Za-z_-]{0,64}\d)[A-Za-z0-9_-]{20,}/g, // any sk- key with hyphens in it (OpenRouter and the like); a digit tells it from a name
  /\b(?:gsk|hf)_[A-Za-z0-9]{20,}/g, // Groq keys and Hugging Face tokens
  /\bglpat-[A-Za-z0-9_-]{16,}/g, // GitLab personal access tokens
  // An authorization header in quotes, and a Bearer credential with the characters `/`, `+`, `~` and `=` in it.
  /(?<keep>authorization\\*["']?\s*[:=]\s*\\*["']?(?:bearer|basic)\s+)[^\s"'\\]+/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/g,
  // A value on the line of its name first: a name with nothing behind it (`secret:` above `password: ...`) would
  // else take the next name for its value.
  new RegExp(`(?<keep>${NAME}["']?\\s*[:=][^\\S\\n]*["']?)[^\\s"']{8,}`, 'gi'),
  new RegExp(`(?<keep>${NAME}["']?\\s*[:=]\\s*["']?)[^\\s"']{8,}`, 'gi'),
  new RegExp(`(?<keep>${NAME}${QUOTED})[^\\s"'\\\\]{8,}`, 'gi'),
  // The same for a name written as one word (`"SecretAccessKey": "..."`, `clientSecret: '...'`), as AWS prints its
  // keys. Only for a value in quotes: `accessToken = getToken()` is code and no secret.
  new RegExp(`(?<keep>${JOINED}["']?\\s*[:=]\\s*["'])[^\\s"']{8,}`, 'g'),
  new RegExp(`(?<keep>${JOINED}${QUOTED})[^\\s"'\\\\]{8,}`, 'g'),
  /(?<keep>(?<![A-Za-z0-9])(?:private|access)[_-]key["']?\s*[:=][^\S\n]*["']?)[^\s"']{8,}/gi,
  new RegExp(`(?<keep>(?<![A-Za-z0-9])(?:private|access)[_-]key${QUOTED})[^\\s"'\\\\]{8,}`, 'gi'),
  /(?<keep>(?<![A-Za-z0-9])_auth(?:Token)?\s*=\s*["']?)[^\s"']{8,}/g, // the login in an .npmrc
  /(?<keep>\bAccountKey=)[^\s"';]{8,}/g, // Azure connection strings
];

// What a built-in pattern leaves of its find: the text it names as `keep` (a header in front of the credential).
// A pattern without that group is replaced whole. The arguments are those a replacer gets.
function keepOf(args: readonly unknown[]): string {
  const groups = args.at(-1);
  const kept =
    typeof groups === 'object' && groups !== null && 'keep' in groups ? groups.keep : undefined;
  return typeof kept === 'string' ? kept : '';
}

// A host pattern is applied as a copy that is global and not sticky, so every occurrence is found whatever
// flags the caller wrote, and the caller's object (flags, lastIndex) is never touched.
function everywhere(pattern: RegExp): RegExp {
  const flags = pattern.flags.replace('y', '');
  return new RegExp(pattern.source, flags.includes('g') ? flags : `${flags}g`);
}

// Unicode keeps these from ever being characters, so no text means one.
const NO_CHARACTERS = Array.from({ length: 32 }, (_, i) => String.fromCharCode(0xfdd0 + i));

// Two of them that the text does not hold. `gone` stands in for a hidden character while the patterns still look, one
// for one, so that every place stays the same. `pad` fills a find up to the length of the marker and is taken out
// after: the search first shipped with the marker itself in the text, so some of its patterns count on that length
// (`https://ab-<key>@h`). A text that holds nearly all of them is searched without `pad`.
function standInsFor(text: string): { readonly gone: string; readonly pad: string } {
  const free: string[] = [];
  for (const char of NO_CHARACTERS) {
    if (free.length === 2) break;
    if (!text.includes(char)) free.push(char);
  }
  const [gone = '\uFDD0', pad = ''] = free;
  return { gone, pad };
}
// Characters nobody can see. One of them inside a key hides the key from every pattern.
const UNSEEN = /\p{Default_Ignorable_Code_Point}/gu;

// One way of looking at a text: it gives the text back with what it finds blotted out.
type Search = (text: string) => string;

// The patterns look one after the other; of a built-in find its `keep` stays.
const searchWith =
  (patterns: readonly RegExp[], host: boolean): Search =>
  (text) => {
    const { gone, pad } = standInsFor(text);
    const found = patterns.reduce(
      (out, re) =>
        out.replace(re, (find: string, ...rest: unknown[]) => {
          const kept = host ? '' : keepOf(rest);
          const { length } = find.slice(kept.length).replaceAll(pad, '');
          return kept + gone.repeat(length) + pad.repeat(Math.max(0, SECRET.length - length));
        }),
      text,
    );
    return found.replaceAll(pad, '');
  };
const searchForSecrets = searchWith(SECRET_PATTERNS, false);
const searchForAdded = searchWith(ADDED_PATTERNS, false);
// Each looks for itself: a label's closing quote can be taken for an opening one, and what is hidden by mistake then
// must not cost another pattern the name it looks for.
const searchesForWholeValues = WHOLE_VALUES.map((pattern) => searchWith([pattern], false));
const searchForOwn = (policy: RedactionPolicy | undefined): Search =>
  searchWith((policy?.extraSecretPatterns ?? []).map(everywhere), true);

interface Span {
  readonly from: number;
  readonly to: number;
}

// The runs of a text that a search blotted out.
function runsIn(text: string, found: string): readonly Span[] {
  const runs: Span[] = [];
  const { gone } = standInsFor(text);
  const isGone = (at: number): boolean => found.charAt(at) === gone && text.charAt(at) !== gone;
  for (let from = found.indexOf(gone); from >= 0; from = found.indexOf(gone, from)) {
    let to = from;
    while (isGone(to)) to += 1;
    if (to > from) runs.push({ from, to });
    from = Math.max(to, from + 1);
  }
  return runs;
}

// The text without the characters left out, and where a place in it stands in the text itself.
function without(text: string, left: RegExp): { bare: string; placeOf: (at: number) => number } {
  const cuts: { readonly at: number; readonly skipped: number }[] = [];
  let skipped = 0;
  const bare = text.replace(left, (char: string, place: number) => {
    const at = place - skipped;
    skipped += char.length;
    cuts.push({ at, skipped });
    return '';
  });
  return {
    bare,
    placeOf(at) {
      let low = 0;
      let high = cuts.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if ((cuts[middle]?.at ?? 0) <= at) low = middle + 1;
        else high = middle;
      }
      return at + (cuts[low - 1]?.skipped ?? 0);
    },
  };
}

// A line end or a tab that is written out, as in JSON. Its letter would stand right in front of a name or a key,
// and then no pattern that needs the edge of a word finds it.
const WRITTEN_OUT = /\\[bfnrt]/g;

// What any of the searches finds in the text as it is, with each written-out line end as two blanks, and as a real
// one: a name with nothing behind it (`secret:\npassword: ...`) takes the next name for its value over blanks.
function findsIn(text: string, searches: readonly Search[]): readonly Span[] {
  const looks = new Set([text, text.replace(WRITTEN_OUT, '  '), text.replace(WRITTEN_OUT, ' \n')]);
  return [...looks].flatMap((look) => searches.flatMap((search) => runsIn(look, search(look))));
}

// Hides what any of the searches finds, in the text as it is and in the text without the characters left out, and
// what stands between two characters of a find.
function hideAll(text: string, searches: readonly Search[], leftOut: readonly RegExp[]): string {
  const spans = [...findsIn(text, searches)];
  for (const left of leftOut) {
    const { bare, placeOf } = without(text, left);
    if (bare === text) continue;
    for (const { from, to } of findsIn(bare, searches)) {
      spans.push({ from: placeOf(from), to: placeOf(to - 1) + 1 });
    }
  }
  let out = '';
  let done = 0;
  for (const { from, to } of spans.toSorted((a, b) => a.from - b.from)) {
    if (from > done || out === '') out += text.slice(done, from) + SECRET;
    done = Math.max(done, to);
  }
  return out + text.slice(done);
}

const redactSecrets = (
  text: string,
  policy: RedactionPolicy | undefined,
  leftOut: readonly RegExp[],
): string =>
  hideAll(
    text,
    [searchForSecrets, searchForAdded, ...searchesForWholeValues, searchForOwn(policy)],
    leftOut,
  );

/**
 * Takes out only what the policy's own patterns find, the person's key, and leaves everything else as it is. For
 * what the model must get word for word, such as a program: the general forms would break one that says
 * `token = "..."`.
 */
export const redactOwn = (text: string, policy: RedactionPolicy): string =>
  hideAll(text, [searchForOwn(policy)], [UNSEEN]);

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A character that can continue a path name. A directory only counts where it is a whole path prefix:
// not preceded by one of these (so /var/tmp is not /tmp) and not followed by one (so /tmpfs is not /tmp).
const NAME_CHAR = '[\\p{L}\\p{N}_.~-]';

// Collapse `dir` to `label` where it is a whole path prefix. Trailing separators on the configured value
// are ignored; a directory that is empty or `/` after that collapses nothing. The match is literal.
function collapseDir(text: string, dir: string, label: string): string {
  const trimmed = dir.replace(/\/+$/, '');
  if (trimmed === '') return text;
  const whole = new RegExp(`(?<!${NAME_CHAR})${escapeRegExp(trimmed)}(?!${NAME_CHAR})`, 'gu');
  return text.replace(whole, () => label);
}

function redactPaths(text: string, home: string, tmp: string): string {
  // tmp is collapsed before home so a tmp dir nested under home becomes $TMPDIR, not ~.
  return collapseDir(collapseDir(text, tmp, '$TMPDIR'), home, '~');
}

/** `redact` for a text whose reader will see more characters than UNSEEN as a mark: `marks` finds all of them. */
export function redactAround(
  value: string,
  policy: RedactionPolicy | undefined,
  marks: RegExp,
): string {
  return hidden(value, policy, [UNSEEN, marks]);
}

export function redact(value: string, policy?: RedactionPolicy): string {
  return hidden(value, policy, [UNSEEN]);
}

function hidden(
  value: string,
  policy: RedactionPolicy | undefined,
  leftOut: readonly RegExp[],
): string {
  const home = policy?.homeDir ?? homedir();
  const tmp = policy?.tmpDir ?? tmpdir();
  return redactPaths(redactSecrets(value, policy, leftOut), home, tmp);
}

function walk(
  value: unknown,
  policy: RedactionPolicy | undefined,
  ancestors: Set<object>,
): unknown {
  if (typeof value === 'string') return redact(value, policy);
  if (value === null || typeof value !== 'object') return value;
  // A value already on the walk is a cycle; a value that merely appears twice is not.
  if (ancestors.has(value)) return '[circular]';
  ancestors.add(value);
  try {
    if (Array.isArray(value)) return (value as unknown[]).map((v) => walk(v, policy, ancestors));
    // No prototype, so a key such as __proto__ is an ordinary key of the result.
    const out = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of Object.entries(value)) out[redact(k, policy)] = walk(v, policy, ancestors);
    return out;
  } finally {
    ancestors.delete(value);
  }
}

export function redactDeep<T>(value: T, policy?: RedactionPolicy): T {
  return walk(value, policy, new Set()) as T;
}
