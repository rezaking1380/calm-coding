// Product server fronted by a rate-limiter middleware (one of the three
// algorithms in rate-limiter.ts). Allowed requests get the product; denied
// requests get 429 + Retry-After before any product work happens — the
// limiter's receipt is the split between 200s and 429s under a burst.
// Usage: node server.ts <port> [algorithm=token-bucket|fixed-window|sliding-window]
//        [limit=20] [windowSec=60] [--no-limit]
// For token-bucket, limit = bucket capacity and refill = limit/windowSec per
// second, so all three algorithms share one "limit per window" configuration.
// Runs directly on Node 24 (native type stripping) — no build step, no deps.
import http from 'node:http';
import {
  TokenBucket,
  FixedWindow,
  SlidingWindowLog,
  rateLimitHeaders,
  type RateLimiter,
} from './rate-limiter.ts';

interface Product {
  id: string;
  name: string;
  price: number;
}

const PORT: number = Number(process.argv[2] || 3002);
const ALGORITHM: string = process.argv[3] || 'token-bucket';
const LIMIT: number = Number(process.argv[4] || 20);
const WINDOW_SEC: number = Number(process.argv[5] || 60);
const USE_LIMIT: boolean = !process.argv.includes('--no-limit');

function buildLimiter(): RateLimiter {
  if (ALGORITHM === 'token-bucket') return new TokenBucket(LIMIT, LIMIT / WINDOW_SEC);
  if (ALGORITHM === 'fixed-window') return new FixedWindow(LIMIT, WINDOW_SEC * 1000);
  if (ALGORITHM === 'sliding-window') return new SlidingWindowLog(LIMIT, WINDOW_SEC * 1000);
  throw new Error(`unknown algorithm: ${ALGORITHM}`);
}
const limiter: RateLimiter = buildLimiter();

// The product table: 20 products, ids p1..p20 (same shape as episode 2).
const DB: Map<string, Product> = new Map(
  Array.from({ length: 20 }, (_, i) => {
    const id = `p${i + 1}`;
    return [id, { id, name: `product-${i + 1}`, price: (i + 1) * 10_000 }] as const;
  })
);

let allowedCount = 0;
let deniedCount = 0;

// Per-client key: the x-client-id header when present, else the remote IP.
// The header stands in for an authenticated client identity (API key / user
// id): on localhost every request shares one IP, so without it the demo could
// not show two clients with separate quotas. WARNING: a raw client-supplied
// header is spoofable — in production the key must come from authentication
// or a trusted proxy's view of the IP, never from the client itself.
function clientKey(req: http.IncomingMessage): string {
  const header = req.headers['x-client-id'];
  const id = Array.isArray(header) ? header[0] : header;
  if (id && id.trim()) return `client:${id.trim().slice(0, 128)}`;
  return `ip:${req.socket.remoteAddress ?? 'unknown'}`;
}

// Periodic cleanup so per-key state does not grow forever with distinct
// clients. unref: the timer alone must not keep the process alive.
const sweepTimer = setInterval(() => limiter.sweep(), 60_000);
sweepTimer.unref();

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url.pathname === '/stats') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        algorithm: USE_LIMIT ? limiter.name : 'off',
        limit: LIMIT,
        windowSec: WINDOW_SEC,
        allowed: allowedCount,
        denied: deniedCount,
        keys: limiter.keyCount(),
      })
    );
    return;
  }
  // Test/demo only: wipe limiter state and counters between measurement runs.
  if (url.pathname === '/reset') {
    limiter.clear();
    allowedCount = 0;
    deniedCount = 0;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  const m = url.pathname.match(/^\/product\/(.+)$/);
  if (m) {
    // The middleware: decide before doing any product work.
    if (USE_LIMIT) {
      const decision = limiter.check(clientKey(req));
      const headers = rateLimitHeaders(decision);
      if (!decision.allowed) {
        deniedCount++;
        // 429 + Retry-After (RFC 6585). delay-seconds is an integer, so round
        // UP: the client must never be told to retry before a unit frees up.
        const retryAfterSec = Math.max(1, Math.ceil(decision.retryAfterMs / 1000));
        res.writeHead(429, {
          'Content-Type': 'application/problem+json',
          'Retry-After': String(retryAfterSec),
          ...headers,
        });
        res.end(
          JSON.stringify({
            type: 'https://iana.org/assignments/http-problem-types#quota-exceeded',
            title: 'Too Many Requests',
            status: 429,
            'violated-policies': ['default'],
            retryAfterSec,
          })
        );
        return;
      }
      allowedCount++;
      const product = DB.get(decodeURIComponent(m[1]));
      if (!product) {
        res.writeHead(404, { 'Content-Type': 'application/json', ...headers });
        res.end(JSON.stringify({ error: 'not found' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify(product));
      return;
    }
    // --no-limit baseline: same endpoint, no middleware. The burst receipt
    // is this run (everything passes) against the limited run.
    allowedCount++;
    const product = DB.get(decodeURIComponent(m[1]));
    if (!product) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(product));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(PORT, () =>
  console.log(
    `product server on :${PORT} (limiter ${USE_LIMIT ? `${limiter.name} limit=${LIMIT} window=${WINDOW_SEC}s` : 'OFF'})`
  )
);
