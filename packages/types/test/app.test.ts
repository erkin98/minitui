import { describe, it, expect } from 'vitest';
import { ERROR_NAMES, ErrorNameSchema, FILE_KINDS, FileKindSchema } from '../src/index.js';

describe('the name of an error an app stopped with', () => {
  it('is kept when it is one of the known names', () => {
    const names =
      'Error TypeError RangeError ReferenceError SyntaxError EvalError URIError InternalError AggregateError';
    expect(ERROR_NAMES.join(' ')).toBe(names);
    for (const name of names.split(' ')) expect(ErrorNameSchema.parse(name)).toBe(name);
  });

  it('is read as Error when it is anything else, since an app can put a file name there', () => {
    for (const other of ['IMG_1.jpg', '', 'typeerror', 7, null, undefined]) {
      expect(ErrorNameSchema.parse(other)).toBe('Error');
    }
  });
});

describe('the kind of a file', () => {
  it('is one of a closed list, with a last one for everything else', () => {
    expect(FileKindSchema.safeParse('jpg').success).toBe(true);
    expect(FileKindSchema.safeParse('IMG_1.jpg').success).toBe(false);
    expect(FILE_KINDS.join(' ')).toBe(
      'jpg png gif heic webp mp4 mov mkv webm avi mp3 wav flac m4a pdf txt md csv json docx xlsx pptx zip tar gz iso js py html other',
    );
  });
});
