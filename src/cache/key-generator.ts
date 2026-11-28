/**
 * Cache Key Generator
 *
 * Builds cache keys from an operation name and its parameters, so keys are
 * consistent and predictable across the package.
 */

/**
 * Namespace for every key this package writes. It is a persisted format:
 * durable caches (SQLite, Redis) hold entries under it, so it keeps the
 * package's pre-extraction name rather than orphaning them.
 */
export const CACHE_KEY_PREFIX = "provider-aggregator";

/**
 * Generate a cache key from an operation name and parameters.
 *
 * Examples:
 * - generateCacheKey('getQuote', 'AAPL') → 'provider-aggregator:getQuote:AAPL'
 * - generateCacheKey('getDividends', 'MSFT', { limit: 12 }) → 'provider-aggregator:getDividends:MSFT:limit=12'
 * - generateCacheKey('getEarnings', 'GOOGL', '2024-01-15') → 'provider-aggregator:getEarnings:GOOGL:2024-01-15'
 */
export function generateCacheKey(
  functionName: string,
  ...params: unknown[]
): string {
  const paramString = params
    .map((p) => {
      if (p === null || p === undefined) return "";
      if (typeof p === "object") {
        // Sort keys so equal option objects produce equal keys.
        return Object.entries(p as Record<string, unknown>)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => `${k}=${v}`)
          .join(":");
      }
      return String(p);
    })
    .filter(Boolean)
    .join(":");

  return paramString
    ? `${CACHE_KEY_PREFIX}:${functionName}:${paramString}`
    : `${CACHE_KEY_PREFIX}:${functionName}`;
}

/** Parse a cache key back into its components (for debugging/logging). */
export function parseCacheKey(key: string): {
  prefix: string;
  functionName: string;
  params: string[];
} {
  const parts = key.split(":");
  return {
    prefix: parts[0] || "",
    functionName: parts[1] || "",
    params: parts.slice(2),
  };
}
