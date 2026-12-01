// Load balancer from scratch: HTTP proxy + Round Robin / Least Connections + health checks.
// Usage: node load-balancer.ts <port> <backend1,backend2,...> [round-robin|least-connections]
// Runs directly on Node 24 (native type stripping) — no build step, no deps.
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';

type Algo = 'round-robin' | 'least-connections';

interface Backend {
  port: number;
  name: string;
  healthy: boolean;
  routed: number;
  active: number;
}

const PORT: number = Number(process.argv[2] || 4000);
const ALGO: Algo = (process.argv[4] as Algo) || 'round-robin';
const backends: Backend[] = (process.argv[3] || '3001,3002,3003').split(',').map((p) => ({
  port: Number(p),
  name: `server-${p}`,
  healthy: true,
  routed: 0,
  active: 0,
}));

let cursor = 0;

function pickBackend(): Backend | null {
  if (ALGO === 'least-connections') {
    let best: Backend | null = null;
    for (const b of backends) {
      if (b.healthy && (best === null || b.active < best.active)) best = b;
    }
    return best;
  }
  for (let i = 0; i < backends.length; i++) {
    const idx = (cursor + i) % backends.length;
    if (backends[idx].healthy) {
      cursor = idx + 1;
      return backends[idx];
    }
  }
  return null;
}

function healthChecks(): void {
  for (const b of backends) {
    const req = http.get({ host: '127.0.0.1', port: b.port, path: '/health', timeout: 1000, agent: false }, (res) => {
      b.healthy = res.statusCode === 200;
      res.resume();
    });
    req.on('error', () => {
      b.healthy = false;
    });
    req.on('timeout', () => {
      req.destroy();
      b.healthy = false;
    });
  }
}
setInterval(healthChecks, 1000);
healthChecks();

// One attempt at sending the request to a backend. If the connection fails
// or times out before any response comes back, the backend is marked
// unhealthy and the request is retried on the next healthy one — so a
// server that dies mid-flight costs the client nothing.
// Retries are gated: only GET and HEAD (idempotent, no body to replay —
// RFC 9110 §9.2.2) and only before response headers were sent. A POST is
// never silently replayed on another server.
function forward(req: IncomingMessage, res: ServerResponse, backend: Backend, attemptsLeft: number): void {
  backend.routed++;
  backend.active++;
  let released = false;
  const release = (): void => {
    if (!released) {
      released = true;
      backend.active--;
    }
  };
  res.on('finish', release);
  res.on('close', release);

  const proxy = http.request(
    { host: '127.0.0.1', port: backend.port, path: req.url, method: req.method, headers: req.headers, agent: false, timeout: 5000 },
    (pres) => {
      res.writeHead(pres.statusCode ?? 502, pres.headers);
      pres.pipe(res);
      // If the backend dies mid-response, cut the client loose instead of
      // leaving it hanging on a truncated body.
      pres.on('aborted', () => res.destroy());
      pres.on('error', () => res.destroy());
    }
  );
  proxy.on('timeout', () => {
    proxy.destroy(new Error(`backend ${backend.name} timed out`));
  });
  proxy.on('error', () => {
    release();
    backend.healthy = false;
    if (res.headersSent || res.writableEnded) return;
    const idempotent = req.method === 'GET' || req.method === 'HEAD';
    const next = idempotent && attemptsLeft > 1 ? pickBackend() : null;
    if (next) {
      forward(req, res, next, attemptsLeft - 1);
    } else {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'backend error', backend: backend.name }));
    }
  });
  req.pipe(proxy);
}

const lb = http.createServer((req, res) => {
  if (req.url === '/stats') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify(
        backends.map((b) => ({ name: b.name, healthy: b.healthy, routed: b.routed, active: b.active, algo: ALGO })),
        null,
        2
      )
    );
    return;
  }
  const backend = pickBackend();
  if (!backend) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'no healthy backends' }));
    return;
  }
  forward(req, res, backend, backends.length);
});

lb.listen(PORT, () =>
  console.log(`load balancer on :${PORT} -> ${backends.map((b) => b.port).join(', ')} (${ALGO})`)
);
