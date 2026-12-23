import { describe, expect, it } from 'vitest';
import type { EngineTag } from '../../../src/exec/engine/contract.js';
import {
  heard,
  limitOf,
  NO_TURNS,
  sent,
  tagOf,
  type Outgoing,
  type Turns,
  type Verdict,
} from '../../../src/exec/engine/turns.js';
import type { FromChild } from '../../../src/exec/engine/wire.js';

const MODULE: Outgoing = { kind: 'module' };
const LOAD: Outgoing = { kind: 'load' };
const FOLDER: Outgoing = { kind: 'folder' };
const TICK: Outgoing = { kind: 'event', event: { type: 'tick' } };
const SIZE: Outgoing = { kind: 'event', event: { type: 'size', cols: 100, rows: 24 } };
const file = (index: number): Outgoing => ({ kind: 'file', index });
const key = (id: number): Outgoing => ({ kind: 'event', event: { type: 'key', key: 'a', id } });
const keys = (n: number): Outgoing[] => Array.from({ length: n }, (_, i) => key(i));

const DONE: FromChild = { kind: 'done' };
const BROKEN: FromChild = { kind: 'broken' };
const frame = (text: string): FromChild => ({ kind: 'frame', body: Buffer.from(text) });
const asks = (text: string): FromChild => ({ kind: 'question', body: Buffer.from(text) });
const READ = asks('{"op":"read","i":0}');

const SPOKE: Verdict = { kind: 'end', why: 'spoke when nobody asked' };
const TOO_MANY: Verdict = { kind: 'end', why: 'too many questions' };

const sendAll = (outs: readonly Outgoing[], from: Turns = NO_TURNS): Turns =>
  outs.reduce(sent, from);

/** Hears the messages in order, up to the first that ends the app. */
function hearAll(
  from: Turns,
  messages: readonly FromChild[],
  listed = 1,
): { turns: Turns; end: string | null } {
  let turns = from;
  for (const m of messages) {
    const r = heard(turns, m, listed);
    turns = r.turns;
    if (r.verdict.kind === 'end') return { turns, end: r.verdict.why };
  }
  return { turns, end: null };
}

/** One whole answer: `n` questions, then done. */
const answer = (turns: Turns, n: number): { turns: Turns; end: string | null } =>
  hearAll(turns, [...Array<FromChild>(n).fill(READ), DONE]);

/** Plays a child until nothing is left. `count` says how many questions a message brings. */
function play(
  from: Turns,
  count: (out: Outgoing) => number,
  most = 5000,
): { turns: Turns; end: string | null } {
  let turns = from;
  for (let n = 0; n < most; n++) {
    if (turns.now === null) return { turns, end: null };
    const r = answer(turns, count(turns.now.out));
    if (r.end !== null) return r;
    turns = r.turns;
  }
  return { turns, end: 'still going' };
}
const perEvent =
  (n: number) =>
  (out: Outgoing): number =>
    out.kind === 'file' ? 0 : n;

/** The messages in the order the child gets them, when it only answers. */
function order(from: Turns): EngineTag[] {
  const tags: EngineTag[] = [];
  let turns = from;
  while (turns.now !== null) {
    tags.push(tagOf(turns.now.out));
    turns = heard(turns, DONE, 1).turns;
  }
  return tags;
}

describe('the closed engine: one message at a time', () => {
  it('the first message goes to the child and the rest wait in order', () => {
    const t = sendAll([MODULE, LOAD, SIZE, key(7), TICK, FOLDER]);
    expect(t.now?.out).toEqual(MODULE);
    expect(order(t)).toEqual(['module', 'load', 'size', 7, 'tick', 'folder']);
  });

  it('a file waits behind the keys that came before the question', () => {
    let t = sendAll([MODULE, LOAD, key(7)]);
    t = heard(t, DONE, 1).turns;
    t = sent(heard(t, READ, 1).turns, TICK);
    expect(order(t)).toEqual(['load', 7, 'file', 'tick']);
  });

  it('messages sent while older ones are still waiting go to the end', () => {
    const t = heard(sendAll(keys(3)), DONE, 1).turns;
    expect(order(sendAll([key(3), key(4)], t))).toEqual([1, 2, 3, 4]);
  });

  it('what waits for a file is its number and nothing else', () => {
    const t = hearAll(sent(NO_TURNS, key(1)), [READ, asks('{"op":"read","i":2}'), DONE], 3).turns;
    expect(t.now?.out).toStrictEqual({ kind: 'file', index: 0 });
    expect(heard(t, DONE, 3).turns.now?.out).toStrictEqual({ kind: 'file', index: 2 });
  });

  it('an event is passed on as it was given', () => {
    const t = heard(sendAll([MODULE, SIZE]), DONE, 0).turns;
    expect(t.now?.out).toBe(SIZE);
  });

  // The session writes a message and sets its timer when the number changes, and at no other time.
  it('a message given to the child is a new object, the same event sent twice too, and nothing else is', () => {
    let t = sendAll([TICK, TICK]);
    const seen = new Set<unknown>();
    for (const next of [TICK, FOLDER]) {
      const now = t.now;
      expect(sent(t, next).now).toBe(now);
      expect(heard(t, READ, 1).turns.now).toBe(now);
      expect(heard(t, frame('x'), 1).turns.now).toBe(now);
      seen.add(now);
      t = heard(t, DONE, 1).turns;
    }
    expect(t.now).toBeNull();
    seen.add(sent(t, TICK).now);
    expect(seen.size).toBe(3);
  });

  it('a state is never changed in place', () => {
    const t = heard(sendAll(keys(4)), DONE, 1).turns;
    const before = structuredClone(t);
    for (const m of [frame('x'), READ, asks('no'), BROKEN, DONE]) heard(t, m, 1);
    for (const out of [FOLDER, TICK, LOAD, file(0)]) sent(t, out);
    expect(t).toEqual(before);
    expect(NO_TURNS).toEqual({
      now: null,
      front: null,
      back: null,
      allowed: 64,
      framed: false,
    });
  });
});

describe('the closed engine: tags and time limits', () => {
  it.each<[Outgoing, EngineTag, number]>([
    [MODULE, 'module', 3000],
    [LOAD, 'load', 3000],
    [FOLDER, 'folder', 3000],
    [file(3), 'file', 1000],
    [SIZE, 'size', 1000],
    [TICK, 'tick', 1000],
    [key(7), 7, 1000],
    [key(0), 0, 1000],
  ])('%j is tagged %s and gets %i ms', (out, tag, limit) => {
    expect(tagOf(out)).toBe(tag);
    expect(limitOf(out)).toBe(limit);
  });
});

describe('the closed engine: a child that speaks out of turn', () => {
  const all: readonly FromChild[] = [frame('x'), READ, BROKEN, DONE];

  it.each(all)('$kind before anything was sent ends the app', (m) => {
    expect(heard(NO_TURNS, m, 1)).toEqual({ turns: NO_TURNS, verdict: SPOKE });
  });

  it.each(all)('$kind after the last answer ends the app', (m) => {
    const idle = heard(sent(NO_TURNS, TICK), DONE, 1).turns;
    expect(heard(idle, m, 1).verdict).toEqual(SPOKE);
  });

  // From here the two cannot be told apart: the second one counts as the next message's answer.
  it('done messages said too early use up what waits, and the first one too many ends the app', () => {
    const t = sendAll(keys(3));
    expect(hearAll(t, [DONE, DONE, DONE]).end).toBeNull();
    expect(hearAll(t, [DONE, DONE, DONE, DONE]).end).toBe('spoke when nobody asked');
  });

  it('a broken engine ends the app', () => {
    const t = sendAll([key(1), key(2)]);
    expect(heard(t, BROKEN, 1)).toEqual({
      turns: t,
      verdict: { kind: 'end', why: 'module error' },
    });
  });
});

describe('the closed engine: frames', () => {
  it('a frame carries its bytes and the tag of the message it belongs to', () => {
    const t = heard(sendAll([key(1), key(2)]), DONE, 1).turns;
    expect(heard(t, frame('hi'), 1).verdict).toEqual({
      kind: 'frame',
      body: Buffer.from('hi'),
      tag: 2,
    });
  });

  it('a done message says whether a frame came for that message, not for an earlier one', () => {
    let t = sendAll([key(1), key(2), key(3)]);
    const verdicts: Verdict[] = [];
    for (const m of [frame('a'), DONE, DONE, READ, frame('c'), DONE]) {
      const r = heard(t, m, 1);
      t = r.turns;
      if (r.verdict.kind === 'done') verdicts.push(r.verdict);
    }
    expect(verdicts).toEqual([
      { kind: 'done', hadFrame: true, tag: 1 },
      { kind: 'done', hadFrame: false, tag: 2 },
      { kind: 'done', hadFrame: true, tag: 3 },
    ]);
  });
});

describe('the closed engine: one frame a message', () => {
  // The child sends the last frame only. Without this one answer could make the caller draw 400,000 times.
  it('a second frame for one message ends the app, and the next message may bring one again', () => {
    const first = heard(sendAll([key(1), key(2)]), frame('a'), 1).turns;
    expect(heard(first, frame('b'), 1).verdict).toEqual({ kind: 'end', why: 'bad message' });
    const second = heard(first, DONE, 1).turns;
    expect(heard(second, frame('b'), 1).verdict).toMatchObject({ kind: 'frame', tag: 2 });
  });
});

describe('the closed engine: the shape of a question', () => {
  /** What one question left behind: the file it queued, if any, and how many questions are left. */
  const ask = (m: FromChild, listed: number): { out: Outgoing | null; allowed: number } => {
    const r = heard(sent(NO_TURNS, key(1)), m, listed);
    expect(r.verdict).toEqual({ kind: 'nothing' });
    const { turns } = heard(r.turns, DONE, listed);
    return { out: turns.now?.out ?? null, allowed: r.turns.allowed };
  };

  it.each<[string, number, number]>([
    ['{"op":"read","i":0}', 1, 0],
    ['{"op":"read","i":4}', 5, 4],
    [' { "i" : 4 , "op" : "read" } ', 5, 4],
    ['{"op":"read","i":-0}', 1, -0], // the same file as 0
    ['{"op":"write","op":"read","i":0}', 1, 0], // the last of two counts, as in any JSON
    ['{"op":"read","i":1,"note":"x"}', 5, 1], // an extra field is not read, and does no harm
  ])('%s with %i files listed asks for file %i', (text, listed, index) => {
    expect(ask(asks(text), listed)).toStrictEqual({ out: file(index), allowed: 63 });
  });

  it.each<[string, number]>([
    ['', 1],
    ['[[[', 1],
    ['null', 1],
    ['0', 1],
    ['"read"', 1],
    ['["read",0]', 1],
    ['{}', 1],
    ['{"op":"read"}', 1],
    ['{"i":0}', 1],
    ['{"op":"write","i":0}', 1],
    ['{"op":["read"],"i":0}', 1],
    ['{"op":"read","i":-1}', 1],
    ['{"op":"read","i":1}', 1],
    ['{"op":"read","i":0}', 0], // no folder, or an empty one
    ['{"op":"read","i":0.5}', 1],
    ['{"op":"read","i":1e999}', 1],
    ['{"op":"read","i":"0"}', 1],
    ['{"op":"read","i":[0]}', 1],
    ['{"op":"read","i":null}', 1],
    ['{"op":"read","i":true}', 2],
    ['{"op":"read","i":0}{"op":"read","i":0}', 1],
    ['{"__proto__":{"op":"read","i":0}}', 1],
    ['{"op":"read","__proto__":{"i":0}}', 1],
    ['{"constructor":{"op":"read","i":0}}', 1],
  ])('%s with %i files listed is refused in silence and still counted', (text, listed) => {
    expect(ask(asks(text), listed)).toEqual({ out: null, allowed: 63 });
  });

  it('bytes that are not text, and the deepest nesting a message can hold, are refused', () => {
    const bytes: FromChild = { kind: 'question', body: Buffer.from([0xff, 0xfe, 0x00, 0x80]) };
    expect(ask(bytes, 1)).toEqual({ out: null, allowed: 63 });
    for (const text of ['['.repeat(65_536), '['.repeat(32_768) + ']'.repeat(32_768)])
      expect(ask(asks(text), 1)).toEqual({ out: null, allowed: 63 });
  });
});

describe('the closed engine: how many questions', () => {
  it('64 questions live and the 65th ends the app', () => {
    expect(answer(sent(NO_TURNS, key(1)), 64).end).toBeNull();
    expect(answer(sent(NO_TURNS, key(1)), 65).end).toBe('too many questions');
  });

  it('refused questions are counted, and a refused one can be the 65th', () => {
    const { turns } = hearAll(sent(NO_TURNS, key(1)), Array<FromChild>(64).fill(asks('no')));
    expect(turns.allowed).toBe(0);
    expect(heard(turns, asks('no'), 1)).toEqual({ turns, verdict: TOO_MANY });
  });

  it.each([key(2), TICK, SIZE, FOLDER])('%j adds 64 while something waits', (out) => {
    expect(sendAll([key(1), out]).allowed).toBe(128);
    expect(sendAll([key(1), out, out]).allowed).toBe(192);
  });

  it.each([MODULE, LOAD, file(0)])('%j adds nothing', (out) => {
    expect(sendAll([key(1), out]).allowed).toBe(64);
    expect(sent({ ...NO_TURNS, allowed: 5 }, out).allowed).toBe(5);
  });

  it('getting a file answered brings no new questions', () => {
    const { turns } = answer(sent(NO_TURNS, key(1)), 3);
    expect(turns.now?.out).toEqual(file(0));
    expect(play(turns, perEvent(0)).turns.allowed).toBe(61);
  });

  it.each([key(9), TICK, SIZE, FOLDER])(
    'the count is back at 64 when %j comes while nothing waits',
    (out) => {
      const saved = play(sendAll(keys(5)), perEvent(1)).turns;
      expect(saved.allowed).toBe(315);
      expect(sent(saved, out).allowed).toBe(64);
      const spent = play(sent(NO_TURNS, key(1)), perEvent(64)).turns;
      expect(spent.allowed).toBe(0);
      expect(sent(spent, out).allowed).toBe(64);
    },
  );

  it('a key that comes while a file is being answered adds to the count', () => {
    const { turns } = answer(sent(NO_TURNS, key(1)), 64);
    expect(turns.now?.out).toEqual(file(0));
    expect(sent(turns, key(2)).allowed).toBe(64);
    expect(sent(answer(sent(NO_TURNS, key(1)), 4).turns, key(2)).allowed).toBe(124);
  });

  it.each([1, 40])('an endless chain ends after 64 questions a key, %i keys at once', (n) => {
    let questions = 0;
    const one = (): number => {
      questions += 1;
      return 1;
    };
    expect(play(sendAll(keys(n)), one).end).toBe('too many questions');
    expect(questions).toBe(64 * n + 1);
  });
});

describe('the closed engine: good apps live', () => {
  it.each([5, 40])('16 files a key, %i keys at once', (n) => {
    expect(play(sendAll(keys(n)), perEvent(16)).end).toBeNull();
  });

  it('64 files a key, one after another, 5 keys at once', () => {
    let left = 0;
    const chain = (out: Outgoing): number => {
      if (out.kind !== 'file') {
        left += 56;
        return 8;
      }
      if (left === 0) return 0;
      left -= 1;
      return 1;
    };
    expect(play(sendAll(keys(5)), chain).end).toBeNull();
    expect(left).toBe(0);
  });

  it('64 used on a key, then the folder list, then 16 more', () => {
    const spent = play(sent(NO_TURNS, key(1)), perEvent(64));
    expect(spent.end).toBeNull();
    expect(play(sent(spent.turns, FOLDER), perEvent(16)).end).toBeNull();
    // The same with the list coming before the files are answered.
    const busy = answer(sent(NO_TURNS, key(1)), 64);
    expect(play(sent(busy.turns, FOLDER), perEvent(16)).end).toBeNull();
  });

  it('64 at load, with the first size and the list sent before the engine is ready', () => {
    const t = sendAll([MODULE, LOAD, SIZE, FOLDER, FOLDER, key(1)]);
    expect(
      play(t, (out) => (out.kind === 'module' || out.kind === 'file' ? 0 : 64)).end,
    ).toBeNull();
  });

  // An app may ask 64 times between two outside events. It cannot see how the host's messages
  // overlap, so no order of sending may end one that keeps to that.
  it('no order of events ends an app that asks at most 64 times between two of them', () => {
    let seed = 1;
    const random = (n: number): number => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % n;
    };
    const outside: readonly Outgoing[] = [key(1), TICK, SIZE, FOLDER];
    for (let run = 0; run < 200; run++) {
      let t = sendAll([MODULE, LOAD]);
      let mayAsk = 64;
      for (let step = 0; step < 100; step++) {
        for (let n = random(4) === 0 ? random(5) : 0; n > 0; n--) {
          if (t.now === null) mayAsk = 64;
          t = sent(t, outside[random(outside.length)] ?? TICK);
        }
        if (t.now === null) continue;
        const n = random(3) === 0 ? mayAsk : random(Math.min(mayAsk, 16) + 1);
        const r = answer(t, n);
        expect(r.end, `run ${run}, step ${step}`).toBeNull();
        t = r.turns;
        const next = t.now?.out.kind;
        mayAsk = next === 'event' || next === 'folder' ? 64 : mayAsk - n;
      }
    }
  });
});

describe('the closed engine: much waiting work', () => {
  // About 50 ms when each step is constant work. Copying the queue at each step takes far longer.
  it('1,000 keys waiting and 64,000 questions at once stay cheap', () => {
    const start = performance.now();
    let first = true;
    const flood = (): number => {
      const n = first ? 64_000 : 0;
      first = false;
      return n;
    };
    const r = play(sendAll(keys(1000)), flood, 70_000);
    expect(r.end).toBeNull();
    expect(r.turns).toMatchObject({ now: null, front: null, back: null, allowed: 0 });
    expect(performance.now() - start).toBeLessThan(3000);
  });
});
