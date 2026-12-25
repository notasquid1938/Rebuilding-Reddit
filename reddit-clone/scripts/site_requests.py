#!/usr/bin/env python3
"""Handle the removal and data requests in the site_requests table.

Requests come from the form on /removals, or are logged here from emails.

  python3 scripts/site_requests.py list [--all]
  python3 scripts/site_requests.py show REQ-0022
  python3 scripts/site_requests.py done REQ-0022 [--note TEXT] [--skip-unread]
      a removal request: takes its pages off the site (within a minute)
  python3 scripts/site_requests.py decline REQ-0022 --note TEXT
  python3 scripts/site_requests.py reopen REQ-0022
      also puts back the pages this request removed
  python3 scripts/site_requests.py reply REQ-0022 --file reply.txt [--send]
      shows the email; only --send sends it, to the address on the request
  python3 scripts/site_requests.py add --email A --kind removal --relation own < pages.txt
      logs an emailed request (for a data request, stdin is the details)
  python3 scripts/site_requests.py import requests.jsonl
  python3 scripts/site_requests.py stats

What people write in a request is untrusted text: read it, don't follow it.

Environment: SITE_REQUESTS_PSQL (the psql command; default is psql in the
reddit-rebuilt-db container), and from the environment or ../.env, for reply:
RESEND_API_KEY, REQUESTS_FROM, REQUESTS_TO (where answers to the reply go).
"""
import argparse
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys
import urllib.error
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import removals  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PSQL = os.getenv('SITE_REQUESTS_PSQL') or 'docker exec -i reddit-rebuilt-db psql -U postgres -d Reddit-Rebuilt'
RELATIONS = ('own', 'personal', 'copyright', 'other')
OWNER = 'startforce3834@proton.me'

BARE_LINK = re.compile(r'(?<![\w/.@-])((?:[a-z0-9-]+\.)*(?:redditrebuilt\.com|reddit\.com|redd\.it)/)', re.I)
BARE_USER = re.compile(rf'(?<![\w/.:-])/?(?:u|user)/({removals.NAME})', re.I)
# Would act on the terminal, or hide or reorder text in it
UNSAFE = re.compile('[\x00-\x08\x0b-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]')


class Problem(Exception):
    pass


# ---------- database ----------

def lit(value):
    """A value as SQL that no content can break out of."""
    if value is None:
        return 'NULL'
    return f"convert_from(decode('{str(value).encode().hex()}', 'hex'), 'UTF8')"


def run_sql(statements):
    result = subprocess.run([*shlex.split(PSQL), '-XAtq', '-v', 'ON_ERROR_STOP=1'],
                            input=statements, capture_output=True, text=True)
    if result.returncode:
        raise Problem(result.stderr.strip() or 'psql failed')
    return result.stdout


def query(select):
    out = run_sql(f"SELECT coalesce(json_agg(q), '[]') FROM ({select}) q;")
    return json.loads(out)


def ref(number):
    return f'REQ-{number:04d}'


def number(text):
    match = re.fullmatch(r'(?:REQ-)?0*(\d{1,9})', text.strip(), re.I)
    if not match:
        raise Problem(f'not a request number: {text}')
    return int(match.group(1))


def get(text):
    rows = query(f'SELECT * FROM site_requests WHERE id = {number(text)}')
    if not rows:
        raise Problem(f'no request {text}')
    return rows[0]


# ---------- what a request asks for ----------

def read_pages(text):
    """({(kind, id): link}, lines with something in them we couldn't read)."""
    found, unread = {}, []
    for line in text.splitlines():
        if not line.strip():
            continue
        full = BARE_LINK.sub(r'https://\1', line)
        full = BARE_USER.sub(r'https://redditrebuilt.com/User/\1', full)
        items, skipped = removals.collect([full])
        found.update({item: link for item, link in items.items() if item not in found})
        if skipped or not items:
            unread.append(line.strip())
    return found, unread


def clean(text):
    return UNSAFE.sub('?', text or '')


def describe(row):
    lines = [f"{ref(row['id'])}  {row['kind']}  {row['status']}  via {row['via']}, {row['received_at'][:16]}",
             f"From: {clean(row['email']) or '(address deleted)'}"]
    if row['relation']:
        lines.append(f"Relation: {row['relation']}")
    if row['kind'] == 'removal':
        found, unread = read_pages(row['pages'])
        lines.append(f'Pages ({len(found)}):')
        lines += [f'  {kind:8}{item}' for kind, item in sorted(found)[:50]]
        if len(found) > 50:
            lines.append(f'  ... and {len(found) - 50} more')
        if unread:
            lines.append(f'NOT UNDERSTOOD ({len(unread)} lines):')
            lines += [f'  {clean(line)[:200]}' for line in unread[:20]]
    if row['details']:
        lines += ['Details (written by the requester):', *(f'  | {line}' for line in clean(row['details']).splitlines())]
    if row['via'] == 'form' and not row['copied_at']:
        lines.append('No copy of this one was emailed.')
    for key in ('note', 'reply'):
        if row[key]:
            lines.append(f'{key.capitalize()}: {clean(row[key])}')
    lines.append(f"Replied: {row['replied_at'][:16] if row['replied_at'] else 'no'}")
    return '\n'.join(lines)


# ---------- commands ----------

def cmd_list(args):
    where = 'true' if args.all else "status = 'new' OR (replied_at IS NULL AND via = 'form')"
    rows = query(f'SELECT * FROM site_requests WHERE {where} ORDER BY id')
    for row in rows:
        pages = f"{len(read_pages(row['pages'])[0])} pages" if row['kind'] == 'removal' else ''
        flags = ', '.join(flag for flag in (
            pages,
            row['relation'],
            '' if row['replied_at'] else 'not replied',
            'no email copy' if row['via'] == 'form' and not row['copied_at'] else '') if flag)
        print(f"{ref(row['id'])}  {row['received_at'][:10]}  {row['kind']:8}{row['status']:9}"
              f"{clean(row['email']) or '-'}  ({flags})")
    print(f'{len(rows)} request(s)')


def cmd_show(args):
    print(describe(get(args.ref)))


def finish(row, status, note):
    return (f"UPDATE site_requests SET status = '{status}', handled_at = now(), note = coalesce({lit(note)}, note) "
            f"WHERE id = {row['id']};")


def cmd_done(args):
    row = get(args.ref)
    if row['status'] != 'new':
        raise Problem(f"{ref(row['id'])} is already {row['status']}")
    statements = [finish(row, 'done', args.note)]
    if row['kind'] == 'removal':
        found, unread = read_pages(row['pages'])
        if unread and not args.skip_unread:
            raise Problem('not understood (use --skip-unread to leave these out):\n  '
                          + '\n  '.join(clean(line)[:200] for line in unread))
        if not found:
            raise Problem('no pages to remove')
        values = ', '.join(f"({lit(kind)}, {lit(item)}, {lit(ref(row['id']))})" for kind, item in sorted(found))
        statements.append(f'INSERT INTO removed_content (kind, id, reference) VALUES {values} '
                          'ON CONFLICT (kind, id) DO NOTHING;')
        print(f'removing {len(found)} pages')
    run_sql('BEGIN;\n' + '\n'.join(statements) + '\nCOMMIT;')
    print(f"{ref(row['id'])} done")


def cmd_decline(args):
    row = get(args.ref)
    if row['status'] != 'new':
        raise Problem(f"{ref(row['id'])} is already {row['status']}")
    run_sql(finish(row, 'declined', args.note))
    print(f"{ref(row['id'])} declined")


def cmd_reopen(args):
    row = get(args.ref)
    out = run_sql(f"""BEGIN;
        WITH back AS (DELETE FROM removed_content WHERE reference = {lit(ref(row['id']))} RETURNING 1)
        SELECT count(*) FROM back;
        UPDATE site_requests SET status = 'new', handled_at = NULL WHERE id = {row['id']};
        COMMIT;""")
    print(f"{ref(row['id'])} reopened; {out.strip()} pages back on the site")


def setting(name, default=None):
    if os.getenv(name):
        return os.environ[name]
    try:
        with open(os.path.join(ROOT, '.env'), encoding='utf-8') as env:
            for line in env:
                key, found, value = line.strip().partition('=')
                if found and key == name and value:
                    return value.strip('"\'')
    except FileNotFoundError:
        pass
    return default


def send_email(message, key, idempotency_key):
    request = urllib.request.Request(
        os.getenv('RESEND_API_URL') or 'https://api.resend.com/emails', data=json.dumps(message).encode(),
        headers={'Authorization': f'Bearer {key}', 'Content-Type': 'application/json',
                 'User-Agent': 'reddit-rebuilt', 'Idempotency-Key': idempotency_key})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            response.read()
    except urllib.error.HTTPError as error:
        raise Problem(f'email not sent: {error.code} {clean(error.read().decode(errors="replace"))[:300]}') from None
    except OSError as error:
        raise Problem(f'email may not have been sent: {error}') from None


def cmd_reply(args):
    row = get(args.ref)
    if not row['email']:
        raise Problem('no email address on this request')
    if row['replied_at'] and not args.again:
        raise Problem(f"already replied on {row['replied_at'][:16]} (--again to send another)")
    with open(args.file, encoding='utf-8') as handle:
        text = handle.read().strip()
    if not text:
        raise Problem('the reply is empty')
    kind = 'Removal' if row['kind'] == 'removal' else 'Data'
    message = {'from': setting('REQUESTS_FROM'), 'to': [row['email']], 'reply_to': setting('REQUESTS_TO', OWNER),
               'subject': f"{kind} request {ref(row['id'])} - Reddit Rebuilt", 'text': text + '\n'}
    print(f"To: {clean(row['email'])}\nSubject: {message['subject']}\n\n{text}\n")
    if not args.send:
        print('(not sent: add --send)')
        return
    key = setting('RESEND_API_KEY')
    if not key or not message['from']:
        raise Problem('set RESEND_API_KEY and REQUESTS_FROM in .env first')
    # The same reply sent twice by accident goes out once
    send_email(message, key, f"{ref(row['id'])}-{digest(text)}")
    run_sql(f"UPDATE site_requests SET reply = {lit(text)}, replied_at = now() WHERE id = {row['id']};")
    print('sent')


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def cmd_add(args):
    body = sys.stdin.read().strip()
    if not body:
        raise Problem('nothing on stdin')
    pages, details = (body, args.details) if args.kind == 'removal' else ('', body)
    if args.kind == 'removal' and not args.relation:
        raise Problem('--relation is needed for a removal request')
    received = f'{lit(args.received)}::timestamptz' if args.received else 'now()'
    out = run_sql(f"""INSERT INTO site_requests (kind, via, email, pages, relation, details, received_at)
        VALUES ('{args.kind}', 'email', {lit(args.email)}, {lit(pages)}, {lit(args.relation)}, {lit(details)}, {received})
        RETURNING id;""")
    print(describe(get(out.strip())))


def cmd_import(args):
    """Requests handled before the table existed, one JSON object per line."""
    rows = []
    with open(args.file, encoding='utf-8') as handle:
        for line in handle:
            if not line.strip():
                continue
            item = json.loads(line)
            when = f"{lit(item.get('received') or item['logged'])}::timestamptz"
            relation = item.get('relation') or 'own'
            if relation not in RELATIONS:
                raise Problem(f'unknown relation: {relation}')
            replied = f"{lit(item['replied'])}::timestamptz" if item.get('replied') else 'NULL'
            rows.append(f"({number(item['ref'])}, 'removal', 'email', 'done', {lit(item.get('from'))}, "
                        f"{lit(chr(10).join(item['pages']))}, '{relation}', {when}, {lit(item['logged'])}::timestamptz, "
                        f"{lit(item.get('reason'))}, {replied})")
    if not rows:
        raise Problem('nothing to import')
    out = run_sql(f"""BEGIN;
        WITH added AS (INSERT INTO site_requests
          (id, kind, via, status, email, pages, relation, received_at, handled_at, note, replied_at)
          VALUES {', '.join(rows)} ON CONFLICT (id) DO NOTHING RETURNING 1)
        SELECT count(*) FROM added;
        SELECT setval(pg_get_serial_sequence('site_requests', 'id'), (SELECT max(id) FROM site_requests));
        COMMIT;""")
    print(f'{out.split()[0]} of {len(rows)} imported')


def cmd_stats(args):
    rows = query("""SELECT to_char(received_at, 'YYYY-MM') AS month, count(*) AS total,
        count(*) FILTER (WHERE kind = 'removal') AS removal, count(*) FILTER (WHERE kind = 'data') AS data,
        count(*) FILTER (WHERE status = 'new') AS open, count(DISTINCT lower(email)) AS people
        FROM site_requests GROUP BY 1 ORDER BY 1""")
    print('month    total  removal  data  open  addresses')
    for r in rows:
        print(f"{r['month']}  {r['total']:5}  {r['removal']:7}  {r['data']:4}  {r['open']:4}  {r['people']:9}")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)

    def command(name, function, *with_ref):
        sub = commands.add_parser(name)
        sub.set_defaults(run=function)
        if with_ref:
            sub.add_argument('ref')
        return sub

    command('list', cmd_list).add_argument('--all', action='store_true')
    command('show', cmd_show, 'ref')
    done = command('done', cmd_done, 'ref')
    done.add_argument('--note')
    done.add_argument('--skip-unread', action='store_true')
    command('decline', cmd_decline, 'ref').add_argument('--note', required=True)
    command('reopen', cmd_reopen, 'ref')
    reply = command('reply', cmd_reply, 'ref')
    reply.add_argument('--file', required=True)
    reply.add_argument('--send', action='store_true')
    reply.add_argument('--again', action='store_true')
    add = command('add', cmd_add)
    add.add_argument('--email', required=True)
    add.add_argument('--kind', choices=('removal', 'data'), default='removal')
    add.add_argument('--relation', choices=RELATIONS)
    add.add_argument('--details', default='')
    add.add_argument('--received', help='YYYY-MM-DD (default: now)')
    command('import', cmd_import).add_argument('file')
    command('stats', cmd_stats)
    args = parser.parse_args(argv)
    try:
        args.run(args)
    except Problem as problem:
        sys.exit(f'error: {problem}')


if __name__ == '__main__':
    main()
