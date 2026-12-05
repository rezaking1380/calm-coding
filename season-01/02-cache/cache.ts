// An in-memory cache from scratch: TTL expiry + LRU eviction + hit/miss stats.
// No Map magic hidden: a Map keeps insertion order, and we exploit exactly that
// for LRU — reading a key deletes and re-inserts it, moving it to the "newest" end.
// Usage: imported by server.ts. Runs directly on Node 24 (native type stripping).

interface Entry<V> {
  value: V;
  expiresAt: number; // epoch ms; Infinity = never expires
}

export interface CacheStats {
  hits: number;
  misses: number;
  sets: number;
  evictions: number;
  expirations: number;
  size: number;
  capacity: number;
  hitRatio: number; // hits / (hits + misses), 0 when no lookups yet
}

export class LruCache<V> {
  private store = new Map<string, Entry<V>>();
  private hits = 0;
  private misses = 0;
  private sets = 0;
  private evictions = 0;
  private expirations = 0;

  private capacity: number; // max number of keys; beyond this the LRU key is evicted
  private ttlMs: number; // default time-to-live per entry

  constructor(capacity: number, ttlMs: number) {
    this.capacity = capacity;
    this.ttlMs = ttlMs;
  }

  get(key: string): V | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses++;
      return undefined;
    }
    if (Date.now() >= entry.expiresAt) {
      // Expired entries are misses, not hits — stale data must not be served.
      this.store.delete(key);
      this.expirations++;
      this.misses++;
      return undefined;
    }
    // LRU touch: move the key to the newest end of the Map.
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits++;
    return entry.value;
  }

  set(key: string, value: V, ttlMs: number = this.ttlMs): void {
    if (this.store.has(key)) this.store.delete(key);
    this.store.set(key, { value, expiresAt: ttlMs > 0 ? Date.now() + ttlMs : Infinity });
    this.sets++;
    // Evict least-recently-used keys (the oldest end of the Map) until we fit.
    while (this.store.size > this.capacity) {
      const oldest = this.store.keys().next().value as string;
      this.store.delete(oldest);
      this.evictions++;
    }
  }

  resetStats(): void {
    this.hits = 0;
    this.misses = 0;
    this.sets = 0;
    this.evictions = 0;
    this.expirations = 0;
  }

  invalidate(key: string): boolean {
    return this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  keys(): string[] {
    // Oldest (next eviction victim) first, newest last.
    return [...this.store.keys()];
  }

  stats(): CacheStats {
    const lookups = this.hits + this.misses;
    return {
      hits: this.hits,
      misses: this.misses,
      sets: this.sets,
      evictions: this.evictions,
      expirations: this.expirations,
      size: this.store.size,
      capacity: this.capacity,
      hitRatio: lookups === 0 ? 0 : Number((this.hits / lookups).toFixed(3)),
    };
  }
}
