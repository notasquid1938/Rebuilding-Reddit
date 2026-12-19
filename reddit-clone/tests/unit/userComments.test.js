import { describe, expect, it } from 'vitest';
import { pageSlices } from '@/lib/userComments';

// An author's months newest first, as comment_authors lists them
const months = [
  { month: 200, comments: 3 },
  { month: 150, comments: 30 },
  { month: 12, comments: 1 },
];

describe('pageSlices', () => {
  it('takes a page from the newest months on', () => {
    expect(pageSlices(months, 0, 25)).toEqual([
      { month: 200, from: 1, to: 3 },
      { month: 150, from: 1, to: 22 },
    ]);
  });

  it('continues where the last page stopped, across months', () => {
    expect(pageSlices(months, 25, 25)).toEqual([
      { month: 150, from: 23, to: 30 },
      { month: 12, from: 1, to: 1 },
    ]);
  });

  it('is empty past the end', () => {
    expect(pageSlices(months, 34, 25)).toEqual([]);
    expect(pageSlices([], 0, 25)).toEqual([]);
  });

  it('starts inside a month when the page begins there', () => {
    expect(pageSlices(months, 4, 2)).toEqual([{ month: 150, from: 2, to: 3 }]);
  });
});
