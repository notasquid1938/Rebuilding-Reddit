import { afterEach, describe, expect, it, vi } from 'vitest';
import { LIMITS, parseRequest, requestMail, requestRef } from '@/lib/siteRequests';

const removal = { kind: 'removal', pages: 'u/Someone', relation: 'own', details: '', email: 'me@example.com' };

describe('parseRequest', () => {
  it('takes a complete request and drops anything extra', () => {
    expect(parseRequest({ ...removal, status: 'done', email: ' me@example.com ' })).toEqual({ request: removal });
    expect(parseRequest({ kind: 'data', details: 'r/pics', email: 'me@example.com', pages: 'x' }).request).toEqual({
      kind: 'data', pages: '', relation: null, details: 'r/pics', email: 'me@example.com',
    });
  });

  it('names the field to fix', () => {
    const field = (change) => parseRequest({ ...removal, ...change }).field;
    expect(field({ kind: 'constructor' })).toBe('kind');
    expect(field({ pages: ' \n ' })).toBe('pages');
    expect(field({ pages: 'x'.repeat(LIMITS.pages + 1) })).toBe('pages');
    expect(field({ relation: 'toString' })).toBe('relation');
    expect(field({ relation: 'other' })).toBe('details');
    expect(field({ details: 'x'.repeat(LIMITS.details + 1) })).toBe('details');
    expect(parseRequest({ kind: 'data', email: 'me@example.com' }).field).toBe('details');
    for (const body of [null, undefined, 'x', []]) expect(parseRequest(body).field).toBe('kind');
  });

  it('only takes one plain email address', () => {
    for (const email of ['', 'me', 'me@host', 'a@example.com,b@example.com', 'a@example.com b@example.com',
      'Me <me@example.com>', 'me@example.com\nBcc: x@example.com', ['me@example.com'], `${'x'.repeat(250)}@a.com`]) {
      expect(parseRequest({ ...removal, email }).field).toBe('email');
    }
    expect(parseRequest({ ...removal, email: "o'brien+tag@mail.example.co.uk" }).request).toBeTruthy();
  });

  it('strips characters that could hide text', () => {
    expect(parseRequest({ ...removal, details: 'a\u001b[2Jb\u202ec\r\nd\te' }).request.details).toBe('a[2Jbc\nd\te');
  });
});

describe('requestMail', () => {
  it('has the whole request, with only its number in the subject', () => {
    const mail = requestMail(requestRef(22), { ...removal, details: 'Thanks' });
    expect(mail.subject).toBe('Removal request REQ-0022');
    expect(mail.text).toBe(
      'Removal request REQ-0022\nFrom: me@example.com\n\nPages:\nu/Someone\n\nWhy: I wrote it, or it is my account\n\nDetails:\nThanks\n'
    );
  });

  it('cuts a very long list short', () => {
    const mail = requestMail('REQ-0001', { ...removal, pages: 'x'.repeat(50000) });
    expect(mail.text.length).toBeLessThan(21000);
    expect(mail.text).toContain('cut short');
  });
});

describe('an hourly rate limit', () => {
  afterEach(() => vi.useRealTimers());

  it('lasts the hour', async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const { checkRateLimit: check } = await import('@/middleware/rateLimit');
    const req = { url: '/api/Requests' };
    const hour = 60 * 60 * 1000;
    expect([1, 2, 3].map(() => check(req, 'ip', 2, hour))).toEqual([true, true, false]);
    vi.advanceTimersByTime(11 * 60 * 1000); // past two clean-ups
    expect(check(req, 'ip', 2, hour)).toBe(false);
    vi.advanceTimersByTime(hour);
    expect(check(req, 'ip', 2, hour)).toBe(true);
  });
});
