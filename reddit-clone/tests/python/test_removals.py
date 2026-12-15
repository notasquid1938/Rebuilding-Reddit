import importlib.util
import os

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
spec = importlib.util.spec_from_file_location('removals', os.path.join(ROOT, 'scripts', 'removals.py'))
removals = importlib.util.module_from_spec(spec)
spec.loader.exec_module(removals)


def test_reads_site_and_reddit_links():
    parse = removals.parse_link
    assert parse('https://redditrebuilt.com/Thread/14PSZF9') == ('post', '14pszf9')
    assert parse('https://redditrebuilt.com/Thread/14pszf9#t1_jqjq11n') == ('comment', 'jqjq11n')
    assert parse('https://redditrebuilt.com/User/Away_Grape9893') == ('user', 'away_grape9893')
    assert parse('https://www.reddit.com/r/pics/comments/abc12/some_title/') == ('post', 'abc12')
    assert parse('https://old.reddit.com/r/pics/comments/abc12/some_title/def34/') == ('comment', 'def34')
    assert parse('https://www.reddit.com/u/Someone') == ('user', 'someone')
    assert parse('https://redd.it/abc12') == ('post', 'abc12')
    assert parse('https://redditrebuilt.com/r/pics') is None
    assert parse('https://example.com/Thread/abc12') is None


def test_collects_links_from_csv_lines_once_each():
    lines = [
        'url,type,reddit_id\n',
        'https://redditrebuilt.com/Thread/aa1,post,aa1\n',
        'https://redditrebuilt.com/Thread/aa1#t1_bb2,comment,"snippet, with https://example.com/x"\n',
        'https://redditrebuilt.com/Thread/aa1\n',
    ]
    found, skipped = removals.collect(lines)
    assert sorted(found) == [('comment', 'bb2'), ('post', 'aa1')]
    assert skipped == ['https://example.com/x']


def test_sql_adds_or_restores_rows():
    items = {('post', 'aa1'): 'x', ('user', "o'brien"): 'y'}
    add = removals.sql(items, 'req 1')
    assert "('post', 'aa1', 'req 1')" in add and "('user', 'o''brien', 'req 1')" in add
    assert 'ON CONFLICT (kind, id) DO NOTHING' in add
    restore = removals.sql(items, None, restore=True)
    assert "DELETE FROM removed_content WHERE (kind, id) IN (('post', 'aa1'), ('user', 'o''brien'));" in restore
