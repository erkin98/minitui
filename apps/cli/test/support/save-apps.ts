import { readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { workerData } from 'node:worker_threads';
import { z } from 'zod';
import { createAppStore } from '../../src/apps/store.js';
import { changeOf, newest, type Written } from '../../src/apps/version.js';
import { syncFolder } from '../../src/sync-folder.js';

// Another window, as a thread: it saves at the same moment as a second one, or ends in the middle of a save. Loaded
// through tsx as CommonJS, so nothing here can wait at the top level.

const JobSchema = z.object({
  root: z.string(),
  /** Changes of the app `p`, one after another, or new apps of the same words, all at once. */
  save: z.enum(['changes', 'apps']),
  tag: z.string(),
  count: z.number(),
  /** Ends the thread right after this many flushes of a folder; null: it runs through. */
  endAfter: z.number().nullable(),
  /** All threads begin when this opens. */
  gate: z.instanceof(SharedArrayBuffer),
});
export type Job = z.infer<typeof JobSchema>;

const job = JobSchema.parse(workerData);
let flushes = 0;

// Ends with 9, or with 3 when a file got its name before it was finished: one that was finished first still has its
// temporary name beside its own at this moment.
function flush(folder: string): void {
  syncFolder(folder);
  flushes += 1;
  if (flushes !== job.endAfter) return;
  const links = readdirSync(folder)
    .filter((file) => file.startsWith('.tmp-'))
    .map((file) => statSync(join(folder, file)).nlink);
  const isApp = dirname(folder) === job.root;
  process.exit(isApp && !(links.length === 1 && links[0] === 2) ? 3 : 9);
}

const store = createAppStore({ root: job.root, hideKey: (text) => text, syncFolder: flush });
const written = (code: string): Written => ({
  code,
  guessed: 'g',
  prompt: 'PROMPT-sized.md',
  promptHash: 'h',
  model: 'm',
  folder: null,
});

async function saveChanges(): Promise<void> {
  const opened = await store.open('p');
  if (opened.kind !== 'open') throw new Error(`p is ${opened.kind}`);
  let { app } = opened;
  for (let i = 0; i < job.count; i += 1) {
    const line = `${job.tag}${String(i)}`;
    const change = changeOf({ app, at: newest(app).v, notBuilt: [], line });
    const kept = await store.change({ app, change, written: written(line) });
    if (kept.kind !== 'kept') throw new Error(kept.why);
    app = kept.app;
  }
}

async function saveApps(): Promise<void> {
  const codes = Array.from({ length: job.count }, (_, i) => `${job.tag}${String(i)}`);
  const all = await Promise.all(
    codes.map((code) => store.keep({ problem: 'same words', written: written(code) })),
  );
  for (const kept of all) if (kept.kind !== 'kept') throw new Error(kept.why);
}

Atomics.wait(new Int32Array(job.gate), 0, 0);
void (job.save === 'changes' ? saveChanges() : saveApps());
