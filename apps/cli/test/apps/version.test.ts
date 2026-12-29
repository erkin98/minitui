import { describe, it, expect } from 'vitest';
import {
  FIRST,
  FirstVersionSchema,
  LaterVersionSchema,
  VersionNoSchema,
  changeOf,
  isName,
  linesOf,
  nameOf,
  named,
  newest,
  type KeptApp,
} from '../../src/apps/version.js';

const facts = {
  guessed: 'a list with totals',
  prompt: 'PROMPT-sized.md',
  promptHash: 'abc',
  model: 'claude-sonnet-5-5',
  folder: null,
  date: '2026-12-24T10:00:00.000Z',
};
const first = FirstVersionSchema.parse({ v: 1, problem: 'what did I spend', ...facts });
const later = (v: number, from: number, ...lines: string[]) =>
  LaterVersionSchema.parse({ v, from, lines, ...facts });
const no = (v: number) => VersionNoSchema.parse(v);

// v2 and v3 are both changes of v1; v4 goes on from v2.
const app: KeptApp = {
  name: 'what-did-i-spend',
  versions: [
    first,
    later(2, 1, 'by month', 'in euro'),
    later(3, 1, 'dark'),
    later(4, 2, 'biggest first'),
  ],
};

describe('what a version is', () => {
  it('is the first one with its problem, or a later one with what it was asked for', () => {
    expect(first).toMatchObject({ v: 1, problem: 'what did I spend' });
    expect(later(2, 1, 'by month')).toMatchObject({ v: 2, from: 1, lines: ['by month'] });
  });

  it.each([
    ['a version made from itself', { v: 2, from: 2, lines: ['x'] }],
    ['a version made from a later one', { v: 2, from: 3, lines: ['x'] }],
    ['a change that asked for nothing', { v: 2, from: 1, lines: [] }],
    ['a change with an empty line', { v: 2, from: 1, lines: ['x', ''] }],
    ['a number that is not whole', { v: 2.5, from: 1, lines: ['x'] }],
    ['a date that is none', { v: 2, from: 1, lines: ['x'], date: 'yesterday' }],
    ['a missing model', { v: 2, from: 1, lines: ['x'], model: undefined }],
  ])('is not %s', (_name, version) => {
    expect(LaterVersionSchema.safeParse({ ...facts, ...version }).success).toBe(false);
  });

  it('is not a first one without a problem', () => {
    expect(FirstVersionSchema.safeParse({ v: 1, problem: '', ...facts }).success).toBe(false);
  });

  it('can be of another prompt, and hold a field this program does not know', () => {
    const read = LaterVersionSchema.parse({
      v: 2,
      from: 1,
      lines: ['x'],
      ...facts,
      prompt: 'PROMPT-later.md',
      stars: 5,
    });
    expect(read).toEqual({ v: 2, from: 1, lines: ['x'], ...facts, prompt: 'PROMPT-later.md' });
  });
});

describe('what a change asks for', () => {
  it('is everything on the way to its version, oldest first, and nothing of the others', () => {
    expect(linesOf(app, FIRST)).toEqual([]);
    expect(linesOf(app, no(3))).toEqual(['dark']);
    expect(linesOf(app, no(4))).toEqual(['by month', 'in euro', 'biggest first']);
  });

  it('starts from the version it was typed on, with what the code does and what it does not yet', () => {
    expect(changeOf({ app, at: no(2), notBuilt: [], line: 'with a graph' })).toEqual({
      from: 2,
      done: ['by month', 'in euro'],
      want: ['with a graph'],
    });
  });

  it('asks first for what was wished before and did not build', () => {
    const change = changeOf({ app, at: no(3), notBuilt: ['a', 'b'], line: 'c' });
    expect(change).toEqual({ from: 3, done: ['dark'], want: ['a', 'b', 'c'] });
  });

  it('is saved after the version with the highest number', () => {
    expect(newest(app).v).toBe(4);
    expect(newest({ ...app, versions: [first] })).toBe(first);
  });
});

describe('the name of an app', () => {
  it.each([
    ['Tip calculator!', 'tip-calculator'],
    ['  what -- did I   spend?  ', 'what-did-i-spend'],
    [
      'Kalkulyator b\u0259x\u015Fi\u015F \u2014 \u00E7ay!',
      'kalkulyator-b\u0259x\u015Fi\u015F-\u00E7ay',
    ],
    // A capital I with a dot: small letters keep the dot apart, and nobody could type that name.
    ['\u0130poteka', 'ipoteka'],
    ['e\u0301t\u00E9', '\u00E9t\u00E9'],
    ['a\u200Bb \u3164 c', 'a-b-c'],
    ['../../etc', 'etc'],
    ['!!! \u2615', 'app'],
    ['', 'app'],
  ])('is made of the words of the problem: %j', (problem, name) => {
    expect(nameOf(problem)).toBe(name);
  });

  it('is at most 40 characters, and ends with a whole word', () => {
    expect(nameOf('a packing checklist with tick boxes for the summer holiday')).toBe(
      'a-packing-checklist-with-tick-boxes-for',
    );
    expect(nameOf('1234567890 1234567890 1234567890 1234567')).toBe(
      '1234567890-1234567890-1234567890-1234567',
    );
    expect(nameOf('1234567890 1234567890 1234567890 12345678')).toBe(
      '1234567890-1234567890-1234567890',
    );
    expect(nameOf('x'.repeat(90))).toBe('x'.repeat(40));
    expect(nameOf('\u{1D400}'.repeat(90))).toBe('\u{1D400}'.repeat(40));
  });

  it('is one a folder can have, whatever the problem is', () => {
    for (const problem of [
      'Tip calculator',
      '\u0130 \u0259',
      '../..',
      'C:\\Windows',
      '',
      '.hidden',
    ]) {
      expect(isName(nameOf(problem))).toBe(true);
    }
  });

  it.each(['Tip Calculator', 'tip_calculator', 'p (copy)', 'p.bak', '\u2615'])(
    'can be one a person gave the folder: %j',
    (name) => {
      expect(isName(name)).toBe(true);
    },
  );

  it.each([
    '',
    '.',
    '..',
    '.hidden',
    'a/b',
    '../a',
    '/a',
    'a\\b',
    'a\nb',
    'a\n',
    'a\u202Eb',
    'a\u200Bb',
    'a\u001Bb',
  ])('is never a path, nor one with something unseen in it: %j', (name) => {
    expect(isName(name)).toBe(false);
  });
});

describe('the apps a person can mean by what they type', () => {
  const long = 'a-packing-checklist-with-tick-boxes-for';
  const names = [
    long,
    `${long}-2`,
    'tip-calculator',
    'tip-calculator-for-a-bar',
    'ipoteka',
    'Tip Notes',
    '\u2615',
  ];

  it('is one app when its very name is typed', () => {
    for (const name of names) expect(named(names, name)).toEqual([name]);
  });

  it.each([
    ['TIP  calculator', ['tip-calculator']],
    ['tip notes', ['Tip Notes']],
    ['\u0130poteka', ['ipoteka']],
    ['tip', ['tip-calculator', 'tip-calculator-for-a-bar', 'Tip Notes']],
    ['calc', ['tip-calculator', 'tip-calculator-for-a-bar']],
    ['for a bar', ['tip-calculator-for-a-bar']],
    ['oteka', []],
    ['nothing like it', []],
    [' ', []],
    ['', []],
  ])('is found by its words, from the start of one: %j', (typed, found) => {
    expect(named(names, typed)).toEqual(found);
  });

  it('is no app that only begins like a long problem', () => {
    expect(named([long], 'a packing checklist with tick boxes for the winter trip')).toEqual([]);
    expect(named([long], `${long}-2`)).toEqual([]);
  });
});
