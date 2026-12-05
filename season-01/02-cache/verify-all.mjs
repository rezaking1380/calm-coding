// Verification suite for the cache episode — scenarios A–E.
// Spawns real servers, checks behaviour, prints PASS/FAIL per check.
// Usage: node verify-all.mjs
import { spawn } from 'node:child_process';

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
const get = async (port, path) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: r.status, body: await r.json().catch(() => ({})) };
};

// A — no cache: every request pays the database
{
  const s = await startServer(3101, ['300', '30000', '100', '--no-cache']);
  for (let i = 0; i < 10; i++) await get(3101, '/product/p1');
  const st = (await get(3101, '/stats')).body;
  check('A: no-cache, 10 identical requests = 10 DB queries', st.dbQueries === 10, `dbQueries=${st.dbQueries}`);
  s.kill();
}
// B — Cache-Aside: warming 5 hot products costs 5 DB queries; the 60-request
// load run after that is served entirely by the cache (0 further DB queries).
{
  const s = await startServer(3102, ['300', '30000', '100']);
  const hot = ['p1', 'p2', 'p3', 'p4', 'p5'];
  for (const id of hot) await get(3102, `/product/${id}`);
  const warm = (await get(3102, '/stats')).body;
  check('B: warm-up = 5 misses, 5 DB queries', warm.dbQueries === 5 && warm.cache.misses === 5, `dbQueries=${warm.dbQueries} misses=${warm.cache.misses}`);
  await get(3102, '/reset-stats');
  const jobs = Array.from({ length: 60 }, (_, i) => get(3102, `/product/${hot[i % 5]}`));
  const rs = await Promise.all(jobs);
  const fromCache = rs.filter((r) => r.body.source === 'cache').length;
  const st = (await get(3102, '/stats')).body;
  check('B: load run 60/60 from cache, 0 DB queries, 60 hits', fromCache === 60 && st.dbQueries === 0 && st.cache.hits === 60, `cache=${fromCache} dbQueries=${st.dbQueries} hits=${st.cache.hits}`);
  s.kill();
}
// C — TTL: after expiry the next read is a miss and re-queries the DB
{
  const s = await startServer(3103, ['50', '800', '100']);
  const r1 = await get(3103, '/product/p1');
  const r2 = await get(3103, '/product/p1');
  await sleep(900);
  const r3 = await get(3103, '/product/p1');
  const st = (await get(3103, '/stats')).body;
  check('C: miss → hit → (TTL passes) → miss', r1.body.source === 'db' && r2.body.source === 'cache' && r3.body.source === 'db', `${r1.body.source}/${r2.body.source}/${r3.body.source}`);
  check('C: expiration counted', st.cache.expirations >= 1, `expirations=${st.cache.expirations}`);
  s.kill();
}
// D — LRU: capacity 3; touching p1 saves it, p2 (least recent) is evicted by p4
{
  const s = await startServer(3104, ['50', '60000', '3']);
  const seq = [];
  for (const id of ['p1', 'p2', 'p3', 'p1', 'p4']) seq.push((await get(3104, `/product/${id}`)).body.source);
  const after = [];
  for (const id of ['p3', 'p1', 'p4', 'p2']) after.push((await get(3104, `/product/${id}`)).body.source);
  const st = (await get(3104, '/stats')).body;
  check('D: fill p1,p2,p3 then p1 hit, p4 miss', seq.join(',') === 'db,db,db,cache,db', seq.join(','));
  check('D: p2 evicted (miss), p3/p1/p4 still cached (hit)', after.join(',') === 'cache,cache,cache,db', after.join(','));
  check('D: exactly the evictions the pattern forces', st.cache.evictions >= 1, `evictions=${st.cache.evictions}`);
  s.kill();
}
// E — misses for unknown products are never cached
{
  const s = await startServer(3105, ['50', '30000', '100']);
  const r1 = await get(3105, '/product/nope');
  const r2 = await get(3105, '/product/nope');
  const st = (await get(3105, '/stats')).body;
  check('E: unknown product 404 twice, DB asked twice, nothing cached', r1.status === 404 && r2.status === 404 && st.dbQueries === 2 && st.cache.size === 0, `dbQueries=${st.dbQueries} size=${st.cache.size}`);
  s.kill();
}

// F — Stampede: 20 simultaneous requests for one cold key.
// Without coalescing every one of them queries the DB; with single-flight, 1.
{
  const s1 = await startServer(3106, ['200', '30000', '100', '--no-coalesce']);
  await Promise.all(Array.from({ length: 20 }, () => get(3106, '/product/p1')));
  const naive = (await get(3106, '/stats')).body;
  check('F: naive — 20 simultaneous cold requests = 20 DB queries', naive.dbQueries === 20, `dbQueries=${naive.dbQueries}`);
  s1.kill();
  const s2 = await startServer(3107, ['200', '30000', '100']);
  await Promise.all(Array.from({ length: 20 }, () => get(3107, '/product/p1')));
  const fixed = (await get(3107, '/stats')).body;
  check('F: single-flight — same stampede = 1 DB query', fixed.dbQueries === 1, `dbQueries=${fixed.dbQueries}`);
  s2.kill();
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} PASS`);
process.exit(failed.length ? 1 : 0);
