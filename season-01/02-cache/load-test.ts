// Load test: fire N product requests with C concurrency over a hot set of ids,
// report latency stats + the split that matters: answered by cache vs by database.
// Usage: node load-test.ts <baseUrl> <total=60> <concurrency=12> <hotIds=p1,p2,p3,p4,p5>
// Runs directly on Node 24 (native type stripping) — no build step, no deps.
import http from 'node:http';

interface Result {
  ms: number;
  status: number;
  source: string;
}

const BASE: string = process.argv[2];
const TOTAL: number = Number(process.argv[3] || 60);
const CONCURRENCY: number = Number(process.argv[4] || 12);
const HOT: string[] = (process.argv[5] || 'p1,p2,p3,p4,p5').split(',');
const base = new URL(BASE);

function one(id: string): Promise<Result> {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const req = http.get(
      { host: base.hostname, port: base.port, path: `/product/${id}`, agent: false },
      (res) => {
        let body = '';
        res.on('data', (d: Buffer) => (body += d.toString()));
        res.on('end', () => {
          const ms = Number(process.hrtime.bigint() - t0) / 1e6;
          let source = 'error';
          try {
            source = (JSON.parse(body) as { source?: string }).source || 'error';
          } catch {
            /* keep 'error' */
          }
          resolve({ ms, status: res.statusCode ?? 0, source });
        });
      }
    );
    req.on('error', () =>
      resolve({ ms: Number(process.hrtime.bigint() - t0) / 1e6, status: 0, source: 'error' })
    );
  });
}

const results: Result[] = [];
let sent = 0;

async function worker(): Promise<void> {
  while (sent < TOTAL) {
    const n = sent++;
    results.push(await one(HOT[n % HOT.length]));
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
for (const r of results) split[r.source] = (split[r.source] || 0) + 1;

console.log(
  JSON.stringify(
    {
      target: `${BASE}/product/{${HOT.join(',')}}`,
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
