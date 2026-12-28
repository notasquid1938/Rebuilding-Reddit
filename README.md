## Rebuilding Reddit
https://redditrebuilt.com/

Reddit Rebuilt is a self-hosted archive of Reddit: every post, comment and subreddit captured in the public Pushshift / [Arctic Shift](https://github.com/ArthurHeitmann/arctic_shift) dumps, from Reddit's launch in June 2005 to the newest published month. The archive is built from those dumps, so it also keeps everything users, moderators and Reddit later deleted.

The website copies Reddit's current interface:

- **Home feed**: posts for any date range sorted by Top, Controversial, Most comments, New or Old, with infinite scroll and a "browse by year" sidebar
- **Communities** (`/r/<name>`): banner, icon, description, sidebar text, member count, a posts-per-month chart and the community's posts in the same sorts, including communities that were later banned or made private
- **Threads** (`/Thread/<id>`): full post, markdown, images, Reddit videos with sound, players for YouTube, RedGIFs, Streamable, Vimeo and Twitch clips, NSFW/spoiler blurring and threaded comments sorted by Top, New, Old or Controversial
- **Removed Imgur images**: an image Imgur has deleted is shown from the Wayback Machine's copy when there is one
- **User pages** (`/User/<name>`): every archived post by an account, in any of the feed sorts, and a Comments tab (`/User/<name>/comments`) with every archived comment, newest first
- **Search**: community autocomplete across every subreddit in the archive
- **Controversial** is estimated: the dumps have no downvotes, so posts rank by how many comments they drew for their net score. Comments use the controversiality flag Reddit recorded
- **Dark mode**, mobile layout and Reddit-style URLs: swap `reddit.com` for the site's domain in any `/r/<sub>/comments/<id>/…`, `/u/<name>` or `/user/<name>` link and it opens the archived copy. `/open` does the same for a pasted link, and has a bookmarklet for the Reddit page you're on
- **Extras**: posts saved in your browser (`/saved`), a random thread (`/random`) and keyboard shortcuts (press `?`)
- **Removal requests** (`/removals`): how to ask for a post, comment or user page to be taken off the site

## How it works

```mermaid
flowchart LR
    AT["Academic Torrents<br/>(Arctic Shift / Watchful1 dumps)"] -->|fetch_dumps.py| Z[("Data/*.zst<br/>monthly dumps")]
    Z -->|dump_loader.py| PG[("PostgreSQL<br/>rs_YYYY_MM / rc_YYYY_MM")]
    IA["Internet Archive<br/>2006–2015 corpus"] -->|gapfill_loader.py| PG
    SUP["2013 scrape and<br/>banned-community archives"] -->|supplements_loader.py| PG
    SS["Subreddit snapshots<br/>(about pages)"] -->|subreddits_loader.py| PG
    PG -->|scrape_icons.py| IC["Data/reddit/icons<br/>(append-only)"]
    CDN["Reddit CDN"] --> IC
    PG --> WEB["Next.js website"]
    IC --> WEB
```

Everything runs as three Docker containers defined in `reddit-clone/docker-compose.yml`:

| Service | Container | What it does |
| --- | --- | --- |
| `db` | `reddit-rebuilt-db` | PostgreSQL 15. One table per month (`rs_2008_01` for submissions, `rc_2008_01` for comments) plus small lookup tables the site reads |
| `loader` | `reddit-data-loader` | Downloads, loads and maintains the archive; repeats daily |
| `reddit-clone` | `reddit-rebuilt-app` | The website (Next.js, served on port 3001) |

### The loader

The loader keeps the archive complete without supervision. Each cycle (every `REFRESH_HOURS`, default 24):

1. **Fetch** (`fetch_dumps.py`): reads Arctic Shift's [download list](https://github.com/ArthurHeitmann/arctic_shift/blob/master/download_links.md) to find the newest published month, then downloads every monthly dump that is neither on disk nor already loaded. Only the needed files inside each torrent are fetched. Single-month torrents are preferred, falling back to the 2005–2025 bundle. Downloads land in `Data/.downloads` and move into `Data/` only once complete.
2. **Load** (`dump_loader.py`): streams each `RS_YYYY-MM.zst` / `RC_YYYY-MM.zst` straight out of zstd (nothing is decompressed to disk) and `COPY`s it into a staging table:
   - columns are the union of keys over a sample of records, so one unusual record can't drop a column;
   - a chunk that fails is bisected, so only the bad rows are skipped;
   - indexes are built, the table is made crash-safe (`SET LOGGED`), then swapped in atomically, so the site never shows a half-loaded month;
   - completed files are recorded in `loader_state`, so an interrupted run resumes where it stopped. Several months load in parallel.
3. **Fill gaps** (`gapfill_loader.py`, once): adds posts that the monthly dumps lack from the [Full Reddit Submission Corpus (2006 thru August 2015)](https://archive.org/details/FullRedditSubmissionCorpus2006ThruAugust2015), Jason Baumgartner's original 2014–15 crawl (42.7 GB, ~200 million posts). Pushshift later re-collected those years after some communities had been banned, so the monthly dumps cut, for example, the communities banned in 2015 off at the end of 2013. The corpus is downloaded in the background and checked against its published SHA-256; then only posts whose id isn't archived in any month are added. They're kept in `rs_extra` and merged into their months, and merged again if a month is ever reloaded. A report of what was recovered is written to `Data/supplements/RS_full_corpus.report.json`. `python3 gapfill_loader.py check` is a dry run that only counts what would be recovered (`RS_full_corpus.check.json`).
   - **Supplements** (`supplements_loader.py`, once): adds posts still missing from two more Internet Archive sources, an independent [crawl from mid-2013](https://archive.org/details/reddit_json_07-2013) and fan-made archives of communities Reddit later banned. They go through `rs_extra` in the same way.
   - **Saved thread pages** (`wayback_threads.py`, run by hand): for the communities named on its command line, lists the thread pages the Wayback Machine saved and fetches each one whose post no dump has, newest copy first. Old Reddit's pages mark every post and comment with its id, author, time and score, so the post goes into `rs_extra` and its comments into `rc_extra`; comments a comment month already has are skipped. It recovers communities banned before Pushshift collected them, such as r/fatpeoplehate's 2014–15 posts. Progress is kept per post, so a rerun only fetches what it hasn't tried. Run it in a one-off container from the loader image, e.g. `docker compose run --rm --no-deps loader python3 -u wayback_threads.py fatpeoplehate`.
   - A thread whose post no archive has but whose comments were archived still opens, as "This post wasn't archived" with its comments.
4. **Refresh lookup tables** (`scripts/site_tables.sql`, `scripts/build_subreddit_metadata.sql`): per-month id ranges, post counts per subreddit and month, each month's top 1000 posts, and the subreddit search index. With these, a thread lookup touches one month instead of hundreds, community feeds skip months where the community had no posts, and unfiltered "Top" pages read a small table. The first run also builds `author_months`, which user pages read.
5. **Subreddits** (`subreddits_loader.py`): loads the about page of every subreddit (title, description, sidebar, members, creation date, icon and banner URLs) from Arctic Shift's subreddit snapshots (2024-01 and 2025-01, about 22 million communities; `u_` profile subreddits are skipped). Newer snapshots win, but a value that later disappeared, such as the icon of a since-banned community, keeps its last known version.
6. **Icons** (`scrape_icons.py`): downloads each community's icon into `Data/reddit/icons/`, starting with the communities that have the most posts. It is **append-only**: an icon already on disk is never replaced or removed, so a community deleted from Reddit keeps the icon scraped while it existed. Failed downloads are retried after 30 days.
7. **Comments** (`dump_loader.py`, then `comment_authors.py`): comment months load after everything else, because they take days. `comment_authors.py` then indexes each new or reloaded month by author for the Comments tab of user pages.

Steps 5 and 6 run alongside the others, and icons get a second pass at the end for communities that first appear in the new months.

Everything is resumable. Stopping the containers, rebooting or killing a load mid-month loses nothing: the next cycle picks up where it stopped.

## Setup

### Requirements

- Docker with Compose
- Disk space. The archive is large: the database takes roughly 2–3× the size of the compressed dumps:

| Data (as of December 2026) | Rows | Database size, site columns | Database size, all fields |
| --- | --- | --- | --- |
| Submissions (from June 2005) | ~3.8 billion | ~2.6 TB | ~7 TB |
| Comments (from December 2005) | ~28 billion | ~9 TB | ~15 TB |
| Comments by author (`comment_authors`) | | ~0.3 TB (estimate) | |
| Compressed dumps (downloads) | | ~1.2 TB posts, ~3 TB comments | |

Submissions and comments are loaded with the columns the website uses. Comments load oldest month first until the disk would drop below `LOADER_MIN_FREE_GB`; the months that don't fit wait on disk and load on a later run once there is room. Each newly published month adds roughly 115 GB of comments.

### Running it

```bash
git clone https://github.com/notasquid1938/Rebuilding-Reddit.git
cd Rebuilding-Reddit/reddit-clone
docker compose up -d --build
```

The site is at http://localhost:3001 and fills in month by month as the loader works. Follow progress with:

```bash
docker logs -f reddit-data-loader
```

Directories next to `reddit-clone/`:

| Path | Contents |
| --- | --- |
| `Data/` | Downloaded `.zst` dumps, subreddit snapshots (`Data/subreddits/`), the gap-fill corpus (`Data/supplements/`) and icons (`Data/reddit/icons/`) |
| `pg_archive/` | Postgres tablespace for loaded months. Point this volume at your largest disk in `docker-compose.yml` |
| `pg_fast/` | Optional SSD tablespace (`fast_ssd`) for the most-read indexes |

The Postgres data directory itself (Docker volume `postgres_data`) holds the site tables, the small lookup tables and any months loaded before the tablespace existed.

To put these on other disks, set paths in `reddit-clone/.env` (not tracked):

| Variable | Default | Purpose |
| --- | --- | --- |
| `POSTGRES_DATA` | `postgres_data` (Docker volume) | Postgres data directory |
| `PG_FAST_DIR` | `../pg_fast` | Directory behind the `fast_ssd` tablespace |
| `LOADER_QUIET_HOURS` | (none) | Local hours the loader leaves the disks alone, e.g. `23-8`. Loads pause between chunks, and long steps (indexing a month, refreshing its lookup rows, building `author_months`) only start if they can finish first. The website keeps serving |
| `LOADER_TZ` | `UTC` | Time zone of `LOADER_QUIET_HOURS`, e.g. `America/Chicago` |
| `INDEXNOW_KEY` | (none) | Key for telling Bing and other search engines about pages (see [reddit-clone/README.md](reddit-clone/README.md#maintenance-scripts)) |

### Configuration

Set these on the `loader` service in `docker-compose.yml`:

| Variable | Default | Purpose |
| --- | --- | --- |
| `LOAD_COMMENTS` | `1` | `0` loads submissions only |
| `FETCH_COMMENTS` | `1` | Also downloads comment months (`0` loads only the ones already on disk) |
| `LOADER_MIN_FREE_GB` | `100` | A month only loads if the disk keeps this much free throughout; the rest wait for a later run (unset or `0` disables the check) |
| `LOADER_COLUMNS` | `site` | `site` keeps only the fields the website shows (about ⅓ the size); `all` keeps every field in the dumps |
| `DELETE_LOADED_DUMPS` | `submissions,comments` | Kinds whose `.zst` is deleted after a load with zero skipped rows, to save space |
| `LOADER_WORKERS` | `4` | Months loaded in parallel |
| `LOADER_COMMENTS_WORKERS` | `2` | Comment months loaded in parallel (each saturates a hard disk more than a post month; overrides `LOADER_WORKERS`) |
| `LOADER_TABLESPACE` | `archive_hdd` | Tablespace for loaded months (created on the `pg_archive` volume) |
| `GAPFILL` | `1` | `0` skips the 2006–2015 gap-fill corpus |
| `SUPPLEMENTS` | `1` | `0` skips the 2013 scrape and banned-community archives |
| `REFRESH_HOURS` | `24` | How often to check for newly published months |
| `ICON_RATE` | `20` | Icon downloads per second |

And on the `reddit-clone` (website) service:

| Variable | Default | Purpose |
| --- | --- | --- |
| `POSTGRES_URL` | `postgres://postgres:postgres@db:5432/Reddit-Rebuilt` | Database connection |
| `DATA_DIR` | `/Data` | Where icons (`reddit/icons/`) and archived Imgur images (`imgur/images/`) are read from |
| `SITE_URL` | `https://redditrebuilt.com` | Absolute URLs in the sitemap and canonical links |
| `QUERY_CACHE_MB` | `256` | Memory for cached feeds, threads, comments and user stats (`0` turns the cache off). Nothing is written to disk |

### Removing content

Removals hide content from the website without deleting it from the archive tables. `scripts/removals.py` turns the links in a request (site or Reddit links to threads, comments or user pages) into rows of `removed_content`:

```bash
cd reddit-clone
python3 scripts/removals.py --ref "2026-12-15 request" links.txt | \
  docker exec -i reddit-rebuilt-db psql -U postgres -d Reddit-Rebuilt -v ON_ERROR_STOP=1
```

Removed threads and user pages answer 410 Gone, so search engines drop them, and a removed comment stays in its thread without its author or text. Removing a user also hides all of that account's posts and comments. `--restore` undoes a removal. If you host your own copy, put your own address in `lib/removalRequests.js`.

`/removals` can also have a form for removal and data requests. Each one is saved in the private `site_requests` table with a number (`REQ-0012`) and a copy is emailed to you. To turn it on, make a [Turnstile](https://developers.cloudflare.com/turnstile/) widget (the spam check) and a [Resend](https://resend.com) account (the emails), put the keys in `reddit-clone/.env`, and restart the website:

| Variable | Purpose |
| --- | --- |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | The widget's keys. Without them the page has no form and explains how to ask by email instead |
| `RESEND_API_KEY` | Sends the copies and your replies. Without it requests are only saved |
| `REQUESTS_FROM` | Sender on a domain verified at Resend, e.g. `Reddit Rebuilt <requests@example.com>` |
| `REQUESTS_TO` | Where the copies go (default: the address in `lib/removalRequests.js`) |

Handle requests, from the form or logged from an email, with `scripts/site_requests.py` (run it without arguments for help):

```bash
python3 scripts/site_requests.py list                 # open or unanswered
python3 scripts/site_requests.py show REQ-0012
python3 scripts/site_requests.py done REQ-0012        # takes its pages off the site
python3 scripts/site_requests.py reply REQ-0012 --file reply.txt --send
```

### Analytics

`analytics/docker-compose.yml` runs two dashboards, separate from the site:

- **Umami** (port 3002): visitors, pages, referrers, countries and devices, from a cookie-free script in every page. It doesn't see crawlers. Custom events: `page-not-found` (with the path) and `community-not-archived` (with the community name).
- **GoAccess** (port 3004): a report rebuilt every 10 minutes from the reverse proxy's access log, which includes crawlers, bandwidth and error responses. IPs are anonymised.

```bash
cd analytics
printf 'UMAMI_DB_PASSWORD=%s\nUMAMI_APP_SECRET=%s\n' "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" > .env
docker compose up -d
```

Then log in to Umami (`admin` / `umami`), change the password, add the site, and put its website ID in `reddit-clone/lib/analytics.js`. The tracker only reports from the domains listed there.

The reverse proxy has to serve `/stats/script.js` and `/stats/api/send` on the site from Umami, and write a JSON access log that the `goaccess` service reads. With Caddy:

```
redditrebuilt.com {
	log {
		output file /var/log/caddy/redditrebuilt.log {
			roll_size 50MiB
			roll_keep_for 720h
		}
	}
	@analytics path /stats/script.js /stats/api/send
	handle @analytics {
		uri strip_prefix /stats
		reverse_proxy 127.0.0.1:3002
	}
	handle {
		reverse_proxy 127.0.0.1:3001
	}
}
```

## Database layout

| Table | Contents |
| --- | --- |
| `rs_YYYY_MM` | Submissions for one month. Indexed by `id`, `(subreddit, score)`, `(author, created_utc)` and `score` |
| `rc_YYYY_MM` | Comments for one month. Indexed by `parent_id` and `link_id` |
| `loader_state` | Every dump file loaded, with row and skipped-row counts |
| `removed_content` | Posts, comments and accounts taken off the website on request. The archive tables keep the data |
| `rs_extra` | Posts recovered by the gap-fill, the supplements and `wayback_threads.py`, with their month and source; merged into `rs_YYYY_MM` |
| `rc_extra` | Comments recovered from saved thread pages (`wayback_threads.py`); the website reads it with the comment months |
| `wayback_threads` | Each post `wayback_threads.py` tried, and whether a saved copy could be used |
| `post_id_ranges` | Base-36 id range of each month, for thread lookups |
| `subreddit_monthly` | Posts per subreddit per month |
| `top_posts` | Top 1000 posts of each month |
| `feed_rollup` | Each community's (and the front page's) leading posts per month for every sort |
| `author_months` | The months each author posted in, so user pages read only those months. Built once by `build_author_months()` (~20 GB for the full archive; up to ~40 GB of staging on the archive disk while it runs), then kept current as months load |
| `comment_authors` | Where each account's comments are: per author and month, the row locations (ctids) of their comments in `rc_YYYY_MM`, newest first, for the user page Comments tab. Partitioned by year (`comment_authors_yYYYY`). Built by `comment_authors.py`, which reads every comment month once (run by the loader after the comments; it waits out quiet hours) |
| `site_requests` | Removal and data requests: who asked, for what, the decision and the reply. Private: the website only adds to it. Addresses are cleared after a year |
| `comment_author_builds` | Each comment month in `comment_authors`, with the table's file (`relfilenode`) when it was built. **Rewriting a comment table (reload, `VACUUM FULL`, `CLUSTER`, `SET TABLESPACE`) moves its rows**: the website skips that month until `comment_authors.py` rebuilds it |
| `site_builds` | One-off builds that have finished (the website uses `author_months` only once it's listed here) |
| `subreddits_metadata` | Per-subreddit totals and first/last active month (search, community stats) |
| `subreddit_about` | About pages: title, descriptions, members, creation date, icon/banner URLs |
| `icon_fetch_attempts` | Icon download results, so dead URLs aren't retried every cycle |

The website copes with months whose dumps lack a column (it reads them as empty), so months loaded with different loader versions or column settings can sit side by side.

## Development

```bash
cd reddit-clone
npm install
POSTGRES_URL=postgres://postgres:postgres@<db-host>:5432/Reddit-Rebuilt npm run dev
```

The site is a Next.js (Pages Router) app: pages in `pages/`, API routes in `pages/api/`, and shared database code in `lib/submissions.js`. See [reddit-clone/README.md](reddit-clone/README.md) for the code layout and maintenance scripts.

### Tests

Every pull request runs the full suite on GitHub Actions (`.github/workflows/ci.yml`). To run it locally from `reddit-clone/`:

```bash
npm test                 # JavaScript unit tests (Vitest)
npm run test:python      # loader unit tests (pytest; needs pytest, psycopg2, requests and numpy)
npm run test:integration # everything below, against a throwaway database
```

The integration run generates a miniature archive (`tests/fixtures/build_fixtures.py`), loads it into an empty `*_test` database with the real loaders, checks the result, then builds and starts the website and runs the Playwright API and browser tests (`tests/e2e/`) on desktop and mobile. Last, it runs the gap-fill, the supplements and the Wayback Machine recovery on miniature data and checks what they added. Without `POSTGRES_HOST` it starts its own `postgres:15` container; it refuses to touch a database whose name doesn't end in `_test`. Locally, `PW_CHANNEL=chrome` uses an installed Chrome instead of running `npx playwright install chromium`.

## Long Term Goals
- [x] Switch the database from MongoDB to PostgreSQL, so that anyone using *all* of Reddit's data doesn't hit a database bottleneck
- [x] Keep the archive current automatically: the loader follows Arctic Shift's monthly releases
- [x] A list of every subreddit ever, with about pages and icons, without the `u_` profile subreddits: built from Arctic Shift's subreddit snapshots (22M communities) with an append-only icon archive
- [x] Load every comment: ~28 billion, kept current as new months are published
- [ ] Index every comment by author, so the Comments tab of user pages goes all the way back (in progress, newest months first)
- [ ] Rebuild Imgur using [Archive Team's Backups](https://archive.org/details/archiveteam_imgur) so that most image posts on Reddit stay viewable. Schema analysis suggests ~20% of all Reddit posts used an Imgur image, so it matters, even though the storage needed is enormous (746TB). The site already serves images from `Data/imgur/images/` when they're present, and otherwise falls back to Imgur or, for images Imgur removed, the Wayback Machine; `Data/imgur/` has the extraction scripts.

## Credits

The data comes from the Pushshift archives as redistributed and extended by [Watchful1](https://github.com/Watchful1/PushshiftDumps) and [RaiderBDev / Arctic Shift](https://github.com/ArthurHeitmann/arctic_shift), via [Academic Torrents](https://academictorrents.com/), with gaps in 2006–2015 filled from Jason Baumgartner's original corpus on the [Internet Archive](https://archive.org/details/FullRedditSubmissionCorpus2006ThruAugust2015). Reddit Rebuilt is an independent, non-commercial project, not affiliated with Reddit, Inc. Licensed under the GNU GPL v3.
