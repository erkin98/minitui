import type { ErrorName, FolderShape, Size } from '@minitui/types';
import type { FileLines } from './file-lines.js';
import type { PROMPT_NAME } from './prompt.js';

/** A folder the person picked, and what they said to showing the model the first lines of one file in it. */
export interface PickedFolder {
  readonly shape: FolderShape;
  readonly lines: FileLines | 'said no' | 'not asked';
}

interface Asked {
  /** The person's own words. */
  readonly problem: string;
  readonly folder: PickedFolder | null;
  /** The area the app starts in. */
  readonly size: Size;
}

/** What the model is asked for: a new app, or a change to the one it wrote. */
export type WriteRequest =
  | (Asked & { readonly kind: 'build' })
  | (Asked & {
      readonly kind: 'change';
      readonly code: string;
      /** What the person asked for earlier and the code already does, oldest first. */
      readonly done: readonly string[];
      /** What the code does not do yet, oldest first. */
      readonly want: readonly [string, ...string[]];
      /** The error the app stopped with on the person's own folder. */
      readonly realError: ErrorName | null;
    });

/** A reply that did not work, and why: with it, the same request is a repair. */
export interface FailedReply {
  readonly reply: string;
  /** Goes to the model as it is written here, less the person's own key: never a name of a file, nor its text. */
  readonly failure: string;
}

/** What is kept with an app about how it was written. */
export interface WriteFacts {
  readonly prompt: typeof PROMPT_NAME;
  readonly promptHash: string;
  readonly model: string;
}

/**
 * What one call to the model gave. `code` and `reply` are the model's own text, raw: they can hold escape codes, and
 * are never drawn or logged as they are. `guessed` and `why` have their
 * escape codes removed and the person's own key hidden, and can still hold line breaks or a mark that turns the
 * reading direction: the screen that puts one on a row sees to that. `usd` is what the call counts as spent, as it
 * stands in the store. When the store itself fails half way, the two can differ: the store may then count a call
 * that was not made, or already hold its real cost. Neither way counts less than this call cost. A try that was lost
 * and that the SDK sent again is not counted on its own.
 */
export type WriteResult =
  | ({
      readonly kind: 'code';
      readonly code: string;
      readonly guessed: string;
      readonly reply: string;
      readonly usd: number;
    } & WriteFacts)
  /** The model has a question for the person before it can write. */
  | {
      readonly kind: 'needs-folder' | 'needs-lines';
      readonly reply: string;
      readonly usd: number;
    }
  /** The model answered, and there is no app in the answer. */
  | {
      readonly kind: 'unusable';
      readonly why: string;
      readonly reply: string;
      readonly usd: number;
    }
  /** There is no answer. */
  | { readonly kind: 'refused'; readonly why: string; readonly usd: number };

/**
 * Asks the model once. It never rejects for a request of this type: every way a call can end is a result. A request
 * read back from a file goes through a schema first.
 */
export type WriteApp = (args: {
  readonly request: WriteRequest;
  readonly repair: FailedReply | null;
  readonly signal: AbortSignal;
}) => Promise<WriteResult>;

/** Money set aside for one call. */
export interface Held {
  /** Everything counted as spent so far, this hold included. */
  readonly total: number;
  /** Puts what the call really cost in the place of what was held. */
  settle(paid: number): Promise<void>;
}

/**
 * Where minitui keeps what was spent. The most a call can cost is written down before the call: minitui can be
 * closed in the middle of one, and what is not written by then is never counted. Both promises must come to an end:
 * a call waits for them, and Esc does not reach a store.
 */
export interface SpendStore {
  hold(usd: number): Promise<Held>;
}

/** US dollars for a million tokens. */
export interface ModelPrice {
  readonly input: number;
  readonly output: number;
}
