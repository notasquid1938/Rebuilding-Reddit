import { test, expect } from '@playwright/test';
import { FIXTURE } from './fixtures';

const get = async (request, url, status = 200) => {
  const response = await request.get(url);
  expect(response.status(), url).toBe(status);
  return response.json();
};

test.describe('AvailableDates', () => {
  test('lists loaded months', async ({ request }) => {
    expect((await get(request, '/api/AvailableDates')).collections).toEqual(FIXTURE.months);
  });
});

test.describe('Posts', () => {
  test('top feed is sorted by score across months', async ({ request }) => {
    const posts = await get(request, '/api/Posts?startDate=2005-06&endDate=2006-12&page=1&limit=8');
    expect(posts.map((p) => p.id)).toEqual(['b001', 'c001', 'b002', 'b003', 'b004', 'b005', 'd001', 'c002']);
    expect(posts[0]).toMatchObject({ title: 'Top &amp; best post of December', author: 'alice', score: 5000, subreddit: 'reddit.com' });
  });

  test('pages through the whole range without gaps or duplicates', async ({ request }) => {
    const ids = [];
    let previousScore = Infinity;
    for (let page = 1; page < 20; page++) {
      const posts = await get(request, `/api/Posts?startDate=2005-06&endDate=2006-12&page=${page}&limit=15`);
      for (const post of posts) {
        expect(post.score).toBeLessThanOrEqual(previousScore);
        previousScore = post.score;
        ids.push(post.id);
      }
      if (posts.length < 15) break;
    }
    expect(ids).toHaveLength(FIXTURE.postsInDefaultRange);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('all-time feed includes later months', async ({ request }) => {
    const posts = await get(request, '/api/Posts?page=1&limit=3');
    expect(posts.map((p) => p.id)).toEqual(['b001', 'c001', 'e001']);
  });

  test('community feed resolves the name case-insensitively', async ({ request }) => {
    const posts = await get(request, '/api/Posts?subreddit=PROGRAMMING&page=1&limit=4');
    expect(posts.map((p) => p.id)).toEqual(['c001', 'b002', 'b005', 'd001']);
    expect(posts.every((p) => p.subreddit === 'programming')).toBe(true);
  });

  test('user feed sorts by new and top', async ({ request }) => {
    const newest = await get(request, '/api/Posts?author=alice&sort=new&page=1&limit=10');
    expect(newest.map((p) => p.id)).toEqual(['e001', 'd001', 'c001', 'b001']);
    const top = await get(request, '/api/Posts?author=alice&sort=top&page=1&limit=10');
    expect(top.map((p) => p.id)).toEqual(['b001', 'c001', 'e001', 'd001']);
  });

  test('front page sorts other than top', async ({ request }) => {
    const ids = async (sort, range = 'startDate=2005-12&endDate=2005-12') =>
      (await get(request, `/api/Posts?${range}&sort=${sort}&page=1&limit=3`)).map((p) => p.id);
    expect(await ids('controversial')).toEqual(['b003', 'b002', 'b001']);
    expect(await ids('comments')).toEqual(['b003', 'b002', 'b001']);
    expect(await ids('new')).toEqual(['b005', 'b003', 'b002']);
    expect(await ids('old', 'all=1')).toEqual(['b100', 'b101', 'b102']);
    expect(await ids('new', 'all=1')).toEqual(['e001', 'e104', 'e103']);
  });

  test('community feed sorts other than top', async ({ request }) => {
    const newest = await get(request, '/api/Posts?subreddit=programming&sort=new&page=1&limit=2');
    expect(newest.map((p) => p.id)).toEqual(['d001', 'd107']);
    const oldest = await get(request, '/api/Posts?subreddit=programming&sort=old&page=1&limit=2');
    expect(oldest.map((p) => p.id)).toEqual(['b101', 'b104']);
    const discussed = await get(request, '/api/Posts?subreddit=programming&sort=comments&page=1&limit=1');
    expect(discussed.map((p) => p.id)).toEqual(['b002']);
  });

  test('pages through a rollup sort without gaps or duplicates', async ({ request }) => {
    const ids = [];
    for (let page = 1; page < 20; page++) {
      const response = await request.get(`/api/Posts?startDate=2005-06&endDate=2006-12&sort=new&page=${page}&limit=15`);
      expect(response.headers()['x-feed-truncated']).toBeUndefined();
      const posts = await response.json();
      ids.push(...posts.map((p) => p.id));
      // Pages without posts removed on request come back short but aren't the last
      const removed = Number(response.headers()['x-feed-removed'] || 0);
      if (posts.length + removed < 15) break;
    }
    expect(ids).toHaveLength(FIXTURE.postsInDefaultRange);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('user feed sorts', async ({ request }) => {
    const ids = async (sort) => (await get(request, `/api/Posts?author=alice&sort=${sort}&page=1&limit=10`)).map((p) => p.id);
    expect(await ids('old')).toEqual(['b001', 'c001', 'd001', 'e001']);
    expect((await ids('comments'))[0]).toBe('b001');
  });

  test('unknown sorts fall back to top', async ({ request }) => {
    const posts = await get(request, '/api/Posts?startDate=2005-06&endDate=2006-12&sort=hot&page=1&limit=1');
    expect(posts[0].id).toBe('b001');
  });

  test('string scores and timestamps from old dumps are numbers', async ({ request }) => {
    const posts = await get(request, '/api/Posts?author=alice&page=1&limit=1');
    expect(typeof posts[0].score).toBe('number');
    const [deleted] = (await get(request, '/api/Posts?startDate=2005-12&endDate=2005-12&page=1&limit=50'))
      .filter((p) => p.id === 'b004');
    expect(deleted).toMatchObject({ author: '[deleted]', score: 150, created_utc: 1134000000 });
  });

  for (const [query, why] of [
    ['startDate=2005-6', 'bad month'],
    ['startDate=2020-13', 'month 13'],
    ['subreddit=bad%20name', 'bad subreddit'],
    ['author=%5Bdeleted%5D', 'bad author'],
    ['page=10001', 'page out of range'],
    ['startDate=2005-12&startDate=2006-01', 'repeated parameter'],
  ]) {
    test(`rejects ${why}`, async ({ request }) => {
      await get(request, `/api/Posts?${query}`, 400);
    });
  }
});

test.describe('ID', () => {
  test('finds a post in any month', async ({ request }) => {
    expect(await get(request, '/api/ID?id=b001')).toMatchObject({ id: 'b001', num_comments: 5 });
    expect(await get(request, '/api/ID?id=E001')).toMatchObject({ id: 'e001', subreddit: 'AskHistory' });
  });

  test('returns detail fields', async ({ request }) => {
    expect(await get(request, '/api/ID?id=b002')).toMatchObject({
      is_self: true,
      selftext: 'Line one\n\n**bold** text,\ta tab and a NUL char &amp;gt; quoted',
    });
    expect(await get(request, '/api/ID?id=b005')).toMatchObject({ locked: true, stickied: true, flair: 'Discussion' });
  });

  test('404s for unknown ids and 400s for invalid ones', async ({ request }) => {
    await get(request, '/api/ID?id=zzzzzz', 404);
    await get(request, '/api/ID?id=b0%2001', 400);
    await get(request, '/api/ID', 400);
  });
});

test.describe('Comments', () => {
  test('builds the tree across monthly tables', async ({ request }) => {
    const { available, comments } = await get(request, '/api/Comments?id=b001&month=2005-12');
    expect(available).toBe(true);
    expect(comments.map((c) => c.id)).toEqual(['k001', 'm001', 'k004', 'k005', 'k006']);
    expect(comments[0].replies[0]).toMatchObject({ id: 'k002', author: 'alice' });
    expect(comments[0].replies[0].replies[0]).toMatchObject({ id: 'k003', body: 'Nested reply' });
    expect(comments[2]).toMatchObject({ author: '[deleted]', body: '[removed]' });
  });

  test('sorts comments', async ({ request }) => {
    const ids = async (sort) =>
      (await get(request, `/api/Comments?id=b001&month=2005-12&sort=${sort}`)).comments.map((c) => c.id);
    expect(await ids('new')).toEqual(['m001', 'k006', 'k005', 'k004', 'k001']);
    expect(await ids('old')).toEqual(['k001', 'k004', 'k005', 'k006', 'm001']);
    expect(await ids('controversial')).toEqual(['k005', 'k001', 'm001', 'k004', 'k006']);
    const { comments } = await get(request, '/api/Comments?id=b001&month=2005-12&sort=controversial');
    expect(comments[0].controversial).toBe(true);
    expect(comments[1].controversial).toBe(false);
  });

  test('pages top-level comments', async ({ request }) => {
    const { comments } = await get(request, '/api/Comments?id=b001&month=2005-12&page=2&commentsPerPage=2');
    expect(comments.map((c) => c.id)).toEqual(['k004', 'k005']);
  });

  test('serves comments on a post no archive has', async ({ request }) => {
    const { comments } = await get(request, '/api/Comments?id=c0zz&month=2006-01');
    expect(comments.map((c) => c.id)).toEqual(['m101']);
    expect(comments[0].replies.map((c) => c.id)).toEqual(['m102', 'm105']);
  });

  test('reports months without comment dumps', async ({ request }) => {
    expect(await get(request, '/api/Comments?id=e001&month=2010-06')).toEqual({ available: false, comments: [] });
  });

  test('counts comments', async ({ request }) => {
    expect(await get(request, '/api/CommentCount?id=b001&month=2005-12')).toEqual({ available: true, totalComments: 8 });
  });

  test('loads replies', async ({ request }) => {
    const { replies } = await get(request, '/api/Replies?commentId=k002&month=2005-12');
    expect(replies.map((r) => r.id)).toEqual(['k003']);
  });

  test('validates input', async ({ request }) => {
    await get(request, '/api/Comments?id=b001&commentsPerPage=500', 400);
    await get(request, '/api/Comments?id=b001&month=2005', 400);
    await get(request, '/api/Replies', 400);
  });
});

test.describe('Subreddit', () => {
  test('merges archive stats with the about page', async ({ request }) => {
    const info = await get(request, '/api/Subreddit?name=programming');
    expect(info).toMatchObject({ name: 'programming', posts: 30, months: 3, firstMonth: '2005-12', lastMonth: '2006-02' });
    expect(info.about).toMatchObject({ title: 'Programming!', subscribers: 200000, color: '#336699', unavailable: false });
    expect(info.about.bannerUrl).toMatch(/^data:image\/svg\+xml/);
  });

  test('flags communities known only by name', async ({ request }) => {
    expect((await get(request, '/api/Subreddit?name=GoneSub')).about.unavailable).toBe(true);
  });

  test('404s for unknown communities', async ({ request }) => {
    await get(request, '/api/Subreddit?name=neverexisted', 404);
    await get(request, '/api/Subreddit?name=bad%20name', 400);
  });
});

test.describe('TopCommunities', () => {
  test('all time', async ({ request }) => {
    const { communities } = await get(request, '/api/TopCommunities');
    expect(communities.slice(0, 2).map((c) => c.name).sort()).toEqual(['programming', 'reddit.com']);
    expect(communities[2]).toEqual({ name: 'science', posts: 27 });
  });

  test('for a date range', async ({ request }) => {
    const { communities } = await get(request, '/api/TopCommunities?startDate=2010-01&endDate=2010-12');
    expect(communities).toEqual([{ name: 'AskHistory', posts: 6 }]);
  });

  test('rejects months that do not exist', async ({ request }) => {
    await get(request, '/api/TopCommunities?startDate=2020-13&endDate=2020-12', 400);
  });
});

test.describe('SubredditHistory', () => {
  test('lists posts per month', async ({ request }) => {
    expect(await get(request, '/api/SubredditHistory?name=PROGRAMMING')).toEqual({
      months: [
        { month: '2005-12', posts: 15 },
        { month: '2006-01', posts: 11 },
        { month: '2006-02', posts: 4 },
      ],
    });
    expect(await get(request, '/api/SubredditHistory?name=neverexisted')).toEqual({ months: [] });
    await get(request, '/api/SubredditHistory?name=bad%20name', 400);
  });
});

test.describe('Random', () => {
  test('redirects to a thread', async ({ request }) => {
    const response = await request.get('/random', { maxRedirects: 0 });
    expect(response.status()).toBe(307);
    expect(response.headers().location).toMatch(/^\/Thread\/[0-9a-z]+$/);
  });

  test('stays in a community', async ({ request }) => {
    for (let i = 0; i < 5; i++) {
      const location = (await request.get('/random?subreddit=programming', { maxRedirects: 0 })).headers().location;
      const id = location.split('/').pop();
      expect((await get(request, `/api/ID?id=${id}`)).subreddit).toBe('programming');
    }
  });

  test('falls back to the community page when it has no posts', async ({ request }) => {
    const response = await request.get('/random?subreddit=neverexisted', { maxRedirects: 0 });
    expect(response.headers().location).toBe('/r/neverexisted');
  });
});

test.describe('User', () => {
  test('gives first and latest post dates and months with posts', async ({ request }) => {
    const stats = await get(request, '/api/User?name=alice');
    expect(stats).toEqual({
      name: 'alice',
      firstPost: Date.UTC(2005, 11, 10) / 1000,
      lastPost: Date.UTC(2010, 5, 15) / 1000,
      activeMonths: 4,
    });
  });

  test('has no dates for an account without posts', async ({ request }) => {
    expect(await get(request, '/api/User?name=nobody_here')).toMatchObject({ firstPost: null, lastPost: null });
  });
});

test.describe('SearchSuggestions', () => {
  test('matches a prefix', async ({ request }) => {
    const { suggestions } = await get(request, '/api/SearchSuggestions?query=PROG');
    expect(suggestions[0]).toMatchObject({ name: 'programming', posts: 30 });
  });

  test('ignores unsafe queries', async ({ request }) => {
    expect((await get(request, "/api/SearchSuggestions?query=a'%20OR%201=1")).suggestions).toEqual([]);
  });
});

test.describe('SubredditIcons', () => {
  test('serves archived icons by lowercase name', async ({ request }) => {
    for (const name of ['programming', 'PROGRAMMING']) {
      const response = await request.get(`/api/SubredditIcons?subreddit=${name}`);
      expect(response.headers()['content-type']).toBe('image/png');
    }
  });

  test('generates a placeholder otherwise', async ({ request }) => {
    const response = await request.get('/api/SubredditIcons?subreddit=pics');
    expect(response.headers()['content-type']).toBe('image/svg+xml');
  });

  test('rejects path traversal', async ({ request }) => {
    expect((await request.get('/api/SubredditIcons?subreddit=..%2F..%2Fetc')).status()).toBe(400);
  });
});

test.describe('Sitemaps', () => {
  test('index lists every month', async ({ request }) => {
    const response = await request.get('/sitemap.xml');
    expect(response.status()).toBe(200);
    const xml = await response.text();
    for (const month of FIXTURE.months) expect(xml).toContain(`/Sitemap/${month.replace('-', '_')}-1`);
  });

  test('month sitemap lists threads', async ({ request }) => {
    const xml = await (await request.get('/Sitemap/2005_12-1')).text();
    for (const id of ['b001', 'b005', 'b100', 'b113']) expect(xml).toContain(`/Thread/${id}<`);
    // b0r1 was removed on request; b0r2 (removed through its author) still answers 410 if crawled
    expect(xml).not.toContain('/Thread/b0r1<');
    expect(xml.match(/<url>/g)).toHaveLength(46);
  });

  test('pages only this site has come first', async ({ request }) => {
    const index = await (await request.get('/sitemap.xml')).text();
    const first = index.indexOf('/Sitemap/unavailable-communities<');
    expect(first).toBeGreaterThan(-1);
    expect(index.indexOf('/Sitemap/recovered-threads<')).toBeGreaterThan(first);
    expect(index.indexOf('/Sitemap/2005_12-1<')).toBeGreaterThan(first);

    const communities = await (await request.get('/Sitemap/unavailable-communities')).text();
    expect(communities).toContain('/r/science</loc>');
    expect(communities).not.toContain('/r/programming</loc>');
    // GoneSub was banned before any of its posts were archived
    expect(communities).not.toContain('GoneSub');

    const recovered = await request.get('/Sitemap/recovered-threads');
    expect(recovered.status()).toBe(200);
    expect(await recovered.text()).toContain('<urlset');
  });

  test('batches and index pages past the end are 404s', async ({ request }) => {
    expect((await request.get('/Sitemap/2005_12-2')).status()).toBe(404);
    expect((await request.get('/Sitemap/1999_01-1')).status()).toBe(404);
    expect((await request.get('/sitemap.xml?page=2')).status()).toBe(404);
    expect((await request.get('/sitemap.xml?page=x')).status()).toBe(404);
  });

  test('robots.txt lists the sitemap index', async ({ request }) => {
    const text = await (await request.get('/robots.txt')).text();
    expect(text).toContain('User-agent: *');
    expect(text).toMatch(/^Sitemap: http:\/\/127\.0\.0\.1:\d+\/sitemap\.xml$/m);
    expect(text).not.toContain('page=2');
  });

  test('robots.txt slows ClaudeBot and turns away SEO tools and AI crawlers that send no visitors', async ({ request }) => {
    const text = await (await request.get('/robots.txt')).text();
    for (const agent of ['ClaudeBot', 'ExaSearchBot', 'Epochal-Search']) {
      expect(text).toContain(`User-agent: ${agent}\nCrawl-delay: 5\nAllow: /\nDisallow: /stats/\n`);
    }
    const blocked = ['AhrefsBot', 'SERankingBacklinksBot', 'PerplexityBot', 'Applebot', 'Amazonbot', 'Reflectionbot', 'ElevenlabsCrawler', 'GPTBot', 'meta-externalagent', 'ShapBot'];
    for (const agent of blocked) {
      expect(text).toMatch(new RegExp(`User-agent: ${agent}\\nDisallow: /\\n\\n`));
    }
    expect(text).not.toContain('OAI-SearchBot');
    expect(text).toMatch(/User-agent: \*\nAllow: \//);
  });

  test('/open sends a Reddit link to its archived copy', async ({ request }) => {
    const open = (url) => request.get(`/open?url=${encodeURIComponent(url)}`, { maxRedirects: 0 });
    expect((await open('https://redd.it/B001')).headers().location).toBe('/Thread/b001');
    expect((await open('https://www.reddit.com/user/alice/comments/')).headers().location).toBe('/User/alice/comments');
    expect((await open('https://www.reddit.com/user/alice/submitted/')).headers().location).toBe('/User/alice');
    const notReddit = await open('https://example.com/');
    expect(notReddit.status()).toBe(200);
    expect(await notReddit.text()).toContain('noindex');
  });

  test('serves the IndexNow key as plain text', async ({ request }) => {
    const res = await request.get('/indexnow.txt');
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('text/plain');
    expect(await res.text()).toBe('test-indexnow-key');
  });

  test('robots.txt keeps crawlers away from the analytics beacon', async ({ request }) => {
    const text = await (await request.get('/robots.txt')).text();
    expect(text).toMatch(/User-agent: ClaudeBot\nCrawl-delay: 5\nAllow: \/\nDisallow: \/stats\/\nDisallow: \/User\/\*\/comments\n/);
    expect(text).toMatch(/User-agent: \*\nAllow: \/\nDisallow: \/stats\/\nDisallow: \/User\/\*\/comments\n/);
  });
});

test.describe('Removed on request', () => {
  test('a removed thread and its comments answer 410; its post is not found', async ({ request }) => {
    expect(await get(request, '/api/Comments?id=b0r1&month=2005-12', 410)).toEqual({ error: 'Removed on request' });
    expect(await get(request, '/api/CommentCount?id=B0R1&month=2005-12', 410)).toEqual({ error: 'Removed on request' });
    await get(request, '/api/ID?id=b0r1', 404);
    // Posted by a removed account
    await get(request, '/api/Comments?id=b0r2&month=2005-12', 410);
    await get(request, '/api/ID?id=b0r2', 404);
  });

  test('removed posts leave every feed', async ({ request }) => {
    expect(await get(request, '/api/Posts?subreddit=RemovalTest&startDate=2005-12&endDate=2005-12&sort=new')).toEqual([]);
    const all = await get(request, '/api/Posts?startDate=2005-12&endDate=2005-12&sort=new&limit=100');
    expect(all.map((p) => p.id)).not.toContain('b0r1');
    expect(all.map((p) => p.id)).not.toContain('b0r2');
    expect(await get(request, '/api/Posts?author=RemovedUser&sort=new')).toEqual([]);
  });

  test('a removed comment keeps its place without its author or text', async ({ request }) => {
    const { comments } = await get(request, '/api/Comments?id=b001&month=2005-12');
    const removed = comments.find((c) => c.id === 'k006');
    expect(removed).toMatchObject({ author: '[deleted]', body: '[removed on request]', score: 0, removed: true });
    // By a removed account, one level down
    const reply = comments[0].replies.find((c) => c.id === 'k007');
    expect(reply).toMatchObject({ author: '[deleted]', body: '[removed on request]', removed: true });
    expect(JSON.stringify(comments)).not.toMatch(/RemovedUser|Comment removed on request|Reply by an account removed/);
  });

  test("a removed user's stats answer 410", async ({ request }) => {
    expect(await get(request, '/api/User?name=removeduser', 410)).toEqual({ error: 'Removed on request' });
  });
});

test.describe('UserComments', () => {
  test("lists a user's comments newest first, across months, with their threads", async ({ request }) => {
    const data = await get(request, '/api/UserComments?name=carol');
    expect(data.comments.map((c) => c.id)).toEqual(['m003', 'm002', 'k001']);
    expect(data).toMatchObject({ total: 3, hasMore: false, coverage: { indexedMonths: 2, commentMonths: 2, since: '2005-12' } });
    expect(data.comments[0]).toMatchObject({
      author: 'carol',
      body: 'Second thought on the January winner',
      subreddit: 'programming',
      month: '2006-01',
      post: { id: 'c001', title: 'January winner', author: 'alice' },
    });
    expect(data.comments[2]).toMatchObject({ month: '2005-12', post: { id: 'b001', title: 'Top &amp; best post of December' } });
  });

  test('keeps a comment on a post no archive has, without a title', async ({ request }) => {
    const { comments } = await get(request, '/api/UserComments?name=kate');
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatchObject({ id: 'm101', subreddit: 'programming', post: { id: 'c0zz', title: null } });
  });

  test('leaves out comments removed on request, and answers 410 for removed users', async ({ request }) => {
    expect(await get(request, '/api/UserComments?name=zed')).toMatchObject({ comments: [] });
    expect(await get(request, '/api/UserComments?name=RemovedUser', 410)).toEqual({ error: 'Removed on request' });
  });

  test('an account with no comments, past the last page, and bad input', async ({ request }) => {
    expect(await get(request, '/api/UserComments?name=nobody_here')).toMatchObject({ comments: [], total: 0, hasMore: false });
    expect(await get(request, '/api/UserComments?name=carol&page=2')).toMatchObject({ comments: [], total: 3 });
    await get(request, '/api/UserComments?name=bad%20name', 400);
    await get(request, '/api/UserComments?name=carol&page=0', 400);
  });
});

test.describe('Requests', () => {
  const good = { kind: 'data', details: 'r/pics, for a study', email: 'api@example.com', token: 'good' };

  test('only takes complete requests that pass the spam check', async ({ request }) => {
    const send = (data) => request.post('/api/Requests', { data });
    expect((await request.get('/api/Requests')).status()).toBe(405);
    expect((await send({ ...good, email: 'a@example.com, b@example.com' })).status()).toBe(400);
    expect((await send({ ...good, token: 'bad' })).status()).toBe(403);
    expect((await send({ ...good, token: undefined })).status()).toBe(403);
    const ok = await send(good);
    expect(ok.status()).toBe(201);
    expect(ok.headers()['cache-control']).toBe('no-store');
    expect(Object.keys(await ok.json())).toEqual(['ref']);
  });

  test('a request is kept when its email copy fails', async ({ request }) => {
    const response = await request.post('/api/Requests', { data: { ...good, details: 'MAKE THE EMAIL FAIL' } });
    expect(response.status()).toBe(201);
  });
});
