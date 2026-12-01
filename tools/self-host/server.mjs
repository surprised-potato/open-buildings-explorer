#!/usr/bin/env node
/**
 * Serves the built app (dist/) and the generated data (public/data/) from this machine, nothing else.
 * Static files with HTTP range requests (PMTiles needs them), a single-page fallback, and GET /__health.
 *
 *   node tools/self-host/server.mjs            # http://127.0.0.1:8787
 *   PORT=9000 HOST=0.0.0.0 node ...            # HOST=0.0.0.0 also exposes it to the local network
 *
 * Data is read from public/data first (always the latest pipeline output), then from dist/ (the build copy).
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = path.join(ROOT, 'dist');
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '127.0.0.1';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.pmtiles': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
};

/** The file a URL path maps to, or null. Data comes from public/ first, everything else from dist/. */
async function resolveFile(urlPath) {
  const rel = decodeURIComponent(urlPath).replace(/^\/+/, '');
  const roots = rel.startsWith('data/') ? [PUBLIC, DIST] : [DIST];
  for (const root of roots) {
    const file = path.resolve(root, rel === '' ? 'index.html' : rel);
    if (file !== root && !file.startsWith(root + path.sep)) continue; // no escaping the root
    try {
      let s = await stat(file);
      let f = file;
      if (s.isDirectory()) {
        f = path.join(file, 'index.html');
        s = await stat(f);
      }
      if (s.isFile()) return { file: f, size: s.size, mtime: s.mtime };
    } catch {
      /* try the next root */
    }
  }
  return null;
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Length': Buffer.byteLength(body), ...headers });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/__health') {
      return send(res, 200, JSON.stringify({ ok: true, port: PORT, uptimeSec: Math.round(process.uptime()) }), {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' });

    let hit = await resolveFile(url.pathname);
    // single-page app: unknown paths without a file extension get the app shell
    if (!hit && !path.extname(url.pathname)) hit = await resolveFile('/index.html');
    if (!hit) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });

    const type = TYPES[path.extname(hit.file).toLowerCase()] ?? 'application/octet-stream';
    const isShell = hit.file.endsWith('index.html');
    const headers = {
      'Content-Type': type,
      'Accept-Ranges': 'bytes',
      'Last-Modified': hit.mtime.toUTCString(),
      'Cache-Control': isShell || url.pathname.startsWith('/data/') ? 'no-cache' : 'public, max-age=31536000, immutable',
    };

    let start = 0;
    let end = hit.size - 1;
    let status = 200;
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m || (m[1] === '' && m[2] === '')) {
        res.writeHead(416, { 'Content-Range': `bytes */${hit.size}` });
        return res.end();
      }
      if (m[1] === '') {
        start = Math.max(0, hit.size - Number(m[2])); // suffix range
      } else {
        start = Number(m[1]);
        if (m[2] !== '') end = Math.min(end, Number(m[2]));
      }
      if (start > end || start >= hit.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${hit.size}` });
        return res.end();
      }
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${hit.size}`;
    }
    headers['Content-Length'] = hit.size === 0 ? 0 : end - start + 1;
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || hit.size === 0) return res.end();
    const stream = createReadStream(hit.file, { start, end });
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  } catch (err) {
    send(res, 500, `Server error: ${err instanceof Error ? err.message : err}`, { 'Content-Type': 'text/plain' });
  }
});

server.listen(PORT, HOST, () => console.log(`Open Buildings Explorer: http://${HOST}:${PORT}  (dist ${DIST})`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
