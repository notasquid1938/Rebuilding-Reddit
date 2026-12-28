import { sitemapBatches, indexPageCount } from '@/lib/sitemap';
import { SITE_URL } from '@/lib/site';

// A crawler follows only the group naming it, so each named group repeats
// what it may fetch. /stats/ is the visitor-analytics script and beacon:
// Googlebot ran it on every page it rendered, spending crawl budget on
// beacons Umami drops anyway. A user's comment list (noindex) reads the
// archive disk for every page, and its comments are crawlable on their threads
const PRIVATE = ['Disallow: /stats/', 'Disallow: /User/*/comments'];

// Crawlers slowed to a page every 5 seconds. ClaudeBot fetched ~7 pages a
// second from the archive disk, slowing the site for everyone; ExaSearchBot and
// Epochal-Search made ~300k requests a day each (Dec 27-28), three quarters of
// all traffic
const SLOWED = ['ClaudeBot', 'ExaSearchBot', 'Epochal-Search'];

// Crawlers turned away. AhrefsBot and SERankingBacklinksBot are SEO tools.
// PerplexityBot and Applebot ignored Crawl-delay at ~3 pages a second each
// (Oct 30-31), keeping the archive disk busy enough to crowd out Googlebot,
// and sent no visitors. Amazonbot, Reflectionbot and ElevenlabsCrawler are AI
// crawlers that kept the archive disk saturated overnight (Nov 11, ~35k, ~20k
// and several thousand pages a day) and sent no visitors either. GPTBot is
// OpenAI's training crawler, ~6,000 pages an hour (Nov 14-15); ChatGPT search
// uses OAI-SearchBot, which stays allowed. meta-externalagent (Meta's AI
// training crawler, 18-36k pages a day) and ShapBot (189-266k a day, Nov
// 20-21) sent no visitors either
const BLOCKED = [
  'AhrefsBot',
  'SERankingBacklinksBot',
  'PerplexityBot',
  'Applebot',
  'Amazonbot',
  'Reflectionbot',
  'ElevenlabsCrawler',
  'GPTBot',
  'meta-externalagent',
  'ShapBot',
];

const RULES = [
  ...SLOWED.flatMap((agent) => [`User-agent: ${agent}`, 'Crawl-delay: 5', 'Allow: /', ...PRIVATE, '']),
  ...BLOCKED.flatMap((agent) => [`User-agent: ${agent}`, 'Disallow: /', '']),
  'User-agent: *',
  'Allow: /',
  ...PRIVATE,
  '',
];

// Lists every page of the sitemap index (see lib/sitemap.js)
function Robots() {
  // getServerSideProps writes the response
}

export async function getServerSideProps({ res }) {
  let pages = 1;
  try {
    pages = indexPageCount((await sitemapBatches()).length);
  } catch (error) {
    console.error('Error counting sitemap pages:', error.message);
  }
  const sitemaps = Array.from({ length: pages }, (_, i) => `Sitemap: ${SITE_URL}/sitemap.xml${i ? `?page=${i + 1}` : ''}`);
  res.setHeader('Content-Type', 'text/plain');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.write([...RULES, ...sitemaps, ''].join('\n'));
  res.end();
  return { props: {} };
}

export default Robots;
