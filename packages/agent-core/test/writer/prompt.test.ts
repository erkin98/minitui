import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { PROMPT_HASH, PROMPT_NAME, systemFor } from '../../src/writer/prompt.js';

describe('the prompt an app is written with', () => {
  // The wording was tried with real models. A change to it is made on purpose, together with this line.
  it('is the wording that was checked', () => {
    expect(PROMPT_NAME).toBe('PROMPT-sized.md');
    expect(PROMPT_HASH).toBe('c54d5bb8e3dd85281ac2ab583bf5f1e7ce2c2e2af8edc5d12c219462659c425e');
    // What is sent, with the size taken out again: the hash above is of the text it is made from.
    const sent = systemFor({ cols: 61, rows: 18 });
    const wording = sent.replace('61 columns by 18 rows', '{W} columns by {H} rows');
    expect(createHash('sha256').update(wording).digest('hex')).toBe(PROMPT_HASH);
  });

  it('says the size of the area the app starts in, and leaves no gap unfilled', () => {
    const text = systemFor({ cols: 61, rows: 18 });
    expect(text).toContain('assume 61 columns by 18 rows');
    expect(text).not.toMatch(/\{[A-Z]\}/);
  });
});
