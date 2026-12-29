import { describe, expect, it } from 'vitest';
import { kindOf, shapeOf } from '../../src/folder/shape.js';

const file = (name: string, time = 0, size = 1) => ({ name, size, time });

describe('kindOf', () => {
  it.each([
    ['a.jpg', 'jpg'],
    ['a.JPEG', 'jpg'],
    ['x.htm', 'html'],
    ['a.b.tar', 'tar'],
    ['.hidden.csv', 'csv'],
  ])('%s is %s', (name, kind) => {
    expect(kindOf(name)).toBe(kind);
  });

  // An ending can be anything the person typed, so only one of the closed list is ever told.
  it.each([
    'noext',
    '.csv',
    'a.',
    'Pay 2025.müller',
    'q.__proto__',
    'b.constructor',
    'c.other name',
    'd.csv\n',
    '',
  ])('%j is other', (name) => {
    expect(kindOf(name)).toBe('other');
  });
});

describe('shapeOf', () => {
  it('counts the kinds, adds the sizes and takes the first and the last month', () => {
    const files = [
      file('b.csv', Date.UTC(2025, 2, 31, 23, 59), 10),
      file('a.CSV', Date.UTC(2024, 11, 1), 5),
      file('x.müller', Date.UTC(2025, 0, 15), 7),
    ];
    expect(shapeOf(files)).toEqual({
      types: { csv: 2, other: 1 },
      oldest: '2024-12',
      newest: '2025-03',
      bytes: 22,
    });
  });

  // The tests run in UTC, where a month of the person's own clock would look the same.
  it('the month is that of UTC, wherever the person is', () => {
    const before = process.env.TZ;
    process.env.TZ = 'Pacific/Kiritimati'; // 14 hours ahead
    try {
      const time = Date.UTC(2025, 0, 31, 23);
      expect(new Date(time).getMonth()).toBe(1);
      expect(shapeOf([file('a.txt', time)])).toMatchObject({
        oldest: '2025-01',
        newest: '2025-01',
      });
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it('an empty folder has no kinds and no months', () => {
    expect(shapeOf([])).toEqual({ types: {}, oldest: null, newest: null, bytes: 0 });
  });

  it('a file dated in no year of four digits counts, and its month does not', () => {
    const odd = [2.6e14, -6.3e13, 9e15, Number.NaN].map((time) => file('a.txt', time));
    expect(shapeOf(odd)).toEqual({ types: { txt: 4 }, oldest: null, newest: null, bytes: 4 });
    expect(shapeOf([...odd, file('b.txt', Date.UTC(2025, 5, 1))])).toMatchObject({
      oldest: '2025-06',
      newest: '2025-06',
    });
  });
});
