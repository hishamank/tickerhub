/**
 * SWR Cache
 *
 * Stale-while-revalidate over an injected `Cache` backend. An entry moves
 * through three phases:
 *
 *   fetchedAt ──fresh──▶ staleAt ──stale──▶ expiresAt ──retained──▶ evicted
 *
 *  - fresh    → served from cache;
 *  - stale    → served from cache, refreshed in the background;
 *  - retained → refetched before use, but kept as an outage fallback: if the
 *               refetch fails or no provider answers, the retained entry is
 *               served flagged `stale` with a warning rather than nothing.
 *
 * Concurrent loads of one key are coalesced into a single fetch (scoped by
 * `coalesceKey`, when given, so callers with different credentials never share
 * an in-flight result while still sharing the cached entry). A load that
 * could not get an answer from any provider (`cacheable: false`) is never
 * written, so an outage cannot overwrite good data or be cached as "no data".
 * Neither is an answer marked `skipWrite`, but that one is returned as is.
 */

import { silentLogger } from "../logging/index.js";
import type { Cache } from "../ports/cache.js";
import type { Logger } from "../ports/logger.js";
import { generateCacheKey, CACHE_KEY_PREFIX } from "./key-generator.js";
import { getTTL, type TtlOverrides } from "./ttl-config.js";
import { decodeDates, encodeDates } from "./date-codec.js";
import type {
  CacheEntry,
  CacheStats,
  LoadResult,
  SwrOptions,
  TTLConfig,
} from "../types/cache.js";
import type {
  MarketDataResponse,
  ResponseMetadata,
} from "../types/provider.js";

export interface SwrCacheOptions {
  logger?: Logger;
  /** Per-operation TTL overrides applied on top of the defaults. */
  ttl?: TtlOverrides;
}

const STALE_FALLBACK_WARNING =
  "Refresh failed; served the last cached value";

export class SwrCache {
  private readonly inFlight = new Map<string, Promise<LoadResult<unknown>>>();
  private readonly cache: Cache;
  private readonly logger: Logger;
  private readonly ttl: TtlOverrides | undefined;

  private metrics = {
    hits: 0,
    misses: 0,
    staleServes: 0,
    backgroundRefreshes: 0,
  };

  constructor(cache: Cache, options: SwrCacheOptions = {}) {
    this.cache = cache;
    this.logger = options.logger ?? silentLogger;
    this.ttl = options.ttl;
  }

  /**
   * Get data with the SWR strategy. `fetcher` produces the value on a miss;
   * whatever it resolves to is cached.
   */
  get<T>(
    functionName: string,
    params: unknown[],
    fetcher: () => Promise<T>,
    options?: SwrOptions,
  ): Promise<MarketDataResponse<T>> {
    return this.load(
      functionName,
      params,
      async () => ({ data: await fetcher() }),
      options,
    );
  }

  /**
   * `get` for loaders that know more than the value: which provider produced
   * it, and whether it is an answer worth caching (see {@link LoadResult}).
   */
  async load<T>(
    functionName: string,
    params: unknown[],
    loader: () => Promise<LoadResult<T>>,
    options?: SwrOptions,
  ): Promise<MarketDataResponse<T>> {
    const key = generateCacheKey(functionName, ...params);
    const ttl = this.resolveTTL(functionName, options);
    const inFlightKey = options?.coalesceKey
      ? `${key}\0${options.coalesceKey}`
      : key;
    const startedAt = Date.now();

    const cached = await this.read<T>(key);

    if (cached && !options?.forceRefresh) {
      const now = Date.now();

      if (now < cached.staleAt) {
        this.metrics.hits++;
        this.logger.debug(`Cache hit (fresh): ${key}`);
        return fromCache(cached, startedAt, false);
      }

      if (now < cached.expiresAt) {
        this.metrics.hits++;
        this.metrics.staleServes++;
        this.logger.debug(`Cache hit (stale, refreshing): ${key}`);
        this.refreshInBackground(key, inFlightKey, loader, ttl);
        return fromCache(cached, startedAt, true);
      }
    }

    // Miss, expired, or forced: fetch now. `cached` (if any) is the fallback.
    this.metrics.misses++;
    let loaded: LoadResult<T>;
    try {
      loaded = await this.refresh(key, inFlightKey, loader, ttl);
    } catch (error) {
      if (!cached) throw error;
      this.logger.warn(`Fetch failed, returning stale cache: ${key}`, {
        error,
      });
      return fromCache(cached, startedAt, true, [STALE_FALLBACK_WARNING]);
    }

    if (loaded.cacheable === false && cached) {
      this.logger.warn(`No provider answered, returning stale cache: ${key}`);
      return fromCache(cached, startedAt, true, [
        ...(loaded.warnings ?? []),
        STALE_FALLBACK_WARNING,
      ]);
    }

    return {
      data: loaded.data,
      metadata: {
        source: "provider",
        provider: "aggregator",
        ...(loaded.provider && { servedBy: loaded.provider }),
        cached: false,
        stale: false,
        retrievedAt: new Date(),
        latencyMs: Date.now() - startedAt,
        ...(loaded.warnings?.length && { warnings: loaded.warnings }),
      },
    };
  }

  /** Invalidate cache entries matching a pattern. */
  async invalidate(pattern: string): Promise<void> {
    await this.cache.deletePattern(`${CACHE_KEY_PREFIX}:${pattern}*`);
    this.logger.info(`Cache invalidated: ${pattern}`);
  }

  /** Invalidate all cache for a symbol. */
  async invalidateSymbol(symbol: string): Promise<void> {
    await this.invalidate(`*:${symbol.toUpperCase()}*`);
  }

  /**
   * Resolve once every in-flight load — including background refreshes — has
   * settled and written its result. Call before closing the cache backend.
   */
  async drain(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.allSettled([...this.inFlight.values()]);
    }
  }

  /** Get cache statistics. */
  async getStats(): Promise<CacheStats> {
    const { hits, misses, staleServes, backgroundRefreshes } = this.metrics;
    const total = hits + misses;
    return {
      hitRate: total === 0 ? 0 : hits / total,
      missRate: total === 0 ? 0 : misses / total,
      staleServes,
      backgroundRefreshes,
    };
  }

  /** Reset cache statistics (useful for testing). */
  resetStats(): void {
    this.metrics = {
      hits: 0,
      misses: 0,
      staleServes: 0,
      backgroundRefreshes: 0,
    };
  }

  /** Read an entry; a failing backend is treated as a miss. */
  private async read<T>(key: string): Promise<CacheEntry<T> | null> {
    try {
      const entry = await this.cache.get<CacheEntry<unknown>>(key);
      if (!entry) return null;
      return { ...entry, data: decodeDates(entry.data) as T };
    } catch (error) {
      this.logger.warn(`Cache read failed: ${key}`, { error });
      return null;
    }
  }

  /** Write an entry; a failing backend must not fail the request. */
  private async write<T>(
    key: string,
    loaded: LoadResult<T>,
    ttl: TTLConfig,
  ): Promise<void> {
    const now = Date.now();
    const entry: CacheEntry<unknown> = {
      data: encodeDates(loaded.data),
      fetchedAt: now,
      staleAt: now + ttl.staleAfter * 1000,
      expiresAt: now + ttl.maxAge * 1000,
      ...(loaded.provider && { provider: loaded.provider }),
    };
    const retention = ttl.maxAge + (ttl.staleIfError ?? ttl.maxAge);
    try {
      await this.cache.set(key, entry, retention);
      this.logger.debug(
        `Cache set: ${key} (stale: ${ttl.staleAfter}s, max: ${ttl.maxAge}s)`,
      );
    } catch (error) {
      this.logger.warn(`Cache write failed: ${key}`, { error });
    }
  }

  /**
   * Load and cache under `key`, coalescing concurrent loads that share
   * `inFlightKey`. A forced refresh joins a refresh already in flight rather
   * than starting another.
   */
  private refresh<T>(
    key: string,
    inFlightKey: string,
    loader: () => Promise<LoadResult<T>>,
    ttl: TTLConfig,
  ): Promise<LoadResult<T>> {
    const pending = this.inFlight.get(inFlightKey);
    if (pending) {
      this.logger.debug(`Request coalesced: ${key}`);
      return pending as Promise<LoadResult<T>>;
    }

    const promise = (async () => {
      try {
        const loaded = await loader();
        if (loaded.cacheable !== false && !loaded.skipWrite) {
          await this.write(key, loaded, ttl);
        }
        return loaded;
      } finally {
        this.inFlight.delete(inFlightKey);
      }
    })();

    this.inFlight.set(inFlightKey, promise);
    return promise;
  }

  private refreshInBackground<T>(
    key: string,
    inFlightKey: string,
    loader: () => Promise<LoadResult<T>>,
    ttl: TTLConfig,
  ): void {
    // A stale read that joins a refresh already in flight starts nothing new.
    if (!this.inFlight.has(inFlightKey)) this.metrics.backgroundRefreshes++;
    // Not awaited: the caller already has the stale value.
    this.refresh(key, inFlightKey, loader, ttl).catch((error) => {
      this.logger.warn(`Background refresh failed: ${key}`, { error });
    });
  }

  private resolveTTL(functionName: string, options?: SwrOptions): TTLConfig {
    const defaults = getTTL(functionName, this.ttl);
    return {
      ...defaults,
      staleAfter: options?.staleAfter ?? defaults.staleAfter,
      maxAge: options?.maxAge ?? defaults.maxAge,
    };
  }
}

function fromCache<T>(
  entry: CacheEntry<T>,
  startedAt: number,
  stale: boolean,
  warnings?: string[],
): MarketDataResponse<T> {
  const metadata: ResponseMetadata = {
    source: "cache",
    provider: "cache",
    ...(entry.provider && { servedBy: entry.provider }),
    cached: true,
    stale,
    retrievedAt: new Date(entry.fetchedAt),
    latencyMs: Date.now() - startedAt,
    ...(warnings?.length && { warnings }),
  };
  return { data: entry.data, metadata };
}
