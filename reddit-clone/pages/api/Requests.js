import connectToDatabase from '@/db';
import { parseRequest, requestMail, requestRef } from '@/lib/siteRequests';
import { passesSpamCheck, sendCopy, turnstileSiteKey } from '@/lib/requestServices';
import { checkRateLimit, getClientIp } from '../../middleware/rateLimit';

const HOUR = 60 * 60 * 1000;

// Takes a request from the form on /removals: saves it, then emails a copy.
// Errors are logged without the request, which is private.
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!turnstileSiteKey()) return res.status(503).json({ error: 'The form is off. Please send an email instead.' });

  // Cloudflare's own header: a client can't add to it, unlike X-Forwarded-For
  const ip = req.headers['cf-connecting-ip'] || getClientIp(req);
  const tooMany = () =>
    res.status(429).json({ error: 'Too many requests. Please try again in an hour, or send an email.' });
  if (!checkRateLimit(req, ip, 10, HOUR)) return tooMany();

  const { request, error, field } = parseRequest(req.body);
  if (error) return res.status(400).json({ error, field });

  try {
    if (!(await passesSpamCheck(req.body.token, ip))) {
      return res.status(403).json({ error: 'The spam check did not pass. Please try again.', field: 'token' });
    }
  } catch (err) {
    console.error('Spam check unavailable:', err.message);
    return res.status(503).json({ error: 'The spam check is unavailable. Please try again later, or send an email.' });
  }

  // Counted after the spam check, so bots can't use up everyone's allowance
  if (!checkRateLimit(req, 'everyone', 50, HOUR)) return tooMany();

  let id;
  let db;
  try {
    db = await connectToDatabase();
    const { rows } = await db.query(
      'INSERT INTO site_requests (kind, email, pages, relation, details) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [request.kind, request.email, request.pages, request.relation, request.details]
    );
    id = rows[0].id;
  } catch (err) {
    console.error('Could not save a request:', err.code || err.message);
    return res.status(500).json({ error: 'Your request could not be saved. Please send an email instead.' });
  }

  // It's saved, so a failed copy doesn't fail the request (site_requests.py list shows it)
  const ref = requestRef(id);
  try {
    if (await sendCopy(requestMail(ref, request), request.email)) {
      await db.query('UPDATE site_requests SET copied_at = now() WHERE id = $1', [id]);
    }
  } catch (err) {
    console.error(`Could not email a copy of ${ref}:`, err.message);
  }
  return res.status(201).json({ ref });
}
