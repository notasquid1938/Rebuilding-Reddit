import { describe, expect, it } from 'vitest';
import {
  REMOVED_BODY, isCommentRemoved, isPostRemoved, isUserRemoved, removalsFromRows, scrubComments, withoutRemovedPosts,
} from '@/lib/removals';

const list = removalsFromRows([
  { kind: 'post', id: 'P1' },
  { kind: 'comment', id: 'c1' },
  { kind: 'user', id: 'gone_user' },
]);

describe('removal list', () => {
  it('matches ids and user names without regard to case', () => {
    expect(isPostRemoved(list, { id: 'p1', author: 'someone' })).toBe(true);
    expect(isPostRemoved(list, { id: 'p2', author: 'Gone_User' })).toBe(true);
    expect(isPostRemoved(list, { id: 'p2', author: 'someone' })).toBe(false);
    expect(isPostRemoved(list, null)).toBe(false);
    expect(isUserRemoved(list, 'GONE_USER')).toBe(true);
    expect(isCommentRemoved(list, { id: 'C1', author: 'someone' })).toBe(true);
    expect(isCommentRemoved(list, { id: 'c2', author: 'gone_user' })).toBe(true);
    expect(isCommentRemoved(list, { id: 'c2', author: '[deleted]' })).toBe(false);
  });

  it('leaves removed posts out of a feed and keeps what the feed array carries', () => {
    const feed = Object.assign(
      [
        { id: 'p1', author: 'a' },
        { id: 'p2', author: 'a' },
        { id: 'p3', author: 'gone_user' },
      ],
      { truncated: true }
    );
    const kept = withoutRemovedPosts(list, feed);
    expect(kept.map((p) => p.id)).toEqual(['p2']);
    expect(kept.truncated).toBe(true);
    expect(kept.removed).toBe(2);
    const clean = [{ id: 'p2', author: 'a' }];
    expect(withoutRemovedPosts(list, clean)).toBe(clean);
  });

  it('blanks removed comments in place, at any depth, keeping their replies', () => {
    const tree = [
      {
        id: 'c1', parent_id: 't3_p2', author: 'writer', body: 'names someone', score: 40, created_utc: 5,
        flair: 'x', controversial: true,
        replies: [
          { id: 'c2', parent_id: 't1_c1', author: 'other', body: 'a reply', score: 3, created_utc: 6, replies: [] },
          { id: 'c3', parent_id: 't1_c1', author: 'Gone_User', body: 'by them', score: 2, created_utc: 7, more: true },
        ],
      },
    ];
    const [top] = scrubComments(list, tree);
    expect(top).toEqual({
      id: 'c1', parent_id: 't3_p2', author: '[deleted]', body: REMOVED_BODY, score: 0, created_utc: 5,
      distinguished: null, stickied: false, flair: null, controversial: false, removed: true,
      replies: [
        tree[0].replies[0],
        {
          id: 'c3', parent_id: 't1_c1', author: '[deleted]', body: REMOVED_BODY, score: 0, created_utc: 7,
          distinguished: null, stickied: false, flair: null, controversial: false, removed: true, more: true,
        },
      ],
    });
    // The cached original isn't changed
    expect(tree[0].body).toBe('names someone');
  });
});
