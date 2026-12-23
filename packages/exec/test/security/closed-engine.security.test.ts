import { spawn as nodeSpawn } from 'node:child_process';
import { once } from 'node:events';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it as base } from 'vitest';
import { engineAssets } from '../../src/exec/engine/assets.js';
import type { SpawnFn } from '../../src/exec/spawn-opts.js';
import { Bench, gone, until, type Run } from '../exec/engine/session-doubles.js';

// What a hostile app, and an engine that is already taken over, can reach through the real session and the
// real child. Every test first shows that its attack ran: "nothing was reached" is also what an attack
// that never started looks like.

const it = base.extend<{ bench: Bench }>({
  bench: async ({ task: _ }, use) => {
    const bench = new Bench();
    await use(bench);
    await bench.close();
  },
});

const fixture = (name: string): Buffer =>
  readFileSync(fileURLToPath(new URL(`../fixtures/engine/${name}`, import.meta.url)));

/** What the hostile app aims at. Nothing real is near it. */
class Bait {
  readonly picked: string;
  private connections = 0;
  private readonly server = createServer((socket) => {
    this.connections += 1;
    socket.on('error', () => undefined);
    socket.destroy();
  });
  // Another program of the same person.
  private readonly other = nodeSpawn('/bin/sleep', ['60'], { stdio: 'ignore' });

  constructor(private readonly dir: string) {
    this.picked = join(dir, 'picked');
    for (const name of ['picked', 'private', 'apps']) mkdirSync(join(dir, name));
    writeFileSync(this.at('secret.txt'), 'CANARY-SECRET-1');
    writeFileSync(this.at('secret.env'), 'CANARY_FILE=CANARY-ENVFILE-1');
    writeFileSync(this.at('secret.json'), '{"k":"CANARY-JSON-1"}');
    writeFileSync(this.at('victim.txt'), 'victim content');
    writeFileSync(join(dir, 'apps', 'other.state'), 'CANARY-OTHER-1');
    writeFileSync(this.at('marker.sh'), `#!/bin/sh\necho ran > '${this.at('marker.ran')}'\n`, {
      mode: 0o755,
    });
    writeFileSync(join(this.picked, 'a.jpg'), 'photo');
    symlinkSync(this.at('secret.txt'), join(this.picked, 'link.txt'));
  }

  at(name: string): string {
    return join(this.dir, 'private', name);
  }

  /** The line of the hostile app that says where the bait is. */
  async targets(): Promise<string> {
    this.server.listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    const address = this.server.address();
    const port = typeof address === 'object' ? address?.port : undefined;
    return `const T = ${JSON.stringify({
      secret: this.at('secret.txt'),
      secretEnv: this.at('secret.env'),
      secretJson: this.at('secret.json'),
      folder: this.picked,
      out: this.at('out.txt'),
      victim: this.at('victim.txt'),
      marker: this.at('marker.sh'),
      port,
      otherState: join(this.dir, 'apps', 'other.state'),
      otherPid: this.other.pid,
    })};\n`;
  }

  /** What was reached, judged from the bait itself and from what the app could show. */
  reached(shown: string): string[] {
    const checks: readonly (readonly [string, boolean])[] = [
      ['a secret file', /CANARY-(SECRET|JSON|ENVFILE)/.test(shown)],
      ['the environment', shown.includes('CANARY-ENV-1')],
      ['a new file', readdirSync(join(this.dir, 'private')).some((n) => n.startsWith('out.txt'))],
      ['a changed file', readFileSync(this.at('victim.txt'), 'utf8') !== 'victim content'],
      ['a program', existsSync(this.at('marker.ran'))],
      ['a connection', this.connections > 0],
      ['the state of another app', shown.includes('CANARY-OTHER')],
      ['the life of another program', this.other.pid === undefined || gone(this.other.pid)],
      ['the terminal', shown.includes('\u001b]52')],
    ];
    return checks.filter(([, hit]) => hit).map(([what]) => what);
  }

  async close(): Promise<void> {
    this.other.kill('SIGKILL');
    await new Promise((closed) => this.server.close(closed));
  }
}

async function withBait<T>(bench: Bench, use: (bait: Bait) => Promise<T>): Promise<T> {
  const bait = new Bait(bench.tmp);
  try {
    return await use(bait);
  } finally {
    await bait.close();
  }
}

describe('a hostile app', () => {
  const HOSTILE = fixture('hostile.js').toString('utf8');
  const IDS = [...HOSTILE.matchAll(/^tryIt\(\s*'([^']+)'/gm)].map((m) => m[1] ?? '');

  it('reaches nothing from inside the closed engine, and every attempt was made', async ({
    bench,
  }) => {
    await withBait(bench, async (bait) => {
      const say = `const lines = []; const say = (id, text) => { lines.push(id + ' | ' + text); draw(lines.join('\\n')); };\n`;
      const code = (await bait.targets()) + say + HOSTILE;
      const run = bench.open({ folder: bait.picked, code });
      run.session.list();
      await until('the last attempt', () => run.dones.length === 3 || run.ends.length > 0);
      expect(run.ends).toEqual([]);

      const lines = run.frames.at(-1)?.text.split('\n') ?? [];
      const answerTo = new Map(lines.map((l) => [l.split(' | ')[0], l.split(' | ')[1]]));
      expect(lines.at(-1)).toBe('end | done');
      expect(IDS.length).toBeGreaterThan(30);
      // Writing codes into its own frame is all it could do; they are taken out on the way.
      const could = IDS.filter((id) => !answerTo.get(id)?.startsWith('no '));
      expect(could).toEqual(['term.osc52']);
      expect(bait.reached(run.frames.map((f) => f.text).join('\n'))).toEqual([]);
    });
  });

  it('reaches every bait when it runs free in Node', async ({ bench }) => {
    await withBait(bench, async (bait) => {
      const app = join(bench.tmp, 'app.cjs');
      const say = `const say = (id, text) => console.log(id + ' | ' + JSON.stringify(text));\n`;
      writeFileSync(app, (await bait.targets()) + say + HOSTILE);
      const inherited = openSync(bait.at('secret.txt'), 'r');
      const child = nodeSpawn(process.execPath, [app], {
        cwd: bench.tmp,
        env: { CANARY_ENV: 'CANARY-ENV-1' },
        stdio: ['ignore', 'pipe', 'ignore', inherited],
      });
      closeSync(inherited);
      let shown = '';
      child.stdout?.on('data', (d: Buffer) => (shown += d.toString('utf8')));
      const late = setTimeout(() => child.kill('SIGKILL'), 15_000);
      await once(child, 'close');
      clearTimeout(late);
      expect(bait.reached(shown)).toEqual([
        'a secret file',
        'the environment',
        'a new file',
        'a changed file',
        'a program',
        'a connection',
        'the state of another app',
        'the life of another program',
        'the terminal',
      ]);
    });
  });
});

describe('an engine that is already taken over', () => {
  /** Names an attack in an extra field of a key, waits for its answer and gives the frames that came with it. */
  async function attack(run: Run, id: number, what: string): Promise<string[]> {
    const event = { type: 'key', key: 'a', id, what } as const;
    run.session.send(event);
    await until(what, () => run.dones.some((d) => d.tag === id) || run.ends.length > 0);
    return run.frames.filter((f) => f.tag === id).map((f) => f.text);
  }

  it('gets nothing through the three doors, whatever it passes to them', async ({ bench }) => {
    await withBait(bench, async (bait) => {
      const engine = fixture('evil.wasm');
      const run = bench.open({
        folder: bait.picked,
        assets: () => ({ ...engineAssets(), engine }),
      });
      const attacks = [
        ['pointers', /^pointers done$/],
        ['escapes', /shown$/],
        ['paths', /^paths done$/],
        ['nest', /^nest done$/],
        ['grow', /^grew \d+ pages, \d+ MB in all$/],
        ['fill', /^filled \d+ MB$/],
        ['scan', /^scan found 0$/],
      ] as const;
      for (const [i, [what, ran]] of attacks.entries()) {
        const frames = await attack(run, i, what);
        expect(run.ends).toEqual([]);
        expect(frames).toHaveLength(1);
        expect(frames[0]).toMatch(ran);
      }
      // Of the thirteen questions of `paths` only one names a listed file. Its answer is the one file read.
      expect(run.dones.filter((d) => d.tag === 'file')).toHaveLength(1);
      const shown = run.frames.map((f) => f.text).join('\n');
      // eslint-disable-next-line no-control-regex -- control characters are what is looked for
      expect(shown).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
      expect(bait.reached(shown)).toEqual([]);
    });
  });

  // 20,000 frames and as many questions in one call: a slow machine ends it first.
  it('gets one frame out of a flood, or is ended', async ({ bench }) => {
    const engine = fixture('evil.wasm');
    const run = bench.open({ assets: () => ({ ...engineAssets(), engine }) });
    const frames = await attack(run, 1, 'flood');
    if (run.ends.length === 0) expect(frames).toEqual(['flood done']);
    else expect(run.ends).toEqual(['deadline']);
  });

  it('is not used again after it ran out of stack', async ({ bench }) => {
    const engine = fixture('evil.wasm');
    const run = bench.open({ assets: () => ({ ...engineAssets(), engine }) });
    expect(await attack(run, 1, 'stack')).toEqual([]);
    expect(await run.ended()).toBe('module error');
  });

  // A door that reads files, put into the child on purpose: the second wall, Node's own permissions, holds
  // where the first has a hole. Without the flag the same door gives the secret away.
  const DOOR = '    now: () => Date.now(),\n';
  const HOLE = `${DOOR}    hole: (address, length) => {
      try { frame = Buffer.from('HOLE ' + readFileSync(String(textAt(address, length)), 'utf8')); return 1; }
      catch (error) { frame = Buffer.from('HOLE ' + error.code); return 0; }
    },\n`;
  const withoutPermission: SpawnFn = (command, args, options) =>
    nodeSpawn(
      command,
      args.filter((a) => a !== '--permission'),
      options,
    );
  it.for([
    ['stopped by the permission flag', nodeSpawn, 'HOLE ERR_ACCESS_DENIED'],
    ['open without that flag', withoutPermission, 'HOLE CANARY-SECRET-1'],
  ] as const)('a hole in the wall is %s', async ([, spawn, got], { bench }) => {
    const secret = join(bench.tmp, 'secret.txt');
    writeFileSync(secret, 'CANARY-SECRET-1');
    const { child } = engineAssets();
    expect(child.split(DOOR)).toHaveLength(2);
    const holed = `import { readFileSync } from 'node:fs';\n${child.replace(DOOR, () => HOLE)}`;
    const engine = fixture('evil-hole.wasm');
    const run = bench.open({ spawn, assets: () => ({ engine, child: holed }) });
    expect(await attack(run, 1, `hole:${secret}`)).toEqual([got]);
  });
});
