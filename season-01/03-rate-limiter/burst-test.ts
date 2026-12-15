// Burst test: fire N product requests all at once as ONE client, report the
// split that matters — allowed (200) vs throttled (429) — plus latency of the
// allowed requests. This is the measurement client; it is not filmed code.
// Usage: node burst-test.ts <baseUrl> <total=60> <clientId=burst-client>
// Runs directly on Node 24 (native type stripping) — no build step, no deps.
import http from 'node:http';

interface Result {
  ms: number;
  status: number;
  retryAfter: string | null;
  rateLimit: string | null;
  rateLimitPolicy: string | null;
}

const BASE: string = process.argv[2];
const TOTAL: number = Number(process.argv[3] || 60);
const CLIENT_ID: string = process.argv[4] || 'burst-client';
const base = new URL(BASE);

function one(n: number): Promise<Result> {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const req = http.get(
      {
        host: base.hostname,
        port: base.port,
        path: `/product/p${(n % 20) + 1}`,
        agent: false, // one fresh socket per request: a real simultaneous burst
        headers: { 'x-client-id': CLIENT_ID },
      },
      (res) => {
        res.resume(); // drain the body; only status/headers/timing matter here
        res.on('end', () => {
          resolve({
            ms: Number(process.hrtime.bigint() - t0) / 1e6,
            status: res.statusCode ?? 0,
            retryAfter: (res.headers['retry-after'] as string) ?? null,
            rateLimit: (res.headers['ratelimit'] as string) ?? null,
            rateLimitPolicy: (res.headers['ratelimit-policy'] as string) ?? null,
          });
        });
      }
    );
    req.on('error', () =>
      resolve({
        ms: Number(process.hrtime.bigint() - t0) / 1e6,
        status: 0,
        retryAfter: null,
        rateLimit: null,
        rateLimitPolicy: null,
      })
    );
  });
}

const t0 = Date.now();
const results: Result[] = await Promise.all(Array.from({ length: TOTAL }, (_, i) => one(i)));
const wall = Date.now() - t0;

const allowed = results.filter((r) => r.status === 200);
const denied = results.filter((r) => r.status === 429);
const lat = allowed.map((r) => r.ms).sort((a, b) => a - b);
const avg = lat.reduce((a, b) => a + b, 0) / (lat.length || 1);
const p95 = lat[Math.min(lat.length - 1, Math.floor(lat.length * 0.95))] || 0;
const round1 = (x: number): number => Math.round(x * 10) / 10;

console.log(
  JSON.stringify(
    {
      target: `${BASE}/product/{p1..p20}`,
      total: TOTAL,
      clientId: CLIENT_ID,
      allowed: allowed.length,
      denied429: denied.length,
      other: TOTAL - allowed.length - denied.length,
      wall_ms: wall,
      allowed_avg_ms: round1(avg),
      allowed_p95_ms: round1(p95),
      allowed_max_ms: round1(lat[lat.length - 1] || 0),
      retryAfterValues: [...new Set(denied.map((r) => r.retryAfter))],
      sampleAllowedHeaders: allowed.length
        ? { rateLimitPolicy: allowed[0].rateLimitPolicy, rateLimit: allowed[0].rateLimit }
        : null,
      sampleDeniedHeaders: denied.length
        ? {
            rateLimitPolicy: denied[0].rateLimitPolicy,
            rateLimit: denied[0].rateLimit,
            retryAfter: denied[0].retryAfter,
          }
        : null,
    },
    null,
    2
  )
);
