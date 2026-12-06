import path from 'path';
import fs from 'fs';
import { checkRateLimit, getClientIp } from '../../middleware/rateLimit';
import { IMGUR_EXTS, TTL, createImgurResolver } from '../../lib/imgur';

// Runtime mount (see docker-compose.yml), deliberately excluded from build tracing
const DATA_DIR = process.env.DATA_DIR || path.join(/*turbopackIgnore: true*/ process.cwd(), '../Data');
const IMAGES_DIR = path.join(DATA_DIR, 'imgur/images');
const SUPPORTED_EXTENSIONS = ['png', 'jpeg', 'jpg', 'gif', 'webp', 'tiff'];
const CONTENT_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', tiff: 'image/tiff' };

// Cache of image id -> archived file (or null when not archived)
const imageCache = new Map();
const resolveImgur = createImgurResolver();

function findArchivedImage(imageId) {
  if (imageCache.has(imageId)) return imageCache.get(imageId);
  let found = null;
  for (const ext of SUPPORTED_EXTENSIONS) {
    const fullPath = path.join(IMAGES_DIR, `${imageId}.${ext}`);
    if (fs.existsSync(/*turbopackIgnore: true*/ fullPath)) {
      found = { path: fullPath, ext };
      break;
    }
  }
  if (imageCache.size > 10000) imageCache.clear();
  imageCache.set(imageId, found);
  return found;
}

// Serves an image from the local Imgur archive (Data/imgur/images/<id>.<ext>)
// when present. Otherwise it sends the browser to Imgur, or, for images Imgur
// has removed, to the Wayback Machine's copy; with neither it answers 404 so
// the page shows its "no longer available" box.
export default async (req, res) => {
  // Rate limiting
  const ip = getClientIp(req);
  if (!checkRateLimit(req, ip, 400, 60000)) {
    return res.status(429).json({ error: 'Too many requests. Please try again later.' });
  }

  // Accept "abc123" as well as "abc123.jpg"
  const match = /^([a-zA-Z0-9]{1,50})(?:\.([a-zA-Z0-9]{2,5}))?$/.exec(req.query.id || '');
  if (!match) {
    return res.status(400).json({ error: 'Invalid image ID format' });
  }
  const [, imageId, requestedExt] = match;
  const wanted = (requestedExt || '').toLowerCase();
  const ext = IMGUR_EXTS.includes(wanted) ? wanted : 'jpg';

  try {
    const archived = ext !== 'mp4' && findArchivedImage(imageId);
    if (archived) {
      res.writeHead(200, {
        'Content-Type': CONTENT_TYPES[archived.ext],
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
      return res.end(fs.readFileSync(/*turbopackIgnore: true*/ archived.path));
    }

    const found = await resolveImgur(imageId, ext);
    res.setHeader('Cache-Control', `public, max-age=${Math.round(TTL[found.kind] / 1000)}`);
    if (found.kind === 'missing') {
      return res.status(404).json({ error: 'Image no longer available' });
    }
    res.redirect(302, found.url);
  } catch (error) {
    console.error('Error fetching Image:', error);
    res.status(500).json({
      error: 'Internal Server Error',
      message: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
};
