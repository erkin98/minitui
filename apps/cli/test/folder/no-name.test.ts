import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createAiSdkProvider,
  createAnthropicModel,
  createWriter,
  type FailedReply,
  type PickedFolder,
  type SpendStore,
  type WriteRequest,
} from '@minitui/agent-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDoor, type OpenDoor } from '../../src/folder/door.js';

// The promise of ADR 0003: the model never learns the name of a file or folder. The folder here has a marked word in
// every name; the real writer sends its real requests, and the test reads each as it leaves.

const WORD = 'canary';
let base: string;
let door: OpenDoor;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'no-name-'));
  const dir = join(base, `${WORD}-folder`);
  mkdirSync(join(dir, `${WORD}-sub`), { recursive: true });
  const put = (name: string, text: string): void => {
    writeFileSync(join(dir, name), text);
  };
  put(`shown.${WORD}`, 'day;sum\n1;2\n');
  put(`${WORD}-name.csv`, 'x');
  put('text.txt', `${WORD} in a text that nobody showed`);
  put(`${WORD}.pem`, 'x');
  symlinkSync(join(dir, `${WORD}-sub`), join(dir, `${WORD}-link`));
  const opened = openDoor(dir, {});
  if (opened.kind === 'refused') throw new Error(opened.why);
  door = opened;
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const free: SpendStore = { hold: async () => ({ total: 0, settle: async () => {} }) };

/**
 * Every request the writer sends, as text: the address, the headers and the body. The answer is a refusal, so nothing
 * else has to be made up.
 */
async function sent(asked: readonly (readonly [WriteRequest, FailedReply | null])[]) {
  const requests: string[] = [];
  const fetch = async (to: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const { url, headers } = new Request(to, init);
    const body = typeof init?.body === 'string' ? init.body : '';
    requests.push([url, ...[...headers].flat(), body].join('\n'));
    return Response.json(
      { type: 'error', error: { type: 'invalid_request_error', message: 'no' } },
      { status: 400 },
    );
  };
  const write = createWriter({
    route: {
      provider: createAiSdkProvider({ apiKey: 'test', fetch }),
      model: createAnthropicModel('test-model', { apiKey: 'test' }),
    },
    spend: free,
    cap: 1000,
    price: { input: 1, output: 1 },
    redactionPolicy: {},
  });
  const { signal } = new AbortController();
  for (const [request, repair] of asked) await write({ request, repair, signal });
  return requests;
}

const requestsFor = (
  problem: string,
  lines: PickedFolder['lines'],
): readonly (readonly [WriteRequest, FailedReply | null])[] => {
  const asked = { problem, folder: { shape: door.shape, lines }, size: { cols: 80, rows: 20 } };
  const build: WriteRequest = { kind: 'build', ...asked };
  const change: WriteRequest = {
    kind: 'change',
    ...asked,
    code: 'draw(1)',
    done: ['by month'],
    want: ['bigger'],
    realError: 'TypeError',
  };
  const repair: FailedReply = { reply: 'draw(', failure: 'app error: SyntaxError' };
  return [
    [build, null],
    [build, repair],
    [change, null],
    [change, repair],
  ];
};

describe('what the model is told of a folder', () => {
  it('holds no name, in a build, a change and a repair, before and after a yes and a no', async () => {
    const lines = door.firstLines(door.files.findIndex((f) => f.name === `shown.${WORD}`));
    if (lines === null) throw new Error('the file has lines to show');
    const requests = await sent([
      ...requestsFor('sum it', 'not asked'),
      ...requestsFor('sum it', 'said no'),
      ...requestsFor('sum it', lines),
    ]);
    expect(requests).toHaveLength(12);
    expect(requests[0]).toMatch(/^https:\/\/[^]*\ncontent-type\napplication\/json\n/);
    for (const request of requests) {
      expect(request).toContain('3 files');
      expect(request.toLowerCase()).not.toContain(WORD);
    }
    for (const request of requests.slice(8)) expect(request).toContain('day;sum');
  });

  it('would be noticed: a name the person typed does go out', async () => {
    const requests = await sent(requestsFor(`sum ${door.path}`, 'not asked'));
    for (const request of requests) expect(request.toLowerCase()).toContain(WORD);
  });
});
