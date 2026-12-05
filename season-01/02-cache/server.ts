// Product server with a simulated slow database, fronted by a Cache-Aside cache.
// The "database" is an in-process table; every query pays DB_MS of latency and is
// counted — that count is the episode's receipt: caching is proven by queries
// that never happened.
// Usage: node server.ts <port> [dbMs=300] [ttlMs=30000] [capacity=100] [--no-cache]
// Runs directly on Node 24 (native type stripping) — no build step, no deps.
import http from 'node:http';
import { LruCache } from './cache.ts';

interface Product {
  id: string;
  name: string;
  price: number;
}

const PORT: number = Number(process.argv[2] || 3001);
const DB_MS: number = Number(process.argv[3] || 300);
const TTL_MS: number = Number(process.argv[4] || 30_000);
const CAPACITY: number = Number(process.argv[5] || 100);
const USE_CACHE: boolean = !process.argv.includes('--no-cache');

// The simulated database table: 20 products, ids p1..p20.
const DB: Map<string, Product> = new Map(
  Array.from({ length: 20 }, (_, i) => {
    const id = `p${i + 1}`;
    return [id, { id, name: `product-${i + 1}`, price: (i + 1) * 10_000 }] as const;
  })
);

let dbQueries = 0;

// One slow database query: pays the full latency every single time it runs.
function queryDatabase(id: string): Promise<Product | undefined> {
  dbQueries++;
  return new Promise((resolve) => setTimeout(() => resolve(DB.get(id)), DB_MS));
}

const cache = new LruCache<Product>(CAPACITY, TTL_MS);
const COALESCE: boolean = !process.argv.includes('--no-coalesce');
// Single-flight: while one DB query for a key is in flight, duplicate requests
// for the same key wait for it instead of stampeding the database together.
const inFlight = new Map<string, Promise<Product | undefined>>();

// Cache-Aside (lazy loading): the application checks the cache first; only on a
// miss does it query the database and then fill the cache for the next reader.
async function getProduct(id: string): Promise<{ product?: Product; source: 'cache' | 'db' }> {
  if (USE_CACHE) {
    const cached = cache.get(id);
    if (cached) return { product: cached, source: 'cache' };
    if (COALESCE && inFlight.has(id)) {
      await inFlight.get(id);
      return getProduct(id); // the fill has landed by now: this read is a hit
    }
  }
  const query = queryDatabase(id);
  if (USE_CACHE && COALESCE) inFlight.set(id, query);
  try {
    const product = await query;
    if (product && USE_CACHE) cache.set(id, product);
    return { product, source: 'db' };
  } finally {
    inFlight.delete(id);
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');
  if (url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url.pathname === '/stats') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({ dbQueries, cacheEnabled: USE_CACHE, cache: USE_CACHE ? cache.stats() : null, keys: USE_CACHE ? cache.keys() : [] })
    );
    return;
  }
  if (url.pathname === '/reset-stats') {
    dbQueries = 0;
    cache.resetStats();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url.pathname === '/reset') {
    dbQueries = 0;
    cache.clear();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  const m = url.pathname.match(/^\/product\/(.+)$/);
  if (m) {
    const { product, source } = await getProduct(decodeURIComponent(m[1]));
    if (!product) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'X-Source': source });
    res.end(JSON.stringify({ ...product, source }));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(PORT, () =>
  console.log(
    `product server on :${PORT} (db ${DB_MS}ms/query, cache ${USE_CACHE ? `on ttl=${TTL_MS}ms cap=${CAPACITY}` : 'OFF'})`
  )
);
