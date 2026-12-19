"""
Builds comment_authors (scripts/site_tables.sql): for every account and month,
where that month's comments by it sit in rc_YYYY_MM, newest first. User pages
list an author's comments from it.

Each comment month is read once from start to end (the comment tables have no
author index), newest first, and grouped by author into the table of its year,
comment_authors_yYYYY. A year's table is indexed and attached to
comment_authors once its months are all in, and the website only sees attached
years. Months loaded later go straight into their year's table.

A month whose table has been reloaded or rewritten since it was built (its file
changed, see comment_author_builds) has its rows replaced. Every month commits
on its own, so an interrupted build continues where it stopped, and each step
only starts if it ends before quiet hours (quiet_hours.py).

Usage: python3 comment_authors.py [rc_YYYY_MM ...]   (default: every month)
Environment: LOADER_TABLESPACE (where the year tables go), LOADER_QUIET_HOURS,
COMMENT_AUTHORS_MB_PER_SECOND (expected read speed, for the quiet-hours
check; default 40), plus the POSTGRES_* connection variables.
"""
import os
import re
import sys
import time

from psycopg2 import sql

import quiet_hours
from dump_loader import connect, ensure_state_table, tablespace_clause, wait_for_db

MONTH_RE = re.compile(r'^rc_(\d{4})_(\d{2})$')
MB_PER_SECOND = float(os.getenv('COMMENT_AUTHORS_MB_PER_SECOND', '40'))
# Grouping a month sorts it in temp space after reading it
SORT_OVERHEAD = 1.5
LOCK_ID = 4242003


def month_number(table):
    year, month = MONTH_RE.match(table).groups()
    return (int(year) - 2005) * 12 + int(month) - 1


def year_table(year):
    return f'comment_authors_y{year}'


def year_range(year):
    """month_number() bounds of a year: [first, next year's first)."""
    first = (year - 2005) * 12
    return first, first + 12


def minutes_for(size_bytes):
    return size_bytes / (MB_PER_SECOND * 1e6) / 60 * SORT_OVERHEAD + 2


def comment_months(cur):
    """{table: (size in bytes, current file)} for every comment month with an author column."""
    cur.execute(r"""
        SELECT c.relname, pg_relation_size(c.oid), pg_relation_filenode(c.oid)
          FROM pg_class c
         WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND c.relname ~ '^rc_\d{4}_\d{2}$'
           AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'author'
                       AND NOT a.attisdropped)
         ORDER BY c.relname""")
    return {name: (size, filenode) for name, size, filenode in cur.fetchall()}


def builds(cur):
    cur.execute('SELECT table_name, filenode FROM comment_author_builds')
    return dict(cur.fetchall())


def is_attached(cur, table):
    cur.execute("""SELECT 1 FROM pg_inherits WHERE inhparent = 'comment_authors'::regclass
                   AND inhrelid = to_regclass(%s)""", (table,))
    return cur.fetchone() is not None


def ensure_year_table(cur, year):
    table = year_table(year)
    first, end = year_range(year)
    # The CHECK lets ATTACH PARTITION skip scanning the table
    cur.execute(sql.SQL("""CREATE TABLE IF NOT EXISTS {} (
                             LIKE comment_authors,
                             CHECK (month >= {} AND month < {})){}""").format(
        sql.Identifier(table), sql.Literal(first), sql.Literal(end), tablespace_clause()))
    # Months are written one after another, so this small index lets
    # build_month find one month's rows without reading the whole year
    cur.execute(sql.SQL('CREATE INDEX IF NOT EXISTS {} ON {} USING brin (month){}').format(
        sql.Identifier(f'{table}_month'), sql.Identifier(table), tablespace_clause()))
    return table


def has_column(cur, table, column):
    cur.execute("""SELECT 1 FROM pg_attribute WHERE attrelid = %s::regclass AND attname = %s
                   AND NOT attisdropped""", (table, column))
    return cur.fetchone() is not None


def build_month(conn, table):
    """Replaces the month's rows in its year table. One transaction."""
    n = month_number(table)
    year = int(MONTH_RE.match(table).group(1))
    with conn.cursor() as cur:
        target = ensure_year_table(cur, year)
        cur.execute("SET LOCAL work_mem = '1GB'")
        cur.execute('SET LOCAL max_parallel_workers_per_gather = 0')
        cur.execute(sql.SQL('DELETE FROM {} WHERE month = %s').format(sql.Identifier(target)), (n,))
        order = 'created_utc DESC NULLS LAST, ctid DESC' if has_column(cur, table, 'created_utc') else 'ctid DESC'
        cur.execute(sql.SQL("""
            INSERT INTO {target} (author, month, comments, tids)
            SELECT author, %s, count(*), array_agg(ctid ORDER BY {order})
              FROM {source} WHERE is_account(author) GROUP BY author""").format(
            target=sql.Identifier(target), order=sql.SQL(order), source=sql.Identifier(table)), (n,))
        authors = cur.rowcount
        cur.execute(sql.SQL('SELECT coalesce(sum(comments), 0) FROM {} WHERE month = %s').format(
            sql.Identifier(target)), (n,))
        comments = cur.fetchone()[0]
        cur.execute("""INSERT INTO comment_author_builds (table_name, month, filenode, authors, comments)
                       VALUES (%s, %s, pg_relation_filenode(%s::regclass), %s, %s)
                       ON CONFLICT (table_name) DO UPDATE SET filenode = EXCLUDED.filenode,
                         authors = EXCLUDED.authors, comments = EXCLUDED.comments, built_at = now()""",
                    (table, n, table, authors, comments))
    conn.commit()
    return authors, comments


def finish_year(conn, year):
    """Indexes the year's table and attaches it, or, once attached, vacuums it
    so profile lookups stay index-only."""
    table = year_table(year)
    conn.autocommit = True
    try:
        with conn.cursor() as cur:
            attached = is_attached(cur, table)
            if not attached:
                cur.execute("SET maintenance_work_mem = '2GB'")
                cur.execute(sql.SQL('CREATE INDEX IF NOT EXISTS {} ON {} (author, month) INCLUDE (comments){}').format(
                    sql.Identifier(f'{table}_author'), sql.Identifier(table), tablespace_clause()))
            cur.execute(sql.SQL('VACUUM (ANALYZE, PARALLEL 0) {}').format(sql.Identifier(table)))
            if not attached:
                first, end = year_range(year)
                cur.execute(sql.SQL('ALTER TABLE comment_authors ATTACH PARTITION {} FOR VALUES FROM ({}) TO ({})').format(
                    sql.Identifier(table), sql.Literal(first), sql.Literal(end)))
    finally:
        conn.autocommit = False


def pending_months(cur, only=None):
    """Months to (re)build, with their table sizes."""
    months = comment_months(cur)
    built = builds(cur)
    todo = [(t, size) for t, (size, filenode) in months.items() if built.get(t) != filenode]
    if only:
        todo = [(t, size) for t, size in todo if t in only]
    return todo


def main(only=None):
    wait_for_db()
    ensure_state_table()
    conn = connect()
    with conn.cursor() as cur:
        # One build at a time
        cur.execute('SELECT pg_try_advisory_lock(%s)', (LOCK_ID,))
        if not cur.fetchone()[0]:
            print('[comment_authors] another build is running', flush=True)
            return
        todo = pending_months(cur, only)
    conn.commit()
    if not todo:
        print('[comment_authors] up to date', flush=True)
        return
    total = sum(size for _, size in todo)
    print(f'[comment_authors] {len(todo)} month(s) to build, {total / 1e9:,.0f} GB to read', flush=True)

    years = {}
    for table, size in todo:
        years.setdefault(int(MONTH_RE.match(table).group(1)), []).append((table, size))
    # Newest first: until the build is done, a profile's list is right from
    # its latest comment back to wherever the build has reached
    for year, months in sorted(years.items(), reverse=True):
        for table, size in sorted(months, reverse=True):
            quiet_hours.wait(table, minutes_for(size))
            started = time.time()
            authors, comments = build_month(conn, table)
            print(f'[comment_authors] {table}: {comments:,} comments by {authors:,} accounts '
                  f'in {(time.time() - started) / 60:.1f} min', flush=True)
        # Indexing reads the year's table once; it's a fraction of the months' size
        with conn.cursor() as cur:
            cur.execute('SELECT pg_total_relation_size(%s::regclass)', (year_table(year),))
            size = cur.fetchone()[0]
        conn.commit()
        quiet_hours.wait(year_table(year), minutes_for(size * 3))
        started = time.time()
        finish_year(conn, year)
        print(f'[comment_authors] {year_table(year)} ready ({size / 1e9:,.1f} GB) '
              f'in {(time.time() - started) / 60:.1f} min', flush=True)
    conn.close()


if __name__ == '__main__':
    main(set(sys.argv[1:]) or None)
