// 免注册同步码服务：GET/PUT /api/sync/<token>
// 可选：设置 STATIC_DIR=public 同时托管静态站，适合 WorkBuddy / 单端口部署
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const STATIC_DIR = process.env.STATIC_DIR ? path.resolve(process.env.STATIC_DIR) : '';
const MAX_BODY = 512 * 1024;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, PUT, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const full = path.normalize(path.join(STATIC_DIR, rel));
  if (!full.startsWith(STATIC_DIR + path.sep) && full !== STATIC_DIR) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  let target = full;
  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) target = path.join(target, 'index.html');
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    res.writeHead(404); res.end('Not found'); return;
  }
  res.writeHead(200, {
    'content-type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
    'cache-control': 'no-cache',
  });
  fs.createReadStream(target).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, PUT, OPTIONS',
        'access-control-allow-headers': 'content-type',
      });
      return res.end();
    }

    if (pathname === '/health' || pathname === '/api/health') {
      return json(res, 200, { ok: true, service: 'kg-sync', time: new Date().toISOString() });
    }

    const match = /^\/(?:api\/)?sync\/([^/]+)$/.exec(pathname);
    if (match) {
      if (!TOKEN_RE.test(match[1])) return json(res, 400, { error: 'bad token' });
      const file = path.join(DATA_DIR, match[1] + '.json');

      if (req.method === 'GET') {
        if (!fs.existsSync(file)) return json(res, 404, { error: 'empty' });
        const raw = fs.readFileSync(file, 'utf8');
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'access-control-allow-origin': '*',
          'content-length': Buffer.byteLength(raw),
        });
        return res.end(raw);
      }

      if (req.method === 'PUT' || req.method === 'POST') {
        if (fs.readdirSync(DATA_DIR).length > 20000) {
          return json(res, 507, { error: 'storage full' });
        }
        const body = await readBody(req, MAX_BODY);
        let data;
        try { data = JSON.parse(body.toString('utf8')); }
        catch { return json(res, 400, { error: 'bad json' }); }
        if (!data || data.v !== 1 || typeof data.iv !== 'string' || typeof data.ct !== 'string') {
          return json(res, 400, { error: 'bad payload' });
        }
        if (data.iv.length > 80 || data.ct.length > 460000) {
          return json(res, 413, { error: 'too large' });
        }
        const record = {
          v: 1,
          iv: data.iv,
          ct: data.ct,
          updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : new Date().toISOString(),
          savedAt: new Date().toISOString(),
        };
        const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
        fs.writeFileSync(tmp, JSON.stringify(record), { mode: 0o600 });
        fs.renameSync(tmp, file);
        return json(res, 200, { ok: true, updatedAt: record.updatedAt });
      }

      return json(res, 405, { error: 'method not allowed' });
    }

    if (STATIC_DIR) return serveStatic(req, res, pathname);
    return json(res, 404, { error: 'not found' });
  } catch (err) {
    console.error(err && err.stack ? err.stack : err);
    try { json(res, 500, { error: 'server error' }); } catch { /* ignore */ }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`kg-sync listening on http://${HOST}:${PORT}`);
  console.log(`data: ${DATA_DIR}`);
  if (STATIC_DIR) console.log(`static: ${STATIC_DIR}`);
});
