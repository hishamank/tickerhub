/**
 * Cache Types
 *
 * Defines types for the SWR caching system.
 */

/**
 * Cache entry with SWR metadata
 */
export interface CacheEntry<T> {
  data: T;
  /** Epoch ms the data was fetched. */
  fetchedAt: number;
  /** Epoch ms after which the entry must be refetched before use. */
  expiresAt: number;
  /** Epoch ms after which the entry is served while refreshing. */
  staleAt: number;
  /** Provider that produced the data, when known. */
  provider?: string;
}

/**
 * SWR cache options
 */
export interface SwrOptions {
  /** Time in seconds before data is considered stale (triggers background refresh) */
  staleAfter?: number;
  /** Time in seconds before data expires completely */
  maxAge?: number;
  /** Force fresh fetch, ignoring cache */
  forceRefresh?: boolean;
  /**
   * Scopes in-flight deduplication without partitioning the shared cache
   * entry. Concurrent loads of one key coalesce into a single fetch only when
   * they also share a `coalesceKey`; the result is still read from and written
   * to the one cache entry for the key. Use it when loads of the same key can
   * legitimately produce different results (e.g. per-user credentials), so one
   * caller never receives another caller's unanswered result.
   */
  coalesceKey?: string;
}

/**
 * TTL configuration for a specific operation
 */
export interface TTLConfig {
  /** Seconds before data is considered stale */
  staleAfter: number;
  /** Seconds before data expires completely */
  maxAge: number;
  /**
   * Seconds an expired entry is retained purely as an outage fallback: it is
   * served (flagged stale, with a warning) only when a refetch cannot get an
   * answer from any provider. Default: `maxAge`.
   */
  staleIfError?: number;
}

/**
 * Cache statistics
 */
export interface CacheStats {
  hitRate: number;
  missRate: number;
  staleServes: number;
  backgroundRefreshes: number;
}

/**
 * What a cache loader produces: the data plus what the cache needs to know
 * about where it came from.
 */
export interface LoadResult<T> {
  data: T;
  /** Provider that produced the data, if any. */
  provider?: string | null;
  /**
   * False when `data` is a placeholder for "no provider could answer" rather
   * than an answer. Such a result is never written to the cache, and never
   * replaces a usable cached entry. Default: true.
   */
  cacheable?: boolean;
  /**
   * True for an answer that should be returned but not stored (a definitive "no
   * data"). Unlike `cacheable: false` the caller gets this result even when an
   * older entry exists; that entry is left as it is. Default: false.
   */
  skipWrite?: boolean;
  /** Notes surfaced to the caller in `metadata.warnings`. */
  warnings?: string[];
}
