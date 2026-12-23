import { describe, it, expect, expectTypeOf } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildSpawnOptions,
  scrubEnv,
  assertValidCwd,
  type EngineStdio,
} from '../../src/exec/spawn-opts.js';

const ENGINE: EngineStdio = ['pipe', 'pipe', 'ignore'];
type Env = NodeJS.ProcessEnv;
type Accepts<Args> = Args extends Parameters<typeof buildSpawnOptions>[0] ? true : false;

describe('spawn-opts', () => {
  it('scrubEnv drops injection vectors and returns a new object', () => {
    const input = {
      PATH: '/usr/bin',
      LD_PRELOAD: '/evil.so',
      DYLD_INSERT_LIBRARIES: '/x',
      HOME: '/home/u',
    };
    const out = scrubEnv(input);
    expect(out).not.toBe(input);
    expect(out.LD_PRELOAD).toBeUndefined();
    expect(out.DYLD_INSERT_LIBRARIES).toBeUndefined();
    expect(out.PATH).toBe('/usr/bin');
    expect(out.HOME).toBe('/home/u');
    expect(input.LD_PRELOAD).toBe('/evil.so'); // input not mutated
  });

  it('buildSpawnOptions pins windowsHide, shell:false, own-process-group detach and a piped stdio', () => {
    const dir = mkdtempSync(join(tmpdir(), 'minitui-spawn-'));
    try {
      const opts = buildSpawnOptions({ cwd: dir, env: { PATH: '/usr/bin', LD_PRELOAD: '/evil' } });
      expect(opts.windowsHide).toBe(true);
      expect(opts.shell).toBe(false);
      expect(opts.detached).toBe(true); // own group -> abort kills the TREE
      expect(opts.cwd).toBe(dir);
      expect(opts.stdio).toEqual(['ignore', 'pipe', 'pipe']);
      expect(opts.env.LD_PRELOAD).toBeUndefined();
      // without an env the host's is taken, through the same scrub
      expect(buildSpawnOptions({ cwd: dir }).env).toEqual(scrubEnv(process.env));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the engine is written to and read from, and its stderr is dropped', () => {
    const opts = buildSpawnOptions({ cwd: tmpdir(), env: {}, stdio: ENGINE });
    expect(opts.stdio).toEqual(['pipe', 'pipe', 'ignore']);
  });

  it.each([
    ['a gated command', (cwd: string) => buildSpawnOptions({ cwd, env: { LD_PRELOAD: '/x' } })],
    [
      'the engine',
      (cwd: string) => buildSpawnOptions({ cwd, env: { LD_PRELOAD: '/x' }, stdio: ENGINE }),
    ],
  ])('%s: no shell, own group, hidden window, scrubbed env, checked folder', (_, build) => {
    expect(build(tmpdir())).toMatchObject({
      cwd: tmpdir(),
      shell: false,
      detached: true,
      windowsHide: true,
      env: {},
    });
    expect(build(tmpdir()).env).toEqual({});
    expect(() => build('relative/dir')).toThrow(/absolute/i);
    expect(() => build('/no/such/minitui/dir/xyz')).toThrow(/exist/i);
  });

  it('an empty env stays empty, down to a real child', async () => {
    // The control: the host has something to fall back to.
    expect(Object.keys(scrubEnv(process.env))).toContain('PATH');
    const opts = buildSpawnOptions({ cwd: tmpdir(), env: {}, stdio: ENGINE });
    expect(opts.env).toEqual({});
    const child = spawn(
      process.execPath,
      ['-e', 'process.stdout.write(JSON.stringify(process.env))'],
      opts,
    );
    try {
      let said = '';
      child.stdout?.on('data', (bytes: Buffer) => (said += bytes.toString('utf8')));
      await once(child, 'close');
      const seen: Record<string, string> = JSON.parse(said);
      // macOS puts one name of its own into every process.
      expect(Object.keys(seen).filter((name) => name !== '__CF_USER_TEXT_ENCODING')).toEqual([]);
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('nothing else compiles', () => {
    expectTypeOf<Accepts<{ cwd: string; env: Env }>>().toEqualTypeOf<true>();
    expectTypeOf<Accepts<{ cwd: string; env: Env; stdio: EngineStdio }>>().toEqualTypeOf<true>();
    // A third combination of pipes.
    expectTypeOf<
      Accepts<{ cwd: string; env: Env; stdio: ['pipe', 'pipe', 'pipe'] }>
    >().toEqualTypeOf<false>();
    // The engine without an environment: it would get the host's.
    expectTypeOf<Accepts<{ cwd: string; stdio: EngineStdio }>>().toEqualTypeOf<false>();
  });

  it('assertValidCwd throws on a non-absolute, missing or non-directory cwd', () => {
    expect(() => assertValidCwd('relative/dir')).toThrow(/absolute/i);
    expect(() => assertValidCwd('/no/such/minitui/dir/xyz')).toThrow(/exist/i);
    const dir = mkdtempSync(join(tmpdir(), 'minitui-cwd-'));
    try {
      const file = join(dir, 'a-file');
      writeFileSync(file, 'x');
      expect(() => assertValidCwd(file)).toThrow(/not a directory/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
