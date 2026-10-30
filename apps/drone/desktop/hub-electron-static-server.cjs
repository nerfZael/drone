const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function resolveDesktopStaticUiDir(baseDir, explicitPath = '') {
  const candidates = [
    String(explicitPath || '').trim(),
    path.join(baseDir, 'hub-ui'),
    path.resolve(baseDir, '..', '..', 'drone-hub', 'dist'),
  ].filter(Boolean).map((candidate) => path.resolve(candidate));
  return candidates.find((candidate) => fs.existsSync(path.join(candidate, 'index.html'))) || null;
}

function resolveHubApiTokenPath(payload) {
  const logPath = String(payload?.state?.logPath || payload?.logPath || '').trim();
  return logPath ? path.join(path.dirname(logPath), 'hub.token') : null;
}

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.js' || ext === '.mjs') return 'text/javascript; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.png') return 'image/png';
  if (ext === '.ico') return 'image/x-icon';
  if (ext === '.webmanifest') return 'application/manifest+json; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.woff2') return 'font/woff2';
  return 'application/octet-stream';
}

function runtimeConfigScript(config) {
  const serialized = JSON.stringify(config)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `<script>globalThis.__DRONE_HUB_RUNTIME_CONFIG__=${serialized};</script>`;
}

function injectRuntimeConfig(html, config) {
  const script = runtimeConfigScript(config);
  return /<head(?:\s[^>]*)?>/i.test(html)
    ? html.replace(/<head(?:\s[^>]*)?>/i, (head) => `${head}${script}`)
    : `${script}${html}`;
}

function allowProxyCors(req, res, allowedOrigin) {
  const origin = String(req.headers.origin || '').trim().toLowerCase();
  if (!origin) return true;
  if (!allowedOrigin || origin !== allowedOrigin.toLowerCase()) return false;
  res.setHeader('access-control-allow-origin', allowedOrigin);
  res.setHeader('timing-allow-origin', allowedOrigin);
  res.setHeader('access-control-allow-methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader(
    'access-control-allow-headers',
    [
      'content-type',
      'authorization',
      'if-none-match',
      'mcp-session-id',
      'x-drone-transcription-quality',
      'x-drone-transcription-language',
      'x-drone-transcription-prompt-base64',
      'x-drone-companion-message-id',
    ].join(', '),
  );
  res.setHeader('access-control-expose-headers', 'etag,mcp-session-id,server-timing');
  res.setHeader('access-control-max-age', '600');
  res.setHeader('vary', 'origin');
  return true;
}

function staticAssetPath(staticDir, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(String(pathname || '/'));
  } catch {
    return null;
  }
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const resolved = path.resolve(staticDir, relative);
  const root = path.resolve(staticDir);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) return null;
  if (fs.existsSync(resolved)) return resolved;
  return path.posix.extname(decoded) ? null : path.join(root, 'index.html');
}

function copyResponseHeaders(response, res) {
  for (const [key, value] of Object.entries(response.headers)) {
    if (value != null && !HOP_BY_HOP_HEADERS.has(key.toLowerCase())) res.setHeader(key, value);
  }
}

async function proxyApiRequest({ req, res, apiHost, apiPort, apiToken, signal }) {
  const method = String(req.method || 'GET').toUpperCase();
  const requestUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  const hasBody = method !== 'GET' && method !== 'HEAD';
  await new Promise((resolve, reject) => {
    let upstreamResponse = null;
    let settled = false;
    const upstream = http.request({
      host: apiHost,
      port: apiPort,
      method,
      path: `${requestUrl.pathname}${requestUrl.search}`,
      headers: {
        authorization: `Bearer ${apiToken}`,
        ...(hasBody && req.headers['content-length'] ? { 'content-length': req.headers['content-length'] } : {}),
        ...(req.headers['content-type'] ? { 'content-type': String(req.headers['content-type']) } : {}),
        ...(req.headers['if-none-match'] ? { 'if-none-match': String(req.headers['if-none-match']) } : {}),
        // Media elements seek with byte ranges.
        ...(req.headers.range ? { range: String(req.headers.range) } : {}),
        ...(req.headers['if-range'] ? { 'if-range': String(req.headers['if-range']) } : {}),
        ...(req.headers['mcp-session-id'] ? { 'mcp-session-id': String(req.headers['mcp-session-id']) } : {}),
        ...(req.headers['x-drone-transcription-quality'] ? { 'x-drone-transcription-quality': String(req.headers['x-drone-transcription-quality']) } : {}),
        ...(req.headers['x-drone-transcription-language'] ? { 'x-drone-transcription-language': String(req.headers['x-drone-transcription-language']) } : {}),
        ...(req.headers['x-drone-transcription-prompt-base64'] ? { 'x-drone-transcription-prompt-base64': String(req.headers['x-drone-transcription-prompt-base64']) } : {}),
        ...(req.headers['x-drone-companion-message-id'] ? { 'x-drone-companion-message-id': String(req.headers['x-drone-companion-message-id']) } : {}),
      },
    });
    const finish = (error) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      req.removeListener('aborted', clientAborted);
      res.removeListener('close', clientClosed);
      req.unpipe(upstream);
      // An early upstream rejection must still reach the client. Discard any
      // remaining upload without retaining it while that response is delivered.
      if (!req.complete && !req.destroyed) req.resume();
      // Keep successfully completed requests eligible for HTTP connection reuse.
      // An early response may leave the upload unfinished and needs closing.
      if (error || !upstream.writableFinished) upstream.destroy(error);
      if (error) upstreamResponse?.destroy(error);
      if (error) reject(error);
      else resolve();
    };
    const succeed = () => finish();
    const fail = (error) => finish(error);
    const abort = () => fail(new Error('Drone Hub desktop proxy is closing'));
    const clientAborted = () => fail(new Error('Desktop API request was aborted'));
    const clientClosed = () => {
      if (!res.writableFinished) clientAborted();
    };
    signal.addEventListener('abort', abort, { once: true });
    req.once('aborted', clientAborted);
    req.once('error', fail);
    res.once('close', clientClosed);
    upstream.on('error', (error) => {
      // A server may reject an upload before consuming its body. Once a
      // response exists, its pipeline owns errors so an EPIPE from the upload
      // side cannot replace the server's response with a proxy error.
      if (!upstreamResponse) fail(error);
    });
    upstream.once('response', (response) => {
      upstreamResponse = response;
      if (settled) {
        response.destroy();
        return;
      }
      // A response can start while the backend is still consuming the upload.
      // Keep forwarding until the response finishes or the request is cancelled.
      res.statusCode = response.statusCode || 502;
      copyResponseHeaders(response, res);
      void pipeline(response, res).then(succeed, fail);
    });
    if (signal.aborted) abort();
    else if (req.aborted || res.destroyed) clientAborted();
    else if (hasBody) req.pipe(upstream); // pipe applies writable backpressure.
    else upstream.end();
  });
}

function proxyApiUpgrade({ req, socket, head, apiHost, apiPort, apiToken, proxyOrigin }) {
  const requestUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  if (!requestUrl.pathname.startsWith('/api/')) {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    return null;
  }
  let requestOrigin;
  try {
    requestOrigin = new URL(String(req.headers.origin || '')).origin;
  } catch {
    requestOrigin = '';
  }
  if (!requestOrigin || requestOrigin !== proxyOrigin) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return null;
  }
  const upstream = net.connect(apiPort, apiHost);
  upstream.once('connect', () => {
    const headers = new Map();
    for (const [key, value] of Object.entries(req.headers)) {
      const lowerKey = key.toLowerCase();
      if (
        value == null ||
        lowerKey === 'host' ||
        lowerKey === 'authorization' ||
        lowerKey === 'origin' ||
        HOP_BY_HOP_HEADERS.has(lowerKey)
      )
        continue;
      headers.set(key, Array.isArray(value) ? value.join(', ') : String(value));
    }
    headers.set('Host', `${apiHost}:${apiPort}`);
    headers.set('Authorization', `Bearer ${apiToken}`);
    headers.set('Connection', 'Upgrade');
    headers.set('Upgrade', 'websocket');
    const lines = [`${req.method || 'GET'} ${requestUrl.pathname}${requestUrl.search} HTTP/${req.httpVersion}`];
    for (const [key, value] of headers) lines.push(`${key}: ${value}`);
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head.length) upstream.write(head);
    socket.pipe(upstream).pipe(socket);
  });
  upstream.once('error', () => socket.destroy());
  return upstream;
}

async function startDesktopStaticUiServer({ staticDir, apiHost, apiPort, apiToken, portFile }) {
  // localStorage is scoped to the port as well as the host. Keep the desktop
  // origin across launches, and fail rather than silently lose saved settings.
  let preferredPort = 0;
  if (portFile && fs.existsSync(portFile)) {
    preferredPort = Number(fs.readFileSync(portFile, 'utf8').trim());
    if (!Number.isInteger(preferredPort) || preferredPort <= 0 || preferredPort > 65535) {
      throw new Error('Invalid saved desktop UI port');
    }
  }
  const sockets = new Set();
  const upstreamSockets = new Set();
  const requests = new Set();
  const shutdown = new AbortController();
  let proxyOrigin = '';
  let directApiBase = '';
  const server = http.createServer((req, res) => {
    const request = (async () => {
      try {
        const requestUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
        if (requestUrl.pathname.startsWith('/api/')) {
          if (!allowProxyCors(req, res, proxyOrigin)) {
            res.statusCode = 403;
            res.setHeader('content-type', 'application/json; charset=utf-8');
            res.end(JSON.stringify({ ok: false, error: 'origin not allowed' }));
            return;
          }
          if (String(req.method || 'GET').toUpperCase() === 'OPTIONS') {
            res.statusCode = 204;
            res.end();
            return;
          }
          await proxyApiRequest({ req, res, apiHost, apiPort, apiToken, signal: shutdown.signal });
          return;
        }
        const filePath = staticAssetPath(staticDir, requestUrl.pathname);
        if (!filePath || !fs.existsSync(filePath)) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
        res.statusCode = 200;
        res.setHeader('content-type', contentType(filePath));
        if (path.extname(filePath) === '.html' || path.basename(filePath) === 'pwa-sw.js' || path.basename(filePath) === 'version.json') {
          res.setHeader('cache-control', 'no-store');
        } else if (requestUrl.pathname.startsWith('/assets/')) {
          res.setHeader('cache-control', 'public, max-age=31536000, immutable');
        }
        if (path.extname(filePath).toLowerCase() === '.html') {
          const html = await fs.promises.readFile(filePath, 'utf8');
          res.end(injectRuntimeConfig(html, { directApiBase, desktop: true }));
          return;
        }
        fs.createReadStream(filePath).pipe(res);
      } catch (error) {
        const message = String(error?.message || error);
        // API callers expect JSON; an unreachable Hub (stopped, restarting or frozen) should read as that.
        if (!res.headersSent && String(req.url || '').startsWith('/api/')) {
          res.statusCode = 502;
          res.setHeader('content-type', 'application/json; charset=utf-8');
          if (!res.destroyed) res.end(JSON.stringify({ ok: false, error: `Drone Hub is not reachable: ${message}`, code: 'hub_unreachable' }));
          return;
        }
        if (!res.headersSent) res.statusCode = 502;
        if (!res.destroyed) res.end(message);
      }
    })();
    requests.add(request);
    void request.then(
      () => requests.delete(request),
      () => requests.delete(request),
    );
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (req, socket, head) => {
    const upstream = proxyApiUpgrade({
      req,
      socket,
      head,
      apiHost,
      apiPort,
      apiToken,
      proxyOrigin,
    });
    if (!upstream) return;
    upstreamSockets.add(upstream);
    upstream.once('close', () => upstreamSockets.delete(upstream));
    socket.once('close', () => upstream.destroy());
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(preferredPort, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  if (portFile && !preferredPort) {
    try {
      fs.mkdirSync(path.dirname(portFile), { recursive: true });
      fs.writeFileSync(portFile, String(port), { mode: 0o600 });
    } catch (error) {
      await new Promise((resolve) => server.close(resolve));
      throw error;
    }
  }
  proxyOrigin = `http://127.0.0.1:${port}`;
  // Chromium applies its HTTP/1.1 connection limit per origin. EventSource
  // streams stay on 127.0.0.1 while fetch/WebSocket traffic uses localhost,
  // giving critical API requests an independent connection pool.
  directApiBase = `http://localhost:${port}`;
  let closePromise = null;
  return {
    url: `http://127.0.0.1:${port}`,
    directApiBase,
    close: () => {
      if (closePromise) return closePromise;
      closePromise = (async () => {
        shutdown.abort();
        for (const upstream of upstreamSockets) upstream.destroy();
        for (const socket of sockets) socket.destroy();
        await new Promise((resolve) => server.close(resolve));
        await Promise.allSettled([...requests]);
      })();
      return closePromise;
    },
  };
}

module.exports = {
  injectRuntimeConfig,
  resolveDesktopStaticUiDir,
  resolveHubApiTokenPath,
  startDesktopStaticUiServer,
};
