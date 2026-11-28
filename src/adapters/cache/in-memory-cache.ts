/**
 * InMemoryCache — default Cache adapter.
 *
 * A process-local TTL cache backed by a Map. Zero dependencies; suitable for
 * single-process use, tests, and as the no-config default. For multi-process
 * deployments use the Redis adapter from `/redis`.
 *
 * The cache is bounded: past `maxEntries` it drops expired entries, then the
 * least-recently-used ones, so a long-running process cannot grow it without
 * limit.
 *
 * Values are stored by reference (no serialization), so callers must treat
 * returned values as read-only.
 */

import type { Cache } from "../../ports/cache.js";

interface Entry {
  value: unknown;
  /** Epoch ms when the entry expires, or null for no expiry. */
  expiresAt: number | null;
}

export interface InMemoryCacheOptions {
  /** Maximum entries held before eviction. Default: 10,000. */
  maxEntries?: number;
}

const DEFAULT_MAX_ENTRIES = 10_000;

/** Convert a glob pattern (`*` wildcard) into an anchored RegExp. */
function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const withWildcard = escaped.replace(/\\\*/g, ".*");
  return new RegExp(`^${withWildcard}$`);
}

export class InMemoryCache implements Cache {
  /** Insertion order doubles as recency order: reads re-insert their entry. */
  private readonly store = new Map<string, Entry>();
  private readonly maxEntries: number;

  constructor(options: InMemoryCacheOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  }

  async get<T>(key: string): Promise<T | null> {
    const entry = this.store.get(key);
    if (!entry) return null;
    this.store.delete(key);
    if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
      return null;
    }
    this.store.set(key, entry); // most recently used
    return entry.value as T;
  }

  async set<T>(key: string, value: T, ttlSeconds?: number): Promise<void> {
    const expiresAt =
      ttlSeconds !== undefined && ttlSeconds > 0
        ? Date.now() + ttlSeconds * 1000
        : null;
    this.store.delete(key);
    this.store.set(key, { value, expiresAt });
    if (this.store.size > this.maxEntries) this.evict();
  }

  async deletePattern(pattern: string): Promise<number> {
    const regex = globToRegExp(pattern);
    let removed = 0;
    for (const key of this.store.keys()) {
      if (regex.test(key)) {
        this.store.delete(key);
        removed++;
      }
    }
    return removed;
  }

  /** Number of entries currently held (including not-yet-evicted expired ones). */
  get size(): number {
    return this.store.size;
  }

  /** Remove all entries (test helper). */
  clear(): void {
    this.store.clear();
  }

  /** Drop expired entries, then least-recently-used ones, down to the cap. */
  private evict(): void {
    const now = Date.now();
    for (const [key, entry] of this.store) {
      if (entry.expiresAt !== null && now >= entry.expiresAt) {
        this.store.delete(key);
      }
    }
    for (const key of this.store.keys()) {
      if (this.store.size <= this.maxEntries) break;
      this.store.delete(key);
    }
  }
}
