import { randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, readdir, rm, rmdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { syncFolder } from '../sync-folder.js';
import {
  FIRST,
  FirstVersionSchema,
  LaterVersionSchema,
  isName,
  nameOf,
  newest,
  type Change,
  type FirstVersion,
  type KeptApp,
  type LaterVersion,
  type Version,
  type VersionNo,
  type Written,
} from './version.js';

// The kept apps on the disk: a folder for each app, two files for each version. A file is whole or absent and is
// never written again. A version exists once its vN.json does. Not exported from the package.

export type Kept =
  | { readonly kind: 'kept'; readonly app: KeptApp }
  | { readonly kind: 'not-kept'; readonly why: string };
export type Opened =
  | { readonly kind: 'open'; readonly app: KeptApp; readonly at: VersionNo; readonly code: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'broken'; readonly why: string };
export interface Listed {
  /** The one that was changed last comes first. */
  readonly apps: readonly KeptApp[];
  /** `name` is null when the folder's name cannot be shown; such an app cannot be opened. */
  readonly broken: readonly { readonly name: string | null; readonly why: string }[];
}
/** `keep`, `change` and `open` never reject; `list` does when the folder of all apps cannot be read. */
export interface AppStore {
  keep(args: { readonly problem: string; readonly written: Written }): Promise<Kept>;
  change(args: {
    readonly app: KeptApp;
    readonly change: Change;
    readonly written: Written;
  }): Promise<Kept>;
  /** The newest version, or the one asked for. */
  open(name: string, at?: VersionNo): Promise<Opened>;
  list(): Promise<Listed>;
}

/** A reason in minitui's own words: never a path, nor anything out of a file. */
class Reason extends Error {}
const codeOf = (error: unknown): unknown =>
  error instanceof Error && 'code' in error ? error.code : undefined;
function whyOf(error: unknown): string {
  if (error instanceof Reason) return error.message;
  const code = codeOf(error);
  return typeof code === 'string' ? code : 'an unknown error';
}

/** False when it fails with one of these codes, separated by blanks. */
async function unless(codes: string, run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (error) {
    const code = codeOf(error);
    if (typeof code === 'string' && codes.split(' ').includes(code)) return false;
    throw error;
  }
}

const FACTS = /^v([1-9]\d{0,8})\.json$/;

async function readText(dir: string, file: string): Promise<string> {
  try {
    return await readFile(join(dir, file), 'utf8');
  } catch (error) {
    throw new Reason(`${file} ${codeOf(error) === 'ENOENT' ? 'is missing' : 'cannot be read'}`);
  }
}

async function readVersion<V extends Version>(
  dir: string,
  v: number,
  schema: { safeParse(value: unknown): { data?: V | undefined } },
): Promise<V> {
  const text = await readText(dir, `v${v}.json`);
  let json: unknown;
  try {
    json = JSON.parse(text.trim()); // an editor can have put a mark at the start
  } catch {
    json = undefined;
  }
  const { data } = schema.safeParse(json);
  if (data?.v !== v) throw new Reason(`v${v}.json is damaged`);
  return data;
}

async function readApp(root: string, name: string): Promise<KeptApp | null> {
  const dir = join(root, name);
  const numbers = new Set<number>();
  let files: readonly string[] = [];
  if (!(await unless('ENOENT ENOTDIR ENAMETOOLONG', async () => (files = await readdir(dir)))))
    return null;
  for (const file of files) {
    const v = FACTS.exec(file)?.[1];
    if (v !== undefined) numbers.add(Number(v));
  }
  if (numbers.size === 0) return null;
  numbers.delete(FIRST);
  const later: LaterVersion[] = [];
  // Asked for by name: a listing made while another window saves can hold a version and not its parent.
  for (const v of numbers) {
    const version = await readVersion(dir, v, LaterVersionSchema);
    later.push(version);
    if (version.from !== FIRST) numbers.add(version.from);
  }
  const first = await readVersion(dir, FIRST, FirstVersionSchema);
  return { name, versions: [first, ...later.sort((a, b) => a.v - b.v)] };
}

/** The apps minitui kept. Everything it reads goes through a schema; what a change needs is checked before it writes. */
export function createAppStore(deps: {
  readonly root: string;
  /** Takes the person's own key out of what is stored. */
  readonly hideKey: (text: string) => string;
  readonly syncFolder?: ((folder: string) => void) | undefined;
  readonly now?: (() => Date) | undefined;
}): AppStore {
  const { root, hideKey, now = () => new Date() } = deps;
  const sync = deps.syncFolder ?? syncFolder;

  // False when the name is taken.
  async function put(dir: string, file: string, text: string): Promise<boolean> {
    const temporary = join(dir, `.tmp-${randomUUID()}`);
    try {
      const handle = await open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(text);
        await handle.sync();
      } finally {
        await handle.close();
      }
      // A network disk can link a file and still say that the name was taken; then it has two names.
      const made =
        (await unless('EEXIST', () => link(temporary, join(dir, file)))) ||
        (await stat(temporary)).nlink > 1;
      if (made) sync(dir);
      return made;
    } finally {
      await rm(temporary, { force: true }).catch(() => {}); // it harms nothing where it is
    }
  }

  async function putVersion(
    dir: string,
    start: number,
    code: string,
    facts: Omit<FirstVersion, 'v'> | Omit<LaterVersion, 'v'>,
  ): Promise<number> {
    for (let v = start; ; v += 1) {
      if (!(await put(dir, `v${v}.js`, code))) continue;
      if (await put(dir, `v${v}.json`, `${JSON.stringify({ v, ...facts }, null, 2)}\n`)) return v;
    }
  }

  async function newFolder(problem: string): Promise<string> {
    await mkdir(root, { recursive: true, mode: 0o700 });
    sync(dirname(root));
    const words = nameOf(problem);
    let name = words;
    for (
      let n = 2;
      !(await unless('EEXIST', () => mkdir(join(root, name), { mode: 0o700 })));
      n += 1
    ) {
      name = `${words}-${n}`;
    }
    sync(root);
    return name;
  }

  const factsOf = ({ guessed, prompt, promptHash, model, folder }: Written) => ({
    guessed: hideKey(guessed),
    prompt,
    promptHash,
    model,
    folder,
    date: now().toISOString(),
  });

  const save = async (run: () => Promise<KeptApp>): Promise<Kept> => {
    try {
      return { kind: 'kept', app: await run() };
    } catch (error) {
      return { kind: 'not-kept', why: whyOf(error) };
    }
  };

  const keep: AppStore['keep'] = ({ problem, written }) =>
    save(async () => {
      const first = FirstVersionSchema.safeParse({
        v: FIRST,
        problem: hideKey(problem),
        ...factsOf(written),
      }).data;
      if (first === undefined) throw new Reason('something a version needs is empty');
      const { v: _, ...facts } = first;
      const name = await newFolder(first.problem);
      const dir = join(root, name);
      try {
        const v = await putVersion(dir, FIRST, written.code, facts);
        if (v !== FIRST) throw new Reason('its new folder was not empty');
      } catch (error) {
        await rmdir(dir).catch(() => {}); // only an empty one goes
        throw error;
      }
      return { name, versions: [first] };
    });

  const change: AppStore['change'] = ({ app, change: { from, want }, written }) =>
    save(async () => {
      // The folder can have been changed by hand since the app was opened, or belong to another app by now.
      const onDisk = await readApp(root, app.name);
      const isThere = (known: Version) =>
        onDisk?.versions.some((version) => isDeepStrictEqual(version, known));
      if (onDisk === null || !app.versions.every(isThere)) {
        throw new Reason('its folder was changed since it was opened');
      }
      if (!onDisk.versions.some((version) => version.v === from)) {
        throw new Reason('the version it starts from is missing');
      }
      const start = newest(onDisk).v + 1;
      const later = LaterVersionSchema.safeParse({
        v: start,
        from,
        lines: want.map(hideKey),
        ...factsOf(written),
      }).data;
      if (later === undefined) throw new Reason('something a version needs is empty');
      const { v: _, ...facts } = later;
      const v = await putVersion(join(root, app.name), start, written.code, facts);
      const [first, ...rest] = onDisk.versions;
      return {
        name: app.name,
        versions: [first, ...rest, LaterVersionSchema.parse({ v, ...facts })],
      };
    });

  return {
    keep,
    change,
    open: async (name, at) => {
      if (!isName(name)) return { kind: 'none' };
      try {
        const app = await readApp(root, name);
        const version = app?.versions.find(({ v }) => v === (at ?? newest(app).v));
        if (!app || !version) return { kind: 'none' };
        return {
          kind: 'open',
          app,
          at: version.v,
          code: await readText(join(root, name), `v${version.v}.js`),
        };
      } catch (error) {
        return { kind: 'broken', why: whyOf(error) };
      }
    },
    list: async () => {
      const apps: KeptApp[] = [];
      const broken: { name: string | null; why: string }[] = [];
      let names: readonly string[] = [];
      await unless('ENOENT', async () => (names = await readdir(root)));
      for (const name of names.filter((folder) => !folder.startsWith('.'))) {
        const shown = isName(name) ? name : null;
        try {
          const app = await readApp(root, name);
          if (app === null) continue;
          if (shown === null) throw new Reason('its folder has a name minitui cannot use');
          apps.push(app);
        } catch (error) {
          broken.push({ name: shown, why: whyOf(error) });
        }
      }
      const age = (a: KeptApp, b: KeptApp) => newest(b).date.localeCompare(newest(a).date);
      return { apps: apps.sort(age), broken };
    },
  };
}
