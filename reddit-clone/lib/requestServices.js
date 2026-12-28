// The outside services behind the request form, set up in .env (server only):
//   TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY   Cloudflare's spam check
//   RESEND_API_KEY, REQUESTS_FROM              email copies, and replies
//                                              (scripts/site_requests.py)
// Without the Turnstile keys the form is off and /removals explains how to ask
// by email instead. Without the Resend ones requests are saved but not emailed.
import { REMOVALS_EMAIL } from '@/lib/removalRequests';

const TIMEOUT_MS = 8000;

export const turnstileSiteKey = () =>
  (process.env.TURNSTILE_SECRET_KEY && process.env.TURNSTILE_SITE_KEY) || null;

export async function passesSpamCheck(token, ip) {
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  const response = await fetch(
    process.env.TURNSTILE_VERIFY_URL || 'https://challenges.cloudflare.com/turnstile/v0/siteverify',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: process.env.TURNSTILE_SECRET_KEY, response: token, remoteip: ip }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }
  );
  return (await response.json()).success === true;
}

// Emails the site's owner. Answering that email writes to the requester.
export async function sendCopy({ subject, text }, replyTo) {
  if (!process.env.RESEND_API_KEY || !process.env.REQUESTS_FROM) return false;
  const response = await fetch(process.env.RESEND_API_URL || 'https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.RESEND_API_KEY}` },
    body: JSON.stringify({
      from: process.env.REQUESTS_FROM,
      to: [process.env.REQUESTS_TO || REMOVALS_EMAIL],
      reply_to: replyTo,
      subject,
      text,
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`email service answered ${response.status}`);
  return true;
}
