// Test harness: spawns real processes (2 app servers + load balancer,
// plus the session store in shared mode) and drives them over HTTP with a
// cookie jar, like a browser would. Used by verify-all.mjs and measure.mjs.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHealth(url, tries = 100) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url + '/health');
      if (r.ok) return;
    } catch { /* not up yet */ }
    await sleep(50);
  }
  throw new Error(`no health from ${url}`);
}

export async function startStack({ basePort, mode, lbMode = 'rr' }) {
  const procs = [];
  const spawnNode = (file, args) => {
    const p = spawn('node', [path.join(HERE, file), ...args], {
      env: { ...process.env, TOKEN_SECRET: 'demo-secret-change-me' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    p.stderr.on('data', (d) => process.stderr.write(`[${file}] ${d}`));
    procs.push(p);
    return p;
  };

  let storeProc = null;
  const storeUrl = `http://localhost:${basePort + 9}`;
  if (mode === 'shared') {
    storeProc = spawnNode('session-store.ts', [String(basePort + 9)]);
    await waitHealth(storeUrl);
  }
  const servers = [];
  for (let i = 0; i < 2; i++) {
    const port = basePort + 1 + i;
    const args = [String(port), `server-${i + 1}`, mode];
    if (mode === 'shared') args.push(storeUrl);
    servers.push(spawnNode('server.ts', args));
    await waitHealth(`http://localhost:${port}`);
  }
  const lbUrl = `http://localhost:${basePort}`;
  spawnNode('load-balancer.ts', [
    String(basePort), lbMode,
    `http://localhost:${basePort + 1},http://localhost:${basePort + 2}`,
  ]);
  // Wait until the balancer accepts TCP connections. A real HTTP probe
  // would consume a round-robin turn and break login determinism.
  const { connect } = await import('node:net');
  for (let i = 0; i < 100; i++) {
    const up = await new Promise((resolve) => {
      const sock = connect(basePort, '127.0.0.1');
      sock.once('connect', () => { sock.destroy(); resolve(true); });
      sock.once('error', () => resolve(false));
    });
    if (up) break;
    if (i === 99) throw new Error('load balancer did not come up');
    await sleep(50);
  }

  // Minimal cookie jar: keep the latest sid/token the servers issue.
  const jar = { cookie: null };
  async function call(method, pathName, body, rawCookie) {
    const t0 = performance.now();
    const r = await fetch(lbUrl + pathName, {
      method,
      headers: {
        'content-type': 'application/json',
        ...((rawCookie ?? jar.cookie) ? { cookie: rawCookie ?? jar.cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* keep null */ }
    const setCookie = r.headers.get('set-cookie');
    if (setCookie && rawCookie === undefined) {
      jar.cookie = setCookie.split(';')[0];
    }
    return { status: r.status, body: json, ms: performance.now() - t0,
             setCookie };
  }

  return {
    lbUrl, jar, call,
    login: (user) => call('POST', '/login', { user }),
    add: (item) => call('POST', '/cart/add', { item }),
    cart: () => call('GET', '/cart'),
    logout: () => call('POST', '/logout', {}),
    async addMany(n, prefix = 'item') {
      const results = [];
      for (let i = 0; i < n; i++) results.push(await this.add(`${prefix}-${i + 1}`));
      return results;
    },
    killServer(i) { servers[i].kill('SIGKILL'); },
    killStore() { if (storeProc) storeProc.kill('SIGKILL'); },
    async settle() { await sleep(250); },
    closeAll() { for (const p of procs) { try { p.kill('SIGKILL'); } catch {} } },
  };
}

export const countBy = (results, status) =>
  results.filter((r) => r.status === status).length;
export const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]
    : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
