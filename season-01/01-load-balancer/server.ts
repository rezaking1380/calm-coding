// Backend server with a simulated capacity limit.
// Each server can process at most MAX_CONCURRENT requests at once;
// the rest wait in a queue — this is what makes one server "melt" under load.
// Usage: node server.ts <port> <name> [workMs]
// Runs directly on Node 24 (native type stripping) — no build step, no deps.
import http from 'node:http';
import type { ServerResponse } from 'node:http';

const PORT: number = Number(process.argv[2] || 3001);
const NAME: string = process.argv[3] || `server-${PORT}`;
const WORK_MS: number = Number(process.argv[4] || 100); // simulated work per request
const MAX_CONCURRENT = 2; // simulated capacity of one machine

let inFlight = 0;
let served = 0;
const queue: ServerResponse[] = [];

function processNext(): void {
  if (inFlight >= MAX_CONCURRENT || queue.length === 0) return;
  const res = queue.shift() as ServerResponse;
  inFlight++;
  setTimeout(() => {
    inFlight--;
    served++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ server: NAME, served }));
    processNext();
  }, WORK_MS);
}

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, name: NAME }));
    return;
  }
  if (req.url === '/stats') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ name: NAME, served, inFlight, queued: queue.length }));
    return;
  }
  if (req.url === '/work') {
    queue.push(res);
    processNext();
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(PORT, () =>
  console.log(`${NAME} listening on :${PORT} (capacity ${MAX_CONCURRENT}, work ${WORK_MS}ms)`)
);
