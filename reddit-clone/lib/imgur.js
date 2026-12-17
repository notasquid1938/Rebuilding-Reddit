// Finds where an Imgur image can still be seen: on Imgur itself, or, when Imgur
// has removed it, as a copy the Wayback Machine archived. The site only sends
// the browser there (a redirect); it never stores the archived copy itself.

const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'tiff'];
const VIDEO_EXTS = ['mp4'];
export const IMGUR_EXTS = [...IMAGE_EXTS, ...VIDEO_EXTS];

const DAY = 24 * 60 * 60 * 1000;
const IMGUR_TIMEOUT_MS = 4000;
// The archive's search can take 10+ seconds; a visitor waits at most this long
// before being sent to the archive's earliest copy while the search finishes
const CDX_TIMEOUT_MS = 60000;
const CDX_AT_ONCE = 3;
const ARCHIVE_WAIT_MS = 2000;
// The Wayback Machine limits how often one address may search it, so lookups
// are spread out and paused entirely for a while after it says to slow down
const CDX_PER_MINUTE = 20;
const CDX_BACKOFF_MS = 10 * 60 * 1000;
const CACHE_MAX = 100000;

// How long each answer is remembered (here and in browsers)
export const TTL = {
  imgur: 7 * DAY, // still on Imgur
  archived: 90 * DAY, // removed, archived copy found
  missing: 7 * DAY, // removed, no archived copy (archives keep growing, so check again later)
  unsure: 10 * 60 * 1000, // a check failed or was skipped; try again soon
};

const isVideo = (ext) => VIDEO_EXTS.includes(ext);
export const imgurUrl = (id, ext) => `https://i.imgur.com/${id}.${ext}`;
// "1" asks for the earliest copy, which predates any later "removed" capture
export const guessedArchiveUrl = (id, ext) => `https://web.archive.org/web/1id_/${imgurUrl(id, ext)}`;

// Imgur answers a removed image with a redirect to its "removed" picture (or a 404)
export async function imgurStatus(id, ext, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(imgurUrl(id, ext), {
      method: 'GET',
      redirect: 'manual',
      headers: { Range: 'bytes=0-0', 'User-Agent': 'Mozilla/5.0' },
      signal: AbortSignal.timeout(IMGUR_TIMEOUT_MS),
    });
    res.body?.cancel?.().catch(() => {});
    if (res.status === 404 || res.status === 410) return 'removed';
    if (res.status >= 300 && res.status < 400) {
      return /removed/i.test(res.headers.get('location') || '') ? 'removed' : 'unknown';
    }
    if (res.status === 200 || res.status === 206) {
      return /^(image|video)\//.test(res.headers.get('content-type') || '') ? 'alive' : 'unknown';
    }
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

// Picks the capture to show: the same file type if archived, else any image
// (a video can't play a GIF, so videos only take video captures)
export function pickCapture(rows, id, ext) {
  const exact = new RegExp(`/${id}\\.([a-zA-Z0-9]+)$`);
  const captures = rows
    .map(([timestamp, original, mimetype]) => ({ timestamp, original, mimetype, ext: (exact.exec(original) || [])[1] }))
    .filter((c) => c.ext && /^\d{14}$/.test(c.timestamp));
  const wanted = isVideo(ext) ? /^video\// : /^image\//;
  const best =
    captures.find((c) => c.ext.toLowerCase() === ext && wanted.test(c.mimetype)) ||
    captures.find((c) => wanted.test(c.mimetype));
  return best ? `https://web.archive.org/web/${best.timestamp}id_/${best.original.replace(/^http:/, 'https:')}` : null;
}

export function createArchiveFinder({ fetchImpl = fetch, now = () => Date.now(), perMinute = CDX_PER_MINUTE, atOnce = CDX_AT_ONCE } = {}) {
  let recent = [];
  let pausedUntil = 0;
  let running = 0;

  const allowed = () => {
    const t = now();
    if (t < pausedUntil || running >= atOnce) return false;
    recent = recent.filter((s) => t - s < 60000);
    if (recent.length >= perMinute) return false;
    recent.push(t);
    return true;
  };

  // Returns the archived copy's URL, null when there isn't one, or undefined
  // when the archive couldn't be asked
  return async function findArchived(id, ext) {
    if (!allowed()) return undefined;
    const params = new URLSearchParams([
      ['url', `i.imgur.com/${id}.`],
      ['matchType', 'prefix'],
      ['filter', 'statuscode:200'],
      ['filter', 'mimetype:(image|video)/.*'],
      ['fl', 'timestamp,original,mimetype'],
      ['output', 'json'],
      ['limit', '20'],
    ]);
    running += 1;
    try {
      const res = await fetchImpl(`https://web.archive.org/cdx/search/cdx?${params}`, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(CDX_TIMEOUT_MS),
      });
      if (res.status === 429 || res.status === 503) {
        pausedUntil = now() + CDX_BACKOFF_MS;
        return undefined;
      }
      if (!res.ok) return undefined;
      const text = await res.text();
      const rows = text.trim() ? JSON.parse(text) : [];
      return pickCapture(rows.slice(1), id, ext);
    } catch {
      return undefined;
    } finally {
      running -= 1;
    }
  };
}

// Remembers answers so each image is only looked up once in a while, and
// shares one lookup between requests that arrive together
export function createImgurResolver({ fetchImpl = fetch, now = () => Date.now(), findArchived, waitMs = ARCHIVE_WAIT_MS } = {}) {
  const find = findArchived || createArchiveFinder({ fetchImpl, now });
  const cache = new Map();
  const pending = new Map();

  const remember = (key, result) => {
    if (result.kind === 'unsure') return result;
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { result, expires: now() + TTL[result.kind] });
    return result;
  };

  // Resolves once Imgur has answered: with the result, or for a removed image
  // with the archive search, which may still be running
  const start = async (id, ext, key) => {
    const status = await imgurStatus(id, ext, fetchImpl);
    if (status !== 'removed') {
      pending.delete(key);
      if (status === 'alive') return { result: remember(key, { kind: 'imgur', url: imgurUrl(id, ext) }) };
      return { result: { kind: 'unsure', url: imgurUrl(id, ext) } };
    }
    const archive = Promise.resolve(find(id, ext))
      .catch(() => undefined)
      .then((archived) => {
        pending.delete(key);
        if (archived) return remember(key, { kind: 'archived', url: archived });
        if (archived === null) return remember(key, { kind: 'missing' });
        return null; // the archive couldn't be asked
      });
    return { archive };
  };

  return async function resolve(id, ext) {
    const key = `${id}.${ext}`;
    const hit = cache.get(key);
    if (hit && hit.expires > now()) return hit.result;
    if (hit) cache.delete(key);
    let lookup = pending.get(key);
    if (!lookup) {
      lookup = start(id, ext, key);
      pending.set(key, lookup);
    }
    const { result, archive } = await lookup;
    if (result) return result;
    let timer;
    const answer = await Promise.race([
      archive,
      new Promise((done) => (timer = setTimeout(() => done(null), waitMs))),
    ]).finally(() => clearTimeout(timer));
    // Without an answer yet, try the archive's earliest copy of this exact
    // address; a 404 there shows the site's "no longer available" box
    return answer || { kind: 'unsure', url: guessedArchiveUrl(id, ext) };
  };
}
