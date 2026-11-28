/**
 * Composition root.
 *
 * `createAggregator` wires the service graph from a set of ports, filling in
 * zero-config defaults (in-memory cache, env credentials, in-memory stores,
 * console logging) for anything the caller doesn't supply. This is the only
 * module that knows which adapter backs which port.
 */

import type { Logger } from "./ports/logger.js";
import type { Cache } from "./ports/cache.js";
import type { CredentialProvider } from "./ports/credential-provider.js";
import type { ConfigStore } from "./ports/config-store.js";
import type { HealthMetricsStore } from "./ports/health-store.js";
import type { RateLimitStore } from "./ports/rate-limit-store.js";

import { scopedLogger, type LoggerFactory } from "./logging/index.js";
import { ConsoleLogger } from "./adapters/logging/console-logger.js";
import { InMemoryCache } from "./adapters/cache/in-memory-cache.js";
import {
  EnvCredentialProvider,
  type EnvRecord,
} from "./adapters/credentials/env-credential-provider.js";
import { InMemoryConfigStore } from "./adapters/stores/in-memory-config-store.js";
import { InMemoryHealthStore } from "./adapters/stores/in-memory-health-store.js";
import { InMemoryRateLimitStore } from "./adapters/rate-limit/in-memory-rate-limit-store.js";

import { createHttpClient, type HttpClientOptions } from "./http/http-client.js";
import type { ProviderDefinition } from "./providers/provider-definition.js";
import {
  credentialEnvMapping,
  mergeProviderDefinitions,
} from "./providers/catalog.js";
import { ProviderRegistry } from "./config/provider-registry.js";
import { DEFAULT_PROVIDER_PRIORITIES } from "./config/default-priorities.js";
import type { DataType } from "./types/provider.js";
import { RateLimitTracker } from "./rate-limiting/tracker.js";
import { ProviderPool } from "./aggregator/provider-pool.js";
import {
  ProviderExecutor,
  type CircuitBreakerSettings,
} from "./aggregator/provider-executor.js";
import { ProviderQueryEngine } from "./aggregator/provider-query-engine.js";
import { SmartAggregator } from "./aggregator/smart-aggregator.js";
import { SwrCache } from "./cache/swr-cache.js";
import type { TtlOverrides } from "./cache/ttl-config.js";
import { HealthMonitor } from "./health/health-monitor.js";
import { HealthMetricsQuery } from "./health/health-metrics-query.js";
import { flushHealthMetrics } from "./health/flush.js";
import { ProviderHealthRepository } from "./repositories/provider-health-repository.js";
import { ProviderAggregatorService } from "./services/provider-aggregator.service.js";

export interface CreateAggregatorOptions {
  /**
   * Logger for all internal components; each message is prefixed with the
   * `[component]` that wrote it. Default: one `ConsoleLogger` per component,
   * writing `info` and above.
   */
  logger?: Logger;
  /** Cache backend. Default: in-memory TTL cache. */
  cache?: Cache;
  /** Credential resolution. Default: EnvCredentialProvider over `env`. */
  credentials?: CredentialProvider;
  /** Provider-config override store. Default: in-memory (built-in defaults only). */
  configStore?: ConfigStore;
  /** Health-metrics store. Default: in-memory ring buffer. */
  healthStore?: HealthMetricsStore;
  /**
   * Rate-limit usage store. Default: in-memory (resets per process). Supply a
   * SqliteRateLimitStore (from `/sqlite`) so daily/monthly budgets persist
   * across restarts.
   */
  rateLimitStore?: RateLimitStore;
  /**
   * Environment record for the default EnvCredentialProvider. Ignored if
   * `credentials` is supplied. Default: `process.env`.
   */
  env?: EnvRecord;
  /**
   * Custom providers, added to the built-in catalog. A definition named like a
   * built-in replaces it. To route a custom provider for a data type, list the
   * type in its `capabilities`.
   */
  providers?: readonly ProviderDefinition[];
  /**
   * Provider order per data type, replacing the default order for the data
   * types listed (best first). Use it to rank a custom provider, or to re-order
   * the built-ins.
   */
  priorities?: Partial<Record<DataType, readonly string[]>>;
  /** Per-operation cache TTL overrides, e.g. `{ getQuote: { staleAfter: 5 } }`. */
  ttl?: TtlOverrides;
  /** Outbound HTTP settings for the REST providers (deadline, transport). */
  http?: HttpClientOptions;
  /** Per-provider circuit breaker thresholds. */
  circuitBreaker?: CircuitBreakerSettings;
  /**
   * Snapshot provider health into `healthStore` on this interval (ms). Off by
   * default — call `flushHealthMetrics()` yourself, or set this and `close()`
   * the aggregator when done.
   */
  healthFlushIntervalMs?: number;
}

/**
 * The wired aggregator: the SWR-cached service plus the building blocks, so
 * callers can run health workflows or inspect the registry if they need to.
 */
export interface Aggregator {
  service: ProviderAggregatorService;
  registry: ProviderRegistry;
  healthRepository: ProviderHealthRepository;
  /** Live in-memory health monitor shared with the aggregator. */
  healthMonitor: HealthMonitor;
  /** Read model over live health and remaining rate-limit budget. */
  health: HealthMetricsQuery;
  /**
   * Snapshot current provider health into the configured health store.
   * Call on an interval (e.g. every 30s) for a durable time series. Returns
   * the number of records written.
   */
  flushHealthMetrics: () => Promise<number>;
  /**
   * Stop background work and wait for in-flight cache refreshes to finish
   * writing. Call before closing a durable cache backend (e.g. the SQLite
   * database) so a pending refresh is not lost.
   */
  close: () => Promise<void>;
}

/**
 * Create a fully-wired aggregator. With no options, everything runs in-process
 * with credentials read from `process.env`.
 */
export function createAggregator(
  options: CreateAggregatorOptions = {},
): Aggregator {
  const { logger } = options;
  const loggerFor: LoggerFactory = logger
    ? (scope) => scopedLogger(logger, scope)
    : (scope) => new ConsoleLogger(scope);

  const definitions = mergeProviderDefinitions(options.providers);

  const cache = options.cache ?? new InMemoryCache();
  const credentials =
    options.credentials ??
    new EnvCredentialProvider(options.env, credentialEnvMapping(definitions));
  const configStore = options.configStore ?? new InMemoryConfigStore();
  const healthStore = options.healthStore ?? new InMemoryHealthStore();
  const rateLimitStore = options.rateLimitStore ?? new InMemoryRateLimitStore();

  // One HealthMonitor and one RateLimitTracker, shared by the execution path
  // (which writes them) and the health read model / flush (which read them).
  const healthMonitor = new HealthMonitor();
  const rateLimitTracker = new RateLimitTracker(
    rateLimitStore,
    loggerFor("rate-limit-tracker"),
  );

  const registry = new ProviderRegistry({
    configStore,
    definitions,
    priorities: { ...DEFAULT_PROVIDER_PRIORITIES, ...options.priorities },
    logger: loggerFor("provider-registry"),
  });
  // Warm the routing table now so the first request does not pay for the
  // store read. A failure here is not fatal: the first query retries the load
  // and reports it.
  registry.load().catch(() => {});

  const http = createHttpClient(options.http);
  const pool = new ProviderPool({
    contextFor: (name) => ({ logger: loggerFor(name), http }),
    logger: loggerFor("provider-pool"),
  });
  const executor = new ProviderExecutor({
    healthMonitor,
    rateLimitTracker,
    logger: loggerFor("provider-executor"),
    ...(options.circuitBreaker && { circuitBreaker: options.circuitBreaker }),
  });
  const engine = new ProviderQueryEngine({
    registry,
    credentials,
    pool,
    executor,
    logger: loggerFor("provider-query-engine"),
  });
  const aggregator = new SmartAggregator({
    engine,
    executor,
    registry,
    logger: loggerFor("smart-aggregator"),
  });

  const swrCache = new SwrCache(cache, {
    logger: loggerFor("swr-cache"),
    ...(options.ttl && { ttl: options.ttl }),
  });
  const service = new ProviderAggregatorService(aggregator, swrCache);

  const flush = (): Promise<number> =>
    flushHealthMetrics(healthMonitor, healthStore);

  let flushTimer: ReturnType<typeof setInterval> | undefined;
  if (options.healthFlushIntervalMs && options.healthFlushIntervalMs > 0) {
    const flushLogger = loggerFor("health-flush");
    flushTimer = setInterval(() => {
      flush().catch((error) =>
        flushLogger.warn("Health metrics flush failed", { error }),
      );
    }, options.healthFlushIntervalMs);
    // Never keep the process alive just to flush health metrics.
    flushTimer.unref();
  }

  return {
    service,
    registry,
    healthRepository: new ProviderHealthRepository(configStore, healthStore),
    healthMonitor,
    health: new HealthMetricsQuery(healthMonitor, rateLimitTracker),
    flushHealthMetrics: flush,
    close: async () => {
      clearInterval(flushTimer);
      await swrCache.drain();
    },
  };
}
