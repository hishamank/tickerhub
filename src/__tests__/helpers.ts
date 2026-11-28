/**
 * Shared test fixtures: fake providers and a hand-wired aggregation core, so
 * tests exercise the real registry/pool/executor/engine without any network.
 */

import { InMemoryConfigStore } from "../adapters/stores/in-memory-config-store.js";
import { InMemoryRateLimitStore } from "../adapters/rate-limit/in-memory-rate-limit-store.js";
import {
  ProviderExecutor,
  type CircuitBreakerSettings,
} from "../aggregator/provider-executor.js";
import { ProviderPool } from "../aggregator/provider-pool.js";
import {
  ProviderQueryEngine,
  type ProviderAttempt,
  type QueryResult,
} from "../aggregator/provider-query-engine.js";
import { SmartAggregator } from "../aggregator/smart-aggregator.js";
import { ProviderRegistry } from "../config/provider-registry.js";
import { HealthMonitor } from "../health/health-monitor.js";
import { resolveProviderContext } from "../providers/provider-definition.js";
import type { ProviderDefinition } from "../providers/provider-definition.js";
import type { ProviderConfigRecord } from "../ports/config-store.js";
import type { CredentialProvider } from "../ports/credential-provider.js";
import { RateLimitTracker } from "../rate-limiting/tracker.js";
import type {
  DataType,
  MarketDataProvider,
  QuoteData,
} from "../types/index.js";

/** A query result in which `provider` answered with `data`. */
export function answered<T>(data: T, provider = "test-provider"): QueryResult<T> {
  return {
    data,
    provider,
    answered: true,
    attempts: [{ provider, outcome: "served" }],
  };
}

/** A query result in which no provider answered. */
export function unanswered<T>(
  data: T,
  attempts: ProviderAttempt[] = [
    { provider: "test-provider", outcome: "failed", reason: "provider down" },
  ],
): QueryResult<T> {
  return { data, provider: null, answered: false, attempts };
}

export function quote(price: number, symbol = "AAPL"): QuoteData {
  return { symbol, price, timestamp: new Date(0), currency: "USD" };
}

type ProviderBehavior = Partial<Omit<MarketDataProvider, "name">>;

/** A keyless provider definition backed by the given fetch methods. */
export function fakeDefinition(
  name: string,
  behavior: ProviderBehavior,
  overrides: Partial<ProviderDefinition> = {},
): ProviderDefinition {
  return {
    name,
    requiresKey: false,
    rateLimits: {},
    reliabilityScore: 3,
    capabilities: ["prices"],
    create: () => ({ name, fetchQuote: async () => null, ...behavior }),
    ...overrides,
  };
}

/** A full ConfigStore override row with neutral defaults. */
export function configRecord(
  name: string,
  patch: Partial<ProviderConfigRecord> = {},
): ProviderConfigRecord {
  return {
    name,
    providerType: "market_data",
    requiresKey: false,
    rateLimitPerMinute: null,
    rateLimitPerHour: null,
    rateLimitPerDay: null,
    rateLimitPerMonth: null,
    reliabilityScore: 3,
    enabled: true,
    paidTier: false,
    supportedDataTypes: ["prices"],
    priority: 0,
    ...patch,
  };
}

export const noCredentials: CredentialProvider = { resolve: async () => null };

export interface CoreOptions {
  definitions: readonly ProviderDefinition[];
  /** Default provider order per data type. Default: definition order for `prices`. */
  priorities?: Partial<Record<DataType, readonly string[]>>;
  configs?: ProviderConfigRecord[];
  credentials?: CredentialProvider;
  circuitBreaker?: CircuitBreakerSettings;
}

/** Wire the real aggregation core around the given provider definitions. */
export function buildCore(options: CoreOptions) {
  const healthMonitor = new HealthMonitor();
  const rateLimitTracker = new RateLimitTracker(new InMemoryRateLimitStore());
  const registry = new ProviderRegistry({
    configStore: new InMemoryConfigStore(options.configs),
    definitions: options.definitions,
    priorities: {
      prices: options.definitions.map((d) => d.name),
      ...options.priorities,
    } as Record<DataType, readonly string[]>,
  });
  const pool = new ProviderPool({ contextFor: () => resolveProviderContext() });
  const executor = new ProviderExecutor({
    healthMonitor,
    rateLimitTracker,
    ...(options.circuitBreaker && { circuitBreaker: options.circuitBreaker }),
  });
  const engine = new ProviderQueryEngine({
    registry,
    credentials: options.credentials ?? noCredentials,
    pool,
    executor,
  });
  const aggregator = new SmartAggregator({ engine, executor, registry });
  return {
    aggregator,
    engine,
    executor,
    pool,
    registry,
    healthMonitor,
    rateLimitTracker,
  };
}
