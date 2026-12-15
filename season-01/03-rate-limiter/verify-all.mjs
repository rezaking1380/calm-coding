// Verification suite for the rate-limiter episode — scenarios A–G.
// A–E are deterministic: an injected clock moves time by hand, so every
// allow/deny count and Retry-After value is exact. F–G spawn the real server.
// Usage: node verify-all.mjs
import { spawn } from 'node:child_process';
import { TokenBucket, FixedWindow, SlidingWindowLog } from './rate-limiter.ts';

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Fire n checks for one key at the current fake time; return the decisions.
const burst = (limiter, key, n) => Array.from({ length: n }, () => limiter.check(key));
const allowedOf = (ds) => ds.filter((d) => d.allowed).length;

// A — Token Bucket: capacity 10, refill 2/s. Burst 15 at t=0, refill, cap.
{
  let t = 0;
  const tb = new TokenBucket(10, 2, () => t);
  const b1 = burst(tb, 'a', 15);
  check('A: token bucket burst 15 vs capacity 10 = 10 allowed, 5 denied',
    allowedOf(b1) === 10, `allowed=${allowedOf(b1)} denied=${15 - allowedOf(b1)}`);
  check('A: denied retryAfterMs = 500 (1 token at 2/s)',
    b1[10].retryAfterMs === 500 && b1[14].retryAfterMs === 500,
    `retryAfterMs=${b1[10].retryAfterMs}`);
  t = 2000; // 2 s × 2 tokens/s = 4 tokens back
  const b2 = burst(tb, 'a', 6);
  check('A: after 2 s refill, burst 6 = 4 allowed, 2 denied',
    allowedOf(b2) === 4, `allowed=${allowedOf(b2)} denied=${6 - allowedOf(b2)}`);
  t = 62_000; // a long idle gap must not overfill past capacity
  const b3 = burst(tb, 'a', 11);
  check('A: refill caps at capacity (idle 60 s, burst 11 = 10 allowed, 1 denied)',
    allowedOf(b3) === 10, `allowed=${allowedOf(b3)} denied=${11 - allowedOf(b3)}`);
}

// B — Fixed Window boundary flaw: limit 5 per 10 s window.
// 5 at t=9 s (end of window [0,10s)) + 5 at t=10 s (start of [10s,20s)):
// 10 requests inside a 1 s span, all legal — 2x the limit.
{
  let t = 9000;
  const fw = new FixedWindow(5, 10_000, () => t);
  const end = burst(fw, 'a', 5);
  t = 10_000;
  const start = burst(fw, 'a', 6);
  check('B: fixed window — 5 at window end + 5 at next window start all allowed (10 in 1 s span, limit 5/10 s)',
    allowedOf(end) === 5 && allowedOf(start) === 5,
    `end=${allowedOf(end)} start=${allowedOf(start)} total=${allowedOf(end) + allowedOf(start)}`);
  check('B: 6th in the new window denied, retryAfterMs = 10000 (until window end)',
    start[5].allowed === false && start[5].retryAfterMs === 10_000,
    `retryAfterMs=${start[5].retryAfterMs}`);
}

// C — Sliding Window (log), same timeline as B: the boundary burst is denied.
{
  let t = 9000;
  const sw = new SlidingWindowLog(5, 10_000, () => t);
  const end = burst(sw, 'a', 5);
  t = 10_000;
  const start = burst(sw, 'a', 5);
  check('C: sliding window — same 5 + 5 timeline = 5 allowed, then 0 allowed (5 denied)',
    allowedOf(end) === 5 && allowedOf(start) === 0,
    `end=${allowedOf(end)} start=${allowedOf(start)}`);
  check('C: denied retryAfterMs = 9000 (oldest request ages out at t=19 s)',
    start[0].retryAfterMs === 9000, `retryAfterMs=${start[0].retryAfterMs}`);
  t = 19_000; // the t=9 s requests are now exactly one window old: expired
  const after = burst(sw, 'a', 5);
  check('C: at t=19 s the window has slid past them — 5 allowed again',
    allowedOf(after) === 5, `allowed=${allowedOf(after)}`);
}

// D — Per-client isolation, all three algorithms: A exhausted, B unaffected.
{
  let t = 0;
  const cases = [
    ['token-bucket', new TokenBucket(3, 1, () => t)],
    ['fixed-window', new FixedWindow(3, 10_000, () => t)],
    ['sliding-window', new SlidingWindowLog(3, 10_000, () => t)],
  ];
  for (const [name, limiter] of cases) {
    const a = burst(limiter, 'client-a', 4);
    const b = burst(limiter, 'client-b', 3);
    check(`D: ${name} — client A 3 allowed + 1 denied, client B still 3 allowed`,
      allowedOf(a) === 3 && allowedOf(b) === 3,
      `A=${allowedOf(a)}/4 B=${allowedOf(b)}/3`);
  }
}

// E — Cleanup: sweep() forgets state that no longer limits anyone.
{
  let t = 0;
  const tb = new TokenBucket(2, 1, () => t);
  const fw = new FixedWindow(2, 10_000, () => t);
  const sw = new SlidingWindowLog(2, 10_000, () => t);
  for (const limiter of [tb, fw, sw]) burst(limiter, 'gone-soon', 2);
  t = 20_000; // bucket refilled, window moved on, log aged out
  const removed = [tb.sweep(), fw.sweep(), sw.sweep()];
  const keys = [tb.keyCount(), fw.keyCount(), sw.keyCount()];
  check('E: sweep removes the stale key from all three limiters',
    removed.join(',') === '1,1,1' && keys.join(',') === '0,0,0',
    `removed=${removed.join(',')} keysLeft=${keys.join(',')}`);
}

// --- Real HTTP against the actual server -----------------------------------
async function startServer(port, args) {
  const child = spawn('node', ['server.ts', String(port), ...args], { cwd: import.meta.dirname });
  child.stderr.on('data', (d) => process.stderr.write(`[server ${port}] ${d}`));
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`);
      if (r.ok) return child;
    } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error(`server on ${port} did not start`);
}
const get = async (port, path, clientId) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, {
    headers: clientId ? { 'x-client-id': clientId } : {},
  });
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => ({})) };
};

// F — HTTP 429 + headers: token-bucket capacity 2, refill 2/10 s = 0.2/s.
// The 3rd request is denied; next token in ~5 s, so Retry-After must be 5.
{
  const s = await startServer(3301, ['token-bucket', '2', '10']);
  const r1 = await get(3301, '/product/p1', 'hdr-client');
  const r2 = await get(3301, '/product/p1', 'hdr-client');
  const r3 = await get(3301, '/product/p1', 'hdr-client');
  check('F: HTTP — 2 allowed then 429', r1.status === 200 && r2.status === 200 && r3.status === 429,
    `${r1.status}/${r2.status}/${r3.status}`);
  check('F: 429 carries Retry-After: 5 (ceil of ~5 s to next token)',
    r3.headers.get('retry-after') === '5', `retry-after=${r3.headers.get('retry-after')}`);
  check('F: RateLimit-Policy / RateLimit headers on allowed and denied responses',
    r1.headers.get('ratelimit-policy') === '"default";q=2' &&
    r1.headers.get('ratelimit') === '"default";a=1;w=5' &&
    r3.headers.get('ratelimit') === '"default";a=0;w=5',
    `policy=${r1.headers.get('ratelimit-policy')} allowed=${r1.headers.get('ratelimit')} denied=${r3.headers.get('ratelimit')}`);
  const other = await get(3301, '/product/p1', 'other-client');
  check('F: a different client is unaffected over HTTP', other.status === 200, `status=${other.status}`);
  s.kill();
}

// G — HTTP burst receipt shape: limit 20 per 60 s, burst 60 as one client.
// Refill/window is slow enough that no unit frees up during the burst.
{
  const s = await startServer(3302, ['token-bucket', '20', '60']);
  const rs = await Promise.all(
    Array.from({ length: 60 }, (_, i) => get(3302, `/product/p${(i % 20) + 1}`, 'burst-client'))
  );
  const ok = rs.filter((r) => r.status === 200).length;
  const denied = rs.filter((r) => r.status === 429).length;
  const st = (await get(3302, '/stats')).body;
  check('G: HTTP burst 60 vs limit 20/60 s = 20 allowed, 40 x 429',
    ok === 20 && denied === 40 && st.allowed === 20 && st.denied === 40,
    `allowed=${ok} denied=${denied} stats=${st.allowed}/${st.denied}`);
  s.kill();
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} PASS`);
process.exit(failed.length ? 1 : 0);
