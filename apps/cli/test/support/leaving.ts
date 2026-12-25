// A program that has everything minitui has when it must leave: ink on the screen, a second listener for the
// signals (the sandbox library adds one), and an action that needs some time to remove its half-written file
// once it is told to stop. `scripts/__tests__/leaving.test.ts` starts it as a process and sends it signals.
//   node --import tsx leaving.ts <folder> <milliseconds the action needs> [crash]
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { render, Text } from 'ink';
import { registerTerminalRestore } from '../../src/boot.js';

const [folder = '', needs = '0', crash] = process.argv.slice(2);
const half = join(folder, 'half');

const term = registerTerminalRestore({ formatCrash: () => 'cleaned' });
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => {});

writeFileSync(half, '');
const screen = render(React.createElement(Text, null, 'on the screen'), {
  exitOnCtrlC: false,
  patchConsole: false,
});
term.onBeforeExit(() => {
  screen.unmount();
  return new Promise<void>((resolve) => {
    setTimeout(() => {
      unlinkSync(half);
      resolve();
    }, Number(needs));
  });
});

// a program with a screen waits for keys; here a timer keeps it alive
setInterval(() => {}, 1000);
writeFileSync(join(folder, 'ready'), '');
if (crash !== undefined) {
  setTimeout(() => {
    throw new Error('a crash with a secret in it');
  }, 50);
}
