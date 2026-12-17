import { describe, expect, it, vi } from 'vitest';
import { createArchiveFinder, createImgurResolver, imgurStatus, pickCapture } from '@/lib/imgur';

const response = (status, { headers = {}, body = '' } = {}) => new Response(status === 204 ? null : body, { status, headers });

// A fake network: Imgur answers per image id, the Wayback Machine's search per id
const network = ({ imgur = {}, cdx = {}, cdxStatus = 200 } = {}) =>
  vi.fn(async (url) => {
    const u = new URL(url);
    if (u.hostname === 'i.imgur.com') {
      const id = u.pathname.slice(1).split('.')[0];
      const kind = imgur[id] || 'removed';
      if (kind === 'alive') return response(206, { headers: { 'content-type': 'image/jpeg' } });
      if (kind === 'removed') return response(302, { headers: { location: 'https://i.imgur.com/removed.png' } });
      if (kind === 'gone') return response(404);
      return response(500);
    }
    if (u.hostname === 'web.archive.org') {
      if (cdxStatus !== 200) return response(cdxStatus);
      const id = u.searchParams.get('url').replace('i.imgur.com/', '').replace(/\.$/, '');
      const rows = cdx[id] || [];
      return response(200, { body: rows.length ? JSON.stringify([['timestamp', 'original', 'mimetype'], ...rows]) : '' });
    }
    throw new Error(`unexpected ${url}`);
  });

describe('imgur status', () => {
  it('tells a live image from a removed one', async () => {
    const fetchImpl = network({ imgur: { live1: 'alive', gone1: 'gone' } });
    expect(await imgurStatus('live1', 'jpg', fetchImpl)).toBe('alive');
    expect(await imgurStatus('dead1', 'jpg', fetchImpl)).toBe('removed');
    expect(await imgurStatus('gone1', 'jpg', fetchImpl)).toBe('removed');
  });

  it('is unsure when Imgur errors or can not be reached', async () => {
    expect(await imgurStatus('x', 'jpg', network({ imgur: { x: 'error' } }))).toBe('unknown');
    expect(await imgurStatus('x', 'jpg', vi.fn().mockRejectedValue(new Error('offline')))).toBe('unknown');
  });
});

describe('choosing an archived copy', () => {
  const rows = [
    ['20160601000000', 'http://i.imgur.com/abc.gif', 'image/gif'],
    ['20170101000000', 'https://i.imgur.com/abc.jpg', 'image/jpeg'],
    ['20180101000000', 'https://i.imgur.com/abcd.jpg', 'image/jpeg'],
  ];

  it('prefers the same file type and links the raw copy over https', () => {
    expect(pickCapture(rows, 'abc', 'jpg')).toBe('https://web.archive.org/web/20170101000000id_/https://i.imgur.com/abc.jpg');
    expect(pickCapture(rows, 'abc', 'png')).toBe('https://web.archive.org/web/20160601000000id_/https://i.imgur.com/abc.gif');
  });

  it('ignores other images whose id merely starts the same', () => {
    expect(pickCapture([rows[2]], 'abc', 'jpg')).toBeNull();
  });

  it('only gives a video a video copy', () => {
    expect(pickCapture(rows, 'abc', 'mp4')).toBeNull();
    expect(pickCapture([['20200101000000', 'https://i.imgur.com/abc.mp4', 'video/mp4']], 'abc', 'mp4')).toBe(
      'https://web.archive.org/web/20200101000000id_/https://i.imgur.com/abc.mp4',
    );
  });
});

describe('resolving an imgur image', () => {
  const cdx = { old1: [['20150101000000', 'https://i.imgur.com/old1.jpg', 'image/jpeg']] };

  it('sends live images to Imgur, removed ones to their archived copy, and reports lost ones', async () => {
    const resolve = createImgurResolver({ fetchImpl: network({ imgur: { live1: 'alive' }, cdx }) });
    expect(await resolve('live1', 'jpg')).toEqual({ kind: 'imgur', url: 'https://i.imgur.com/live1.jpg' });
    expect(await resolve('old1', 'jpg')).toEqual({
      kind: 'archived',
      url: 'https://web.archive.org/web/20150101000000id_/https://i.imgur.com/old1.jpg',
    });
    expect(await resolve('lost1', 'jpg')).toEqual({ kind: 'missing' });
  });

  it('remembers answers and shares a lookup between simultaneous requests', async () => {
    const fetchImpl = network({ cdx });
    const resolve = createImgurResolver({ fetchImpl });
    await Promise.all([resolve('old1', 'jpg'), resolve('old1', 'jpg')]);
    await resolve('old1', 'jpg');
    expect(fetchImpl).toHaveBeenCalledTimes(2); // one Imgur check, one archive search
  });

  it('looks again once an answer expires', async () => {
    let t = 0;
    const fetchImpl = network({ imgur: { live1: 'alive' } });
    const resolve = createImgurResolver({ fetchImpl, now: () => t });
    await resolve('live1', 'jpg');
    t += 8 * 24 * 60 * 60 * 1000;
    await resolve('live1', 'jpg');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('falls back to the earliest archived copy, unremembered, when the archive is rate limiting', async () => {
    const fetchImpl = network({ cdxStatus: 429 });
    const resolve = createImgurResolver({ fetchImpl });
    const first = await resolve('old1', 'jpg');
    expect(first).toEqual({ kind: 'unsure', url: 'https://web.archive.org/web/1id_/https://i.imgur.com/old1.jpg' });
    await resolve('old1', 'jpg');
    // Imgur is checked again, but the archive isn't asked again while it's paused
    expect(fetchImpl.mock.calls.filter(([url]) => url.includes('web.archive.org'))).toHaveLength(1);
  });

  it("doesn't keep a visitor waiting on a slow archive search, and uses its answer once it arrives", async () => {
    let finish;
    const findArchived = vi.fn(() => new Promise((done) => (finish = done)));
    const fetchImpl = network();
    const resolve = createImgurResolver({ fetchImpl, findArchived, waitMs: 10 });
    expect(await resolve('slow1', 'jpg')).toEqual({ kind: 'unsure', url: 'https://web.archive.org/web/1id_/https://i.imgur.com/slow1.jpg' });
    // A second visitor while the search runs doesn't start another one
    await resolve('slow1', 'jpg');
    expect(findArchived).toHaveBeenCalledTimes(1);
    finish('https://web.archive.org/web/20150101000000id_/https://i.imgur.com/slow1.jpg');
    await new Promise((done) => setTimeout(done, 0));
    expect(await resolve('slow1', 'jpg')).toMatchObject({ kind: 'archived' });
    expect(findArchived).toHaveBeenCalledTimes(1);
  });

  it('keeps archive searches under the per-minute limit', async () => {
    const fetchImpl = network({ cdx });
    const find = createArchiveFinder({ fetchImpl, perMinute: 2 });
    expect(await find('old1', 'jpg')).toMatch(/^https:\/\/web\.archive\.org/);
    expect(await find('old1', 'jpg')).toMatch(/^https:\/\/web\.archive\.org/);
    expect(await find('old1', 'jpg')).toBeUndefined();
  });

  it('runs only a few archive searches at once', async () => {
    let release;
    const gate = new Promise((done) => (release = done));
    const fetchImpl = vi.fn(async () => {
      await gate;
      return response(200, { body: '' });
    });
    const find = createArchiveFinder({ fetchImpl, atOnce: 2 });
    const first = [find('a1', 'jpg'), find('a2', 'jpg')];
    expect(await find('a3', 'jpg')).toBeUndefined();
    release();
    expect(await Promise.all(first)).toEqual([null, null]);
    expect(await find('a3', 'jpg')).toBeNull();
  });

  it('keeps sending images to Imgur when Imgur itself is unsure', async () => {
    const resolve = createImgurResolver({ fetchImpl: network({ imgur: { x: 'error' } }) });
    expect(await resolve('x', 'png')).toEqual({ kind: 'unsure', url: 'https://i.imgur.com/x.png' });
  });
});
