import { describe, expect, it } from 'vitest';
import type { EngineEnd } from '../../../src/exec/engine/contract.js';
import {
  EMPTY_WIRE,
  type FromChild,
  pack,
  take,
  type Wire,
} from '../../../src/exec/engine/wire.js';

const MAX_BODY = 65_536;
const MAX_SINCE_DONE = 2 * 1024 * 1024;

// Built by hand and not with `pack`, so a fault in `pack` cannot hide one in `take`.
function header(length: number, type: string | number): Buffer {
  const head = Buffer.alloc(5);
  head.writeUInt32LE(length, 0);
  head.writeUInt8(typeof type === 'number' ? type : type.charCodeAt(0), 4);
  return head;
}
const message = (type: string | number, body: string | Buffer = ''): Buffer => {
  const bytes = Buffer.from(body);
  return Buffer.concat([header(bytes.length, type), bytes]);
};
const DONE = message('O');

const shown = (m: FromChild): string =>
  'body' in m ? `${m.kind} ${m.body.toString('latin1')}` : m.kind;

interface Heard {
  readonly wire: Wire;
  readonly messages: readonly string[];
  readonly end: EngineEnd | null;
}

/** Everything heard from the chunks in order, up to the first end. */
function hear(chunks: Iterable<Buffer>, from: Wire = EMPTY_WIRE): Heard {
  let wire = from;
  const messages: string[] = [];
  for (const chunk of chunks) {
    const taken = take(wire, chunk);
    wire = taken.wire;
    for (const m of taken.messages) messages.push(shown(m));
    if (taken.end !== null) return { wire, messages, end: taken.end };
  }
  return { wire, messages, end: null };
}

function* cut(bytes: Buffer, size: number): Generator<Buffer> {
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}

/** Unanswered frames that are exactly `total` bytes on the wire. */
function frames(total: number): Buffer {
  const full = message('D', Buffer.alloc(MAX_BODY, 'z'));
  const count = Math.floor((total - 5) / full.length);
  const left = total - count * full.length - 5;
  return Buffer.concat([
    ...Array.from({ length: count }, () => full),
    message('D', 'y'.repeat(left)),
  ]);
}

describe('the closed engine: bytes from the child', () => {
  it('reads each kind of message, in order, from one chunk', () => {
    const heard = hear([
      Buffer.concat([message('D', 'one'), message('Q', '{}'), message('D'), message('X'), DONE]),
    ]);
    expect(heard.messages).toEqual(['frame one', 'question {}', 'frame ', 'broken', 'done']);
    expect(heard.end).toBeNull();
  });

  it('gives the same result wherever a short stream is cut in three', () => {
    const bytes = Buffer.concat([message('D', 'hi'), DONE, message('Q', 'x'), Buffer.from([9, 0])]);
    const whole = hear([bytes]);
    expect(whole.messages).toEqual(['frame hi', 'done', 'question x']);
    expect(whole.wire.since).toBe(8);
    for (let a = 0; a <= bytes.length; a++) {
      for (let b = a; b <= bytes.length; b++) {
        const { messages, end, wire } = hear([
          bytes.subarray(0, a),
          bytes.subarray(a, b),
          bytes.subarray(b),
        ]);
        expect({ messages, end, since: wire.since }, `cut at ${a} and ${b}`).toEqual({
          messages: whole.messages,
          end: null,
          since: 8,
        });
      }
    }
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 4096, 65_536])(
    'gives the same result in chunks of %i bytes, the largest message included',
    (size) => {
      const largest = Buffer.from(Array.from({ length: MAX_BODY }, (_, i) => i % 251));
      const bytes = Buffer.concat([
        message('Q', 'first'),
        message('D', largest),
        DONE,
        message('D', 'last'),
      ]);
      const heard = hear(cut(bytes, size));
      expect(heard.end).toBeNull();
      expect(heard.wire.since).toBe(9);
      // Compared outside the matcher, whose failure text would hold the whole body.
      expect(heard.messages.map((m) => m.length)).toEqual([14, MAX_BODY + 6, 4, 10]);
      expect(heard.messages[1] === `frame ${largest.toString('latin1')}`).toBe(true);
    },
  );

  it('does not read messages inside a body', () => {
    expect(hear([message('D', Buffer.concat([DONE, message('Z')]))])).toMatchObject({
      messages: [`frame ${Buffer.concat([DONE, message('Z')]).toString('latin1')}`],
      end: null,
    });
  });

  it('drops a body that comes with a broken or a done message', () => {
    const heard = hear([Buffer.concat([message('X', 'why'), message('O', 'text'), DONE])]);
    expect(heard).toMatchObject({ messages: ['broken', 'done', 'done'], end: null });
    expect(heard.wire.since).toBe(0);
  });
});

describe('the closed engine: bytes that end the app', () => {
  it('accepts a body of exactly 64 KB and refuses one more from the header alone', () => {
    expect(hear([header(MAX_BODY, 'D')])).toMatchObject({ messages: [], end: null });
    expect(hear([header(MAX_BODY + 1, 'D')])).toMatchObject({ messages: [], end: 'bad message' });
  });

  it.each(['D', 'Q', 'X', 'O'])('holds a %s message to the same length', (type) => {
    expect(hear([header(MAX_BODY + 1, type)]).end).toBe('bad message');
  });

  // Read as signed, the second is -1 and below the limit.
  it.each([0x7fffffff, 0xffffffff])('refuses a length of %i', (length) => {
    expect(hear([header(length, 'D')])).toMatchObject({ messages: [], end: 'bad message' });
  });

  // The host's own types, the wrong case, no type, and a D with its high bit set.
  it.each(['W', 'A', 'E', 'Z', 'd', 0x00, 0xc4])('refuses the type %s', (type) => {
    expect(hear([message(type, 'body')])).toMatchObject({ messages: [], end: 'bad message' });
  });

  it('refuses an unknown type before its body arrives', () => {
    expect(hear([header(10, 'Z')]).end).toBe('bad message');
  });

  it.each([
    ['an unknown type', message('Z')],
    ['a length over the limit', header(MAX_BODY + 1, 'D')],
  ])('returns the good messages before %s, in order, and none after it', (_name, bad) => {
    const bytes = Buffer.concat([message('D', 'a'), message('Q', 'b'), DONE, bad, DONE]);
    const good = ['frame a', 'question b', 'done'];
    expect(hear([bytes])).toMatchObject({ messages: good, end: 'bad message' });
    expect(hear(cut(bytes, 1))).toMatchObject({ messages: good, end: 'bad message' });
  });

  it('accepts exactly 2 MB between two done messages and refuses one more byte', () => {
    const full = hear([frames(MAX_SINCE_DONE)]);
    expect(full.end).toBeNull();
    expect(full.messages).toHaveLength(32);
    expect(full.wire.since).toBe(MAX_SINCE_DONE);
    expect(hear([Buffer.alloc(1)], full.wire)).toMatchObject({
      messages: [],
      end: 'too much output',
    });
  });

  it('counts headers and unfinished messages', () => {
    const empty = hear([Buffer.concat(Array.from({ length: 400_000 }, () => message('Q')))]);
    expect(empty.wire.since).toBe(2_000_000);
    const unfinished = hear([header(MAX_BODY, 'D'), Buffer.alloc(60_000)], empty.wire);
    expect(unfinished).toMatchObject({ messages: [], end: null });
    expect(unfinished.wire.since).toBe(2_060_005);
    expect(hear([Buffer.alloc(5_000)], unfinished.wire)).toMatchObject({ messages: [], end: null });
    const left = MAX_SINCE_DONE - 2_060_005;
    expect(hear([Buffer.alloc(left + 1)], unfinished.wire).end).toBe('too much output');
  });

  it('refuses the chunk that passes 2 MB before reading the done message in it', () => {
    const near = hear([frames(MAX_SINCE_DONE - 5)]).wire;
    expect(hear([DONE], near)).toMatchObject({ messages: ['done'], end: null });
    expect(hear([Buffer.concat([DONE, Buffer.alloc(1)])], near)).toMatchObject({
      messages: [],
      end: 'too much output',
    });
    expect(hear([Buffer.concat([DONE, frames(MAX_SINCE_DONE)])])).toMatchObject({
      messages: [],
      end: 'too much output',
    });
  });

  it('starts the count again at the last done message, with the bytes that follow it', () => {
    const tail = message('D', 'after').subarray(0, 7);
    const heard = hear([Buffer.concat([frames(100_000), DONE, message('D', 'x'), DONE, tail])]);
    expect(heard.wire.since).toBe(7);
    // Three bytes finish the frame; the rest of the 2 MB is still there, and no more.
    const left = MAX_SINCE_DONE - 10;
    const rest = Buffer.concat([Buffer.from('ter'), frames(left)]);
    const full = hear([rest], heard.wire);
    expect(full.end).toBeNull();
    expect(full.messages[0]).toBe('frame after');
    expect(full.wire.since).toBe(MAX_SINCE_DONE);
    expect(hear([Buffer.concat([rest, Buffer.alloc(1)])], heard.wire).end).toBe('too much output');
  });

  it('only a done message starts the count again', () => {
    const others = Buffer.concat([message('D', 'a'), message('Q', 'b'), message('X')]);
    expect(hear([others]).wire.since).toBe(others.length);
  });

  // A pipe can deliver more after the verdict. None of it may be read as good.
  it.each([
    ['bad message', message('Z', 'body')],
    ['bad message', header(MAX_BODY + 1, 'D')],
    ['too much output', Buffer.alloc(MAX_SINCE_DONE + 1)],
  ])('says %s again for whatever comes after it', (why, bytes) => {
    const ended = hear([bytes]);
    expect(ended.end).toBe(why);
    const again = hear([DONE], ended.wire);
    expect(again).toMatchObject({ messages: [], end: why });
    expect(again.wire.rest.length).toBeLessThanOrEqual(5);
    expect(hear([DONE], again.wire)).toMatchObject({ messages: [], end: why });
  });
});

describe('the closed engine: nothing changes behind the caller', () => {
  it('takes two different chunks from one state, and neither shows in the other', () => {
    const start = Buffer.concat([message('D', 'a'), header(6, 'D'), Buffer.from('ab')]);
    const { wire } = hear(cut(start, 3));
    const left = Buffer.from('cdef');
    const right = Buffer.from('CDEF');
    const expected = { messages: ['frame abcdef'], end: null };
    // Held in two steps, so a shared buffer would have room to be written twice.
    const leftHalf = hear([left.subarray(0, 2)], wire).wire;
    const rightHalf = hear([right.subarray(0, 2)], wire).wire;
    expect(hear([left.subarray(2)], leftHalf)).toMatchObject(expected);
    expect(hear([right.subarray(2)], rightHalf)).toMatchObject({ messages: ['frame abCDEF'] });
    expect(hear([left], wire)).toMatchObject(expected);
    expect(wire.since).toBe(start.length);
    expect(left.toString()).toBe('cdef');
    expect(right.toString()).toBe('CDEF');
  });

  it('leaves the empty state empty', () => {
    hear(cut(message('D', 'something'), 2));
    expect(EMPTY_WIRE.since).toBe(0);
    expect(hear([DONE])).toMatchObject({ messages: ['done'], end: null });
  });

  it.each([1, 4, 1000])('keeps a body as it was, in chunks of %i bytes', (size) => {
    let wire = EMPTY_WIRE;
    const bodies: Buffer[] = [];
    const sent = ['first', 'second', 'third'].map((text) => text.repeat(50));
    for (const chunk of cut(Buffer.concat(sent.map((text) => message('D', text))), size)) {
      const taken = take(wire, chunk);
      wire = taken.wire;
      for (const m of taken.messages) if (m.kind === 'frame') bodies.push(m.body);
    }
    expect(bodies.map((body) => body.toString())).toEqual(sent);
  });

  it('an empty chunk changes nothing', () => {
    const { wire } = hear([header(2, 'D')]);
    expect(
      hear([Buffer.alloc(0), Buffer.from('h'), Buffer.alloc(0), Buffer.from('i')], wire),
    ).toMatchObject({ messages: ['frame hi'], end: null });
  });
});

describe('the closed engine: bytes for the child', () => {
  it('writes the length low byte first, then the type, then the body', () => {
    expect([...pack('W', Buffer.from('ab'))]).toEqual([2, 0, 0, 0, 0x57, 0x61, 0x62]);
    expect([...pack('A', Buffer.alloc(0))]).toEqual([0, 0, 0, 0, 0x41]);
    expect([...pack('E', Buffer.alloc(0x010203)).subarray(0, 5)]).toEqual([3, 2, 1, 0, 0x45]);
  });

  it('copies the body whole and does not change it', () => {
    const body = Buffer.from(Array.from({ length: 100_000 }, (_, i) => i % 253));
    const before = Buffer.from(body);
    const packed = pack('E', body);
    expect(packed.subarray(5).equals(before)).toBe(true);
    packed.fill(0);
    expect(body.equals(before)).toBe(true);
  });
});
