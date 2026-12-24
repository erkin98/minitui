import { describe, it, expect } from 'vitest';
import { APICallError } from 'ai';
import { createAiSdkProvider, createAnthropicModel } from '../src/provider/ai-sdk-provider.js';
import type { ProviderChunk, ProviderRequest } from '../src/provider/provider-types.js';
import { runProviderStream } from '../src/session/stream-turns.js';
import { createAsyncEventQueue } from '../src/events/event-stream.js';
import { createConversation } from '../src/session/conversation.js';
import type { MinituiEvent } from '../src/events/event-types.js';
import type { ToolCallResult, ToolDispatchPort } from '../src/ports/index.js';
import { partsStream, type StreamOptions, type StreamTextFn } from './helpers/fake-stream.js';
import type { DiagnosticsPort } from '@minitui/types';
import type { RedactionPolicy } from '../src/visibility/index.js';

const req: ProviderRequest = {
  messages: [{ role: 'user', content: 'merge' }],
  config: { model: 'claude' },
};

// A fake streamText mirroring the real result shape: stream is an async-iterable property
// (not a method the caller invokes).
const fakeStreamText = partsStream;

describe('ai-sdk-provider', () => {
  it('maps each stream part type to the right ProviderChunk, including finish.totalUsage into usage', async () => {
    const parts = [
      { type: 'text-delta', text: 'hel' },
      { type: 'text-delta', text: 'lo' },
      { type: 'tool-call', toolCallId: 't1', toolName: 'ffmpeg', input: { a: 1 } },
      { type: 'tool-result', toolCallId: 't1', toolName: 'ffmpeg', output: { ok: true } },
      { type: 'finish', finishReason: 'stop', totalUsage: { inputTokens: 5, outputTokens: 7 } },
    ];
    const p = createAiSdkProvider({ streamTextImpl: fakeStreamText(parts) });
    const out: ProviderChunk[] = [];
    for await (const c of p.streamChat(req, new AbortController().signal)) out.push(c);
    expect(out).toEqual([
      { type: 'text', text: 'hel' },
      { type: 'text', text: 'lo' },
      { type: 'tool-call', toolCallId: 't1', toolName: 'ffmpeg', input: { a: 1 } },
      {
        type: 'tool-result',
        toolCallId: 't1',
        toolName: 'ffmpeg',
        output: { ok: true },
        isError: false,
      },
      { type: 'finish', reason: 'stop', usage: { inputTokens: 5, outputTokens: 7 } },
    ]);
  });

  it('maps an effort to the provider package’s own effort option, and sends nothing when unset', () => {
    const p = createAiSdkProvider();
    expect(p.sdkCallOptions({ effort: 'xhigh' })).toEqual({ anthropic: { effort: 'xhigh' } });
    expect(p.sdkCallOptions({})).toEqual({});
  });

  it('forwards a request’s effort as provider options on its own call, and none when unset', async () => {
    const seen: StreamOptions[] = [];
    const capturing: StreamTextFn = (options) => {
      seen.push(options);
      return fakeStreamText([{ type: 'finish', finishReason: 'stop' }])(options);
    };
    const p = createAiSdkProvider({ streamTextImpl: capturing });
    const signal = new AbortController().signal;
    for await (const _ of p.streamChat(
      { ...req, config: { ...req.config, effort: 'low' } },
      signal,
    ))
      void _;
    for await (const _ of p.streamChat(req, signal)) void _;
    expect(seen[0]?.providerOptions).toEqual({ anthropic: { effort: 'low' } });
    expect(seen[1] !== undefined && Object.hasOwn(seen[1], 'providerOptions')).toBe(false);
  });

  it('reads a step end as nothing on this path', async () => {
    const p = createAiSdkProvider({
      streamTextImpl: fakeStreamText([
        { type: 'finish-step', response: { modelId: 'm' } },
        { type: 'finish', finishReason: 'stop' },
      ]),
    });
    const out: ProviderChunk[] = [];
    for await (const c of p.streamChat(req, new AbortController().signal)) out.push(c);
    expect(out).toEqual([{ type: 'finish', reason: 'stop' }]);
  });

  it('keeps an interrupted finish as interrupted, not as other', async () => {
    const p = createAiSdkProvider({
      streamTextImpl: fakeStreamText([{ type: 'finish', finishReason: 'interrupted' }]),
    });
    const out: ProviderChunk[] = [];
    for await (const c of p.streamChat(req, new AbortController().signal)) out.push(c);
    expect(out).toEqual([{ type: 'finish', reason: 'interrupted' }]);
  });

  it('maps a tool-error part to a tool-result chunk with isError:true', async () => {
    // A thrown tool execute is caught by the SDK and emitted as a tool-error part, never a tool-result.
    const p = createAiSdkProvider({
      streamTextImpl: fakeStreamText([
        {
          type: 'tool-error',
          toolCallId: 't1',
          toolName: 'ffmpeg',
          input: { a: 1 },
          error: new Error('exit 1'),
        },
        { type: 'finish', finishReason: 'stop' },
      ]),
    });
    const out: ProviderChunk[] = [];
    for await (const c of p.streamChat(req, new AbortController().signal)) out.push(c);
    expect(out[0]).toMatchObject({
      type: 'tool-result',
      toolCallId: 't1',
      toolName: 'ffmpeg',
      isError: true,
    });
    expect(out.at(-1)).toEqual({ type: 'finish', reason: 'stop' });
  });

  it('a tool-error carries its message on the observation content AND error slot', async () => {
    // The tool-error arm derives the failure text once and puts it on BOTH `output` and the dedicated
    // `error` slot. Driven through runProviderStream (which maps output -> content, error -> error), the
    // observation surfaces the message on both fields. Before the fix `output` held the raw Error object,
    // so content JSON-stringified to '{}' and error was undefined — the failure text was lost.
    const provider = createAiSdkProvider({
      streamTextImpl: fakeStreamText([
        {
          type: 'tool-error',
          toolCallId: 't1',
          toolName: 'ffmpeg',
          input: { a: 1 },
          error: new Error('exit 1'),
        },
        { type: 'finish', finishReason: 'stop' },
      ]),
    });
    // The tool-error path yields a tool-result chunk (no dispatch), so this double is never called; it
    // only satisfies runProviderStream's required port.
    const noopDispatch: ToolDispatchPort = {
      dispatch: async (r): Promise<ToolCallResult> => ({
        toolCallId: r.toolCallId,
        ok: true,
        toolName: r.toolName,
        content: '',
        isError: false,
      }),
    };
    const queue = createAsyncEventQueue<MinituiEvent>();
    const done = runProviderStream({
      provider,
      conversation: createConversation([{ role: 'user', content: 'merge' }]),
      threadId: 'tid',
      runId: 'run-1',
      model: 'test-model',
      tools: [],
      toolDispatch: noopDispatch,
      queue,
      signal: new AbortController().signal,
    }).then(() => queue.close());
    const out: MinituiEvent[] = [];
    for await (const e of queue) out.push(e);
    await done;
    const ev = out.find((e) => e.type === 'TOOL_CALL_RESULT');
    expect(ev).toBeDefined();
    if (ev?.type === 'TOOL_CALL_RESULT') {
      expect(ev.isError).toBe(true);
      expect(ev.error).toBe('exit 1');
      expect(ev.content).toBe('exit 1');
    }
  });

  it('redacts the text of a tool-error part on both the output and the error slot', async () => {
    const secret = 'sk-ant-api03-eeeeeeeeeeeeeeeeeeeeeeee';
    const p = createAiSdkProvider({
      streamTextImpl: fakeStreamText([
        {
          type: 'tool-error',
          toolCallId: 't1',
          toolName: 'ffmpeg',
          input: {},
          error: new Error(`bad key ${secret}`),
        },
        { type: 'finish', finishReason: 'stop' },
      ]),
    });
    const out: ProviderChunk[] = [];
    for await (const c of p.streamChat(req, new AbortController().signal)) out.push(c);
    expect(out[0]).toEqual({
      type: 'tool-result',
      toolCallId: 't1',
      toolName: 'ffmpeg',
      output: 'bad key [redacted-secret]',
      isError: true,
      error: 'bad key [redacted-secret]',
    });
  });

  describe('the record of a stream error', () => {
    // A stream function that reports one error through the onError it was given, then ends at once.
    const failing: StreamTextFn = (options) => {
      options.onError?.({ error: new Error('boom hostsecret-12345678') });
      return partsStream([])(options);
    };
    const recordOf = async (redactionPolicy?: RedactionPolicy): Promise<string> => {
      const messages: string[] = [];
      const diagnostics: DiagnosticsPort = {
        warn: (msg, meta) => {
          if (msg === 'model stream error') messages.push(String(meta?.message));
        },
        debug() {},
      };
      const p = createAiSdkProvider({ streamTextImpl: failing, diagnostics, redactionPolicy });
      for await (const _ of p.streamChat(req, new AbortController().signal)) void _;
      expect(messages).toHaveLength(1);
      return messages[0] ?? '';
    };

    it('scrubs a host pattern from the record when the provider is given the host policy', async () => {
      const message = await recordOf({ extraSecretPatterns: [/hostsecret-\d+/g] });
      expect(message).toContain('[redacted-secret]');
      expect(message).not.toContain('hostsecret-12345678');
    });

    it('control: without the policy the same pattern is not a built-in and the record keeps it', async () => {
      expect(await recordOf()).toContain('hostsecret-12345678');
    });
  });

  it('maps tool-approval request/response parts to approval chunks (forward-compatible arms)', async () => {
    const toolCall = { toolCallId: 't9', toolName: 'ffmpeg', input: { a: 2 } };
    const p = createAiSdkProvider({
      streamTextImpl: fakeStreamText([
        { type: 'tool-approval-request', approvalId: 'ap1', toolCall },
        { type: 'tool-approval-response', approvalId: 'ap1', toolCall, approved: true },
        { type: 'finish', finishReason: 'stop' },
      ]),
    });
    const out: ProviderChunk[] = [];
    for await (const c of p.streamChat(req, new AbortController().signal)) out.push(c);
    expect(out).toEqual([
      { type: 'approval-request', toolCallId: 't9', toolName: 'ffmpeg', input: { a: 2 } },
      { type: 'approval-response', toolCallId: 't9', approved: true },
      { type: 'finish', reason: 'stop' },
    ]);
  });

  it('maps a transient error part to a retriable error chunk with a parsed retry-after', async () => {
    const p = createAiSdkProvider({
      streamTextImpl: fakeStreamText([
        { type: 'error', error: new Error('Rate limit reached. Please try again in 11.05s.') },
      ]),
    });
    const out: ProviderChunk[] = [];
    for await (const c of p.streamChat(req, new AbortController().signal)) out.push(c);
    expect(out).toEqual([
      {
        type: 'error',
        message: 'Rate limit reached. Please try again in 11.05s.',
        retriable: true,
        retryAfterMs: 11050,
      },
    ]);
  });

  it('classifies a context-overflow error part as fatal (retriable:false, no retry-after)', async () => {
    const p = createAiSdkProvider({
      streamTextImpl: fakeStreamText([
        { type: 'error', error: new Error('maximum context length exceeded') },
      ]),
    });
    const out: ProviderChunk[] = [];
    for await (const c of p.streamChat(req, new AbortController().signal)) out.push(c);
    expect(out).toEqual([
      { type: 'error', message: 'maximum context length exceeded', retriable: false },
    ]);
  });

  it('classifies a rejected request (status 401) as not retriable, through the one classifier', async () => {
    const unauthorized = new APICallError({
      message: 'invalid x-api-key',
      url: 'https://example.invalid/v1/messages',
      requestBodyValues: {},
      statusCode: 401,
      // The SDK puts the error it read from the answer here.
      data: {
        type: 'error',
        error: { type: 'authentication_error', message: 'invalid x-api-key' },
      },
    });
    const p = createAiSdkProvider({
      streamTextImpl: fakeStreamText([{ type: 'error', error: unauthorized }]),
    });
    const out: ProviderChunk[] = [];
    for await (const c of p.streamChat(req, new AbortController().signal)) out.push(c);
    expect(out).toEqual([
      { type: 'error', message: 'invalid x-api-key', retriable: false, refused: true },
    ]);
  });

  it('stops emitting once the signal aborts', async () => {
    const ac = new AbortController();
    const parts = [
      { type: 'text-delta', text: 'a' },
      { type: 'text-delta', text: 'b' },
      { type: 'finish', finishReason: 'stop' },
    ];
    const p = createAiSdkProvider({ streamTextImpl: fakeStreamText(parts) });
    const out: ProviderChunk[] = [];
    for await (const c of p.streamChat(req, ac.signal)) {
      out.push(c);
      ac.abort();
    }
    expect(out).toEqual([{ type: 'text', text: 'a' }]);
  });

  it('createAnthropicModel wraps createAnthropic()(modelId) into a LanguageModel handle (no network)', () => {
    const model = createAnthropicModel('claude-sonnet-4-5', { apiKey: 'sk-ant-test' });
    expect(model).toBeDefined();
    expect((model as { modelId?: string }).modelId).toBe('claude-sonnet-4-5');
  });
});
