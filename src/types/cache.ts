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
  /** Notes surfaced to the caller in `metadata.warnings`. */
  warnings?: string[];
}
