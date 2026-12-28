# reddit-clone

The website and data pipeline for Reddit Rebuilt. See the [main README](../README.md) for what the project does, how to run it and how to configure it.

## Code layout

| Path | Purpose |
| --- | --- |
| `pages/` | Next.js (Pages Router) pages: home feed `index.js`, `r/[name].js`, `Thread/[id].js`, `User/[name]/index.js` (posts) and `User/[name]/comments.js`, `open.js` (pasted Reddit links), `removals.js`, `saved.js`, `random.js`, sitemaps and `robots.txt.js` |
| `pages/api/` | JSON/image endpoints used by the pages (`Posts`, `ID`, `Comments`, `Replies`, `User`, `UserComments`, `Subreddit`, `ImgurImages`, `SubredditIcons`, `SearchSuggestions`, ...) |
| `components/` | UI: layout shell, feed, post cards, comments, sidebar cards, icons |
| `lib/submissions.js` | Most database access: per-month table discovery, column-safe UNION queries and the lookup-table fast paths |
| `lib/userComments.js` | An account's comments, newest first, through `comment_authors` |
| `lib/removals.js` | Hides what's listed in `removed_content` |
| `lib/imgur.js` | Finds an Imgur image on Imgur or, once removed, in the Wayback Machine |
| `lib/links.js` | Maps Reddit links to this site's pages |
| `middleware/rateLimit.js` | Per-visitor request limits for the API |
| `styles/` | CSS modules; design tokens (light and dark) live in `globals.css` |
| `dump_loader.py` | Loads monthly `RS_`/`RC_` dumps into Postgres |
| `fetch_dumps.py` | Downloads missing monthly dumps from Academic Torrents |
| `gapfill_loader.py` | Adds posts the dumps lack from the 2006–2015 corpus |
| `supplements_loader.py` | Adds posts from the 2013 scrape and archives of banned communities |
| `wayback_threads.py` | Recovers banned communities' threads from the Wayback Machine (run by hand) |
| `comment_authors.py` | Indexes every comment month by author, for the Comments tab of user pages |
| `quiet_hours.py` | Keeps the loader off the disks during `LOADER_QUIET_HOURS` |
| `subreddits_loader.py` | Loads subreddit about pages from the subreddit snapshots |
| `scrape_icons.py` | Append-only subreddit icon downloader |
| `indexnow.py` | Tells Bing and the other IndexNow engines about pages (key served at `/indexnow.txt`) |
| `entrypoint-loader.sh` | Loader container loop: fetch → load posts → fill gaps → refresh lookup tables → load comments → index them by author, with subreddits and icons alongside |
| `scripts/` | SQL for indexes and lookup tables (run by the loader; usable by hand); `removals.py` and `site_requests.py` for [removal requests](../README.md#removing-content); the night-time disk cap `disk_quiet.sh` and its systemd units |

## Maintenance scripts

The loader runs these itself. To apply them by hand, for example to months loaded by an older loader version:

```bash
# Per-month indexes on id, (author, created_utc) and score
docker exec -i reddit-rebuilt-db psql -U postgres -d Reddit-Rebuilt < scripts/build_indexes.sql

# Lookup tables (id ranges, subreddit months, top posts) and the subreddit search index
cat scripts/site_tables.sql scripts/build_subreddit_metadata.sql | \
  docker exec -i reddit-rebuilt-db psql -U postgres -d Reddit-Rebuilt -v ON_ERROR_STOP=1
```

To tell Bing (and DuckDuckGo, Yahoo and Ecosia, which use it) about pages without waiting for a crawl, set `INDEXNOW_KEY` in `.env` (8-128 letters, digits or dashes; the website serves it at `/indexnow.txt`) and pipe paths to `indexnow.py`, e.g. the communities with at least 10,000 posts:

```bash
docker exec reddit-rebuilt-db psql -U postgres -d Reddit-Rebuilt -Atc \
  "SELECT '/r/' || name FROM subreddits_metadata WHERE post_count >= 10000" | \
  INDEXNOW_KEY=$(grep ^INDEXNOW_KEY= .env | cut -d= -f2) python3 indexnow.py
```

To keep the archive hard disk quiet at night, `scripts/disk_quiet.sh` limits the database container to about a third of the disk's speed from 23:00 to 08:00 (Linux cgroup v2 `io.max`; the website keeps serving, more slowly). A systemd timer re-applies it every 5 minutes, which also covers a recreated container. It caps the disk mounted at `/media/ben-server/Jumbo`; for another one, add `Environment=DISK=<mount point>` to the service. Install it as root:

```bash
sudo install -m 755 scripts/disk_quiet.sh /usr/local/sbin/reddit-disk-quiet
sudo install -m 644 scripts/systemd/reddit-disk-quiet.service scripts/systemd/reddit-disk-quiet.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now reddit-disk-quiet.timer && sudo systemctl start reddit-disk-quiet.service
```

Change the hours with `Environment=QUIET_HOURS=` in the service, or the limit with `NIGHT_LIMIT=` (default `riops=70 wiops=70 rbps=20971520 wbps=20971520`); `journalctl -u reddit-disk-quiet` shows when the cap went on and off. To stop using it, run `sudo systemctl disable --now reddit-disk-quiet.timer` outside the quiet hours, once the cap is off.

## Development

```bash
npm install
POSTGRES_URL=postgres://postgres:postgres@<db-host>:5432/Reddit-Rebuilt npm run dev
```

The tests are in `tests/`; the [main README](../README.md#tests) explains how to run them.
