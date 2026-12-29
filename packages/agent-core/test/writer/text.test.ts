import { describe, it, expect } from 'vitest';
import { cleaned } from '../../src/writer/text.js';

const BELL = String.fromCharCode(7);
const COLOUR = `${String.fromCharCode(27)}[33m`;
const KEY = `sk-ant-api03-${'A1b2'.repeat(8)}`;
// A key of no general form: only the policy knows it.
const OWN = 'My-own-key-000111222333';

describe('text from the model or its server', () => {
  it("never shows the person's own key, whatever control character or code stands before it", () => {
    const policy = { extraSecretPatterns: [new RegExp(OWN)] };
    const controls = Array.from({ length: 0xa0 }, (_, code) => String.fromCharCode(code)).filter(
      (char) => /\p{Cc}/u.test(char),
    );
    expect(controls).toHaveLength(65);
    for (const char of controls) {
      for (const before of [char, `${char}${COLOUR}`, `${COLOUR}${char}`, `${char}k${COLOUR}`]) {
        expect(cleaned(`no ${before}${OWN} end`, policy)).not.toContain('key-000');
      }
    }
    const halves = `${OWN.slice(0, 9)}${COLOUR}${OWN.slice(9)}`;
    expect(cleaned(`no ${halves} end`, policy)).toBe('no [redacted-secret] end');
  });

  it('loses its escape codes and its secrets', () => {
    expect(cleaned(`${COLOUR}no ${KEY}`, {})).toBe('no [redacted-secret]');
  });

  // Cleaned first, the bell becomes ^G and its letter hides where the key starts.
  it('loses a key behind a character that the clean-up writes as a letter', () => {
    expect(cleaned(`no ${BELL}${KEY}`, {})).toBe('no ^G[redacted-secret]');
  });

  // Searched only before the clean-up, neither half is long enough to be known as a key.
  it('loses a key that had an escape code inside', () => {
    const halves = `${KEY.slice(0, 17)}${COLOUR}${KEY.slice(17)}`;
    expect(cleaned(`no ${halves}`, {})).toBe('no [redacted-secret]');
  });
});
