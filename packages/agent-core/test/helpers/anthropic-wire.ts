// The Anthropic provider driven over a recording fetch: no network, and no real key. The reply is a
// hand-written Messages API event stream, so a test sees exactly what the provider sends and what it reads.

/** One request the provider sent: its URL and its parsed JSON body. Headers are never kept, nor the key. */
export interface WireRequest {
  readonly url: string;
  readonly body: unknown;
}

/** The token counts the reply reports, in the Messages API's own field names. */
export interface WireUsage {
  readonly input_tokens: number;
  readonly cache_creation_input_tokens: number;
  readonly cache_read_input_tokens: number;
  readonly output_tokens: number;
}

const sse = (events: readonly Record<string, unknown>[]): string =>
  events.map((e) => `event: ${String(e.type)}\ndata: ${JSON.stringify(e)}\n\n`).join('');

const SMALL_USAGE: WireUsage = {
  input_tokens: 3,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  output_tokens: 2,
};

const messageStart = (usage: WireUsage): Record<string, unknown> => ({
  type: 'message_start',
  message: {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'test-model',
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { ...usage, output_tokens: 1 },
  },
});

const messageEnd = (stopReason: string, usage: WireUsage): Record<string, unknown>[] => [
  {
    type: 'message_delta',
    delta: { stop_reason: stopReason, stop_sequence: null },
    usage: { output_tokens: usage.output_tokens },
  },
  { type: 'message_stop' },
];

// In pieces, as a model's reply comes.
const PIECE = 7;
const textBlock = (text: string): Record<string, unknown>[] => [
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  ...Array.from({ length: Math.ceil(text.length / PIECE) }, (_, i) => ({
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text: text.slice(i * PIECE, (i + 1) * PIECE) },
  })),
];

/**
 * A reply of one text block, with `usage` on message_start and the final output count on message_delta;
 * `stopReason` is the API's own word for how it ended.
 */
export function textReply(
  text: string,
  usage: WireUsage = SMALL_USAGE,
  stopReason = 'end_turn',
): string {
  return sse([
    messageStart(usage),
    ...textBlock(text),
    { type: 'content_block_stop', index: 0 },
    ...messageEnd(stopReason, usage),
  ]);
}

/** A reply of one tool call, its input streamed as one JSON delta, ending for tool use. */
export function toolUseReply(name: string, input: unknown): string {
  return sse([
    messageStart(SMALL_USAGE),
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: 'toolu_test', name, input: {} },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
    },
    { type: 'content_block_stop', index: 0 },
    ...messageEnd('tool_use', SMALL_USAGE),
  ]);
}

/** A reply the connection cut: some text arrived, then the stream ended with no stop. */
export const cutAfterTextReply = (text: string): string =>
  sse([messageStart(SMALL_USAGE), ...textBlock(text)]);

/** A reply the connection cut before any output: only the message start arrived. */
export const cutBeforeOutputReply = (): string => sse([messageStart(SMALL_USAGE)]);

/** What a fetch gives back when it is more than a whole reply: a status, a failure, or a stream that waits. */
export type Answer = (init: RequestInit | undefined) => Response | Promise<Response>;

const EVENT_STREAM = { status: 200, headers: { 'content-type': 'text/event-stream' } };

/** The server refuses the request, or fails, before any text. The wait it names keeps the SDK's own short. */
export const errorAnswer =
  (status: number, message: string): Answer =>
  () =>
    new Response(JSON.stringify({ type: 'error', error: { type: 'test_error', message } }), {
      status,
      headers: { 'content-type': 'application/json', 'retry-after-ms': '0' },
    });

/** The server takes the request, and the first thing it sends is an error. */
export const errorFirstReply = (type: string): string =>
  sse([{ type: 'error', error: { type, message: 'no answer' } }]);

/** The server takes the request, and the connection breaks before anything came. */
export const brokenBodyAnswer: Answer = () =>
  new Response(
    new ReadableStream({
      start(controller) {
        const cause = Object.assign(new Error('no route'), { code: 'EHOSTUNREACH' });
        controller.error(new TypeError('terminated', { cause }));
      },
    }),
    EVENT_STREAM,
  );

/** Some text arrives, and then an error in its place. */
export const errorAfterTextReply = (text: string, message: string): string =>
  sse([
    messageStart(SMALL_USAGE),
    ...textBlock(text),
    { type: 'error', error: { type: 'overloaded_error', message } },
  ]);

/** Some text arrives and then nothing, until the caller gives up. `onText` runs once the text is out. */
export const stalledAnswer =
  (text: string, onText: () => void = () => {}): Answer =>
  (init) =>
    new Response(
      new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener('abort', () => {
            controller.error(init.signal?.reason);
          });
          controller.enqueue(new TextEncoder().encode(cutAfterTextReply(text)));
        },
        pull: onText,
      }),
      EVENT_STREAM,
    );

/** Not even an answer, until the caller gives up. `onRequest` runs once the request is out. */
export const silentAnswer =
  (onRequest: () => void = () => {}): Answer =>
  (init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error('aborted'));
      });
      onRequest();
    });

const urlOf = (input: string | URL | Request): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

/**
 * A fetch that records each request and answers the n-th one with the n-th reply; past the end of the list
 * it answers with the last. `signals` are the requests' own, so a test can see one was stopped.
 */
export function recordingFetch(replies: string | Answer | readonly (string | Answer)[]): {
  readonly fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  readonly requests: readonly WireRequest[];
  readonly signals: readonly (AbortSignal | null | undefined)[];
} {
  const requests: WireRequest[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  return {
    requests,
    signals,
    fetch: async (input, init) => {
      const raw = init?.body;
      signals.push(init?.signal);
      requests.push({ url: urlOf(input), body: typeof raw === 'string' ? JSON.parse(raw) : raw });
      const list = Array.isArray(replies) ? replies : [replies];
      const reply = list[Math.min(requests.length - 1, list.length - 1)] ?? '';
      return typeof reply === 'string' ? new Response(reply, EVENT_STREAM) : reply(init);
    },
  };
}

// A field of a value read from the wire, without assuming the value is an object.
function fieldOf(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null && name in value
    ? (value as Record<string, unknown>)[name]
    : undefined;
}

/** The text of a `system` or `content` value: a plain string, or the joined text of its text blocks. */
export function textOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return undefined;
  return value
    .map((block) => fieldOf(block, 'text'))
    .filter((t): t is string => typeof t === 'string')
    .join('');
}

/** The request's messages as role and text pairs, whatever block format the provider version uses. */
export function messagesOf(body: unknown): readonly { role: unknown; text: string | undefined }[] {
  const messages = fieldOf(body, 'messages');
  return Array.isArray(messages)
    ? messages.map((m) => ({ role: fieldOf(m, 'role'), text: textOf(fieldOf(m, 'content')) }))
    : [];
}

export { fieldOf };
