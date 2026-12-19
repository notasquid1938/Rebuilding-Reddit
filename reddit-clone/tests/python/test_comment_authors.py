"""
comment_authors.py against the loaded test database (tests/run-integration.sh
runs it once after loading the fixtures).
"""
import datetime
import os
import subprocess
import sys

import pytest

from dump_loader import connect

pytestmark = pytest.mark.integration

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))


@pytest.fixture(scope='module')
def db():
    conn = connect()
    conn.autocommit = True
    yield conn.cursor()
    conn.close()


def run(**env_overrides):
    env = dict(os.environ, **env_overrides)
    return subprocess.run([sys.executable, '-u', os.path.join(ROOT, 'comment_authors.py')],
                          env=env, capture_output=True, text=True, check=True, timeout=120).stdout


def expected_lists(db):
    """{(author, month): comment ids newest first}, straight from the comment tables."""
    db.execute(r"SELECT relname FROM pg_class WHERE relkind = 'r' AND relname ~ '^rc_\d{4}_\d{2}$'")
    lists = {}
    for (table,) in db.fetchall():
        db.execute(f"SELECT author, month_number(to_date(substr('{table}', 4), 'YYYY_MM')), id FROM {table} "
                   "WHERE is_account(author) ORDER BY created_utc DESC")
        for author, month, comment_id in db.fetchall():
            lists.setdefault((author, month), []).append(comment_id)
    return lists


def indexed_lists(db):
    """The same, read back through comment_authors' row locations."""
    db.execute('SELECT author, month, comments, tids::text[] FROM comment_authors')
    lists = {}
    for author, month, comments, tids in db.fetchall():
        year, mon = 2005 + month // 12, month % 12 + 1
        table = f'rc_{year}_{mon:02d}'
        ids = []
        for tid in tids:
            db.execute(f'SELECT id, author FROM {table} WHERE ctid = %s::tid', (tid,))
            comment_id, row_author = db.fetchone()
            assert row_author == author
            ids.append(comment_id)
        assert comments == len(ids)
        lists[(author, month)] = ids
    return lists


def usable_months(db):
    """Months the website would use (lib/userComments.js indexedMonths)."""
    db.execute("""SELECT b.table_name FROM comment_author_builds b
                    JOIN pg_class c ON c.relname = b.table_name AND c.relnamespace = 'public'::regnamespace
                   WHERE b.filenode = pg_relation_filenode(c.oid)
                     AND EXISTS (SELECT 1 FROM pg_inherits i JOIN pg_class p ON p.oid = i.inhrelid
                                  WHERE i.inhparent = 'comment_authors'::regclass
                                    AND p.relname = 'comment_authors_y' || substr(b.table_name, 4, 4))
                   ORDER BY 1""")
    return [r[0] for r in db.fetchall()]


def test_lists_every_accounts_comments_newest_first(db):
    expected = expected_lists(db)
    assert indexed_lists(db) == expected
    # Across two months, and newest first although stored the other way round
    assert expected[('carol', 12)] == ['m003', 'm002']
    assert expected[('carol', 11)] == ['k001']
    assert not any(author == '[deleted]' for author, _ in expected)


def test_each_year_is_indexed_and_attached(db):
    assert usable_months(db) == ['rc_2005_12', 'rc_2006_01']
    db.execute("""SELECT p.relname FROM pg_inherits i JOIN pg_class p ON p.oid = i.inhrelid
                   WHERE i.inhparent = 'comment_authors'::regclass ORDER BY 1""")
    assert [r[0] for r in db.fetchall()] == ['comment_authors_y2005', 'comment_authors_y2006']
    db.execute("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'comment_authors_y2006'")
    indexes = dict(db.fetchall())
    assert set(indexes) == {'comment_authors_y2006_author', 'comment_authors_y2006_month'}
    assert 'INCLUDE (comments)' in indexes['comment_authors_y2006_author']
    assert 'USING brin (month)' in indexes['comment_authors_y2006_month']
    db.execute("SELECT authors, comments FROM comment_author_builds WHERE table_name = 'rc_2006_01'")
    assert db.fetchone() == (4, 5)


def test_rerun_is_a_no_op():
    assert 'up to date' in run()


def test_a_rewritten_month_is_left_out_until_rebuilt(db):
    db.execute('VACUUM FULL rc_2006_01')
    assert usable_months(db) == ['rc_2005_12']
    output = run()
    assert '1 month(s) to build' in output
    assert usable_months(db) == ['rc_2005_12', 'rc_2006_01']
    db.execute('SELECT author, month, count(*) FROM comment_authors GROUP BY 1, 2 HAVING count(*) > 1')
    assert db.fetchall() == []
    assert indexed_lists(db) == expected_lists(db)


def test_a_year_table_from_before_the_month_index_gets_one(db):
    db.execute('DROP INDEX comment_authors_y2006_month')
    db.execute('VACUUM FULL rc_2006_01')
    run()
    db.execute("SELECT to_regclass('comment_authors_y2006_month') IS NOT NULL")
    assert db.fetchone() == (True,)
    assert indexed_lists(db) == expected_lists(db)


def test_waits_out_quiet_hours(db):
    db.execute("DELETE FROM comment_author_builds WHERE table_name = 'rc_2005_12'")
    hour = datetime.datetime.now().hour
    try:
        with pytest.raises(subprocess.TimeoutExpired) as waited:
            subprocess.run([sys.executable, '-u', os.path.join(ROOT, 'comment_authors.py')],
                           env=dict(os.environ, LOADER_QUIET_HOURS=f'{hour}-{(hour + 1) % 24}'),
                           capture_output=True, text=True, timeout=10)
        output = waited.value.stdout
        output = output.decode() if isinstance(output, bytes) else output or ''
        assert 'rc_2005_12] quiet hours: waiting' in output
    finally:
        run()
    assert usable_months(db) == ['rc_2005_12', 'rc_2006_01']
    assert indexed_lists(db) == expected_lists(db)
