import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { verifyChecksum } from '../../../../../scripts/grammar-checksum.mjs';

const at = (name: string): string =>
  fileURLToPath(new URL(`../../../engine/${name}`, import.meta.url));
const manifest: Record<string, string> = JSON.parse(readFileSync(at('checksums.json'), 'utf8'));

// The part of WebAssembly this file uses; the types this repository compiles against have none.
interface Memory {
  readonly buffer: ArrayBuffer;
  grow(pages: number): number;
}
declare const WebAssembly: {
  readonly Module: {
    new (bytes: Uint8Array): object;
    imports(module: object): readonly { readonly module: string; readonly name: string }[];
  };
  readonly Instance: new (
    module: object,
    imports: object,
  ) => { readonly exports: { readonly memory: Memory } };
};
const importsOf = (bytes: Uint8Array): string[] =>
  WebAssembly.Module.imports(new WebAssembly.Module(bytes))
    .map((i) => `${i.module}.${i.name}`)
    .sort();
const DOORS = ['door.ask', 'door.draw', 'door.now'];

describe('the closed engine: the committed files', () => {
  it('the manifest pins the child, the module and everything it is built from', () => {
    expect(Object.keys(manifest).sort()).toEqual([
      'build.sh',
      'child.mjs',
      'engine.wasm',
      'glue.c',
      'vendor/quickjs-amalgam.c',
      'vendor/quickjs.h',
    ]);
  });

  // CI has no zig, so it cannot rebuild the module. A changed source without a new hash reds here.
  it.each(Object.entries(manifest))('%s matches its pinned hash', (name, hash) => {
    expect(verifyChecksum(at(name), hash)).toBe(true);
  });

  it.each(Object.entries(manifest))('one changed byte in %s fails the check', (name, hash) => {
    const dir = mkdtempSync(join(tmpdir(), 'engine-'));
    try {
      const bytes = readFileSync(at(name));
      const last = bytes.length - 1;
      bytes[last] = (bytes[last] ?? 0) ^ 0xff;
      writeFileSync(join(dir, 'copy'), bytes);
      expect(verifyChecksum(join(dir, 'copy'), hash)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // It travels to Node as one argument, and systems limit how long one may be.
  it('the child is at most 16 KB', () => {
    expect(statSync(at('child.mjs')).size).toBeLessThanOrEqual(16 * 1024);
  });

  it('the module imports the three doors and nothing else', () => {
    expect(importsOf(new Uint8Array(readFileSync(at('engine.wasm'))))).toEqual(DOORS);
  });

  it('the module can never hold more than 64 MB', () => {
    const module = new WebAssembly.Module(new Uint8Array(readFileSync(at('engine.wasm'))));
    const none = (): number => 0;
    const { memory } = new WebAssembly.Instance(module, {
      door: { draw: none, ask: none, now: none },
    }).exports;
    const PAGE = 65_536;
    const left = (64 * 2 ** 20 - memory.buffer.byteLength) / PAGE;
    expect(() => memory.grow(left + 1)).toThrow(RangeError);
    memory.grow(left);
    expect(memory.buffer.byteLength).toBe(64 * 2 ** 20);
  });

  it('the package ships the notices of the software in the module', () => {
    const manifest: { files: string[] } = JSON.parse(readFileSync(at('../package.json'), 'utf8'));
    expect(manifest.files).toEqual(['dist', 'THIRD_PARTY_NOTICES.md']);
    expect(readFileSync(at('../THIRD_PARTY_NOTICES.md'), 'utf8')).toContain('quickjs-ng 0.18.0');
  });

  it('a module with a fourth import is told apart', () => {
    const name = (s: string): number[] => [s.length, ...Buffer.from(s)];
    const doors = ['ask', 'draw', 'now', 'open'].flatMap((d) => [
      ...name('door'),
      ...name(d),
      0,
      0,
    ]);
    const bytes = new Uint8Array([
      ...[0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00], // the header
      ...[0x01, 0x04, 0x01, 0x60, 0x00, 0x00], // one type: no arguments, no result
      ...[0x02, doors.length + 1, 0x04, ...doors], // four imported functions
    ]);
    expect(importsOf(bytes)).toEqual([...DOORS.slice(0, 3), 'door.open']);
    expect(importsOf(bytes)).not.toEqual(DOORS);
  });
});
