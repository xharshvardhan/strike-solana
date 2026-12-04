/**
 * Lightweight TTL cache with in-flight request deduplication and stale-on-error fallback.
 */

interface CacheEntry<V> {
  value: V;
  expiresAt: number;
}

export class TtlCache<V> {
  private readonly store = new Map<string, CacheEntry<V>>();
  private readonly inflight = new Map<string, Promise<V>>();

  constructor(private readonly defaultTtlMs: number) {}

  getFresh(key: string, now = Date.now()): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (now < entry.expiresAt) return entry.value;
    return undefined;
  }

  getStale(key: string): V | undefined {
    return this.store.get(key)?.value;
  }

  set(key: string, value: V, ttlMs = this.defaultTtlMs, now = Date.now()): void {
    this.store.set(key, { value, expiresAt: now + ttlMs });
  }

  async getOrLoad(key: string, loader: () => Promise<V>, ttlMs = this.defaultTtlMs): Promise<V> {
    const fresh = this.getFresh(key);
    if (fresh !== undefined) return fresh;

    const existing = this.inflight.get(key);
    if (existing) return existing;

    const promise = loader()
      .then((value) => {
        this.set(key, value, ttlMs);
        this.inflight.delete(key);
        return value;
      })
      .catch((err) => {
        this.inflight.delete(key);
        const stale = this.getStale(key);
        if (stale !== undefined) return stale;
        throw err;
      });

    this.inflight.set(key, promise);
    return promise;
  }

  clear(): void {
    this.store.clear();
    this.inflight.clear();
  }
}

export async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs = 8_000,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}
