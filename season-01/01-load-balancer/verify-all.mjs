// Automated correctness verification for the episode code (scenarios A-E).
import { spawn } from 'node:child_process';
import http from 'node:http';
const procs = [];
function run(args) { const p = spawn('node', args, { stdio: 'ignore' }); procs.push(p); return p; }
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function loadTest(url) {
  const out = await new Promise((res, rej) => {
    const p = spawn('node', ['load-test.ts', url, '60', '12']);
    let s = ''; p.stdout.on('data', d => s += d); p.on('close', () => res(s)); p.on('error', rej);
  });
  return JSON.parse(out.slice(out.indexOf("{")));
}
let pass = 0, fail = 0;
function check(name, cond, detail) { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}  ${detail ?? ''}`); cond ? pass++ : fail++; }
// A: single server
run(['server.ts', '3001', 'server-3001']);
await sleep(600);
let a = await loadTest('http://127.0.0.1:3001/work');
check('A single server: 0 errors', a.errors === 0, `avg=${a.avg_ms}ms`);
check('A single server: slow (avg > 400ms)', a.avg_ms > 400, `avg=${a.avg_ms}ms`);
procs.splice(0).forEach(p => p.kill());
// B: three servers + round robin
run(['server.ts', '3001', 'server-3001']); run(['server.ts', '3002', 'server-3002']); run(['server.ts', '3003', 'server-3003']);
run(['load-balancer.ts', '4000', '3001,3002,3003', 'round-robin']);
await sleep(800);
let b = await loadTest('http://127.0.0.1:4000/work');
const split = Object.values(b.split ?? {});
check('B round-robin: 0 errors', b.errors === 0);
check('B round-robin: split exactly 20/20/20', split.length === 3 && split.every(v => v === 20), JSON.stringify(b.split));
check('B round-robin: much faster than A', b.avg_ms < a.avg_ms * 0.6, `avg=${b.avg_ms}ms vs ${a.avg_ms}ms`);
// C: kill a backend mid-run
const victim = procs[1]; // server-3002
const cPromise = loadTest('http://127.0.0.1:4000/work');
await sleep(250); victim.kill();
let c = await cPromise;
check('C failover: 0 errors with a server killed mid-run', c.errors === 0, `split=${JSON.stringify(c.split)}`);
procs.splice(0).forEach(p => p.kill());
await sleep(400);
// D: uneven servers, RR vs LC
run(['server.ts', '3001', 'server-3001', '100']); run(['server.ts', '3002', 'server-3002', '100']); run(['server.ts', '3003', 'server-3003', '300']);
run(['load-balancer.ts', '4000', '3001,3002,3003', 'round-robin']);
await sleep(800);
let dRR = await loadTest('http://127.0.0.1:4000/work');
procs.splice(0).forEach(p => p.kill()); await sleep(400);
run(['server.ts', '3001', 'server-3001', '100']); run(['server.ts', '3002', 'server-3002', '100']); run(['server.ts', '3003', 'server-3003', '300']);
run(['load-balancer.ts', '4000', '3001,3002,3003', 'least-connections']);
await sleep(800);
let dLC = await loadTest('http://127.0.0.1:4000/work');
check('D least-connections: p95 better than round-robin', dLC.p95_ms < dRR.p95_ms, `LC p95=${dLC.p95_ms} vs RR p95=${dRR.p95_ms}`);
check('D least-connections: slow server gets fewer requests', (dLC.split['server-3003'] ?? 99) < 20, JSON.stringify(dLC.split));
procs.splice(0).forEach(p => p.kill());
await sleep(400);
// E: no healthy backends -> 503
run(['load-balancer.ts', '4000', '3001,3002,3003', 'round-robin']);
await sleep(1500);
const res = await fetch('http://127.0.0.1:4000/work');
const body = await res.json();
check('E no backends: HTTP 503', res.status === 503, `status=${res.status}`);
check('E no backends: error body', body.error === 'no healthy backends', JSON.stringify(body));
procs.splice(0).forEach(p => p.kill());

// F: hanging backend — answers /health but never answers /work.
// The proxy timeout must cut it off; GET is retried, POST is never replayed.
const hang = http.createServer((rq, rs) => {
  if (rq.url === '/health') { rs.writeHead(200, { 'Content-Type': 'application/json' }); rs.end('{}'); }
});
await new Promise(r => hang.listen(3009, r));
run(['server.ts', '3001', 'server-3001']);
run(['load-balancer.ts', '4001', '3009,3001', 'round-robin']);
await sleep(800);
let t0 = Date.now();
const g = await fetch('http://127.0.0.1:4001/work');
check('F hanging backend: GET retried onto healthy server (200)', g.status === 200, `status=${g.status} in ${Date.now() - t0}ms`);
await g.text();
procs.splice(0).forEach(p => p.kill());
await sleep(400);
run(['load-balancer.ts', '4002', '3009,3001', 'round-robin']);
await sleep(800);
t0 = Date.now();
const p = await fetch('http://127.0.0.1:4002/work', { method: 'POST' });
check('F hanging backend: POST is NOT replayed (502)', p.status === 502, `status=${p.status} in ${Date.now() - t0}ms`);
await p.text();
procs.splice(0).forEach(p => p.kill());
hang.close();
console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
