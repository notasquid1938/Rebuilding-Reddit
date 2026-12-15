// Content taken off the site on request. The list lives in removed_content
// (scripts/site_tables.sql, filled by scripts/removals.py); the archive tables
// keep everything and the site simply never shows what's listed:
//   a removed post's thread page answers 410 and drops out of feeds,
//   sitemaps and random picks;
//   a removed comment keeps its place in the thread (so replies stay in
//   context) but loses its author and text;
//   a removed user's page answers 410, and their posts and comments are
//   treated as removed everywhere.
// The list is small, so it's held in memory and re-read every minute: a
// removal takes effect without a deploy.
import connectToDatabase from '@/db';

const REFRESH_MS = 60 * 1000;
export const REMOVED_BODY = '[removed on request]';

const empty = () => ({ posts: new Set(), comments: new Set(), users: new Set() });
let current = empty();
let loadedAt = 0;
let loading = null;

export function removalsFromRows(rows) {
  const list = empty();
  for (const { kind, id } of rows) {
    const key = String(id).toLowerCase();
    if (kind === 'post') list.posts.add(key);
    else if (kind === 'comment') list.comments.add(key);
    else if (kind === 'user') list.users.add(key);
  }
  return list;
}

async function load() {
  const db = await connectToDatabase();
  const { rows: exists } = await db.query(`SELECT to_regclass('public.removed_content') IS NOT NULL AS ok`);
  if (!exists[0]?.ok) return empty();
  const { rows } = await db.query('SELECT kind, id FROM removed_content');
  return removalsFromRows(rows);
}

// The current list. Waits for a re-read once it's a minute old; if that
// fails, keeps the last list (never an empty one) and tries again soon.
export async function getRemovals() {
  if (Date.now() - loadedAt < REFRESH_MS) return current;
  if (!loading) {
    loading = load()
      .then((list) => {
        current = list;
        loadedAt = Date.now();
      })
      .catch((error) => {
        console.error('Error reading removed content:', error.message);
        if (loadedAt) loadedAt = Date.now() - REFRESH_MS + 10000;
        else throw error;
      })
      .finally(() => {
        loading = null;
      });
  }
  await loading;
  return current;
}

const lower = (value) => (typeof value === 'string' ? value.toLowerCase() : '');

export const isUserRemoved = (list, name) => list.users.has(lower(name));

export const isPostRemoved = (list, post) =>
  Boolean(post) && (list.posts.has(lower(post.id)) || isUserRemoved(list, post.author));

export const isCommentRemoved = (list, comment) =>
  list.comments.has(lower(comment.id)) || isUserRemoved(list, comment.author);

// A feed page without removed posts, keeping properties set on the array
// (such as `truncated`). `removed` counts what was left out, so a page short
// for that reason isn't taken for the end of the feed.
export function withoutRemovedPosts(list, posts) {
  if (!Array.isArray(posts)) return posts;
  const kept = posts.filter((post) => !isPostRemoved(list, post));
  if (kept.length === posts.length) return posts;
  return Object.assign(kept, { truncated: posts.truncated, removed: posts.length - kept.length });
}

// A comment tree with removed comments blanked out
export function scrubComments(list, comments) {
  if (!Array.isArray(comments)) return comments;
  return comments.map((comment) => {
    const replies = comment.replies ? scrubComments(list, comment.replies) : comment.replies;
    if (!isCommentRemoved(list, comment)) return replies === comment.replies ? comment : { ...comment, replies };
    return {
      id: comment.id,
      parent_id: comment.parent_id,
      author: '[deleted]',
      body: REMOVED_BODY,
      score: 0,
      created_utc: comment.created_utc,
      distinguished: null,
      stickied: false,
      flair: null,
      controversial: false,
      removed: true,
      ...(replies !== undefined && { replies }),
      ...(comment.more !== undefined && { more: comment.more }),
    };
  });
}
