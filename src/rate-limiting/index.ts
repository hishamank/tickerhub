/**
 * Rate Limiting Module
 *
 * Exports the per-key rate-limit tracker used by the aggregator. The
 * authoritative per-provider limits live on each `ProviderDefinition`, merged
 * with ConfigStore overrides by the ProviderRegistry.
 */

export {
  RateLimitTracker,
  type RateLimits,
  type RemainingBudget,
} from "./tracker.js";
