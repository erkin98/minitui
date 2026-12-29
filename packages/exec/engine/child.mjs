// The program of the closed process: it runs one generated app inside a WebAssembly module and
// speaks to minitui over its two pipes, and to nothing else. Node gets it as text (-e), so that the
// process needs no right to read any file, not even its own program.
//
// Every message is four bytes of length, low byte first, one byte of type, then the body.
//   In:  W the module, once; A the app's source, once; then any number of E, one JSON event each.
//   Out, for each of them: at most one D (a frame) and up to 16 Q (questions), then O; or X alone,
//   with a short reason, and from then on X to everything.
//
// The module is the wall. This file still treats the engine in it as taken over by an attacker:
// every number it hands out is checked, and it gets three functions and no object of this process.
/* global process, WebAssembly */
import { Buffer } from 'node:buffer';
import { Script } from 'node:vm';

const LIMIT_MS = 5000;
const MAX_TEXT = 64 * 1024;
const MAX_QUESTIONS = 16;
const MAX_REASON = 200;
const HEAD = 5;

let engine = null;
let expected = 'W';
let frame = null;
let questions = [];

/** The engine's bytes at an address it named, or null if they are not all inside its memory. */
const bytesAt = (address, length) => {
  // The engine's numbers arrive signed. As unsigned ones their sum is exact and never wraps round.
  const from = address >>> 0;
  const count = length >>> 0;
  // Asked for each time: the memory gets a new buffer when it grows.
  const { buffer } = engine.memory;
  return from + count <= buffer.byteLength ? new Uint8Array(buffer, from, count) : null;
};

/** A copy, because the engine can change its memory before the text is sent. */
const textAt = (address, length) => {
  const bytes = bytesAt(address, length);
  return bytes && bytes.length <= MAX_TEXT ? Buffer.from(bytes) : null;
};

// Without a prototype. On an ordinary object a module could also import what every object inherits,
// such as `constructor`, and from there reach this process's own objects.
const imports = {
  __proto__: null,
  door: {
    __proto__: null,
    draw: (address, length) => {
      frame = textAt(address, length) ?? frame;
    },
    ask: (address, length) => {
      const text = questions.length < MAX_QUESTIONS ? textAt(address, length) : null;
      if (text) questions.push(text);
    },
    now: () => Date.now(),
  },
};

const engineCall = new Script('engineCall()');

/**
 * Runs `call`, and ends this process if it takes longer than the limit. minitui's own limit is
 * shorter; this one is for the day minitui is killed while an app is stuck, because a stuck process
 * never sees that its input has ended. Node can stop code only when it runs as a script, and a
 * script can reach `call` only as a global.
 */
const limited = (call) => {
  globalThis.engineCall = call;
  try {
    engineCall.runInThisContext({ timeout: LIMIT_MS });
  } catch (error) {
    if (error?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') process.exit(1);
    throw error;
  }
};

/** Writes the body where the engine says there is room for it, and calls the engine with it. */
const give = (body, use) => {
  const room = bytesAt(engine.buf(body.length), body.length);
  if (!room) throw new Error('bad buffer');
  room.set(body);
  use(body.length);
};

const steps = {
  __proto__: null,
  W: (body) => {
    // Inside the limit too: a module can have a start function, which runs right here.
    engine = new WebAssembly.Instance(new WebAssembly.Module(body), imports).exports;
    engine._initialize?.();
  },
  A: (body) => give(body, engine.load),
  E: (body) => give(body, engine.event),
};

const pack = (type, body) => {
  const head = Buffer.alloc(HEAD);
  head.writeUInt32LE(body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
};

/** What the engine left behind for one message, as the messages that answer it. */
const run = (type, body) => {
  frame = null;
  questions = [];
  try {
    if (type !== expected) throw new Error('message out of order');
    limited(() => steps[type](body));
    expected = type === 'W' ? 'A' : 'E';
  } catch (error) {
    // An engine that trapped stopped half-way through its own work: it is not called again.
    expected = null;
    return [pack('X', Buffer.from(String(error?.message).slice(0, MAX_REASON)))];
  }
  return [
    ...(frame ? [pack('D', frame)] : []),
    ...questions.map((question) => pack('Q', question)),
    pack('O', Buffer.alloc(0)),
  ];
};

// Bytes that are not a whole message yet, as the pieces they came in, and how many it takes to go
// on. They are joined once, when there are enough: joining at every piece would copy a large message
// once for each piece of it.
let pieces = [];
let held = 0;
let needed = HEAD;

process.stdin.on('data', (piece) => {
  pieces.push(piece);
  held += piece.length;
  if (held < needed) return;
  let bytes = pieces.length === 1 ? piece : Buffer.concat(pieces, held);
  needed = HEAD;
  while (bytes.length >= needed) {
    needed = HEAD + bytes.readUInt32LE(0);
    if (bytes.length < needed) break;
    const type = bytes.toString('latin1', 4, HEAD);
    process.stdout.write(Buffer.concat(run(type, bytes.subarray(HEAD, needed))));
    bytes = bytes.subarray(needed);
    needed = HEAD;
  }
  pieces = [bytes];
  held = bytes.length;
});

// With one of its pipes gone nobody is there to run for. Any other failure is not caught, and ends
// the process as well.
process.stdin.on('end', () => process.exit(0));
process.stdout.on('error', () => process.exit(0));
