// Shop server from scratch — login + cart, three ways to keep the session.
//   memory : session lives in this process's Map (breaks behind a balancer)
//   shared : session lives in the shared session store process
//   token  : session travels with the client as a signed token (HMAC)
// Pure Node (node:http), TypeScript, zero dependencies. Calm Coding ep.4.
// Usage: node server.ts <port> <name> <memory|shared|token> [storeUrl]
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { signToken, verifyToken } from './token.ts';

type Session = { user: string; cart: string[] };
const [portArg, name, mode, storeUrl] = process.argv.slice(2);
const port = Number(portArg ?? 4101);
// Demo secret only. In production this comes from the environment and is
// the same on every server — that shared secret is the whole trust root.
const SECRET = process.env.TOKEN_SECRET ?? 'demo-secret-change-me';
const TOKEN_TTL_SEC = 3600;

// memory mode: this Map is the problem. It exists in ONE process only, so
// the other server has never heard of this session.
const memorySessions = new Map<string, Session>();

function readBody(req: IncomingMessage): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); }
    });
  });
}

function cookie(req: IncomingMessage, key: string): string | null {
  const header = req.headers.cookie ?? '';
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=');
    if (k === key) return decodeURIComponent(rest.join('='));
  }
  return null;
}

function send(res: ServerResponse, status: number, body: unknown,
              setCookie?: string): void {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (setCookie) headers['set-cookie'] = setCookie;
  res.writeHead(status, headers);
  res.end(JSON.stringify({ server: name, ...(body as object) }));
}

// --- shared store access (one extra hop per request) ---
async function storeGet(sid: string): Promise<Session | null> {
  const r = await fetch(`${storeUrl}/session/${encodeURIComponent(sid)}`);
  return r.ok ? (await r.json()) as Session : null;
}
async function storePut(sid: string, session: Session): Promise<void> {
  await fetch(`${storeUrl}/session/${encodeURIComponent(sid)}`, {
    method: 'PUT', body: JSON.stringify(session),
  });
}
async function storeDelete(sid: string): Promise<void> {
  await fetch(`${storeUrl}/session/${encodeURIComponent(sid)}`,
    { method: 'DELETE' });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  try {
    if (url.pathname === '/health') return send(res, 200, { ok: true, mode });

    if (req.method === 'POST' && url.pathname === '/login') {
      const { user } = await readBody(req);
      if (!user) return send(res, 400, { error: 'user required' });
      if (mode === 'token') {
        const token = signToken(user, [], SECRET, TOKEN_TTL_SEC);
        return send(res, 200, { user, cart: [] },
          `token=${encodeURIComponent(token)}; HttpOnly; Path=/`);
      }
      const sid = randomUUID();
      const session: Session = { user, cart: [] };
      if (mode === 'shared') await storePut(sid, session);
      else memorySessions.set(sid, session);
      return send(res, 200, { user, cart: [] },
        `sid=${sid}; HttpOnly; Path=/`);
    }

    if (req.method === 'POST' && url.pathname === '/logout') {
      if (mode === 'token') {
        // Honest limit: a signed token cannot be taken back. It stays
        // valid until exp unless every server also checks a blocklist —
        // and a blocklist is shared state again.
        return send(res, 200, { ok: true, note: 'token valid until exp' });
      }
      const sid = cookie(req, 'sid');
      if (sid && mode === 'shared') await storeDelete(sid);
      if (sid) memorySessions.delete(sid);
      return send(res, 200, { ok: true });
    }

    const isCart = url.pathname === '/cart' || url.pathname === '/cart/add';
    if (!isCart) return send(res, 404, { error: 'not found' });
    const item = req.method === 'POST' ? (await readBody(req)).item : null;

    if (mode === 'token') {
      const token = cookie(req, 'token');
      if (!token) return send(res, 401, { error: 'no token' });
      const result = verifyToken(token, SECRET);
      if (!result.ok) return send(res, 401, { error: result.reason });
      const { sub, cart } = result.payload;
      if (item) cart.push(item);
      // Cart changed, so a fresh token goes back with the response.
      const fresh = signToken(sub, cart, SECRET, TOKEN_TTL_SEC);
      return send(res, 200, { user: sub, cart },
        `token=${encodeURIComponent(fresh)}; HttpOnly; Path=/`);
    }

    const sid = cookie(req, 'sid');
    if (!sid) return send(res, 401, { error: 'no session cookie' });
    let session: Session | null;
    if (mode === 'shared') {
      try {
        session = await storeGet(sid);
      } catch {
        // The store is a new dependency: when it is down, nobody is
        // logged in anywhere, even though both app servers are fine.
        return send(res, 503, { error: 'session store unreachable' });
      }
    } else {
      session = memorySessions.get(sid) ?? null;
    }
    if (!session) return send(res, 401, { error: 'session not found' });
    if (item) {
      session.cart.push(item);
      if (mode === 'shared') await storePut(sid, session);
    }
    return send(res, 200, { user: session.user, cart: session.cart });
  } catch (err) {
    return send(res, 500, { error: String(err) });
  }
});

server.listen(port, () => {
  console.log(`${name} (${mode}) on :${port}`);
});
