// Bytes to messages, and back. Owns the half-read bytes and the count since the last done message.
// A message is four bytes of length, low byte first, one byte of type, then the body.
import type { EngineEnd } from './contract.js';

export type FromChild =
  | { readonly kind: 'frame'; readonly body: Buffer }
  | { readonly kind: 'question'; readonly body: Buffer }
  | { readonly kind: 'broken' }
  | { readonly kind: 'done' };

interface Piece {
  readonly bytes: Buffer;
  readonly before: Piece | null;
}

/**
 * Bytes that are not a whole message yet, as the chunks they came in. They are joined once, when
 * there are enough of them: joining at every chunk would copy a large message sent byte by byte
 * once for each of its bytes, and a hostile child could keep the host busy with that.
 */
interface Rest {
  readonly last: Piece | null;
  readonly length: number;
  /** How many bytes there must be before there is something new to read. */
  readonly need: number;
}

export interface Wire {
  readonly rest: Rest;
  /** Raw bytes since the last done message, unfinished messages included. */
  readonly since: number;
}

export interface Taken {
  readonly wire: Wire;
  readonly messages: readonly FromChild[];
  /** Comes after the messages. Once it is set, every later `take` ends too and gives no message. */
  readonly end: EngineEnd | null;
}

const HEAD = 5;
const MAX_BODY = 64 * 1024; // the child sends no longer text
const MAX_SINCE_DONE = 2 * 1024 * 1024;

export const EMPTY_WIRE: Wire = { rest: { last: null, length: 0, need: HEAD }, since: 0 };

function kindOf(type: number): FromChild['kind'] | null {
  switch (String.fromCharCode(type)) {
    case 'D':
      return 'frame';
    case 'Q':
      return 'question';
    case 'X':
      return 'broken';
    case 'O':
      return 'done';
    default:
      return null;
  }
}

function messageOf(kind: FromChild['kind'], body: Buffer): FromChild {
  switch (kind) {
    case 'frame':
    case 'question':
      return { kind, body };
    case 'broken':
    case 'done':
      return { kind };
    default: {
      const never: never = kind;
      return never;
    }
  }
}

function join(rest: Rest, chunk: Buffer): Buffer {
  if (rest.last === null) return chunk;
  const pieces = [chunk];
  for (let piece: Piece | null = rest.last; piece !== null; piece = piece.before) {
    pieces.push(piece.bytes);
  }
  return Buffer.concat(pieces.reverse());
}

const keep = (bytes: Buffer, need: number): Rest => ({
  last: bytes.length === 0 ? null : { bytes, before: null },
  length: bytes.length,
  need,
});

function readAll(bytes: Buffer, count: number): Taken {
  const messages: FromChild[] = [];
  let left = bytes;
  let since = count;
  while (left.length >= HEAD) {
    const size = left.readUInt32LE(0);
    const kind = kindOf(left.readUInt8(4));
    // Only the bad header is kept: it refuses whatever comes later, and nothing piles up behind it.
    if (size > MAX_BODY || kind === null) {
      return {
        wire: { rest: keep(left.subarray(0, HEAD), HEAD), since },
        messages,
        end: 'bad message',
      };
    }
    const need = HEAD + size;
    if (left.length < need) return { wire: { rest: keep(left, need), since }, messages, end: null };
    messages.push(messageOf(kind, left.subarray(HEAD, need)));
    left = left.subarray(need);
    if (kind === 'done') since = left.length;
  }
  return { wire: { rest: keep(left, HEAD), since }, messages, end: null };
}

/** The chunk is handed over: held bytes and bodies are views of it, so it must not be written again. */
export function take(wire: Wire, chunk: Buffer): Taken {
  const { rest } = wire;
  const since = wire.since + chunk.length;
  // Before anything is read. The count stays over the limit, so this end is final too.
  if (since > MAX_SINCE_DONE) {
    return { wire: { rest, since }, messages: [], end: 'too much output' };
  }
  const length = rest.length + chunk.length;
  if (length < rest.need) {
    const last = { bytes: chunk, before: rest.last };
    return { wire: { rest: { ...rest, last, length }, since }, messages: [], end: null };
  }
  return readAll(join(rest, chunk), since);
}

export function pack(type: 'W' | 'A' | 'E', body: Buffer): Buffer {
  const head = Buffer.alloc(HEAD);
  head.writeUInt32LE(body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
}
