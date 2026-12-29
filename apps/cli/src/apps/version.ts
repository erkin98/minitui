import type { WriteFacts, WriteRequest } from '@minitui/agent-core';
import { z } from 'zod';

// What a kept app and its versions are, without the disk.

export const VersionNoSchema = z.number().int().min(1).brand<'VersionNo'>();
export type VersionNo = z.infer<typeof VersionNoSchema>;
export const FIRST = VersionNoSchema.parse(1);

const facts = {
  guessed: z.string(),
  prompt: z.string().min(1),
  promptHash: z.string().min(1),
  model: z.string().min(1),
  folder: z.string().min(1).nullable(),
  date: z.iso.datetime(),
};
export const FirstVersionSchema = z
  .object({ v: VersionNoSchema, problem: z.string().min(1), ...facts })
  .readonly();
export const LaterVersionSchema = z
  .object({
    v: VersionNoSchema,
    from: VersionNoSchema,
    lines: z.tuple([z.string().min(1)], z.string().min(1)).readonly(),
    ...facts,
  })
  .readonly()
  .refine(({ v, from }) => from < v);
export type FirstVersion = z.infer<typeof FirstVersionSchema>;
export type LaterVersion = z.infer<typeof LaterVersionSchema>;
export type Version = FirstVersion | LaterVersion;

/** Every text in it is raw, as it was typed or stands in the file: clean it before it is drawn. */
export interface KeptApp {
  readonly name: string;
  /** By number. */
  readonly versions: readonly [FirstVersion, ...LaterVersion[]];
}

/** What a build gave: the writer's answer, and the folder the build ended with. */
export interface Written extends WriteFacts {
  readonly code: string;
  readonly guessed: string;
  readonly folder: string | null;
}

type ChangeRequest = Extract<WriteRequest, { kind: 'change' }>;
export type Change = { readonly from: VersionNo } & Pick<ChangeRequest, 'done' | 'want'>;

export const newest = (app: KeptApp): Version => app.versions.at(-1) ?? app.versions[0];

/** Everything asked for that the code of this version does, oldest first. */
export function linesOf(app: KeptApp, v: VersionNo): readonly string[] {
  const [, ...later] = app.versions;
  const at = later.find((version) => version.v === v);
  return at === undefined ? [] : [...linesOf(app, at.from), ...at.lines];
}

export function changeOf(args: {
  readonly app: KeptApp;
  readonly at: VersionNo;
  readonly notBuilt: readonly string[];
  readonly line: string;
}): Change {
  const { app, at, notBuilt, line } = args;
  const [first = line, ...rest] = [...notBuilt, line];
  return { from: at, done: linesOf(app, at), want: [first, ...rest] };
}

// Letters of any language, digits and the signs on a key; nothing unseen, no path and no hidden folder.
const NAME = /^(?!\.)(?:(?![/\\]|\p{DI})[\p{L}\p{N}\p{M}\p{P}\p{S} ])+$/u;
export const isName = (text: string): boolean => NAME.test(text);

// Small letters; the dot a small letter keeps from a capital I with a dot goes, or nobody could type the name.
const wordsOf = (text: string): readonly string[] =>
  text
    .normalize('NFC')
    .toLowerCase()
    .replaceAll('i\u0307', 'i')
    .split(/(?:[^\p{L}\p{N}\p{M}]|\p{DI})+/u)
    .filter((word) => word !== '');

const LONGEST = 40;
export function nameOf(problem: string): string {
  const [first = 'app', ...rest] = wordsOf(problem);
  let name = [...first].slice(0, LONGEST).join('');
  for (const word of rest) {
    if ([...name, '-', ...word].length > LONGEST) break;
    name += `-${word}`;
  }
  return name;
}

/** The names the typed words can mean: that very name, else the one made of them, else all with these words in them. */
export function named(names: readonly string[], typed: string): readonly string[] {
  if (names.includes(typed)) return [typed];
  const words = wordsOf(typed).join('-');
  if (words === '') return [];
  const same = names.filter((name) => wordsOf(name).join('-') === words);
  return same.length > 0
    ? same
    : names.filter((name) => `-${wordsOf(name).join('-')}`.includes(`-${words}`));
}
