// Compiled by scripts/check-type-fixtures.mjs, never run. The names of the person's files never reach the
// model: the kinds of files in a folder come from a closed list, so a name in their place must not compile.
import type { FolderShape } from '@minitui/types';

export const types: FolderShape['types'] = {
  jpg: 3,
  // expect-error: a file name is not a kind of file
  'IMG_1.jpg': 1,
};
