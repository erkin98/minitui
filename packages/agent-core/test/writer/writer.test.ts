import { describe, it, expect } from 'vitest';
import type { DiagnosticsPort } from '@minitui/types';
import { createAiSdkProvider, createAnthropicModel } from '../../src/provider/ai-sdk-provider.js';
import type { ModelRoute } from '../../src/provider/provider-port.js';
import type { ProviderChunk } from '../../src/provider/provider-types.js';
import { RouteError } from '../../src/errors.js';
import { FileLines } from '../../src/writer/file-lines.js';
import { PROMPT_HASH, systemFor } from '../../src/writer/prompt.js';
import { createWriter, TIMEOUT_MS } from '../../src/writer/writer.js';
import type {
  FailedReply,
  PickedFolder,
  SpendStore,
  WriteRequest,
  WriteResult,
} from '../../src/writer/contract.js';
import {
  brokenBodyAnswer,
  cutAfterTextReply,
  cutBeforeOutputReply,
  errorAfterTextReply,
  errorAnswer,
  errorFirstReply,
  fieldOf,
  messagesOf,
  recordingFetch,
  silentAnswer,
  stalledAnswer,
  textOf,
  textReply,
  type Answer,
} from '../helpers/anthropic-wire.js';
import { memorySpend } from '../helpers/memory-spend.js';

const KEY = 'odd.key-0123456789abcdef';
const redactionPolicy = { extraSecretPatterns: [/odd\.key-[0-9a-f]+/], homeDir: '/home/alice' };
const APP = 'GUESSED: tips\n```js\ndraw(1)\n```';
const price = { input: 2, output: 10 };
const USAGE = {
  input_tokens: 1500,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  output_tokens: 800,
};
const REAL = 0.011; // 1,500 tokens at 2 USD and 800 at 10 USD a million
const said = (text: string, stopReason?: string): string => textReply(text, USAGE, stopReason);

const problem: WriteRequest = {
  kind: 'build',
  problem: 'my tips',
  folder: null,
  size: { cols: 100, rows: 24 },
};
const folder = (
  lines: PickedFolder['lines'] = 'not asked',
  types: PickedFolder['shape']['types'] = { csv: 2 },
): PickedFolder => ({
  shape: { types, oldest: '2025-01', newest: '2025-02', bytes: 9 },
  lines,
});
const shown = FileLines.from('csv', 'a;b', redactionPolicy);
if (shown === null) throw new Error('the test file has text');

interface Setup {
  readonly spend?: SpendStore;
  readonly cap?: number;
  readonly route?: ModelRoute;
  readonly diagnostics?: DiagnosticsPort;
  readonly timeoutMs?: number;
}

function writerOver(answer: string | Answer, setup: Setup = {}) {
  const wire = recordingFetch(answer);
  const write = createWriter({
    route: {
      provider: createAiSdkProvider({ apiKey: 'test', fetch: wire.fetch }),
      model: createAnthropicModel('test-model', { apiKey: 'test' }),
    },
    spend: memorySpend(),
    cap: 3,
    price,
    redactionPolicy,
    ...setup,
  });
  const ask = (
    request: WriteRequest = problem,
    repair: FailedReply | null = null,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<WriteResult> => write({ request, repair, signal });
  return { ask, wire };
}

// The most a call can cost: a token for each byte that is sent, and the whole output limit.
function worstOf(body: unknown): number {
  const messages = messagesOf(body).map(({ role, text }) => ({ role, content: text }));
  const sent = JSON.stringify({ system: textOf(fieldOf(body, 'system')), messages });
  return (Buffer.byteLength(sent) * price.input + 8000 * price.output) / 1e6;
}

const direct = (chunks: () => AsyncIterable<ProviderChunk>): ModelRoute => ({
  provider: { id: 'local', streamChat: chunks },
  model: 'a-model',
});
const chunked = (...chunks: readonly ProviderChunk[]): ModelRoute =>
  direct(async function* () {
    yield* chunks;
  });

describe('what an answer gives, and what it is counted as', () => {
  it.each<[string, string | Answer, Partial<WriteResult>, 'real' | 'worst' | 'nothing', number?]>([
    ['a whole app', said(APP), { kind: 'code', code: 'draw(1)', guessed: 'tips' }, 'real'],
    ['no app', said('hello'), { kind: 'unusable', reply: 'hello' }, 'real'],
    ['an empty reply', said(''), { kind: 'unusable', reply: '' }, 'real'],
    [
      'a reply cut at the output limit',
      said(APP, 'max_tokens'),
      { kind: 'unusable', why: 'the reply was cut off because it was too long' },
      'real',
    ],
    [
      'a declined one',
      said(APP, 'refusal'),
      { kind: 'refused', why: 'model output was blocked by the provider content filter' },
      'real',
    ],
    [
      'an ending nobody knows',
      said(APP, 'a_new_reason'),
      { kind: 'refused', why: 'the reply did not end normally' },
      'real',
    ],
    [
      'a dropped connection',
      cutAfterTextReply(APP),
      { kind: 'refused', why: 'the provider interrupted the generation' },
      'worst',
    ],
    [
      'a connection dropped before any text',
      cutBeforeOutputReply(),
      { kind: 'refused', why: 'the connection ended before the answer did' },
      'worst',
    ],
    ['an error in the middle', errorAfterTextReply(APP, 'busy'), { kind: 'refused' }, 'worst'],
    ['a bad request', errorAnswer(400, 'no'), { kind: 'refused', why: 'no' }, 'nothing'],
    ['a wrong key', errorAnswer(401, 'no'), { kind: 'refused', why: 'no' }, 'nothing'],
    ['no access', errorAnswer(403, 'no'), { kind: 'refused', why: 'no' }, 'nothing'],
    ['no such model', errorAnswer(404, 'no'), { kind: 'refused', why: 'no' }, 'nothing'],
    ['a busy server, asked three times', errorAnswer(529, 'busy'), { kind: 'refused' }, 'worst', 3],
    // The words sound like a prompt that is too long, which is not asked again; the status says otherwise.
    ['too many calls', errorAnswer(429, 'too many tokens'), { kind: 'refused' }, 'worst', 3],
    [
      'an error of a kind the SDK does not know',
      errorFirstReply('new_error'),
      { kind: 'refused' },
      'worst',
    ],
    // The SDK gives this error the status of a bad request, though the server had taken the request.
    [
      'an error of a kind the SDK knows, on a request that was taken',
      errorFirstReply('invalid_request_error'),
      { kind: 'refused' },
      'worst',
    ],
    [
      'a refusal nobody can read, from something in between',
      () => new Response('<html>no</html>', { status: 403 }),
      { kind: 'refused' },
      'worst',
    ],
    ['a body that breaks off at once', brokenBodyAnswer, { kind: 'refused' }, 'worst'],
    [
      'a declined one without a cost',
      textReply(APP, { ...USAGE, input_tokens: 0, output_tokens: 0 }, 'refusal'),
      { kind: 'refused' },
      'worst',
    ],
  ])('%s', async (_name, answer, result, counted, requests = 1) => {
    const spend = memorySpend();
    const { ask, wire } = writerOver(answer, { spend });
    const got = await ask();
    const usd = { real: REAL, worst: worstOf(wire.requests[0]?.body), nothing: 0 }[counted];
    expect(got).toMatchObject(result);
    expect(got.usd).toBeCloseTo(usd, 9);
    expect(spend.counted()).toBeCloseTo(usd, 9);
    expect(wire.requests).toHaveLength(requests);
  });

  // The SDK tries three times, with its own waits between: about six seconds.
  it('no network: one worst case for all the tries', { timeout: 30_000 }, async () => {
    const spend = memorySpend();
    const { ask, wire } = writerOver(
      () => {
        throw new TypeError('fetch failed', { cause: new Error('ENOTFOUND') });
      },
      { spend },
    );
    expect(await ask()).toMatchObject({ kind: 'refused' });
    expect(spend.counted()).toBeCloseTo(worstOf(wire.requests[0]?.body), 9);
    expect(wire.requests).toHaveLength(3);
  });

  it('an app comes with what wrote it', async () => {
    const { ask } = writerOver(said(APP));
    expect(await ask()).toEqual({
      kind: 'code',
      code: 'draw(1)',
      guessed: 'tips',
      reply: APP,
      usd: expect.closeTo(REAL, 9) as number,
      prompt: 'PROMPT-sized.md',
      promptHash: PROMPT_HASH,
      model: 'test-model',
    });
  });

  it('a reply over 60 KB is stopped, cut and counted as the worst case', async () => {
    const { ask, wire } = writerOver(stalledAnswer('x'.repeat(61_441)));
    const got = await ask();
    expect(got).toMatchObject({
      kind: 'unusable',
      why: 'the reply was cut off because it was too long',
      reply: 'x'.repeat(61_440),
    });
    expect(got.usd).toBeCloseTo(worstOf(wire.requests[0]?.body), 9);
    expect(wire.signals[0]?.aborted).toBe(true);
    const whole = await writerOver(said('x'.repeat(61_440))).ask();
    expect(whole).toMatchObject({ kind: 'unusable', why: 'the reply had no fenced js code block' });
  });

  it('many pieces that pass 60 KB together are one that does', async () => {
    const pieces = Array.from(
      { length: 3 },
      () => ({ type: 'text', text: 'x'.repeat(30_000) }) as const,
    );
    const got = await writerOver('', { route: chunked(...pieces) }).ask();
    expect(got).toMatchObject({ kind: 'unusable', reply: 'x'.repeat(61_440) });
  });

  it('is never cut inside a character', async () => {
    const route = chunked({ type: 'text', text: `x${'😀'.repeat(40_000)}` });
    const got = await writerOver('', { route }).ask();
    expect(got).toMatchObject({ kind: 'unusable', reply: `x${'😀'.repeat(30_719)}` });
  });

  it('one piece of five million characters is no more than the limit', async () => {
    const route = chunked({ type: 'text', text: '```\n'.repeat(1_250_000) });
    const got = await writerOver('', { route }).ask();
    expect(got).toMatchObject({ kind: 'unusable' });
    expect(got.kind === 'unusable' ? got.reply.length : 0).toBe(61_440);
  });

  it.each<[string, { inputTokens: number; outputTokens: number } | undefined]>([
    ['none', undefined],
    ['zero', { inputTokens: 0, outputTokens: 0 }],
    ['no input', { inputTokens: 0, outputTokens: 900 }],
    ['no output, with a text', { inputTokens: 900, outputTokens: 0 }],
    ['endless', { inputTokens: Infinity, outputTokens: 1 }],
    ['negative', { inputTokens: -5, outputTokens: 900 }],
    ['no number', { inputTokens: NaN, outputTokens: 900 }],
  ])('a token count that cannot be true costs the worst case: %s', async (_name, usage) => {
    const finish: ProviderChunk = { type: 'finish', reason: 'stop', usage };
    const got = await writerOver('', { route: chunked({ type: 'text', text: APP }, finish) }).ask();
    expect(got.kind).toBe('code');
    expect(got.usd).toBeGreaterThan(0.08);
    expect(got.usd).toBeLessThan(0.2);
  });
});

describe('the counts of an answer that broke off', () => {
  // What came before the break is not all that was made.
  it.each(['interrupted', 'error'] as const)('are not believed: %s', async (reason) => {
    const usage = { inputTokens: 1500, outputTokens: 3 };
    const route = chunked({ type: 'text', text: APP }, { type: 'finish', reason, usage });
    const got = await writerOver('', { route }).ask();
    expect(got.kind).toBe('refused');
    expect(got.usd).toBeGreaterThan(0.08);
  });
});

describe('a question of the model', () => {
  it.each<[string, string, PickedFolder | null, WriteResult['kind']]>([
    ['for a folder', 'NEEDS: folder', null, 'needs-folder'],
    ['for a folder that is picked', 'NEEDS: folder', folder(), 'unusable'],
    ['for lines, the first time', 'NEEDS: lines', folder(), 'needs-lines'],
    ['for lines without a folder', 'NEEDS: lines', null, 'unusable'],
    ['for lines of an empty folder', 'NEEDS: lines', folder('not asked', {}), 'unusable'],
    ['for lines that were shown', 'NEEDS: lines', folder(shown), 'unusable'],
    ['for lines after a no', 'NEEDS: lines', folder('said no'), 'unusable'],
  ])('%s', async (_name, reply, picked, kind) => {
    const got = await writerOver(said(reply)).ask({ ...problem, folder: picked });
    expect(got).toMatchObject({ kind, reply });
    expect(got.usd).toBeCloseTo(REAL, 9);
  });
});

describe('stopping a call', () => {
  it.each([
    ['before anything came', silentAnswer],
    ['in the middle of the reply', (stop: () => void) => stalledAnswer(APP, stop)],
  ])('%s: the worst case, and the request is ended', async (_name, answerWith) => {
    const esc = new AbortController();
    const spend = memorySpend();
    const { ask, wire } = writerOver(
      answerWith(() => {
        setTimeout(() => {
          esc.abort();
        }, 0);
      }),
      { spend },
    );
    const got = await ask(problem, null, esc.signal);
    expect(got).toMatchObject({ kind: 'refused', why: 'stopped' });
    expect(spend.counted()).toBeCloseTo(worstOf(wire.requests[0]?.body), 9);
    expect(wire.signals[0]?.aborted).toBe(true);
  });

  it('before the call: nothing is sent and nothing is counted', async () => {
    const spend = memorySpend();
    const { ask, wire } = writerOver(said(APP), { spend });
    expect(await ask(problem, null, AbortSignal.abort())).toEqual({
      kind: 'refused',
      why: 'stopped',
      usd: 0,
    });
    expect(wire.requests).toHaveLength(0);
    expect(spend.counted()).toBe(0);
  });

  it('while the money is being held: nothing is sent and nothing stays counted', async () => {
    const esc = new AbortController();
    const kept = memorySpend();
    const spend: SpendStore = {
      hold: async (usd) => {
        const held = await kept.hold(usd);
        esc.abort();
        return held;
      },
    };
    const { ask, wire } = writerOver(said(APP), { spend });
    expect(await ask(problem, null, esc.signal)).toMatchObject({ kind: 'refused', usd: 0 });
    expect(wire.requests).toHaveLength(0);
    expect(kept.counted()).toBe(0);
  });

  it('comes by itself after two minutes', () => {
    expect(TIMEOUT_MS).toBe(120_000);
  });

  it('by the time limit, which says so', async () => {
    const { ask, wire } = writerOver(stalledAnswer(APP), { timeoutMs: 100 });
    const got = await ask();
    expect(got).toMatchObject({
      kind: 'refused',
      why: 'the model gave no whole answer in 0.1 seconds',
    });
    expect(got.usd).toBeCloseTo(worstOf(wire.requests[0]?.body), 9);
  });

  it('after the whole answer came changes nothing', async () => {
    const esc = new AbortController();
    const route = direct(async function* () {
      yield { type: 'text', text: APP };
      esc.abort();
      yield { type: 'finish', reason: 'stop', usage: { inputTokens: 1500, outputTokens: 800 } };
    });
    const got = await writerOver('', { route }).ask(problem, null, esc.signal);
    expect(got).toMatchObject({ kind: 'code', code: 'draw(1)' });
  });
});

describe('the spend cap', () => {
  const refuses = async (spend: SpendStore, why: string, cap = 3): Promise<void> => {
    const { ask, wire } = writerOver(said(APP), { spend, cap });
    const got = await ask();
    expect(got).toMatchObject({ kind: 'refused', usd: 0 });
    expect(got.kind === 'refused' ? got.why : '').toContain(why);
    expect(wire.requests).toHaveLength(0);
  };

  it('stops a call that could pass it, and counts nothing for that call', async () => {
    const spend = memorySpend(2.95);
    await refuses(spend, 'the next call could pass the spend cap of 3 USD');
    expect(spend.counted()).toBe(2.95);
  });

  it('lets a call through that comes right up to it', async () => {
    const spend: SpendStore = {
      hold: () => Promise.resolve({ total: 1, settle: () => Promise.resolve() }),
    };
    expect(await writerOver(said(APP), { spend, cap: 1 }).ask()).toMatchObject({ kind: 'code' });
  });

  it('sends nothing when what was spent cannot be read or written', async () => {
    await refuses(memorySpend(NaN), 'spend cap');
    await refuses({ hold: () => Promise.reject(new Error('the file is damaged')) }, 'damaged');
    const throwing: SpendStore = {
      hold: () => {
        throw new Error('the disk is full');
      },
    };
    await refuses(throwing, 'the disk is full');
  });

  it('is not passed by two calls at once', async () => {
    const spend = memorySpend();
    const { ask, wire } = writerOver(said(APP), { spend, cap: 0.15 });
    const got = await Promise.all([ask(), ask()]);
    expect(wire.requests.length).toBeLessThan(2);
    expect(got.some(({ kind }) => kind === 'refused')).toBe(true);
    expect(spend.counted()).toBeLessThanOrEqual(0.15);
  });

  it('says what stands when the money of a call that was not sent cannot be given back', async () => {
    let held = 0;
    const spend: SpendStore = {
      hold: (usd) => {
        held = usd;
        return Promise.resolve({ total: 9, settle: () => Promise.reject(new Error('no room')) });
      },
    };
    const got = await writerOver(said(APP), { spend }).ask();
    expect(got).toMatchObject({ kind: 'refused', usd: held });
    expect(held).toBeGreaterThan(0.08);
  });

  it('already counts a call that never comes back', async () => {
    const spend = memorySpend();
    await new Promise<void>((sent) => {
      void writerOver(silentAnswer(sent), { spend }).ask();
    });
    expect(spend.counted()).toBeGreaterThan(0.08);
  });

  it.each<[string, DiagnosticsPort['warn']]>([
    ['is said in the log', () => {}],
    [
      'and a log that fails changes nothing',
      () => {
        throw new Error('no log');
      },
    ],
  ])('keeps a reply whose cost cannot be corrected: %s', async (_name, warn) => {
    const logged: unknown[] = [];
    const diagnostics: DiagnosticsPort = {
      debug: () => {},
      warn: (msg, record) => {
        logged.push([msg, record]);
        warn(msg, record);
      },
    };
    for (const settle of [
      () => Promise.reject(new Error(`no room, ${KEY}`)),
      () => {
        throw new Error(`no room, ${KEY}`);
      },
    ]) {
      let worst = 0;
      const spend: SpendStore = {
        hold: (usd) => {
          worst = usd;
          return Promise.resolve({ total: usd, settle });
        },
      };
      const got = await writerOver(said(APP), { spend, diagnostics }).ask();
      // What stands in the store is what the result says.
      expect(got).toMatchObject({ kind: 'code', code: 'draw(1)', usd: worst });
    }
    expect(logged).toEqual(
      Array.from({ length: 2 }, () => [
        'the cost of a call was not corrected',
        { message: 'no room, [redacted-secret]' },
      ]),
    );
  });
});

describe('what is sent', () => {
  const change: WriteRequest = {
    kind: 'change',
    problem: `use ${KEY}`,
    folder: folder(shown),
    size: { cols: 57, rows: 40 },
    code: `const k = "${KEY.slice(0, 12)}\u200B${KEY.slice(12)}"; const token = "abcdefghij"; // /home/alice/x`,
    done: [`done ${KEY}`],
    want: [`want ${KEY}`],
    realError: null,
  };

  it('holds the key nowhere, and all else word for word', async () => {
    const { ask, wire } = writerOver(said(APP));
    await ask(change, { reply: `reply ${KEY}`, failure: `failure ${KEY}` });
    const sent = messagesOf(wire.requests[0]?.body);
    const all = sent.map(({ text }) => text).join('\n');
    expect(all).not.toMatch(/odd\.key|0123|89abcdef/);
    for (const words of ['use', 'done', 'want', 'reply', 'failure']) {
      expect(all).toContain(`${words} [redacted-secret]`);
    }
    expect(all).toContain(
      'const k = "[redacted-secret]"; const token = "abcdefghij"; // /home/alice/x',
    );
    expect(sent.map(({ role }) => role)).toEqual(['user', 'assistant', 'user']);
  });

  it('is the prompt for this area, the model of the route and the output limit', async () => {
    const { ask, wire } = writerOver(said(APP));
    await ask(change);
    const body = wire.requests[0]?.body;
    const system = textOf(fieldOf(body, 'system'));
    expect(system).toBe(systemFor(change.size));
    expect(system).toContain('57');
    expect(system).not.toMatch(/\{[WH]\}/);
    expect(body).toMatchObject({ model: 'test-model', max_tokens: 8000 });
  });
});

describe('a reason the person reads', () => {
  it('has no escape code and no key, whatever the server wrote', async () => {
    const esc = String.fromCharCode(27);
    const message = `no ${esc}[31maccess${esc}[0m for ${KEY}`;
    const got = await writerOver(errorAnswer(403, message)).ask();
    expect(got).toMatchObject({ why: 'no access for [redacted-secret]' });
  });
});

describe('a call that breaks in any other way', () => {
  it.each<[string, ModelRoute]>([
    [
      'the provider throws',
      direct(() => {
        throw new Error('broken');
      }),
    ],
    [
      'its first answer throws',
      // eslint-disable-next-line require-yield -- a stream that fails before its first piece
      direct(async function* () {
        throw new Error('broken');
      }),
    ],
    [
      'it throws in the middle',
      direct(async function* () {
        yield { type: 'text', text: APP };
        throw new Error('broken');
      }),
    ],
  ])('is a refusal, and counted: %s', async (_name, route) => {
    const spend = memorySpend();
    const got = await writerOver('', { route, spend }).ask();
    expect(got).toMatchObject({ kind: 'refused', why: 'broken' });
    expect(got.usd).toBeGreaterThan(0.08);
    expect(spend.counted()).toBe(got.usd);
  });
});

describe('making a writer', () => {
  const args = {
    route: chunked(),
    spend: memorySpend(),
    cap: 3,
    price,
    redactionPolicy,
  };

  it.each([
    ['a cap of zero', { cap: 0 }],
    ['a cap that is no number', { cap: NaN }],
    ['an endless cap', { cap: Infinity }],
    ['a free input', { price: { input: 0, output: 10 } }],
    ['a free output', { price: { input: 2, output: 0 } }],
    ['a negative price', { price: { input: -1, output: 10 } }],
    ['a time limit of zero', { timeoutMs: 0 }],
    ['a time limit that is no number', { timeoutMs: NaN }],
    ['an endless time limit', { timeoutMs: Infinity }],
    ['a time limit no timer can hold', { timeoutMs: 2 ** 32 }],
    ['a time limit that is no whole number', { timeoutMs: 0.1 * 3 * 1000 }],
  ])('refuses %s', (_name, wrong) => {
    expect(() => createWriter({ ...args, ...wrong })).toThrow(RangeError);
  });

  it('refuses a model of another provider, and knows its own by the whole name', () => {
    const provider = createAiSdkProvider({ apiKey: 'test' });
    const model = createAnthropicModel('test-model', { apiKey: 'test' });
    const routed = (id: string, name: string): ModelRoute => ({
      provider: { ...provider, id },
      model: { ...model, provider: name },
    });
    const make = (id: string, name: string) => () =>
      createWriter({ ...args, route: routed(id, name) });
    expect(make('anthropic', 'other.chat')).toThrow(RouteError);
    expect(make('anthropic', 'anthropic-other.chat')).toThrow(RouteError);
    expect(make('llama.cpp', 'llama.chat')).toThrow(RouteError);
    expect(make('llama.cpp', 'llama.cpp.chat')).not.toThrow();
    expect(make('anthropic', 'anthropic')).not.toThrow();
  });
});
