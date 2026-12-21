// Signed token from scratch: base64url(payload) + "." + base64url(HMAC).
// The payload is readable by anyone (signed, NOT encrypted). The signature
// only proves the payload was issued by a server that knows the secret and
// was not changed on the way. Calm Coding ep.4 — pure Node, node:crypto.
import { createHmac, timingSafeEqual } from 'node:crypto';

export type TokenPayload = { sub: string; cart: string[]; exp: number };
export type VerifyResult =
  | { ok: true; payload: TokenPayload }
  | { ok: false; reason: 'malformed' | 'bad-signature' | 'expired' };

const b64url = (buf: Buffer): string => buf.toString('base64url');
const fromB64url = (s: string): Buffer => Buffer.from(s, 'base64url');

function hmac(data: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(data).digest();
}

// Issue a token: the state (user + cart) travels with the client, so any
// server can answer as long as it can check the signature.
export function signToken(
  sub: string, cart: string[], secret: string, ttlSec: number,
  nowSec: number = Math.floor(Date.now() / 1000),
): string {
  const payload: TokenPayload = { sub, cart, exp: nowSec + ttlSec };
  const body = b64url(Buffer.from(JSON.stringify(payload), 'utf8'));
  return `${body}.${b64url(hmac(body, secret))}`;
}

export function verifyToken(
  token: string, secret: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): VerifyResult {
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, reason: 'malformed' };
  const [body, sig] = parts;
  const expected = hmac(body, secret);
  const given = fromB64url(sig);
  // Constant-time compare: a normal === would leak how many bytes matched.
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, reason: 'bad-signature' };
  }
  let payload: TokenPayload;
  try {
    payload = JSON.parse(fromB64url(body).toString('utf8')) as TokenPayload;
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    return { ok: false, reason: 'expired' };
  }
  return { ok: true, payload };
}
