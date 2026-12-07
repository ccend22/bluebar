// Serves ONLY the standalone prototype. No application API, .env or database access.
import http from 'node:http';
import https from 'node:https';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, extname } from 'node:path';
const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(name); return i < 0 ? fallback : args[i + 1]; };
const host = option('--host', '127.0.0.1'), port = Number(option('--port', '5185'));
const certPath = option('--cert'), keyPath = option('--key');
if (Boolean(certPath) !== Boolean(keyPath)) throw new Error('Provide both --cert and --key.');
const root = fileURLToPath(new URL('../public/vision/', import.meta.url));
const allowed = new Set(['index.html', 'style.css', 'app.js', 'state.js', 'next/index.html', 'next/style.css', 'next/app.js', 'next/logic.js', 'next/label.html', 'next/label.js']);
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
// RF-DETR on this computer (scripts/vision-rfdetr.py). The page reaches it through this server,
// so a phone needs one link and the model's port never faces the network.
const RFDETR = 'http://127.0.0.1:5186';
const readBody = (req, max) => new Promise((done) => {
  const parts = []; let size = 0;
  req.on('data', (c) => { size += c.length; if (size > max) { done(null); req.destroy(); } else parts.push(c); });
  req.on('end', () => done(Buffer.concat(parts)));
  req.on('error', () => done(null));
});
// The Blue Vision background service (scripts/vision-service.mjs), reached as /service/*.
const SERVICE = 'http://127.0.0.1:5188';
async function proxy(req, res, pathname, search = '', base = RFDETR) {
  const body = req.method === 'POST' ? await readBody(req, 4_000_000) : undefined;
  if (body === null) { res.writeHead(413); res.end(); return; }
  // Use node:http directly: Node 24's bundled fetch/Undici can throw an uncaught
  // setTypeOfService EINVAL on macOS, taking the entire page server down.
  const fail = () => {
    if (res.destroyed || res.writableEnded) return;
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: base === SERVICE ? 'Shërbimi nuk po punon.' : 'RF-DETR is not running' }));
  };
  const upstream = http.request(base + pathname + search, {
    method: req.method,
    headers: body ? { 'Content-Type': req.headers['content-type'] || 'image/jpeg', 'Content-Length': body.length } : {},
  }, (response) => {
    res.writeHead(response.statusCode, { 'Content-Type': response.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store' });
    response.on('error', fail);
    response.pipe(res);
  });
  const deadline = setTimeout(() => upstream.destroy(new Error('Camera backend timed out')), 15000);
  upstream.on('close', () => clearTimeout(deadline));
  upstream.on('error', fail);
  res.on('close', () => upstream.destroy());
  upstream.end(body);
}
// Frames from scripts/vision-record.py; each session folder keeps its boxes in labels.json.
const FRAMES = fileURLToPath(new URL('../vision-data.nosync/frames/', import.meta.url));
const SESSION = /^\d{8}-\d{4}$/, FRAME = /^\d{5}\.jpg$/;
async function frames(req, res, [session, file]) {
  const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
  try {
    if (req.method === 'GET' && !session) {
      const list = [];
      for (const s of (await readdir(FRAMES).catch(() => [])).filter((s) => SESSION.test(s)).sort()) {
        const files = (await readdir(resolve(FRAMES, s))).filter((f) => FRAME.test(f)).sort();
        const labels = await readFile(resolve(FRAMES, s, 'labels.json'), 'utf8').then(JSON.parse, () => ({}));
        list.push({ session: s, files, labels });
      }
      return json(200, list);
    }
    if (!SESSION.test(session || '')) return json(404, { error: 'not found' });
    if (req.method === 'GET' && FRAME.test(file || '')) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
      return res.end(await readFile(resolve(FRAMES, session, file)));
    }
    if (req.method === 'PUT' && file === 'labels.json') {
      const body = await readBody(req, 4_000_000);
      const labels = body && JSON.parse(body);
      if (!labels || typeof labels !== 'object' || Array.isArray(labels)) return json(400, { error: 'bad labels' });
      await writeFile(resolve(FRAMES, session, 'labels.json'), JSON.stringify(labels));
      return json(200, { ok: true });
    }
    json(404, { error: 'not found' });
  } catch { json(400, { error: 'could not read or save' }); }
}
async function handler(req, res) {
  let pathname, search;
  try { ({ pathname, search } = new URL(req.url, 'http://localhost')); }
  catch { res.writeHead(400); res.end('Bad request'); return; }
  if ((req.method === 'POST' && pathname === '/detect') || (req.method === 'GET' && ['/health', '/faces'].includes(pathname))) return proxy(req, res, pathname);
  const local = !req.headers['cf-connecting-ip'] && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  if (pathname === '/faces' && ['POST', 'DELETE'].includes(req.method)) {
    // Registering or deleting a face only from this Mac: never through the public iPhone tunnel.
    if (!local) { res.writeHead(403); res.end('{"error":"Vetëm nga ky Mac."}'); return; }
    return proxy(req, res, pathname, search);
  }
  // The work IP camera: its picture and its address (with password) only on this Mac.
  if ((req.method === 'GET' && pathname === '/ip/frame') || (req.method === 'POST' && pathname === '/ip/camera')) {
    if (!local) { res.writeHead(403); res.end('{"error":"Vetëm nga ky Mac."}'); return; }
    return proxy(req, res, pathname, search);
  }
  // The service's picture and history, from this Mac only until viewers have a login.
  if (pathname.startsWith('/service/') && ['GET', 'POST'].includes(req.method)) {
    if (!local) { res.writeHead(403); res.end('{"error":"Vetëm nga ky Mac."}'); return; }
    return proxy(req, res, pathname.slice('/service'.length), search, SERVICE);
  }
  // Training frames show guests: listed, shown and labelled only on this Mac, never through the tunnel.
  if (pathname === '/frames' || pathname.startsWith('/frames/')) {
    if (!local) { res.writeHead(403); res.end('{"error":"Vetëm nga ky Mac."}'); return; }
    return frames(req, res, pathname.split('/').slice(2));
  }
  const name = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (!['GET', 'HEAD'].includes(req.method) || !allowed.has(name)) { res.writeHead(404); res.end('Not found'); return; }
  try {
    const content = await readFile(resolve(root, name));
    res.writeHead(200, { 'Content-Type': types[extname(name)], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Permissions-Policy': 'camera=(self), microphone=()' });
    res.end(req.method === 'HEAD' ? undefined : content);
  } catch { res.writeHead(500); res.end('Could not load prototype'); }
}
const server = certPath ? https.createServer({ cert: await readFile(certPath), key: await readFile(keyPath) }, handler) : http.createServer(handler);
server.listen(port, host, () => console.log(`Blue Vision: ${certPath ? 'https' : 'http'}://${host}:${port}/`));
