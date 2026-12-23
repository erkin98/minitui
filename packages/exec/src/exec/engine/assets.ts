// The two files the closed engine is started from, read once.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MinituiError } from '../../errors.js';

export interface EngineAssets {
  /** The WebAssembly module, sent to the child as bytes. */
  readonly engine: Buffer;
  /** The child's own program, passed to Node as text. */
  readonly child: string;
}

/** This file, when it runs from the source. The built package holds no such path. */
const SOURCE = '/src/exec/engine/assets.ts';

/**
 * The build puts both files beside the module; the source keeps them in the package's engine folder.
 * The layout decides, and a missing file is never looked for anywhere else: seen from the built
 * module, the source's relative path leaves the package and ends in the person's own node_modules
 * or project, and what lies there would run as the child.
 */
const folderOf = (module: string): URL =>
  new URL(new URL(module).pathname.endsWith(SOURCE) ? '../../../engine/' : './', module);

function read(name: string, folder: URL): Buffer {
  const path = fileURLToPath(new URL(name, folder));
  const broken = `the minitui installation is broken: ${path} is missing or empty`;
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (cause) {
    // Any other fault, such as no file handles left, is not the installation's.
    if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') {
      throw new MinituiError(broken, { cause });
    }
    throw cause;
  }
  // Node runs an empty program without a word, and an app would end for no visible reason.
  if (bytes.length === 0) throw new MinituiError(broken);
  return bytes;
}

/** Reads both files again at every call. `module` is the address of the module that asks. */
export function readEngineAssets(module: string = import.meta.url): EngineAssets {
  const folder = folderOf(module);
  return {
    engine: read('engine.wasm', folder),
    child: read('child.mjs', folder).toString('utf8'),
  };
}

let kept: EngineAssets | undefined;

/** One read for the whole process. A read that fails is not kept. */
export const engineAssets = (): EngineAssets => (kept ??= readEngineAssets());
