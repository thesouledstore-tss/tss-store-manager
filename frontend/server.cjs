/**
 * Static file server for the production Vite build.
 *
 * Railway runs `npm run build` and then `npm start`, so this serves dist/ with:
 *  - correct MIME types,
 *  - long-lived caching for fingerprinted assets but no caching for index.html,
 *    so a redeploy is picked up immediately,
 *  - SPA history fallback, which is what frontend/vercel.json provides on Vercel.
 *
 * Deliberately dependency-free: the frontend image stays small and there is no
 * extra package to keep patched for what is ~60 lines of node:http.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = process.env.PORT || 4173;
const DIST = path.join(__dirname, 'dist');
const INDEX = path.join(DIST, 'index.html');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json; charset=utf-8',
};

if (!fs.existsSync(INDEX)) {
  console.error(`No build found at ${DIST}. Run "npm run build" first.`);
  process.exit(1);
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, headers);
  res.end(body);
}

function serveFile(res, filePath, { immutable = false } = {}) {
  const ext = path.extname(filePath).toLowerCase();
  const cacheControl = immutable
    ? 'public, max-age=31536000, immutable'
    : 'no-cache';
  fs.createReadStream(filePath)
    .on('open', () => {
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': cacheControl,
        'X-Content-Type-Options': 'nosniff',
      });
    })
    .on('error', () => send(res, 500, 'Internal Server Error'))
    .pipe(res);
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return send(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
  }

  // Health endpoint so Railway can tell the container apart from a 404 page.
  const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  if (urlPath === '/healthz') {
    return send(res, 200, 'ok', { 'Content-Type': 'text/plain' });
  }

  // Resolve inside dist/ only — guards against ../ path traversal.
  const candidate = path.join(DIST, urlPath);
  const resolved = path.resolve(candidate);
  if (!resolved.startsWith(path.resolve(DIST))) {
    return send(res, 403, 'Forbidden');
  }

  if (urlPath !== '/' && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    // Vite fingerprints everything under /assets/, so it is safe to cache hard.
    return serveFile(res, resolved, { immutable: urlPath.startsWith('/assets/') });
  }

  // Anything else is a client-side route: hand back index.html.
  return serveFile(res, INDEX);
});

server.listen(PORT, () => {
  console.log(`TSS Store Dashboard frontend served from dist/ on port ${PORT}`);
});
