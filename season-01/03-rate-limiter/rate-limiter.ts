// Three rate limiters from scratch: Token Bucket, Fixed Window, Sliding Window (log).
// Every limiter takes an injected clock (`now`, epoch ms) so tests can move time
// by hand and get exact allow/deny counts — no sleeping, no flakiness.
// In production the clock is Date.now; here it is a parameter, nothing more.
// State is in-memory Maps: correct for ONE server instance only. Two instances
// each keep their own counters, so the effective limit multiplies by the number
// of instances — a shared store (e.g. Redis) is the usual fix, not built here.
// Runs directly on Node 24 (native type stripping) — no build step, no deps.

export type Clock = () => number; // epoch milliseconds

export interface Decision {
  allowed: boolean;
  limit: number; // quota units in the policy (capacity for Token Bucket)
  remaining: number; // whole quota units available right after this decision
  retryAfterMs: number; // 0 when allowed; when denied, ms until one unit frees up
  effectiveWindowSec: number; // RateLimit `w`: seconds the `remaining` figure paces over
  policyHeader: string; // RateLimit-Policy field value (draft-ietf-httpapi-ratelimit-headers-12)
}

export interface RateLimiter {
  readonly name: string;
  check(key: string): Decision;
  sweep(): number; // drop state that no longer limits anyone; returns keys removed
  keyCount(): number;
  clear(): void;
}

const ceilSec = (ms: number): number => Math.max(1, Math.ceil(ms / 1000));

// ---------------------------------------------------------------------------
// Token Bucket: a bucket holds up to `capacity` tokens and refills continuously
// at `refillPerSec`. A request costs 1 token. Bursts up to capacity pass at
// once; the sustained rate is refillPerSec. Refill is lazy: computed from the
// elapsed time on each check, so there is no timer and no background work.
// ---------------------------------------------------------------------------
interface Bucket {
  tokens: number;
  lastMs: number;
}

export class TokenBucket implements RateLimiter {
  readonly name = 'token-bucket';
  private buckets = new Map<string, Bucket>();
  private capacity: number;
  private refillPerSec: number;
  private now: Clock;

  constructor(capacity: number, refillPerSec: number, now: Clock = Date.now) {
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
    this.now = now;
  }

  private refilled(bucket: Bucket, nowMs: number): number {
    const elapsedSec = Math.max(0, nowMs - bucket.lastMs) / 1000;
    return Math.min(this.capacity, bucket.tokens + elapsedSec * this.refillPerSec);
  }

  check(key: string): Decision {
    const nowMs = this.now();
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.capacity, lastMs: nowMs }; // a new client starts full
      this.buckets.set(key, bucket);
    }
    bucket.tokens = this.refilled(bucket, nowMs);
    bucket.lastMs = nowMs;

    const allowed = bucket.tokens >= 1;
    if (allowed) bucket.tokens -= 1;

    const remaining = Math.floor(bucket.tokens);
    const retryAfterMs = allowed ? 0 : Math.ceil(((1 - bucket.tokens) / this.refillPerSec) * 1000);
    // Effective window: seconds until the next whole token beyond `remaining`
    // exists. When denied (remaining 0) this equals the Retry-After wait.
    const effectiveWindowSec = ceilSec((((remaining + 1) - bucket.tokens) / this.refillPerSec) * 1000);
    return {
      allowed,
      limit: this.capacity,
      remaining,
      retryAfterMs,
      effectiveWindowSec,
      // No `w` in the policy: refill is continuous, there is no fixed window
      // to advertise. q = burst capacity; the sustained rate is refillPerSec.
      policyHeader: `"default";q=${this.capacity}`,
    };
  }

  sweep(): number {
    // A bucket that has refilled to full limits nobody; forget it.
    const nowMs = this.now();
    let removed = 0;
    for (const [key, bucket] of this.buckets) {
      if (this.refilled(bucket, nowMs) >= this.capacity) {
        this.buckets.delete(key);
        removed++;
      }
    }
    return removed;
  }

  keyCount(): number {
    return this.buckets.size;
  }

  clear(): void {
    this.buckets.clear();
  }
}

// ---------------------------------------------------------------------------
// Fixed Window: time is cut into aligned windows [0,W), [W,2W), ... and each
// client may spend `limit` requests per window. One counter per client — the
// cheapest state of the three. The flaw is at the boundary: `limit` requests
// at the end of one window plus `limit` at the start of the next is 2x the
// limit inside an arbitrarily short span, and every request is legal.
// ---------------------------------------------------------------------------
interface WindowCounter {
  windowStartMs: number;
  count: number;
}

export class FixedWindow implements RateLimiter {
  readonly name = 'fixed-window';
  private counters = new Map<string, WindowCounter>();
  private limit: number;
  private windowMs: number;
  private now: Clock;

  constructor(limit: number, windowMs: number, now: Clock = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
  }

  check(key: string): Decision {
    const nowMs = this.now();
    const windowStartMs = Math.floor(nowMs / this.windowMs) * this.windowMs;
    let counter = this.counters.get(key);
    if (!counter || counter.windowStartMs !== windowStartMs) {
      counter = { windowStartMs, count: 0 }; // a new window resets the counter
      this.counters.set(key, counter);
    }

    const allowed = counter.count < this.limit;
    if (allowed) counter.count++;

    const windowEndMs = windowStartMs + this.windowMs;
    return {
      allowed,
      limit: this.limit,
      remaining: this.limit - counter.count,
      retryAfterMs: allowed ? 0 : windowEndMs - nowMs,
      effectiveWindowSec: ceilSec(windowEndMs - nowMs),
      policyHeader: `"default";q=${this.limit};w=${Math.round(this.windowMs / 1000)}`,
    };
  }

  sweep(): number {
    const windowStartMs = Math.floor(this.now() / this.windowMs) * this.windowMs;
    let removed = 0;
    for (const [key, counter] of this.counters) {
      if (counter.windowStartMs !== windowStartMs) {
        this.counters.delete(key);
        removed++;
      }
    }
    return removed;
  }

  keyCount(): number {
    return this.counters.size;
  }

  clear(): void {
    this.counters.clear();
  }
}

// ---------------------------------------------------------------------------
// Sliding Window (log): keep the timestamp of every accepted request; a new
// request is allowed when fewer than `limit` timestamps fall inside the last
// `windowMs`. Exact — no boundary burst — but state is O(limit) timestamps per
// client, where Fixed Window keeps one counter and the approximate sliding
// counter keeps two. We pay the memory here because exactness is the lesson;
// at large limits the counter approximation is the usual trade.
// ---------------------------------------------------------------------------
export class SlidingWindowLog implements RateLimiter {
  readonly name = 'sliding-window';
  private logs = new Map<string, number[]>();
  private limit: number;
  private windowMs: number;
  private now: Clock;

  constructor(limit: number, windowMs: number, now: Clock = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
  }

  // Drop timestamps that have aged out of the window. A request exactly
  // windowMs old no longer counts: keep only t > now - windowMs.
  private prune(log: number[], nowMs: number): number[] {
    const cutoff = nowMs - this.windowMs;
    let i = 0;
    while (i < log.length && log[i] <= cutoff) i++;
    return i === 0 ? log : log.slice(i);
  }

  check(key: string): Decision {
    const nowMs = this.now();
    const log = this.prune(this.logs.get(key) ?? [], nowMs);

    const allowed = log.length < this.limit;
    if (allowed) log.push(nowMs);
    this.logs.set(key, log);

    // The next unit frees up when the oldest in-window request ages out.
    const nextFreeMs = log.length > 0 ? log[0] + this.windowMs - nowMs : this.windowMs;
    return {
      allowed,
      limit: this.limit,
      remaining: this.limit - log.length,
      retryAfterMs: allowed ? 0 : nextFreeMs,
      effectiveWindowSec: ceilSec(nextFreeMs),
      policyHeader: `"default";q=${this.limit};w=${Math.round(this.windowMs / 1000)}`,
    };
  }

  sweep(): number {
    const nowMs = this.now();
    let removed = 0;
    for (const [key, log] of this.logs) {
      const pruned = this.prune(log, nowMs);
      if (pruned.length === 0) {
        this.logs.delete(key);
        removed++;
      } else if (pruned.length !== log.length) {
        this.logs.set(key, pruned);
      }
    }
    return removed;
  }

  keyCount(): number {
    return this.logs.size;
  }

  clear(): void {
    this.logs.clear();
  }
}

// Header values for one decision, following draft-ietf-httpapi-ratelimit-headers-12:
//   RateLimit-Policy: "default";q=20;w=60   (the policy; Token Bucket omits w)
//   RateLimit:        "default";a=19;w=41   (a = available quota, w = effective window s)
// Retry-After (RFC 6585, delay-seconds) is added by the server on 429 only.
// Note: draft-06 and earlier used RateLimit-Limit/-Remaining/-Reset instead;
// those names are NOT what the current draft defines. It is still a draft,
// not an RFC — see research.md for the citation and access date.
export function rateLimitHeaders(decision: Decision): Record<string, string> {
  return {
    'RateLimit-Policy': decision.policyHeader,
    RateLimit: `"default";a=${decision.remaining};w=${decision.effectiveWindowSec}`,
  };
}
