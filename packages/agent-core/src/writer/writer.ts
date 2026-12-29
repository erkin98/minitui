import {
  assertNever,
  noopDiagnostics,
  TokenUsageSchema,
  type DiagnosticsPort,
} from '@minitui/types';
import { RouteError, toRunError } from '../errors.js';
import { withTimeout } from '../guards/timeout.js';
import { isSdkLoopRoute, type ModelRoute } from '../provider/provider-port.js';
import type { ProviderChunk, ProviderRequest } from '../provider/provider-types.js';
import { endingOf, type FinishReason } from '../session/finish-reason.js';
import { report } from '../session/model-diagnostics.js';
import type { RedactionPolicy } from '../visibility/index.js';
import { redactOwn } from '../visibility/redaction.js';
import type {
  Held,
  ModelPrice,
  PickedFolder,
  SpendStore,
  WriteApp,
  WriteFacts,
  WriteResult,
} from './contract.js';
import { PROMPT_HASH, PROMPT_NAME, systemFor } from './prompt.js';
import { readReply } from './reply.js';
import { messagesFor } from './request.js';
import { cleaned } from './text.js';

const MAX_OUTPUT_TOKENS = 8000;
const MAX_REPLY = 60 * 1024;
export const TIMEOUT_MS = 120_000;
// A timer set for longer goes off at once.
const LONGEST_TIMER_MS = 2 ** 31 - 1;

/** How the model's answer ended. */
type End =
  | { readonly kind: 'finished'; readonly reason: FinishReason; readonly usage: unknown }
  /** `free`: the server turned the request itself away, so no reply was made. */
  | { readonly kind: 'failed'; readonly message: string; readonly free: boolean }
  | { readonly kind: 'too-long' }
  | { readonly kind: 'closed' }
  | { readonly kind: 'stopped' }
  | { readonly kind: 'late' };

interface Answer {
  readonly text: string;
  readonly end: End;
}

const messageOf = (error: unknown): string => toRunError(error).message;

// Within the limit, and without the first half of a character at its end.
const withinLimit = (text: string): string =>
  text.slice(0, MAX_REPLY).replace(/[\uD800-\uDBFF]$/, '');

async function listen(stream: AsyncIterable<ProviderChunk>): Promise<Answer> {
  let text = '';
  for await (const chunk of stream) {
    switch (chunk.type) {
      case 'text':
        text += chunk.text;
        if (text.length > MAX_REPLY) return { text: withinLimit(text), end: { kind: 'too-long' } };
        break;
      case 'finish':
        return { text, end: { kind: 'finished', reason: chunk.reason, usage: chunk.usage } };
      case 'error':
        return {
          text,
          end: { kind: 'failed', message: chunk.message, free: chunk.refused === true },
        };
      case 'tool-call':
      case 'tool-result':
      case 'approval-request':
      case 'approval-response':
        break;
      default:
        return assertNever(chunk);
    }
  }
  return { text, end: { kind: 'closed' } };
}

// One call, its end told by the first cause: a stream the person or the clock stopped closes or fails as well.
async function answerFrom(args: {
  readonly route: ModelRoute;
  readonly request: ProviderRequest;
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
}): Promise<Answer> {
  const { route, request, signal, timeoutMs } = args;
  const heard = new AbortController();
  const limited = withTimeout(AbortSignal.any([signal, heard.signal]), timeoutMs);
  let answer: Answer;
  try {
    answer = await listen(route.provider.streamChat(request, limited));
  } catch (error) {
    answer = { text: '', end: { kind: 'failed', message: messageOf(error), free: false } };
  }
  const broken = answer.end.kind === 'failed' || answer.end.kind === 'closed';
  const late = limited.aborted;
  // Nobody listens any more: without this a reply that was too long would go on, and be paid for.
  heard.abort();
  if (broken && signal.aborted) return { ...answer, end: { kind: 'stopped' } };
  if (broken && late) return { ...answer, end: { kind: 'late' } };
  return answer;
}

const costOf = (
  price: ModelPrice,
  tokens: { readonly inputTokens: number; readonly outputTokens: number },
): number => (tokens.inputTokens * price.input + tokens.outputTokens * price.output) / 1e6;

// An answer that broke off says how much had come by then, not how much was made.
function brokeOff(reason: FinishReason): boolean {
  const ending = endingOf(reason);
  return ending.kind === 'error' && ending.retriable;
}

// What a call counts as. The server says it in token counts; without counts that can be true it is the most the
// call can have cost. Only a request the server turned away, before any text, is free.
function paidFor({ text, end }: Answer, price: ModelPrice, worst: number): number {
  if (end.kind === 'failed' && end.free && text === '') return 0;
  if (end.kind !== 'finished' || brokeOff(end.reason)) return worst;
  const usage = TokenUsageSchema.safeParse(end.usage).data;
  if (usage === undefined || usage.inputTokens === 0) return worst;
  if (usage.outputTokens === 0 && text !== '') return worst;
  return costOf(price, usage);
}

const isPositive = (value: number): boolean => Number.isFinite(value) && value > 0;

// The model's name for its provider is the provider's id, alone or with a part of its own behind a dot.
const isOwnModel = (modelProvider: string, id: string): boolean =>
  modelProvider === id || modelProvider.startsWith(`${id}.`);

function modelIdOf(route: ModelRoute): string {
  if (!isSdkLoopRoute(route)) return route.model;
  if (!isOwnModel(route.model.provider, route.provider.id)) {
    throw new RouteError('createWriter: the model belongs to another provider than the route');
  }
  return route.model.modelId;
}

/**
 * The part that asks the model for an app. Each use is one call. Before it, the most it can cost is written down
 * and checked against the cap; after it, that is corrected to what it cost. Throws only here, for a cap, a price
 * or a time limit that is not a real one, and for a model that is not the provider's own.
 */
export function createWriter(deps: {
  readonly route: ModelRoute;
  readonly spend: SpendStore;
  /** In US dollars, over everything the store has counted. */
  readonly cap: number;
  readonly price: ModelPrice;
  /** Carries the person's own key, which is taken out of everything that is sent. */
  readonly redactionPolicy: RedactionPolicy;
  readonly diagnostics?: DiagnosticsPort | undefined;
  readonly timeoutMs?: number | undefined;
}): WriteApp {
  const { route, spend, cap, price, redactionPolicy: policy } = deps;
  const { diagnostics = noopDiagnostics, timeoutMs = TIMEOUT_MS } = deps;
  if (![cap, price.input, price.output, timeoutMs].every(isPositive)) {
    throw new RangeError('createWriter: the cap, the price and the time limit are above zero');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs > LONGEST_TIMER_MS)
    throw new RangeError(
      'createWriter: the time limit is no whole number, or too long for a timer',
    );
  const model = modelIdOf(route);
  const facts: WriteFacts = { prompt: PROMPT_NAME, promptHash: PROMPT_HASH, model };

  const refused = (why: string, usd: number): WriteResult => ({
    kind: 'refused',
    why: cleaned(why, policy),
    usd,
  });

  // Gives back what stands in the store. A reply is paid for by now, so one that cannot be corrected is kept and
  // stays counted as the most it can have cost.
  async function settle(held: Held, usd: number, worst: number): Promise<number> {
    try {
      await held.settle(usd);
      return usd;
    } catch (error) {
      report(diagnostics, 'the cost of a call was not corrected', () => ({
        message: cleaned(messageOf(error), policy),
      }));
      return worst;
    }
  }

  // The hold is made first and checked after, so that two calls at once see each other.
  async function reserve(worst: number, signal: AbortSignal): Promise<Held | WriteResult> {
    let held: Held;
    try {
      held = await spend.hold(worst);
    } catch (error) {
      return refused(messageOf(error), 0);
    }
    if (!signal.aborted && held.total <= cap) return held;
    const why = signal.aborted
      ? 'stopped'
      : `the next call could pass the spend cap of ${String(cap)} USD`;
    return refused(why, await settle(held, 0, worst));
  }

  function read(
    text: string,
    ended: 'stop' | 'cut',
    folder: PickedFolder | null,
    usd: number,
  ): WriteResult {
    const found = readReply({ text, ended, folder, policy });
    return found.kind === 'code'
      ? { ...found, reply: text, usd, ...facts }
      : { ...found, reply: text, usd };
  }

  function resultOf({ text, end }: Answer, folder: PickedFolder | null, usd: number): WriteResult {
    switch (end.kind) {
      case 'finished': {
        if (end.reason === 'stop') return read(text, 'stop', folder, usd);
        if (end.reason === 'length') return read(text, 'cut', folder, usd);
        const ending = endingOf(end.reason);
        return refused(
          ending.kind === 'error' ? ending.message : 'the reply did not end normally',
          usd,
        );
      }
      case 'too-long':
        return read(text, 'cut', folder, usd);
      case 'failed':
        return refused(end.message, usd);
      case 'closed':
        return refused('the connection ended before the answer did', usd);
      case 'stopped':
        return refused('stopped', usd);
      case 'late':
        return refused(
          `the model gave no whole answer in ${String(timeoutMs / 1000)} seconds`,
          usd,
        );
      default:
        return assertNever(end);
    }
  }

  return async ({ request, repair, signal }) => {
    const system = systemFor(request.size);
    const messages = messagesFor(request, repair).map(({ role, content }) => ({
      role,
      content: redactOwn(content, policy),
    }));
    // A token is at least one byte.
    const bytes = Buffer.byteLength(JSON.stringify({ system, messages }));
    const worst = costOf(price, { inputTokens: bytes, outputTokens: MAX_OUTPUT_TOKENS });
    const held = await reserve(worst, signal);
    if ('kind' in held) return held;
    const config = { model, system, maxOutputTokens: MAX_OUTPUT_TOKENS };
    const answer = await answerFrom({ route, request: { messages, config }, signal, timeoutMs });
    const usd = await settle(held, paidFor(answer, price, worst), worst);
    return resultOf(answer, request.folder, usd);
  };
}
