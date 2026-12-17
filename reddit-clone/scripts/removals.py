#!/usr/bin/env python3
"""Turn the links in a removal request into SQL for the removed_content table.

Reads files (or stdin) containing site or Reddit links anywhere on each line, so
a request's CSV or plain list works as-is, and prints SQL to pipe into psql:

  python3 scripts/removals.py --ref "2026-12-15 request" links.txt \
    | docker exec -i reddit-rebuilt-db psql -U postgres -d Reddit-Rebuilt -v ON_ERROR_STOP=1

  --restore prints the DELETEs that put the same pages back.

Understood links (redditrebuilt.com or reddit.com):
  /Thread/<id>                     a thread
  /Thread/<id>#t1_<comment id>     one comment
  /r/<sub>/comments/<id>/<slug>/   a thread; with /<comment id> after the slug, one comment
  /User/<name>, /user/<name>, /u/<name>   a user page, with all of that account's posts and comments
Anything else is reported on stderr and skipped.
"""
import argparse
import re
import sys
from urllib.parse import urlsplit, unquote

ID = r'[a-z0-9]{1,16}'
NAME = r'[A-Za-z0-9_-]{1,64}'
URL_RE = re.compile(r'https?://[^\s,;"\'<>]+', re.I)
HOSTS = re.compile(r'^(?:[a-z0-9-]+\.)*(?:redditrebuilt\.com|reddit\.com|redd\.it)$', re.I)


def parse_link(link):
    """(kind, id) for a link, or None"""
    parts = urlsplit(link)
    if not HOSTS.match(parts.hostname or ''):
        return None
    path = unquote(parts.path).rstrip('/')
    fragment = parts.fragment
    m = re.fullmatch(rf'/Thread/({ID})', path, re.I)
    if m:
        c = re.fullmatch(rf't1_({ID})', fragment, re.I)
        return ('comment', c.group(1).lower()) if c else ('post', m.group(1).lower())
    m = re.fullmatch(rf'(?:/r/[^/]+)?/comments/({ID})(?:/[^/]*(?:/({ID}))?)?', path, re.I)
    if m:
        return ('comment', m.group(2).lower()) if m.group(2) else ('post', m.group(1).lower())
    m = re.fullmatch(rf'/(?:User|user|u)/({NAME})', path)
    if m:
        return ('user', m.group(1).lower())
    if (parts.hostname or '').lower().endswith('redd.it'):
        m = re.fullmatch(rf'/({ID})', path, re.I)
        if m:
            return ('post', m.group(1).lower())
    return None


def collect(lines):
    found, skipped = {}, []
    for line in lines:
        for link in URL_RE.findall(line):
            item = parse_link(link)
            if item:
                found.setdefault(item, link)
            else:
                skipped.append(link)
    return found, skipped


def quote(value):
    return "'" + str(value).replace("'", "''") + "'"


def sql(items, ref, restore=False, chunk=500):
    out = ['BEGIN;']
    items = sorted(items)
    for i in range(0, len(items), chunk):
        part = items[i:i + chunk]
        if restore:
            pairs = ', '.join(f'({quote(k)}, {quote(v)})' for k, v in part)
            out.append(f'DELETE FROM removed_content WHERE (kind, id) IN ({pairs});')
        else:
            rows = ',\n  '.join(f'({quote(k)}, {quote(v)}, {quote(ref) if ref else "NULL"})' for k, v in part)
            out.append(f'INSERT INTO removed_content (kind, id, reference) VALUES\n  {rows}\nON CONFLICT (kind, id) DO NOTHING;')
    out.append('COMMIT;')
    return '\n'.join(out) + '\n'


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('files', nargs='*', help='files with links (default: stdin)')
    parser.add_argument('--ref', help='where the request came from, stored with each row')
    parser.add_argument('--restore', action='store_true', help='print DELETEs that put the pages back')
    args = parser.parse_args(argv)

    lines = []
    for name in args.files or ['-']:
        handle = sys.stdin if name == '-' else open(name, encoding='utf-8', errors='replace')
        lines.extend(handle)
    found, skipped = collect(lines)
    counts = {kind: sum(1 for k, _ in found if k == kind) for kind in ('post', 'comment', 'user')}
    print(f"{len(found)} pages: {counts['post']} threads, {counts['comment']} comments, {counts['user']} user pages",
          file=sys.stderr)
    for link in skipped:
        print(f'skipped (not a thread, comment or user link): {link}', file=sys.stderr)
    sys.stdout.write(sql(found, args.ref, args.restore))


if __name__ == '__main__':
    main()
