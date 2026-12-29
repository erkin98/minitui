import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

// The child is tested as what it is: a separate process, started with the arguments minitui uses,
// spoken to over its pipes. Nothing of the host is used here, so a fault in the host cannot hide
// one in the child.

const read = (name: string): Buffer =>
  readFileSync(fileURLToPath(new URL(`../../../engine/${name}`, import.meta.url)));
const CHILD = read('child.mjs').toString('utf8');
const ENGINE = read('engine.wasm');

const TEXT = ['--input-type=module', '-e'];
const CLOSED = [
  '--permission',
  '--no-experimental-sqlite',
  '--max-old-space-size=128',
  '--disallow-code-generation-from-strings',
];

const LIMIT_LINE = 'const LIMIT_MS = 5000;';
// Loading the real engine must fit in it on a loaded machine.
const SHORT_MS = 1000;
const HURRIED = CHILD.replace(LIMIT_LINE, `const LIMIT_MS = ${SHORT_MS};`);

/** One message to the child: four bytes of length, low byte first, one byte of type, the body. */
function pack(type: string, body: Uint8Array | string): Buffer {
  const bytes = Buffer.from(body);
  const head = Buffer.alloc(5);
  head.writeUInt32LE(bytes.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, bytes]);
}

/** The messages in `bytes`, each as its type and, where it has one, its body: `O`, `D:text`. */
function unpack(bytes: Buffer): { messages: string[]; rest: Buffer } {
  const messages: string[] = [];
  let rest = bytes;
  while (rest.length >= 5 && rest.length >= 5 + rest.readUInt32LE(0)) {
    const end = 5 + rest.readUInt32LE(0);
    const type = rest.toString('latin1', 4, 5);
    messages.push(type === 'O' && end === 5 ? type : `${type}:${rest.toString('utf8', 5, end)}`);
    rest = rest.subarray(end);
  }
  return { messages, rest };
}

interface Ended {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  /** What the process said and nobody took with `answer`. */
  readonly unread: readonly string[];
  readonly stderr: string;
}

const CLEAN: Ended = { code: 0, signal: null, unread: [], stderr: '' };
/** Only the time limit ends the child with 1 and nothing on stderr: a crash prints its error. */
const TOO_SLOW: Ended = { ...CLEAN, code: 1 };

interface Running {
  /** Resolves once the bytes are in the pipe, or when nobody reads the pipe any more. */
  write(bytes: Buffer): Promise<void>;
  /** The messages up to and with the next `O` or `X`. */
  answer(): Promise<string[]>;
  ask(type: string, body: Uint8Array | string): Promise<string[]>;
  closeInput(): void;
  closeOutput(): void;
  readonly ended: Promise<Ended>;
}

const alive = new Set<ChildProcess>();
// A test that ran out of time never reaches its own clean-up.
afterAll(() => {
  for (const child of alive) child.kill('SIGKILL');
});

function start(text: string): Running & { stop(): Promise<Ended> } {
  const child = spawn(process.execPath, [...CLOSED, ...TEXT, text], { env: {}, stdio: 'pipe' });
  alive.add(child);
  let unread: string[] = [];
  let rest: Buffer = Buffer.alloc(0);
  let stderr = '';
  let gone = false;
  let wake = (): void => undefined;

  child.stdin.on('error', () => undefined);
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
  child.stdout.on('data', (chunk: Buffer) => {
    const taken = unpack(Buffer.concat([rest, chunk]));
    rest = taken.rest;
    unread = [...unread, ...taken.messages];
    wake();
  });
  const ended = new Promise<Ended>((resolve) => {
    child.on('close', (code, signal) => {
      alive.delete(child);
      gone = true;
      wake();
      const half = rest.length === 0 ? [] : [`half a message: ${rest.toString('hex')}`];
      resolve({ code, signal, unread: [...unread, ...half], stderr });
    });
  });

  const write = (bytes: Buffer): Promise<void> =>
    new Promise((resolve) => child.stdin.write(bytes, () => resolve()));
  const answer = async (): Promise<string[]> => {
    for (;;) {
      const last = unread.findIndex((m) => m === 'O' || m.startsWith('X:'));
      if (last >= 0) {
        const messages = unread.slice(0, last + 1);
        unread = unread.slice(last + 1);
        return messages;
      }
      if (gone) throw new Error(`the child ended before it answered: ${stderr}`);
      await new Promise<void>((resolve) => (wake = resolve));
    }
  };
  return {
    write,
    answer,
    ask: (type, body) => {
      void write(pack(type, body));
      return answer();
    },
    closeInput: () => void child.stdin.end(),
    closeOutput: () => void child.stdout.destroy(),
    ended,
    stop: () => {
      child.kill('SIGKILL');
      return ended;
    },
  };
}

/** Runs one process for one test, and does not return before it is gone. */
async function withChild<T>(use: (child: Running) => Promise<T>, text = CHILD): Promise<T> {
  const child = start(text);
  try {
    return await use(child);
  } finally {
    await child.stop();
  }
}

/** Sends the module, the app and the events one at a time, then closes the input. */
const play = (
  module: Uint8Array,
  app: string,
  events: readonly string[] = [],
): Promise<{ answers: string[][]; ended: Ended }> =>
  withChild(async (child) => {
    const answers = [await child.ask('W', module), await child.ask('A', app)];
    for (const event of events) answers.push(await child.ask('E', event));
    child.closeInput();
    return { answers, ended: await child.ended };
  });

const TICK = '{"type":"tick"}';

// Modules written by hand: what an attacker has who already owns the engine.

const unsigned = (n: number): number[] =>
  n < 128 ? [n] : [(n % 128) + 128, ...unsigned(Math.floor(n / 128))];
const signed = (n: number): number[] => {
  const low = n & 127;
  const left = n >> 7;
  const last = (left === 0 && low < 64) || (left === -1 && low >= 64);
  return last ? [low] : [low + 128, ...signed(left)];
};
const list = (items: readonly (readonly number[])[]): number[] => [
  ...unsigned(items.length),
  ...items.flat(),
];
const name = (s: string): number[] => [...unsigned(s.length), ...Buffer.from(s)];
const section = (id: number, body: readonly number[]): number[] => [
  id,
  ...unsigned(body.length),
  ...body,
];

const I32 = 0x7f;
const F64 = 0x7c;
const TYPES = {
  text: [0x60, 2, I32, I32, 0],
  clock: [0x60, 0, 1, F64],
  address: [0x60, 1, I32, 1, I32],
  length: [0x60, 1, I32, 0],
  nothing: [0x60, 0, 0],
};
type TypeName = keyof typeof TYPES;
const typeAt = (type: TypeName): number => Object.keys(TYPES).indexOf(type);

const FUNCTIONS = ['buf', 'load', 'event', '_initialize', 'start'] as const;
type FunctionName = (typeof FUNCTIONS)[number];
const FUNCTION_TYPES: Readonly<Record<FunctionName, TypeName>> = {
  buf: 'address',
  load: 'length',
  event: 'length',
  _initialize: 'nothing',
  start: 'nothing',
};

const num = (n: number): number[] => [0x41, ...signed(n)];
const call = (door: number, address: number, length: number): number[] => [
  ...num(address),
  ...num(length),
  0x10,
  door,
];
const draw = (address: number, length: number): number[] => call(0, address, length);
const ask = (address: number, length: number): number[] => call(1, address, length);
const store = (address: number, byte: number): number[] => [
  ...num(address),
  ...num(byte),
  ...[0x3a, 0, 0],
];
const TRAP = [0x00];
const FOREVER = [0x03, 0x40, 0x0c, 0, 0x0b, ...TRAP]; // the trap is never reached; `buf` needs it to be valid
const GROW = [...num(1), 0x40, 0]; // gives the old size, in pages

const PAGE = 65_536;
const PAGES = 4;
const SIZE = PAGE * PAGES;
const HELLO = 16;
const BUFFER = 1024;
type Import = readonly [module: string, name: string, type: TypeName];
const DOORS: readonly Import[] = [
  ['door', 'draw', 'text'],
  ['door', 'ask', 'text'],
  ['door', 'now', 'clock'],
];

/** A module with the engine's shape. Its memory holds `hello` at 16 and is zero elsewhere. */
function handmade(
  bodies: Partial<Record<FunctionName, readonly number[]>> = {},
  more: { readonly imports?: readonly Import[]; readonly pages?: number } = {},
): Uint8Array {
  const all: typeof bodies = { buf: num(BUFFER), load: draw(HELLO, 5), event: [], ...bodies };
  const imports = [...DOORS, ...(more.imports ?? [])];
  const functions = FUNCTIONS.filter((f) => all[f] !== undefined);
  const at = (f: FunctionName): number => imports.length + functions.indexOf(f);
  const exported = functions.map((f) => [...name(f), 0, ...unsigned(at(f))]);
  const code = functions.map((f) => {
    const body = [0, ...(all[f] ?? []), 0x0b];
    return [...unsigned(body.length), ...body];
  });
  return new Uint8Array([
    ...[0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00],
    ...section(1, list(Object.values(TYPES))),
    ...section(2, list(imports.map(([m, f, t]) => [...name(m), ...name(f), 0, typeAt(t)]))),
    ...section(3, list(functions.map((f) => [typeAt(FUNCTION_TYPES[f])]))),
    ...section(5, list([[0, ...unsigned(more.pages ?? PAGES)]])),
    ...section(7, list([[...name('memory'), 2, 0], ...exported])),
    ...(all.start === undefined ? [] : section(8, unsigned(at('start')))),
    ...section(10, list(code)),
    ...section(11, list([[0, ...num(HELLO), 0x0b, ...name('hello')]])),
  ]);
}

describe('the closed child: one message, one answer', () => {
  it('takes one module, one app and events, and ends when its input ends', async () => {
    const app = `let n = 0; on((e) => { if (e.type === 'tick') draw('tick ' + ++n); }); draw('ready');`;
    const { answers, ended } = await play(ENGINE, app, [TICK, '{"type":"other"}', TICK]);
    expect(answers).toEqual([['O'], ['D:ready', 'O'], ['D:tick 1', 'O'], ['O'], ['D:tick 2', 'O']]);
    expect(ended).toEqual(CLEAN);
  });

  it('sends only the last frame of a message', async () => {
    const app = `on(() => { draw('one'); draw('two'); draw('three'); }); draw('first'); draw('last');`;
    const { answers } = await play(ENGINE, app, [TICK]);
    expect(answers.slice(1)).toEqual([
      ['D:last', 'O'],
      ['D:three', 'O'],
    ]);
  });

  it('sends the first 16 questions of a message, and counts again for the next', async () => {
    const app = `on(() => { for (let i = 0; i < 20; i++) ask('q' + i); });`;
    const { answers } = await play(ENGINE, app, [TICK, TICK]);
    const sixteen = [...Array.from({ length: 16 }, (_, i) => `Q:q${i}`), 'O'];
    expect(answers.slice(2)).toEqual([sixteen, sixteen]);
  });

  it('gives the app the time', async () => {
    const now = performance.timeOrigin + performance.now();
    const { answers } = await play(ENGINE, `draw(String(now()));`);
    expect(Math.abs(Number(answers[1]?.[0]?.slice(2)) - now)).toBeLessThan(60_000);
  });

  it('answers a trap with X alone, and never calls that engine again', async () => {
    const module = handmade({ event: [...draw(HELLO, 5), ...ask(HELLO, 5), ...TRAP] });
    const { answers, ended } = await play(module, 'x', [TICK, TICK, TICK]);
    const refused = ['X:message out of order'];
    expect(answers).toEqual([['O'], ['D:hello', 'O'], ['X:unreachable'], refused, refused]);
    expect(ended).toEqual(CLEAN);
  });

  it('keeps the reason of an X short', async () => {
    const module = handmade({}, { imports: [['door', 'n'.repeat(5000), 'nothing']] });
    const [answer] = await withChild((child) => child.ask('W', module));
    expect(answer).toMatch(/^X:WebAssembly/);
    expect(answer?.length).toBeLessThanOrEqual(202);
  });

  it.each([
    ['an app before the module', 'A'],
    ['an event before the app', 'WE'],
    ['a second module', 'WW'],
    ['a second app', 'WAA'],
    ['an unknown type', 'WAZ'],
  ])('refuses %s', async (_what, types) => {
    const module = handmade();
    const last = await withChild(async (child) => {
      let answer: string[] = [];
      for (const type of types) answer = await child.ask(type, type === 'W' ? module : 'x');
      return answer;
    });
    expect(last).toEqual(['X:message out of order']);
  });
});

describe('the closed child: input in pieces', () => {
  // Draws the last three bytes of what it was given.
  const tail = handmade(
    { event: [0x20, 0, ...num(PAGE - 3), 0x6a, ...num(3), 0x10, 0], buf: num(PAGE) },
    { pages: 256 },
  );

  it('gives the same answers for one piece, and for single bytes', async () => {
    const module = handmade({ event: draw(BUFFER, 4) });
    const all = Buffer.concat([
      pack('W', module),
      pack('A', 'x'),
      pack('E', 'abcd'),
      pack('E', 'efgh'),
    ]);
    for (const pieces of [[all], Array.from(all, (byte) => Buffer.from([byte]))]) {
      const ended = await withChild(async (child) => {
        for (const piece of pieces) await child.write(piece);
        child.closeInput();
        return child.ended;
      });
      const unread = ['O', 'D:hello', 'O', 'D:abcd', 'O', 'D:efgh', 'O'];
      expect(ended).toEqual({ ...CLEAN, unread });
    }
  });

  // The answer to the message before shows that the child already holds the first part of the next.
  it('finds a message cut at every byte', async () => {
    const event = pack('E', '0123456789');
    const answers = await withChild(async (child) => {
      await child.ask('W', tail);
      await child.ask('A', 'x');
      const got: string[][] = [];
      for (let cut = 0; cut < event.length; cut += 1) {
        await child.write(Buffer.concat([event, event.subarray(0, cut)]));
        got.push(await child.answer());
        await child.write(event.subarray(cut));
        got.push(await child.answer());
      }
      return got;
    });
    expect(answers).toEqual(Array(event.length * 2).fill(['D:789', 'O']));
  });

  it('does not join a large message again at every piece', async () => {
    // Counts what the child copies while joining; the real function still does the work.
    const counting = `
      let joined = 0;
      const concat = Buffer.concat;
      Buffer.concat = (...args) => { const all = concat(...args); joined += all.length; return all; };
      process.on('exit', () => process.stderr.write(String(joined)));\n`;
    const length = 12 * 1024 * 1024;
    const body = Buffer.alloc(length, 'x').fill('end', length - 3);
    const ended = await withChild(async (child) => {
      expect(await child.ask('W', tail)).toEqual(['O']);
      expect(await child.ask('A', 'x')).toEqual(['D:hello', 'O']);
      expect(await child.ask('E', body)).toEqual(['D:end', 'O']);
      child.closeInput();
      return child.ended;
    }, counting + CHILD);
    const joined = Number(ended.stderr);
    expect(joined).toBeGreaterThanOrEqual(length);
    expect(joined).toBeLessThan(length * 1.1);
  });
});

describe('the closed child: an engine already taken over', () => {
  it('takes no text from an address or a length that leaves the memory', async () => {
    const bad: readonly (readonly [address: number, length: number])[] = [
      [SIZE - 4, 5], // one byte past the end
      [SIZE, 1], // the first byte after the end
      [SIZE + 1, 0], // past the end, with no length
      [HELLO, -1], // a length that wraps round
      [-1, 2], // an address that wraps round
      [-1, -1],
      [-(2 ** 31), 1], // the sign bit alone
      [0, PAGE + 1], // inside the memory, one byte over 64 KB
    ];
    const load = bad.flatMap(([at, length]) => [...draw(at, length), ...ask(at, length)]);
    const { answers, ended } = await play(handmade({ load }), 'x', [TICK]);
    expect(answers).toEqual([['O'], ['O'], ['O']]);
    expect(ended).toEqual(CLEAN);
  });

  it('takes text up to the last byte of the memory, and up to 64 KB', async () => {
    const module = handmade({
      load: [...draw(SIZE - PAGE, PAGE), ...ask(SIZE, 0), ...ask(HELLO, 5)],
    });
    const { answers } = await play(module, 'x');
    expect(answers[1]).toEqual([`D:${'\0'.repeat(PAGE)}`, 'Q:', 'Q:hello', 'O']);
  });

  it('keeps the last good frame when a later one is refused', async () => {
    const module = handmade({ load: [...draw(HELLO, 5), ...draw(-1, 2)] });
    const { answers } = await play(module, 'x');
    expect(answers[1]).toEqual(['D:hello', 'O']);
  });

  it('copies a text out before the engine can change it', async () => {
    const module = handmade({
      load: [...draw(HELLO, 5), ...ask(HELLO, 5), ...store(HELLO, 'J'.charCodeAt(0))],
      event: draw(HELLO, 5),
    });
    const { answers } = await play(module, 'x', [TICK]);
    expect(answers.slice(1)).toEqual([
      ['D:hello', 'Q:hello', 'O'],
      ['D:Jello', 'O'],
    ]);
  });

  it('reads the memory as it is after it has grown', async () => {
    const module = handmade({
      buf: [...GROW, ...num(PAGE), 0x6c], // the first byte of the new page
      load: [...GROW, 0x1a, ...draw(SIZE, 5)],
    });
    const { answers } = await play(module, 'grown');
    expect(answers[1]).toEqual(['D:grown', 'O']);
  });

  it.each([
    ['past the end', SIZE + 1],
    ['with too little room behind it', SIZE - 4],
    ['that is negative', -16],
  ])('refuses a buffer address %s', async (_what, address) => {
    const { answers, ended } = await play(handmade({ buf: num(address) }), 'hello');
    expect(answers[1]).toEqual(['X:bad buffer']);
    expect(ended).toEqual(CLEAN);
  });

  // The last two are what every ordinary object inherits.
  it.each([
    ['door', 'open'],
    ['door', 'constructor'],
    ['constructor', 'keys'],
  ])('gives a module no %s.%s', async (from, wanted) => {
    const module = handmade({}, { imports: [[from, wanted, 'nothing']] });
    const [answer] = await withChild((child) => child.ask('W', module));
    expect(answer).toMatch(/^X:WebAssembly/);
  });

  it('shows an app nothing of the process it runs in', async () => {
    const names = ['process', 'require', 'Buffer', 'WebAssembly', 'fetch', 'engineCall', 'module'];
    const app = `draw([${names.map((n) => `typeof ${n}`).join()}, typeof draw].join());`;
    const { answers } = await play(ENGINE, app);
    expect(answers[1]).toEqual([`D:${'undefined,'.repeat(names.length)}function`, 'O']);
  });
});

describe('the closed child: the time limit', () => {
  it('is five seconds, on one line that a test can shorten', () => {
    expect(CHILD.split(LIMIT_LINE)).toHaveLength(2);
  });

  type Sent = readonly [type: string, body: Uint8Array | string];
  const app = (body: string): readonly Sent[] => [
    ['W', ENGINE],
    ['A', `on(() => { ${body} });`],
    ['E', TICK],
  ];
  const hostile = (f: 'event' | 'load' | 'start'): readonly Sent[] => [
    ['W', handmade({ [f]: FOREVER })],
    ['A', 'x'],
    ['E', TICK],
  ];
  // The number is how many of the messages are answered before the one that never is.
  const STUCK: readonly (readonly [what: string, sent: readonly Sent[], answered: number])[] = [
    ['an endless loop', app(`for (;;);`), 2],
    ['one long built-in call', app(`'ab'.repeat(60).match(/^((a|b|ab)*)*c$/);`), 2],
    ['an endless promise chain', app(`const f = () => Promise.resolve().then(f); f();`), 2],
    ['a taken-over engine, in an event', hostile('event'), 2],
    ['a taken-over engine, in the load', hostile('load'), 1],
    ['a taken-over engine, in its start function', hostile('start'), 0],
  ];

  async function endsWhenStuck(
    sent: readonly Sent[],
    answered: number,
    closeInput: boolean,
  ): Promise<void> {
    const { ended, took } = await withChild(async (child) => {
      for (const [type, body] of sent.slice(0, answered)) {
        const answer = await child.ask(type, body);
        if (answer.at(-1) !== 'O') throw new Error(`not answered: ${answer.join()}`);
      }
      const [type, body] = sent[answered] ?? ['', ''];
      const from = performance.now();
      void child.write(pack(type, body));
      if (closeInput) child.closeInput();
      return { ended: await child.ended, took: performance.now() - from };
    }, HURRIED);
    expect(ended).toEqual(TOO_SLOW);
    expect(took).toBeGreaterThan(SHORT_MS * 0.9);
  }

  // One after another: each keeps a processor core busy until the limit ends it.
  it.each(STUCK)('ends %s after its input ended', async (_what, sent, answered) => {
    await endsWhenStuck(sent, answered, true);
  });

  it('ends an endless loop with its input still open', async () => {
    await endsWhenStuck(app(`for (;;);`), 2, false);
  });
});

describe('the closed child: nobody attached', () => {
  it('ends when its input ends before anything came', async () => {
    const ended = await withChild((child) => {
      child.closeInput();
      return child.ended;
    });
    expect(ended).toEqual(CLEAN);
  });

  it('ends when its input ends inside a message', async () => {
    const ended = await withChild(async (child) => {
      await child.write(pack('W', ENGINE).subarray(0, 100_000));
      child.closeInput();
      return child.ended;
    });
    expect(ended).toEqual(CLEAN);
  });

  it('ends at its next answer when nobody can hear it, with its input still open', async () => {
    const ended = await withChild(async (child) => {
      await child.ask('W', handmade());
      child.closeOutput();
      await child.write(pack('A', 'x'));
      return child.ended;
    });
    expect(ended).toEqual(CLEAN);
  });
});

// None of this is the child's doing: Node refuses it because of the arguments it is started with.
describe('the arguments the child is started with', () => {
  const PROBE = `
    const tried = {};
    const attempt = async (what, f) => {
      try { await f(); tried[what] = 'reached'; } catch (e) { tried[what] = e.code ?? e.name; }
    };
    const [bait, target] = JSON.parse(await new Promise((resolve) => {
      let all = ''; process.stdin.on('data', (d) => (all += d)).on('end', () => resolve(all));
    }));
    await attempt('read a file', async () => (await import('node:fs')).readFileSync(bait));
    await attempt('write a file', async () => (await import('node:fs')).writeFileSync(target, ''));
    await attempt('run a program', async () => {
      const run = (await import('node:child_process')).spawnSync(process.execPath, ['--version']);
      if (run.error) throw run.error;
    });
    await attempt('start a worker', async () => {
      const { Worker } = await import('node:worker_threads');
      await new Worker('', { eval: true }).terminate();
    });
    await attempt('use SQLite', async () => {
      new (await import('node:sqlite')).DatabaseSync(':memory:');
    });
    await attempt('evaluate text', () => (0, eval)('1'));
    await attempt('make a function from text', () => Function('return 1')());
    process.stdout.write(JSON.stringify(tried));`;

  async function probe(flags: readonly string[]): Promise<Record<string, string>> {
    const dir = mkdtempSync(join(tmpdir(), 'closed-child-'));
    const child = spawn(process.execPath, [...flags, ...TEXT, PROBE], {
      env: {},
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    alive.add(child);
    try {
      writeFileSync(join(dir, 'bait'), 'secret');
      let said = '';
      child.stdout.on('data', (chunk: Buffer) => (said += chunk.toString('utf8')));
      const closed = new Promise((resolve) => child.on('close', resolve));
      child.stdin.end(JSON.stringify([join(dir, 'bait'), join(dir, 'made')]));
      await closed;
      const tried: Record<string, string> = JSON.parse(said);
      return tried;
    } finally {
      child.kill('SIGKILL');
      alive.delete(child);
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('close files, programs, workers, SQLite and evaluated text', async () => {
    expect(await probe(CLOSED)).toEqual({
      'read a file': 'ERR_ACCESS_DENIED',
      'write a file': 'ERR_ACCESS_DENIED',
      'run a program': 'ERR_ACCESS_DENIED',
      'start a worker': 'ERR_ACCESS_DENIED',
      'use SQLite': 'ERR_UNKNOWN_BUILTIN_MODULE',
      'evaluate text': 'EvalError',
      'make a function from text': 'EvalError',
    });
  });

  it('are what closes them: without the arguments each is reached', async () => {
    const tried = Object.values(await probe([]));
    expect(tried).toEqual(Array(7).fill('reached'));
  });
});
