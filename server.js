'use strict';
const http = require('node:http');
const https = require('node:https');

const pool = new https.Agent({ keepAlive: true, maxSockets: 24, maxFreeSockets: 6 });
const defaults = 'https://gd.sterwickg.dev,https://elisgdwebport2.surge.sh,http://elisgdwebport2.surge.sh,localhost,blob:';
const origins = new Set((process.env.ALLOWED_ORIGINS || defaults)
  .split(',').map(s => s.trim()).filter(Boolean));
function allowsOrigin(origin) {
  if (!origin) return false;
  if (origins.has('blob:') && /^blob:/i.test(origin)) return true;
  if (origins.has('localhost') && /^https?:\/\/localhost(?::\d{1,5})?$/i.test(origin)) {
    return URL.canParse(origin);
  }
  return origin !== 'localhost' && origins.has(origin);
}
const maxBody = 4 * 1024 * 1024;
const route = /^\/odproxy\/(www\.boomlings\.com|boomlings\.com)\/database\/((?:accounts\/)?[A-Za-z0-9_-]+\.php)(\?[^#]*)?$/;

function forward({ hostname, path, method, body, signal }) {
  return new Promise((resolve, reject) => {
    const headers = method === 'POST' ? {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': body.length
    } : {};
    const upstream = https.request({
      hostname, path, method, headers, agent: pool, signal
    }, resolve);
    upstream.on('error', reject);
    upstream.end(body);
  });
}

function createServer(send = forward) {
  let active = 0;
  return http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Vary', 'Origin');
    function finish(status, message = '') {
      res.writeHead(status);
      res.end(message);
    }
    if (req.url === '/health' && req.method === 'GET') return finish(200, 'ok');
    const origin = req.headers.origin;
    if (!allowsOrigin(origin)) return finish(403, 'Origin is not allowed.');
    res.setHeader('Access-Control-Allow-Origin', origin);
    const match = route.exec(req.url);
    if (!match) return finish(404, 'Unknown route.');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
      return finish(204);
    }
    if (!['GET', 'POST'].includes(req.method)) return finish(405);
    if (Number(req.headers['content-length']) > maxBody) return finish(413);
    if (active >= 32) return finish(503, 'Busy.');

    active++;
    const controller = new AbortController();
    res.once('close', () => { if (!res.writableFinished) controller.abort(); });
    let timer;
    try {
      const chunks = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > maxBody) return finish(413);
        chunks.push(chunk);
      }
      if (length && req.method !== 'POST') return finish(400);
      const timeout = match[2].startsWith('accounts/') ? 15000 : 4200;
      timer = setTimeout(() => controller.abort(), timeout);
      const upstream = await send({
        hostname: match[1], path: '/database/' + match[2] + (match[3] || ''),
        method: req.method, body: Buffer.concat(chunks), signal: controller.signal
      });
      // Never follow upstream redirects or propagate cookies or executable HTML.
      if (upstream.statusCode >= 300 && upstream.statusCode < 400) {
        upstream.destroy();
        return finish(502, 'Unexpected redirect.');
      }
      res.statusCode = upstream.statusCode;
      for await (const chunk of upstream) {
        if (!res.write(chunk)) await require('node:events').once(res, 'drain', { signal: controller.signal });
      }
      res.end();
    } catch {
      if (res.headersSent || res.destroyed) res.destroy();
      else if (controller.signal.aborted) finish(504, 'Upstream timeout.');
      else finish(502, 'Upstream request failed.');
    } finally {
      clearTimeout(timer);
      active--;
    }
  });
}

module.exports = { createServer };
if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  createServer().listen(port, '0.0.0.0', () => console.log(`Listening on ${port}`));
}
