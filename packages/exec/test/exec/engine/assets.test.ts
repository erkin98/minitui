import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { engineAssets, readEngineAssets } from '../../../src/exec/engine/assets.js';

let root = '';
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'engine-assets-')));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Writes both files into a folder; the text says which folder they came from. */
const plant = (folder: string, mark: string): void => {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'engine.wasm'), `${mark} engine`);
  writeFileSync(join(folder, 'child.mjs'), `${mark} child`);
};
/** The address of a module at this path, as Node gives it in import.meta.url. */
const moduleAt = (...path: string[]): string => pathToFileURL(join(root, ...path)).href;
const marksFrom = (from: string): string[] => {
  const { engine, child } = readEngineAssets(from);
  return [engine.toString('utf8'), child];
};

describe('the closed engine: where its two files come from', () => {
  it('running from the source, reads the committed files', () => {
    const committed = (name: string): Buffer =>
      readFileSync(fileURLToPath(new URL(`../../../engine/${name}`, import.meta.url)));
    const { engine, child } = readEngineAssets();
    expect(engine.equals(committed('engine.wasm'))).toBe(true);
    expect(child).toBe(committed('child.mjs').toString('utf8'));
  });

  it('reads them once and keeps them', () => {
    expect(engineAssets() === engineAssets()).toBe(true);
  });

  it('running from the built package, reads the files beside the module', () => {
    plant(join(root, 'dist'), 'built');
    expect(marksFrom(moduleAt('dist', 'index.js'))).toEqual(['built engine', 'built child']);
  });

  it('running from a source tree elsewhere, reads that tree and not the current folder', () => {
    plant(join(root, 'exec', 'engine'), 'source');
    expect(marksFrom(moduleAt('exec', 'src', 'exec', 'engine', 'assets.ts'))).toEqual([
      'source engine',
      'source child',
    ]);
  });

  // Three folders up from an installed dist/index.js is node_modules, where any package named
  // "engine" would sit, and in a program's own dist it is the folder above the person's project.
  it.each([
    ['an installed package', ['node_modules', '@minitui', 'exec'], ['node_modules', 'engine']],
    ['a copy in a project', ['a', 'project', 'exec'], ['a', 'engine']],
    ['the package itself', ['exec'], ['exec', 'engine']],
  ])('%s with its files missing never takes them from a folder near it', (_, home, near) => {
    plant(join(root, ...near), 'planted');
    mkdirSync(join(root, ...home, 'dist'), { recursive: true });
    expect(() => readEngineAssets(moduleAt(...home, 'dist', 'index.js'))).toThrow(
      /installation is broken/,
    );
  });

  it('never takes them from the current folder', () => {
    const before = process.cwd();
    plant(join(root, 'project'), 'planted');
    plant(join(root, 'project', 'engine'), 'planted');
    mkdirSync(join(root, 'dist'));
    try {
      process.chdir(join(root, 'project'));
      expect(() => readEngineAssets(moduleAt('dist', 'index.js'))).toThrow(
        /installation is broken/,
      );
    } finally {
      process.chdir(before);
    }
  });

  it.each(['engine.wasm', 'child.mjs'])('names %s when it is missing', (name) => {
    plant(join(root, 'dist'), 'built');
    rmSync(join(root, 'dist', name));
    expect(() => readEngineAssets(moduleAt('dist', 'index.js'))).toThrow(
      `the minitui installation is broken: ${join(root, 'dist', name)} is missing or empty`,
    );
  });

  it.each(['engine.wasm', 'child.mjs'])('an empty %s is as bad as a missing one', (name) => {
    plant(join(root, 'dist'), 'built');
    writeFileSync(join(root, 'dist', name), '');
    expect(() => readEngineAssets(moduleAt('dist', 'index.js'))).toThrow(
      `the minitui installation is broken: ${join(root, 'dist', name)} is missing or empty`,
    );
  });

  it('another fault is passed on as it is', () => {
    plant(join(root, 'dist'), 'built');
    rmSync(join(root, 'dist', 'child.mjs'));
    mkdirSync(join(root, 'dist', 'child.mjs'));
    expect(() => readEngineAssets(moduleAt('dist', 'index.js'))).toThrow(/EISDIR/);
  });

  it.each(['with space', 'a#b', '100%', 'a%41b', 'məşğul 日本', 'q?v=1', "it's"])(
    'reads from a folder named %s',
    (name) => {
      plant(join(root, name, 'dist'), 'built');
      expect(marksFrom(moduleAt(name, 'dist', 'index.js'))).toEqual([
        'built engine',
        'built child',
      ]);
    },
  );

  it('reads through a linked package folder, under the name of the link too', () => {
    plant(join(root, 'store', 'exec', 'dist'), 'built');
    mkdirSync(join(root, 'node_modules', '@minitui'), { recursive: true });
    symlinkSync(join(root, 'store', 'exec'), join(root, 'node_modules', '@minitui', 'exec'), 'dir');
    expect(marksFrom(moduleAt('node_modules', '@minitui', 'exec', 'dist', 'index.js'))).toEqual([
      'built engine',
      'built child',
    ]);
  });
});
