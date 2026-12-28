"""scripts/site_requests.py: reading what a request lists, and handling
requests in the test database."""
import importlib.util
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
spec = importlib.util.spec_from_file_location('site_requests', os.path.join(ROOT, 'scripts', 'site_requests.py'))
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)


def test_reads_links_and_usernames_however_they_are_written():
    text = """https://redditrebuilt.com/User/Some-One
u/Other_One
redditrebuilt.com/Thread/1AbC#t1_dEf
www.reddit.com/r/pics/comments/xyz9/title/

u/a1 and /user/b2
"""
    found, unread = tool.read_pages(text)
    assert sorted(found) == [('comment', 'def'), ('post', 'xyz9'), ('user', 'a1'), ('user', 'b2'),
                             ('user', 'other_one'), ('user', 'some-one')]
    assert unread == []


def test_lines_it_cannot_read_are_reported_not_guessed():
    lines = ['my name is foo', 'http://example.com/u/foo', 'https://redditrebuilt.com/r/pics', 'me@reddit.com/u/foo']
    found, unread = tool.read_pages('\n'.join(lines))
    assert found == {}
    assert unread == lines


def test_values_cannot_break_out_of_the_sql():
    nasty = "'; DROP TABLE site_requests; --\n\\! ls"
    assert "'" not in tool.lit(nasty).replace("'hex'", '').replace("'UTF8'", '')[len("convert_from(decode('"):].split("'")[0]
    assert 'DROP' not in tool.lit(nasty) and '\\' not in tool.lit(nasty)
    assert tool.lit(None) == 'NULL'


def test_terminal_escapes_are_not_printed():
    assert tool.clean('a\x1b[2Jb\u202ec\nd') == 'a?[2Jb?c\nd'


@pytest.fixture
def db(monkeypatch):
    from dump_loader import connect
    monkeypatch.setattr(tool, 'PSQL', 'psql')  # run-integration.sh sets PGHOST and so on
    conn = connect()
    conn.autocommit = True
    cur = conn.cursor()
    cur.execute('DELETE FROM site_requests')
    yield cur
    cur.execute("DELETE FROM site_requests; DELETE FROM removed_content WHERE reference LIKE 'REQ-%'")
    conn.close()


def add(cur, **values):
    row = {'kind': 'removal', 'email': 'me@example.com', 'pages': 'u/Handled_User', 'relation': 'own', **values}
    cur.execute(f"INSERT INTO site_requests ({', '.join(row)}) VALUES ({', '.join(['%s'] * len(row))}) RETURNING id",
                list(row.values()))
    return tool.ref(cur.fetchone()[0])


def removed(cur, ref):
    cur.execute('SELECT kind, id FROM removed_content WHERE reference = %s ORDER BY 1, 2', (ref,))
    return cur.fetchall()


@pytest.mark.integration
def test_done_removes_the_pages_and_reopen_puts_them_back(db, capsys):
    ref = add(db, pages='u/Handled_User\nhttps://redditrebuilt.com/Thread/q1')
    tool.main(['done', ref, '--note', "it's fine"])
    assert removed(db, ref) == [('post', 'q1'), ('user', 'handled_user')]
    db.execute('SELECT status, note, handled_at IS NOT NULL FROM site_requests')
    assert db.fetchall() == [('done', "it's fine", True)]
    with pytest.raises(SystemExit, match='already done'):
        tool.main(['done', ref])
    tool.main(['reopen', ref])
    assert '2 pages back' in capsys.readouterr().out
    assert removed(db, ref) == []


@pytest.mark.integration
def test_done_stops_at_lines_it_cannot_read(db):
    ref = add(db, pages='u/Handled_User\nand my other account')
    with pytest.raises(SystemExit, match='and my other account'):
        tool.main(['done', ref])
    assert removed(db, ref) == []
    tool.main(['done', ref, '--skip-unread'])
    assert removed(db, ref) == [('user', 'handled_user')]


@pytest.mark.integration
def test_decline_and_data_requests_remove_nothing(db):
    declined, data = add(db), add(db, kind='data', pages='u/Handled_User', details='r/pics')
    tool.main(['decline', declined, '--note', 'not theirs'])
    tool.main(['done', data])
    assert removed(db, declined) == removed(db, data) == []


@pytest.mark.integration
def test_reply_is_only_sent_when_asked(db, tmp_path, monkeypatch, capsys):
    sent = []

    class Mail(BaseHTTPRequestHandler):
        def do_POST(self):
            sent.append((self.headers['Authorization'], json.loads(self.rfile.read(int(self.headers['Content-Length'])))))
            self.send_response(200)
            self.end_headers()

        def log_message(self, *args):
            pass

    server = HTTPServer(('127.0.0.1', 0), Mail)
    Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv('RESEND_API_URL', f'http://127.0.0.1:{server.server_port}/emails')
    monkeypatch.setenv('RESEND_API_KEY', 'k')
    monkeypatch.setenv('REQUESTS_FROM', 'Site <site@example.com>')
    monkeypatch.setenv('REQUESTS_TO', 'owner@example.com')
    ref, text = add(db), tmp_path / 'reply.txt'
    text.write_text('Done.\n')
    tool.main(['reply', ref, '--file', str(text)])
    assert sent == [] and 'not sent' in capsys.readouterr().out
    tool.main(['reply', ref, '--file', str(text), '--send'])
    assert sent == [('Bearer k', {'from': 'Site <site@example.com>', 'to': ['me@example.com'],
                                  'reply_to': 'owner@example.com',
                                  'subject': f'Removal request {ref} - Reddit Rebuilt', 'text': 'Done.\n'})]
    with pytest.raises(SystemExit, match='already replied'):
        tool.main(['reply', ref, '--file', str(text), '--send'])
    server.shutdown()
    db.execute('SELECT reply, replied_at IS NOT NULL FROM site_requests')
    assert db.fetchall() == [('Done.', True)]


@pytest.mark.integration
def test_import_keeps_the_numbers_and_new_requests_follow_them(db, tmp_path, capsys):
    log = tmp_path / 'requests.jsonl'
    log.write_text(json.dumps({'ref': 'REQ-9001', 'logged': '2026-12-24', 'received': None, 'from': 'a@example.com',
                               'pages': ['https://redditrebuilt.com/User/x1'], 'reason': 'own account'}) + '\n')
    tool.main(['import', str(log)])
    tool.main(['import', str(log)])
    assert capsys.readouterr().out == '1 of 1 imported\n0 of 1 imported\n'
    assert add(db) == 'REQ-9002'
    tool.main(['list', '--all'])
    tool.main(['stats'])
    assert 'a@example.com' in capsys.readouterr().out


@pytest.mark.integration
def test_addresses_are_cleared_after_a_year_once_handled(db):
    add(db, status='done', received_at='2020-01-01', email='old@example.com')
    add(db, status='new', received_at='2020-01-01', email='open@example.com')
    add(db, status='done', email='recent@example.com')
    with open(os.path.join(ROOT, 'scripts', 'site_tables.sql')) as f:
        db.execute(f.read())
    db.execute('SELECT email FROM site_requests ORDER BY id')
    assert db.fetchall() == [(None,), ('open@example.com',), ('recent@example.com',)]
