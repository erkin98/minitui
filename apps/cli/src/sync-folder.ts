import { closeSync, constants, fsyncSync, openSync } from 'node:fs';

/**
 * Puts the names in a folder on the disk: a new file is there for good only when its folder is too. Not every folder
 * can be opened or put there (on Windows none can), and what was written into it is written by now, so one that
 * cannot is no error: only a power loss soon after could still lose the file.
 */
export function syncFolder(folder: string): void {
  try {
    const handle = openSync(folder, constants.O_RDONLY);
    try {
      fsyncSync(handle);
    } finally {
      closeSync(handle);
    }
  } catch {
    // see above
  }
}
