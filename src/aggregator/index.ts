/**
 * Aggregator Module
 *
 * Provider selection and failover for market data:
 * - the routing policy per data type (SmartAggregator and the asset-class
 *   sub-aggregators);
 * - the generic selection/fallback loop (ProviderQueryEngine);
 * - per-call resilience (ProviderExecutor) and instance lifetime (ProviderPool).
 */

export {
  SmartAggregator,
  type SmartAggregatorDeps,
} from "./smart-aggregator.js";
export { CryptoAggregator } from "./crypto-aggregator.js";
export { ForexAggregator } from "./forex-aggregator.js";
export {
  ProviderQueryEngine,
  capability,
  hasData,
  type ProviderAttempt,
  type ProviderQueryEngineOptions,
  type ProviderSelector,
  type QueryResult,
} from "./provider-query-engine.js";
export {
  ProviderExecutor,
  type CircuitBreakerSettings,
  type ExecutionOutcome,
  type ProviderExecutorOptions,
  type ProviderHealthSummary,
} from "./provider-executor.js";
export { ProviderPool, type ProviderPoolOptions } from "./provider-pool.js";
export { enrichWithCurrencyInfo, withAdrFallback } from "./adr-fallback.js";
