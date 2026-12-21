// Load balancer from scratch: round-robin, or sticky (pin each session to
// one backend). Round-robin skips a dead backend and retries the next one,
// like a health-checked balancer. Sticky cannot: if the pinned server is
// gone, the request has nowhere honest to go. Pure Node. Calm Coding ep.4.
// Usage: node load-balancer.ts <port> <rr|sticky> <backendUrl,backendUrl>
import { createServer } from 'node:http';

const [portArg, mode, backendsArg] = process.argv.slice(2);
const port = Number(portArg ?? 4100);
const backends = (backendsArg ?? '').split(',').filter(Boolean);
let counter = 0; // round-robin cursor: request n goes to backend n % len
const pins = new Map<string, number>(); // sticky: session id -> backend idx

function sessionKey(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === 'sid' || k === 'token') return `${k}=${rest.join('=')}`;
  }
  return null;
}

async function forward(backend: string, method: string, path: string,
                       headers: Record<string, string>, body: Buffer) {
  const r = await fetch(backend + path, {
    method, headers, body: method === 'GET' ? undefined : body,
  });
  return {
    status: r.status,
    setCookie: r.headers.get('set-cookie'),
    text: await r.text(),
  };
}

const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c as Buffer));
  req.on('end', async () => {
    const body = Buffer.concat(chunks);
    const headers: Record<string, string> = {};
    if (req.headers.cookie) headers.cookie = req.headers.cookie;
    if (req.headers['content-type']) {
      headers['content-type'] = req.headers['content-type'];
    }
    const path = req.url ?? '/';
    const method = req.method ?? 'GET';
    const key = sessionKey(req.headers.cookie);

    const reply = (status: number, text: string, setCookie: string | null) => {
      const h: Record<string, string> = { 'content-type': 'application/json' };
      if (setCookie) h['set-cookie'] = setCookie;
      res.writeHead(status, h);
      res.end(text);
    };

    if (mode === 'sticky' && key && pins.has(key)) {
      // Pinned: always the same backend. If it died, the session died
      // with it — retrying the other server would just 401 anyway,
      // because that server never had the session.
      const idx = pins.get(key)!;
      try {
        const r = await forward(backends[idx], method, path, headers, body);
        return reply(r.status, r.text, r.setCookie);
      } catch {
        return reply(502, JSON.stringify(
          { error: 'pinned server is down', backend: backends[idx] }), null);
      }
    }

    // Round-robin (also the first, unpinned sticky request): try backends
    // in turn starting at the cursor; a dead one is skipped.
    const start = counter++ % backends.length;
    for (let i = 0; i < backends.length; i++) {
      const idx = (start + i) % backends.length;
      try {
        const r = await forward(backends[idx], method, path, headers, body);
        if (mode === 'sticky') {
          const issued = sessionKey(r.setCookie ?? undefined);
          if (issued) pins.set(issued, idx);
          else if (key) pins.set(key, idx);
        }
        return reply(r.status, r.text, r.setCookie);
      } catch {
        // backend unreachable: fall through to the next one
      }
    }
    return reply(502, JSON.stringify({ error: 'all backends down' }), null);
  });
});

server.listen(port, () => {
  console.log(`load balancer (${mode}) on :${port} -> ${backends.join(', ')}`);
});
