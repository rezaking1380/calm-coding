// Shared session store: a separate process that owns the sessions, so the
// app servers themselves remember nothing between requests. In production
// this seat is usually Redis; here it is a tiny key-value server on
// node:http so the episode needs zero dependencies. Calm Coding ep.4.
// Usage: node session-store.ts <port>
import { createServer } from 'node:http';

type Session = { user: string; cart: string[] };
const sessions = new Map<string, Session>();
const port = Number(process.argv[2] ?? 4300);

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === '/health') return send(200, { ok: true, store: true });
  const m = url.pathname.match(/^\/session\/(.+)$/);
  if (!m) return send(404, { error: 'not found' });
  const sid = decodeURIComponent(m[1]);

  if (req.method === 'GET') {
    const session = sessions.get(sid);
    return session ? send(200, session) : send(404, { error: 'no session' });
  }
  if (req.method === 'DELETE') {
    sessions.delete(sid);
    return send(200, { ok: true });
  }
  if (req.method === 'PUT') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try {
        sessions.set(sid, JSON.parse(raw) as Session);
        send(200, { ok: true });
      } catch {
        send(400, { error: 'bad json' });
      }
    });
    return;
  }
  return send(405, { error: 'method not allowed' });
});

server.listen(port, () => {
  console.log(`session store on :${port}`);
});
