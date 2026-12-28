// Stands in for Cloudflare Turnstile and Resend (run-integration.sh starts it).
// A token of "good" passes the spam check; GET /emails lists what was "sent".
import { createServer } from 'node:http';

const emails = [];

createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const answer = (status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  if (req.method === 'GET' && req.url === '/emails') return answer(200, emails);
  if (req.url === '/siteverify') {
    const { secret, response } = JSON.parse(body);
    return answer(200, { success: secret === 'test-secret' && response === 'good' });
  }
  if (req.url === '/emails') {
    const email = JSON.parse(body);
    if (req.headers.authorization !== 'Bearer test-resend-key') return answer(401, { message: 'bad key' });
    if (email.text.includes('MAKE THE EMAIL FAIL')) return answer(500, { message: 'down' });
    emails.push(email);
    return answer(200, { id: String(emails.length) });
  }
  return answer(404, {});
}).listen(Number(process.env.STUB_PORT), '127.0.0.1');
