import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import Markdown from './Markdown';
import SubredditIcon from './SubredditIcon';
import { VoteButtons } from './PostActions';
import { decodeEntities, fullDate, monthLabel, timeAgo } from '@/lib/format';
import styles from '@/styles/UserComments.module.css';

// Pages already loaded survive client-side navigation, so "back" from a
// thread doesn't start the list over
const listCache = new Map();

const UserComment = ({ comment }) => {
  const thread = comment.post ? `/Thread/${comment.post.id}` : null;
  return (
    <article className={styles.comment}>
      <div className={styles.context}>
        {comment.subreddit && (
          <Link href={`/r/${comment.subreddit}`} className={styles.community}>
            <SubredditIcon name={comment.subreddit} size={20} />
            <span>r/{comment.subreddit}</span>
          </Link>
        )}
        {thread && (
          <>
            <span className={styles.dot}>•</span>
            <Link href={thread} className={styles.threadTitle}>
              {comment.post.title ? decodeEntities(comment.post.title) : 'View thread'}
            </Link>
          </>
        )}
      </div>
      <div className={styles.meta}>
        <span className={styles.author}>{comment.author}</span>
        {comment.post?.author && comment.post.author === comment.author && <span className={styles.op}>OP</span>}
        <span>commented</span>
        <time title={fullDate(comment.created_utc)} suppressHydrationWarning>
          {timeAgo(comment.created_utc)}
        </time>
      </div>
      <Markdown className={styles.body}>{comment.body}</Markdown>
      <div className={styles.actions}>
        <VoteButtons score={comment.score} size="sm" />
        {thread && (
          <Link href={`${thread}#t1_${comment.id}`} className={styles.open}>
            Open in thread
          </Link>
        )}
      </div>
    </article>
  );
};

// A user's comments, newest first, 25 at a time from /api/UserComments
const UserComments = ({ name }) => {
  const [state, setState] = useState(
    () => listCache.get(name) || { comments: [], page: 0, hasMore: true, total: null, coverage: null }
  );
  const [status, setStatus] = useState(state.page ? 'ready' : 'loading'); // loading | ready | error
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    listCache.set(name, state);
  }, [name, state]);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const params = new URLSearchParams({ name, page: String(state.page + 1) });
      const response = await fetch(`/api/UserComments?${params}`);
      if (!response.ok) throw new Error();
      const data = await response.json();
      setState((prev) => {
        const seen = new Set(prev.comments.map((c) => c.id));
        return {
          comments: [...prev.comments, ...data.comments.filter((c) => !seen.has(c.id))],
          page: prev.page + 1,
          hasMore: data.hasMore,
          total: data.total,
          coverage: data.coverage,
        };
      });
      setStatus('ready');
    } catch {
      setStatus('error');
    } finally {
      setBusy(false);
    }
  }, [name, state.page]);

  useEffect(() => {
    if (state.page === 0) load();
    // Only the first page loads by itself
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name]);

  const { comments, hasMore, total, coverage } = state;
  const partial = coverage && coverage.indexedMonths < coverage.commentMonths;

  return (
    <section aria-label={`Comments by u/${name}`}>
      {partial && (
        <p className={styles.note}>
          {coverage.since
            ? `Comments are still being indexed: this list covers ${monthLabel(coverage.since)} onward so far, so some of u/${name}'s older comments may not show yet.`
            : `Comments are still being indexed, so some of u/${name}'s comments may not show yet.`}
        </p>
      )}
      {total > 0 && (
        <p className={styles.count}>
          {total.toLocaleString('en-US')} archived comment{total === 1 ? '' : 's'}, newest first
        </p>
      )}

      {comments.map((comment) => (
        <UserComment key={comment.id} comment={comment} />
      ))}

      {status === 'loading' && <div className={styles.placeholder}>Loading comments…</div>}

      {status === 'ready' && comments.length === 0 && !hasMore && (
        <div className={styles.emptyState}>
          <p className={styles.emptyTitle}>No archived comments</p>
          <p>
            {coverage?.indexedMonths
              ? `u/${name} has no comments in the archive${partial ? ' indexed so far' : ''}.`
              : 'Comments haven’t been indexed by author yet.'}
          </p>
        </div>
      )}

      {status === 'error' && (
        <div className={styles.placeholder}>
          Comments couldn&apos;t be loaded right now.{' '}
          <button type="button" className={styles.more} onClick={load} disabled={busy}>
            Try again
          </button>
        </div>
      )}

      {status === 'ready' && hasMore && (
        <button type="button" className={styles.more} onClick={load} disabled={busy}>
          {busy ? 'Loading…' : 'View more comments'}
        </button>
      )}
    </section>
  );
};

export default UserComments;
