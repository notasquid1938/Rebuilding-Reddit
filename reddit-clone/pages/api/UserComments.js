import { checkRateLimit, getClientIp } from '../../middleware/rateLimit';
import { AUTHOR_RE } from '@/lib/submissions';
import { getUserComments, BusyError } from '@/lib/userComments';
import { getRemovals, isUserRemoved } from '@/lib/removals';

// A page of a user's comments, newest first (lib/userComments.js)
export default async function handler(req, res) {
  const ip = getClientIp(req);
  if (!checkRateLimit(req, ip, 60, 60000)) {
    return res.status(429).json({ error: 'Too many requests. Please try again later.' });
  }

  const { name } = req.query;
  if (typeof name !== 'string' || !AUTHOR_RE.test(name)) {
    return res.status(400).json({ error: 'Invalid user name' });
  }
  const page = req.query.page === undefined ? 1 : Number(req.query.page);
  if (!Number.isInteger(page) || page < 1 || page > 2000) {
    return res.status(400).json({ error: 'Invalid page' });
  }

  try {
    if (isUserRemoved(await getRemovals(), name)) {
      return res.status(410).json({ error: 'Removed on request' });
    }
    const result = await getUserComments(name, page);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.status(200).json(result);
  } catch (error) {
    if (error instanceof BusyError) {
      res.setHeader('Retry-After', '30');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(503).json({ error: 'The archive is busy. Try again in a moment.' });
    }
    console.error('Error fetching user comments:', error.message);
    res.setHeader('Cache-Control', 'no-store');
    res.status(error.code === '57014' ? 503 : 500).json({ error: 'Could not load comments' });
  }
}
