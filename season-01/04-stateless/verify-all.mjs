// Verification suite for the stateless episode. Unit checks for the token,
// then real HTTP against real processes: 2 app servers + load balancer
// (+ session store in shared mode), killed mid-flight where the scenario
// says so. Usage: node verify-all.mjs
import { signToken, verifyToken } from './token.ts';
import { startStack, countBy } from './harness.mjs';

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, pass: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
const SECRET = 'demo-secret-change-me';

// --- token unit checks ---
{
  const t = signToken('reza', ['book'], SECRET, 3600, 1_000_000);
  const ok = verifyToken(t, SECRET, 1_000_100);
  check('token: sign + verify round-trip', ok.ok && ok.payload.sub === 'reza'
    && ok.payload.cart[0] === 'book');
  const [body, sig] = t.split('.');
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
  check('token: payload is readable without the secret (signed, not encrypted)',
    payload.sub === 'reza');
  payload.sub = 'admin';
  const forged = Buffer.from(JSON.stringify(payload)).toString('base64url')
    + '.' + sig;
  const bad = verifyToken(forged, SECRET, 1_000_100);
  check('token: tampered payload is rejected', !bad.ok
    && bad.reason === 'bad-signature', bad.reason ?? '');
  const wrong = verifyToken(t, 'another-secret', 1_000_100);
  check('token: wrong secret is rejected', !wrong.ok
    && wrong.reason === 'bad-signature');
  const expired = verifyToken(t, SECRET, 1_000_000 + 3601);
  check('token: expired token is rejected', !expired.ok
    && expired.reason === 'expired');
  check('token: malformed token is rejected',
    !verifyToken('not-a-token', SECRET).ok);
}

// --- A: session in memory + round-robin = the break ---
{
  const s = await startStack({ basePort: 4400, mode: 'memory', lbMode: 'rr' });
  try {
    const login = await s.login('reza');
    check('A: login succeeds on the first server', login.status === 200
      && login.body.server === 'server-1', login.body?.server);
    const adds = await s.addMany(20);
    check('A: memory + round-robin, 20 cart adds = 10 ok, 10 x 401',
      countBy(adds, 200) === 10 && countBy(adds, 401) === 10,
      `ok=${countBy(adds, 200)} 401=${countBy(adds, 401)}`);
    const okServers = new Set(adds.filter((r) => r.status === 200)
      .map((r) => r.body.server));
    check('A: every success came from server-1, every 401 from server-2',
      okServers.size === 1 && okServers.has('server-1')
      && adds.filter((r) => r.status === 401)
        .every((r) => r.body.server === 'server-2'));
  } finally { s.closeAll(); }
}

// --- B: sticky session works until the pinned server dies ---
{
  const s = await startStack({ basePort: 4420, mode: 'memory', lbMode: 'sticky' });
  try {
    await s.login('reza');
    const adds = await s.addMany(20);
    check('B: sticky, 20 cart adds = 20 ok',
      countBy(adds, 200) === 20, `ok=${countBy(adds, 200)}`);
    check('B: sticky pinned everything to server-1',
      adds.every((r) => r.body.server === 'server-1'));
    s.killServer(0);
    await s.settle();
    const after = await s.addMany(5, 'after-kill');
    check('B: pinned server killed, next 5 requests = 5 x 502',
      countBy(after, 502) === 5, `502=${countBy(after, 502)}`);
  } finally { s.closeAll(); }
}

// --- C: shared session store ---
{
  const s = await startStack({ basePort: 4440, mode: 'shared', lbMode: 'rr' });
  try {
    await s.login('reza');
    const adds = await s.addMany(20);
    check('C: shared store, 20 cart adds = 20 ok on both servers',
      countBy(adds, 200) === 20
      && new Set(adds.map((r) => r.body.server)).size === 2,
      `ok=${countBy(adds, 200)}`);
    check('C: cart is one cart, 20 items, whoever answers',
      adds.at(-1).body.cart.length === 20);
    s.killServer(1);
    await s.settle();
    const afterKill = await s.addMany(10, 'after-kill');
    check('C: server-2 killed, next 10 adds = 10 ok (balancer skips it)',
      countBy(afterKill, 200) === 10, `ok=${countBy(afterKill, 200)}`);
    s.killStore();
    await s.settle();
    const afterStore = await s.addMany(5, 'after-store');
    check('C: store killed, next 5 adds = 5 x 503 (new dependency)',
      countBy(afterStore, 503) === 5, `503=${countBy(afterStore, 503)}`);
  } finally { s.closeAll(); }
}

// --- D: signed token, state travels with the client ---
{
  const s = await startStack({ basePort: 4460, mode: 'token', lbMode: 'rr' });
  try {
    await s.login('reza');
    const adds = await s.addMany(20);
    check('D: token, 20 cart adds = 20 ok on both servers',
      countBy(adds, 200) === 20
      && new Set(adds.map((r) => r.body.server)).size === 2,
      `ok=${countBy(adds, 200)}`);
    check('D: cart rides in the token, 20 items at the end',
      adds.at(-1).body.cart.length === 20);
    const goodCookie = s.jar.cookie;
    const raw = decodeURIComponent(goodCookie.split('=')[1]);
    const [body, sig] = raw.split('.');
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    payload.sub = 'admin';
    const forged = 'token=' + encodeURIComponent(
      Buffer.from(JSON.stringify(payload)).toString('base64url') + '.' + sig);
    const tampered = await s.call('GET', '/cart', null, forged);
    check('D: tampered token over HTTP = 401 bad-signature',
      tampered.status === 401 && tampered.body.error === 'bad-signature',
      `${tampered.status} ${tampered.body?.error}`);
    s.killServer(0);
    await s.settle();
    const afterKill = await s.addMany(10, 'after-kill');
    check('D: server-1 killed, next 10 adds = 10 ok',
      countBy(afterKill, 200) === 10, `ok=${countBy(afterKill, 200)}`);
    const out = await s.logout();
    const reuse = await s.cart();
    check('D: after logout the same token still works until exp (no revoke)',
      out.status === 200 && reuse.status === 200,
      `logout=${out.status} reuse=${reuse.status}`);
    const expired = 'token=' + encodeURIComponent(
      signToken('reza', [], SECRET, -10));
    const exp = await s.call('GET', '/cart', null, expired);
    check('D: expired token over HTTP = 401 expired',
      exp.status === 401 && exp.body.error === 'expired',
      `${exp.status} ${exp.body?.error}`);
  } finally { s.closeAll(); }
}

const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} PASS`);
process.exit(passed === results.length ? 0 : 1);
