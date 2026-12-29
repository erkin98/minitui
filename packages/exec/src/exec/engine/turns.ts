// What waits for the child, and the rules on what it may say. State in, state and verdict out: no
// process, clock or folder. One message is with the child at a time. The rest wait here as small
// descriptions, so a child that asks for everything at once costs little.
import type { EngineEnd, EngineEvent, EngineTag } from './contract.js';
import type { FromChild } from './wire.js';

export type Outgoing =
  | { readonly kind: 'module' | 'load' | 'folder' }
  | { readonly kind: 'file'; readonly index: number } // read when its turn comes, not before
  | { readonly kind: 'event'; readonly event: EngineEvent };

interface Link {
  readonly out: Outgoing;
  readonly rest: Link | null;
}

export interface Turns {
  /** With the child. A new object for each message, also when the same event is sent twice: that is how the caller sees that there is one to write. */
  readonly now: { readonly out: Outgoing } | null;
  // Two lists make a queue: adding and taking are constant work and nothing is copied.
  readonly front: Link | null; // next first
  readonly back: Link | null; // newest first
  readonly allowed: number; // questions left
  readonly framed: boolean; // a frame came for the message in `now`
}

export type Verdict =
  | { readonly kind: 'frame'; readonly body: Buffer; readonly tag: EngineTag }
  | { readonly kind: 'nothing' } // a question: queued, or refused for its shape
  | { readonly kind: 'done'; readonly hadFrame: boolean; readonly tag: EngineTag }
  | { readonly kind: 'end'; readonly why: EngineEnd };

const QUESTIONS = 64;

export const NO_TURNS: Turns = {
  now: null,
  front: null,
  back: null,
  allowed: QUESTIONS,
  framed: false,
};

export function tagOf(out: Outgoing): EngineTag {
  if (out.kind !== 'event') return out.kind;
  return out.event.type === 'key' ? out.event.id : out.event.type;
}

/** Milliseconds for the answer, counted from when the message is written. */
export function limitOf(out: Outgoing): 1000 | 3000 {
  return out.kind === 'event' || out.kind === 'file' ? 1000 : 3000;
}

const give = (t: Turns, out: Outgoing): Turns => ({ ...t, now: { out } });

const queued = (t: Turns, out: Outgoing): Turns =>
  t.now === null ? give(t, out) : { ...t, back: { out, rest: t.back } };

function reversed(link: Link | null): Link | null {
  let result: Link | null = null;
  for (let l = link; l !== null; l = l.rest) result = { out: l.out, rest: result };
  return result;
}

function next(t: Turns): Turns {
  const turned = t.front === null ? { front: reversed(t.back), back: null } : t;
  if (turned.front === null) return { ...t, now: null };
  return give({ ...t, front: turned.front.rest, back: turned.back }, turned.front.out);
}

function allowedAfter(t: Turns, out: Outgoing): number {
  if (out.kind !== 'event' && out.kind !== 'folder') return t.allowed;
  return t.now === null ? QUESTIONS : t.allowed + QUESTIONS;
}

/** A message for the child. An event and the folder list bring questions with them. */
export function sent(t: Turns, out: Outgoing): Turns {
  return queued({ ...t, allowed: allowedAfter(t, out) }, out);
}

function questionIndex(body: Buffer, listed: number): number | null {
  let q: unknown;
  try {
    q = JSON.parse(body.toString('utf8'));
  } catch {
    return null;
  }
  if (typeof q !== 'object' || q === null) return null;
  if (!('op' in q) || q.op !== 'read' || !('i' in q)) return null;
  const { i } = q;
  return typeof i === 'number' && Number.isInteger(i) && i >= 0 && i < listed ? i : null;
}

function asked(t: Turns, body: Buffer, listed: number): Turns {
  const left = { ...t, allowed: t.allowed - 1 };
  const index = questionIndex(body, listed);
  return index === null ? left : queued(left, { kind: 'file', index });
}

/**
 * The child said something. A new object in `now` means a message to write. After an `end` verdict
 * the caller stops: the state does not remember that the app ended.
 */
export function heard(
  t: Turns,
  m: FromChild,
  listed: number,
): { readonly turns: Turns; readonly verdict: Verdict } {
  if (t.now === null) return { turns: t, verdict: { kind: 'end', why: 'spoke when nobody asked' } };
  const tag = tagOf(t.now.out);
  switch (m.kind) {
    case 'frame':
      // The child sends the last frame only, so a second one is not from an honest child.
      if (t.framed) return { turns: t, verdict: { kind: 'end', why: 'bad message' } };
      return { turns: { ...t, framed: true }, verdict: { kind: 'frame', body: m.body, tag } };
    case 'question':
      if (t.allowed === 0) return { turns: t, verdict: { kind: 'end', why: 'too many questions' } };
      return { turns: asked(t, m.body, listed), verdict: { kind: 'nothing' } };
    case 'broken':
      return { turns: t, verdict: { kind: 'end', why: 'module error' } };
    case 'done':
      return {
        turns: next({ ...t, framed: false }),
        verdict: { kind: 'done', hadFrame: t.framed, tag },
      };
    default: {
      const never: never = m;
      return never;
    }
  }
}
