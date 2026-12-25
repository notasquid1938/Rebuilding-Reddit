// Removal and data requests sent through the form on /removals. What a valid
// request looks like (shared by the form and pages/api/Requests.js) and the
// copy that's emailed to the site's owner. Requests are kept in the
// site_requests table and handled with scripts/site_requests.py; nothing on
// the site reads them back.
export const REQUEST_KINDS = { removal: 'Removal request', data: 'Data request' };

export const RELATIONS = {
  own: 'I wrote it, or it is my account',
  personal: 'It names me or shares my personal information',
  copyright: 'It is my copyrighted work',
  other: 'Something else',
};

export const LIMITS = { email: 254, pages: 200000, details: 5000 };

// One plain address: nothing that could smuggle in a second recipient or header
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

// Control characters have no place in a request and could hide text in a terminal
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

const text = (value) =>
  typeof value === 'string' ? value.replace(/\r\n?/g, '\n').replace(CONTROL_RE, '').trim() : '';

// { request } ready to store, or { error, field } naming what to fix
export function parseRequest(body) {
  const input = body && typeof body === 'object' ? body : {};
  const kind = text(input.kind);
  const fail = (field, error) => ({ field, error });
  if (!Object.hasOwn(REQUEST_KINDS, kind)) return fail('kind', 'Choose what your request is about.');

  const request = { kind, email: text(input.email), pages: '', relation: null, details: text(input.details) };
  if (kind === 'removal') {
    request.pages = text(input.pages);
    request.relation = text(input.relation);
    if (!request.pages) return fail('pages', 'Add at least one link or username.');
    if (request.pages.length > LIMITS.pages) {
      return fail('pages', 'That list is too long. Please split it into several requests.');
    }
    if (!Object.hasOwn(RELATIONS, request.relation)) return fail('relation', 'Choose why it should be removed.');
    if (request.relation === 'other' && !request.details) {
      return fail('details', 'Say why it should be removed.');
    }
  } else if (!request.details) {
    return fail('details', 'Say what data you need and what it is for.');
  }
  if (request.details.length > LIMITS.details) {
    return fail('details', `Please keep this under ${LIMITS.details} characters.`);
  }
  if (request.email.length > LIMITS.email || !EMAIL_RE.test(request.email)) {
    return fail('email', 'Enter an email address we can reply to.');
  }
  return { request };
}

export const requestRef = (id) => `REQ-${String(id).padStart(4, '0')}`;

// A long list is cut short in the email; the stored request has all of it
const MAIL_PAGES = 20000;

export function requestMail(ref, request) {
  const lines = [`${REQUEST_KINDS[request.kind]} ${ref}`, `From: ${request.email}`, ''];
  if (request.kind === 'removal') {
    const cut = request.pages.length > MAIL_PAGES;
    lines.push('Pages:', request.pages.slice(0, MAIL_PAGES) + (cut ? '\n[list cut short; the saved request has all of it]' : ''));
    lines.push('', `Why: ${RELATIONS[request.relation]}`);
  }
  if (request.details) lines.push('', 'Details:', request.details);
  return { subject: `${REQUEST_KINDS[request.kind]} ${ref}`, text: `${lines.join('\n')}\n` };
}
