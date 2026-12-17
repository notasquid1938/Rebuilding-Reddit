// A user's comments, newest first, for the Comments tab of user pages. The
// comment tables can't be searched by author; comment_authors
// (scripts/site_tables.sql, built by comment_authors.py) lists where each
// author's comments sit in each month's table, so a page reads one row per
// month it spans and then each comment it shows directly.
import connectToDatabase from '@/db';
import { queryCache } from '@/lib/cache';
import { getRemovals, isCommentRemoved, isPostRemoved } from '@/lib/removals';
import {
  BusyError,
  createGate,
  getCommentTables,
  hasTable,
  monthFromNumber,
  normalizeComment,
  postsByIds,
  selectColumns,
  timedQuery,
} from '@/lib/submissions';

export const USER_COMMENTS_PAGE_SIZE = 25;
const HOUR = 60 * 60 * 1000;
const MONTHS_CACHE_MS = 5 * 60 * 1000;

const COLUMNS = [
  'id', 'parent_id', 'link_id', 'author', 'body', 'subreddit', 'distinguished', 'stickied', 'author_flair_text',
  { name: 'score', sql: (t) => (t.columns.has('score') ? '"score"' : 'NULL::numeric') },
  { name: 'created_utc', sql: (t) => (t.columns.has('created_utc') ? '"created_utc"' : 'NULL::numeric') },
  { name: 'controversiality', sql: (t) => (t.columns.has('controversiality') ? '"controversiality"' : 'NULL::numeric') },
];

// Profile lookups read the archive disk; a few at a time, so crawlers walking
// profiles can't crowd out thread pages
const gate = createGate(2, 3000, 'Too many profile comment lookups');

// The months whose index is usable: built from the month table's current
// file (a reloaded or rewritten month waits for a rebuild) and in a year
// that's attached to comment_authors. Map of month number -> table.
let monthsCache = { time: 0, value: null };
export async function indexedMonths() {
  if (monthsCache.value && Date.now() - monthsCache.time < MONTHS_CACHE_MS) return monthsCache.value;
  let value = { months: new Map(), commentMonths: 0, since: null };
  if ((await hasTable('comment_authors')) && (await hasTable('comment_author_builds'))) {
    const db = await connectToDatabase();
    const { rows } = await db.query(
      `SELECT b.month, b.table_name
         FROM comment_author_builds b
         JOIN pg_class c ON c.relname = b.table_name AND c.relnamespace = 'public'::regnamespace
        WHERE b.filenode = pg_relation_filenode(c.oid)
          AND EXISTS (SELECT 1 FROM pg_inherits i JOIN pg_class p ON p.oid = i.inhrelid
                       WHERE i.inhparent = 'comment_authors'::regclass
                         AND p.relname = 'comment_authors_y' || substr(b.table_name, 4, 4))`
    );
    const all = await getCommentTables();
    const tables = new Map(all.map((t) => [t.name, t]));
    for (const row of rows) {
      const table = tables.get(row.table_name);
      if (table) value.months.set(Number(row.month), table);
    }
    value.commentMonths = tables.size;
    // The build goes newest first: how far back it's complete
    const usable = new Set([...value.months.values()].map((t) => t.name));
    for (const t of [...all].sort((a, b) => b.month.localeCompare(a.month))) {
      if (!usable.has(t.name)) break;
      value.since = t.month;
    }
  }
  monthsCache = { time: Date.now(), value };
  return value;
}

// The 1-based array slices of each month's list that make up a page, given
// the author's months newest first ({ month, comments })
export function pageSlices(months, offset, limit) {
  const slices = [];
  let skip = offset;
  let wanted = limit;
  for (const { month, comments } of months) {
    if (wanted <= 0) break;
    if (skip >= comments) {
      skip -= comments;
      continue;
    }
    const take = Math.min(wanted, comments - skip);
    slices.push({ month, from: skip + 1, to: skip + take });
    wanted -= take;
    skip = 0;
  }
  return slices;
}

// Months (newest first) and comment counts for an author, from the index
async function authorCommentMonths(author, usable) {
  const { rows } = await timedQuery('SELECT month, comments FROM comment_authors WHERE author = $1', [author], 15000);
  return rows
    .map((r) => ({ month: Number(r.month), comments: Number(r.comments) }))
    .filter((r) => usable.has(r.month))
    .sort((a, b) => b.month - a.month);
}

const linkId = (value) => (typeof value === 'string' && value.startsWith('t3_') ? value.slice(3) : null);

// The threads a page of comments belongs to, by post id: post_id_ranges
// names the month each id falls in, so each is one indexed read
async function threadsFor(ids) {
  if (ids.length === 0 || !(await hasTable('post_id_ranges'))) return new Map();
  const values = ids.map((id) => parseInt(id, 36)).filter(Number.isSafeInteger);
  const { rows } = await timedQuery(
    `SELECT DISTINCT r.table_name, v.id
       FROM unnest($1::bigint[]) AS v(id)
       JOIN post_id_ranges r ON v.id BETWEEN r.id_min AND r.id_max`,
    [values],
    15000
  );
  const entries = rows.map((r) => ({ month: r.table_name.slice(3).replace('_', '-'), id: Number(r.id).toString(36) }));
  const posts = await postsByIds(entries);
  return new Map(posts.map((p) => [p.id, p]));
}

async function loadPage(author, offset, limit) {
  const { months: usable, commentMonths, since } = await indexedMonths();
  // `since`: the oldest month from which on every month is indexed
  const coverage = { indexedMonths: usable.size, commentMonths, since };
  if (usable.size === 0) return { comments: [], total: 0, hasMore: false, coverage };

  const months = await authorCommentMonths(author, usable);
  const total = months.reduce((sum, m) => sum + m.comments, 0);
  const slices = pageSlices(months, offset, limit);
  if (slices.length === 0) return { comments: [], total, hasMore: false, coverage };

  // Where the page's comments are, in order
  const params = [author];
  const parts = slices.map(({ month, from, to }) => {
    params.push(month);
    return `SELECT month, tids[${from}:${to}]::text[] AS tids FROM comment_authors WHERE author = $1 AND month = $${params.length}`;
  });
  const { rows: located } = await timedQuery(parts.join(' UNION ALL '), params, 15000);
  const tidsByMonth = new Map(located.map((r) => [Number(r.month), r.tids]));

  // The comments themselves: one direct read each
  const fetchParams = [];
  const branches = [];
  for (const { month } of slices) {
    const tids = tidsByMonth.get(month);
    if (!tids?.length) continue;
    const table = usable.get(month);
    fetchParams.push(tids);
    branches.push(
      `SELECT ${selectColumns(table, COLUMNS)}, ${month}::int AS month, ctid::text AS tid
         FROM "${table.name}" WHERE ctid = ANY($${fetchParams.length}::text[]::tid[])`
    );
  }
  const { rows } = branches.length ? await timedQuery(branches.join(' UNION ALL '), fetchParams, 15000) : { rows: [] };
  const byTid = new Map(rows.map((r) => [`${r.month}:${r.tid}`, r]));

  const ordered = [];
  for (const { month } of slices) {
    for (const tid of tidsByMonth.get(month) || []) {
      const row = byTid.get(`${month}:${tid}`);
      // A comment that isn't the author's means the month's table moved
      // under the index; it's left out until the month is rebuilt
      if (row && row.author === author) ordered.push({ row, month });
    }
  }

  const removals = await getRemovals();
  const threads = await threadsFor([...new Set(ordered.map(({ row }) => linkId(row.link_id)).filter(Boolean))]);
  const comments = [];
  for (const { row, month } of ordered) {
    const comment = normalizeComment(row);
    const postId = linkId(row.link_id);
    const post = postId ? threads.get(postId) : null;
    if (isCommentRemoved(removals, comment) || (post && isPostRemoved(removals, post))) continue;
    if (postId && removals.posts.has(postId.toLowerCase())) continue;
    comments.push({
      ...comment,
      month: monthFromNumber(month),
      subreddit: row.subreddit && row.subreddit !== 'None' ? row.subreddit : post?.subreddit || null,
      post: postId
        ? { id: postId, title: post?.title || null, over_18: Boolean(post?.over_18), author: post?.author || null }
        : null,
    });
  }
  return { comments, total, hasMore: offset + limit < total, coverage };
}

// One page of an author's comments: { comments, total, hasMore, coverage }.
// Throws BusyError when too many are being looked up at once.
export function getUserComments(author, page = 1, limit = USER_COMMENTS_PAGE_SIZE) {
  const offset = (Math.max(1, page) - 1) * limit;
  return queryCache.cached(`user-comments:${author}:${offset}:${limit}`, HOUR, () =>
    gate.run(() => loadPage(author, offset, limit))
  );
}

export { BusyError };
