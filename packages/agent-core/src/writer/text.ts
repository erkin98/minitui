import { sanitize } from '@minitui/sanitizer';
import { redact, type RedactionPolicy } from '../visibility/index.js';

/** Counted in whole characters, so a cut never leaves half of one. */
export const cut = (text: string, length: number): string => [...text].slice(0, length).join('');

/**
 * Text from the model or its server for the person's screen, without escape codes. The person's own key, which
 * the policy knows by its exact text, is hidden wherever it stands whole. A key known only by its general form is
 * hidden where that form can be made out: before the clean-up, which can put a letter in front of a key, and
 * after it, which joins a key that had a code inside. That is not every place, so what must hold no secret at
 * all does not come through here (see FileLines). The home folder is written ~ and the temporary one $TMPDIR.
 */
export const cleaned = (text: string, policy: RedactionPolicy): string =>
  redact(sanitize(redact(text, policy), { allow: 'none' }), policy);
