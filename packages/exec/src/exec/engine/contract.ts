// What a caller of the closed engine sees: one function, three callbacks. A generated app runs in
// its own process, inside a WebAssembly module that imports only draw, ask and now.

export type EngineEvent =
  | { readonly type: 'size'; readonly cols: number; readonly rows: number }
  | { readonly type: 'key'; readonly key: string; readonly id: number }
  | { readonly type: 'tick' };

/** What a frame or a finished message belongs to. A number is the id of a key. */
export type EngineTag = 'module' | 'load' | 'folder' | 'file' | 'size' | 'tick' | number;

export type EngineEnd =
  | 'deadline'
  | 'too much output'
  | 'module error'
  | 'child ended'
  | 'stopped'
  | 'bad message'
  | 'spoke when nobody asked'
  | 'too many questions';

export interface EngineSession {
  /**
   * Events wait here, without a limit, until the app has answered what came before. Send no tick while one
   * is unanswered, or a slow app falls further and further behind.
   */
  send(e: EngineEvent): void;
  /** Sends the picked folder's list to the app. */
  list(): void;
  end(): void;
}

export interface EngineCallbacks {
  /**
   * Text, line breaks and `ESC[…m` styles. A frame may end with a style still on, hidden text included:
   * reset the style after each row, before anything of your own.
   *
   * An app that throws while it loads or in its handler is told by a frame that begins with `app error: `,
   * followed by the error's text, and by nothing else: `onDone` comes as after any other turn. The app chose the
   * words after the prefix, and it can draw such a frame itself. Nothing tells of a rejected promise that nobody
   * handles (an async handler that throws), of an error in a queued job, or of a thrown value that cannot be
   * turned into text.
   */
  onFrame(text: string, tag: EngineTag): void;
  onDone(hadFrame: boolean, tag: EngineTag): void;
  /**
   * Called once, after the process is gone. Nothing is called after it. An end before `onDone(_, 'module')`
   * is never the app's doing: none of its code has run.
   */
  onEnd(why: EngineEnd): void;
}

export type StartApp = (
  args: { readonly code: string; readonly folder: string | null },
  cb: EngineCallbacks,
) => EngineSession;
