/**
 * Cache Module
 *
 * The SWR cache (constructed over an injected Cache port), its key scheme, and
 * the default per-operation TTL policy.
 */

export { SwrCache, type SwrCacheOptions } from "./swr-cache.js";
export {
  generateCacheKey,
  parseCacheKey,
  CACHE_KEY_PREFIX,
} from "./key-generator.js";
export {
  getTTL,
  TTL_CONFIG,
  DEFAULT_TTL,
  type OperationName,
  type TtlOverrides,
} from "./ttl-config.js";
export { encodeDates, decodeDates } from "./date-codec.js";
