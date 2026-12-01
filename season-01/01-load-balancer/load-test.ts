// Load test: fire N requests with C concurrency, report latency stats + per-server split.
// Usage: node load-test.ts <url> <total=60> <concurrency=12>
// Runs directly on Node 24 (native type stripping) — no build step, no deps.
import http from 'node:http';

interface Result {
  ms: number;
  status: number;
  server: string;
}

const TARGET: string = process.argv[2];
const TOTAL: number = Number(process.argv[3] || 60);
const CONCURRENCY: number = Number(process.argv[4] || 12);
const u = new URL(TARGET);

function one(): Promise<Result> {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const req = http.get({ host: u.hostname, port: u.port, path: u.pathname, agent: false }, (res) => {
      let body = '';
      res.on('data', (d: Buffer) => (body += d.toString()));
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        let server = 'unknown';
        try {
          server = (JSON.parse(body) as { server?: string }).server || 'error';
        } catch {
          /* keep 'unknown' */
        }
        resolve({ ms, status: res.statusCode ?? 0, server });
      });
    });
    req.on('error', () =>
      resolve({ ms: Number(process.hrtime.bigint() - t0) / 1e6, status: 0, server: 'error' })
    );
  });
}

const results: Result[] = [];
let sent = 0;

async function worker(): Promise<void> {
  while (sent < TOTAL) {
    sent++;
    results.push(await one());
  }
}

const t0 = Date.now();
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
const wall = Date.now() - t0;

const ok = results.filter((r) => r.status === 200);
const lat = ok.map((r) => r.ms).sort((a, b) => a - b);
const avg = lat.reduce((a, b) => a + b, 0) / (lat.length || 1);
const p95 = lat[Math.min(lat.length - 1, Math.floor(lat.length * 0.95))] || 0;
const split: Record<string, number> = {};
for (const r of results) split[r.server] = (split[r.server] || 0) + 1;

console.log(
  JSON.stringify(
    {
      target: TARGET,
      total: TOTAL,
      concurrency: CONCURRENCY,
      ok: ok.length,
      errors: TOTAL - ok.length,
      wall_ms: wall,
      avg_ms: Math.round(avg),
      p95_ms: Math.round(p95),
      max_ms: Math.round(lat[lat.length - 1] || 0),
      split,
    },
    null,
    2
  )
);
