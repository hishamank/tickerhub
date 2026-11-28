/**
 * tickerhub
 *
 * Provider-agnostic market data aggregation with SWR caching, health
 * monitoring, rate limiting, and pluggable credential / cache / storage
 * adapters.
 *
 * Quick start:
 * ```ts
 * import { createAggregator } from "tickerhub";
 * const { service } = createAggregator(); // zero-config: in-memory + env keys
 * const quote = await service.getQuote("AAPL");
 * ```
 */

export { VERSION } from "./version.js";

// === Composition root ===
export {
  createAggregator,
  type CreateAggregatorOptions,
  type Aggregator,
} from "./factory.js";

// === Service ===
export { ProviderAggregatorService } from "./services/provider-aggregator.service.js";
export { CryptoService } from "./services/crypto.service.js";
export { ForexService } from "./services/forex.service.js";
export type { CachedQueryOptions } from "./services/cached-query.js";

// === Aggregation core ===
export {
  SmartAggregator,
  type SmartAggregatorDeps,
  CryptoAggregator,
  ForexAggregator,
  ProviderQueryEngine,
  capability,
  type ProviderAttempt,
  type ProviderQueryEngineOptions,
  type ProviderSelector,
  type QueryResult,
  ProviderExecutor,
  type CircuitBreakerSettings,
  type ExecutionOutcome,
  type ProviderExecutorOptions,
  type ProviderHealthSummary,
  ProviderPool,
  type ProviderPoolOptions,
  enrichWithCurrencyInfo,
  withAdrFallback,
} from "./aggregator/index.js";

// === Ports (interfaces) ===
export type {
  Logger,
  Cache,
  CredentialProvider,
  ProviderCredentials,
  ConfigStore,
  ProviderConfigRecord,
  HealthMetricsStore,
  HealthMetricRecord,
  RateLimitStore,
  RateLimitWindow,
  RateLimitWindowState,
} from "./ports/index.js";

// === Default adapters ===
export {
  ConsoleLogger,
  createConsoleLogger,
  type ConsoleLoggerOptions,
  type LogLevel,
  NoopLogger,
  noopLogger,
  InMemoryCache,
  type InMemoryCacheOptions,
  EnvCredentialProvider,
  type EnvRecord,
  ConfigCredentialProvider,
  PROVIDER_ENV_MAPPING,
  normalizeProviderName,
  type ProviderEnvMapping,
  InMemoryConfigStore,
  InMemoryHealthStore,
  InMemoryRateLimitStore,
} from "./adapters/index.js";

// === Logging ===
export {
  silentLogger,
  scopedLogger,
  type LoggerFactory,
} from "./logging/index.js";

// === HTTP ===
export {
  createHttpClient,
  DEFAULT_HTTP_TIMEOUT_MS,
  type HttpClient,
  type HttpClientOptions,
} from "./http/http-client.js";

// === Cache ===
export {
  SwrCache,
  type SwrCacheOptions,
  generateCacheKey,
  parseCacheKey,
  CACHE_KEY_PREFIX,
  getTTL,
  TTL_CONFIG,
  DEFAULT_TTL,
  type OperationName,
  type TtlOverrides,
} from "./cache/index.js";

// === Providers ===
export {
  BaseProvider,
  YahooFinanceProvider,
  FinnhubProvider,
  FMPProvider,
  PolygonProvider,
  AlphaVantageProvider,
  TiingoProvider,
  TwelveDataProvider,
  MarketstackProvider,
  AlpacaProvider,
  NasdaqDataLinkProvider,
  CoinGeckoProvider,
  TradierProvider,
} from "./providers/index.js";
export {
  BUILTIN_PROVIDER_DEFINITIONS,
  mergeProviderDefinitions,
  credentialEnvMapping,
} from "./providers/catalog.js";
export type {
  ProviderContext,
  ProviderCredentialEnv,
  ProviderDefinition,
} from "./providers/provider-definition.js";

// === Config / registry ===
export {
  ProviderRegistry,
  type ProviderMetadata,
  type ProviderRegistryOptions,
  getProviderPriority,
  DEFAULT_PROVIDER_PRIORITIES,
} from "./config/index.js";

// === Health ===
export {
  HealthMonitor,
  type HealthMetrics,
  type HealthMonitorOptions,
  type ProviderAvailability,
  type RequestResult,
  HealthMetricsQuery,
  type ProviderHealthMetrics,
  type ProviderRateLimitStatus,
  type ProviderErrorInfo,
  flushHealthMetrics,
} from "./health/index.js";
export { ProviderHealthRepository } from "./repositories/provider-health-repository.js";

// === Rate limiting ===
export {
  RateLimitTracker,
  type RemainingBudget,
} from "./rate-limiting/index.js";

// === Resilience ===
export {
  withRetry,
  CircuitBreaker,
  CircuitOpenError,
  CircuitState,
  type RetryConfig,
  type CircuitBreakerConfig,
} from "./resilience/index.js";

// === Symbols ===
export {
  getCoinGeckoId,
  isSupportedCryptoSymbol,
  resolveTickerMapping,
  needsFxConversion,
  type TickerMapping,
  type TickerResolution,
} from "./symbols/index.js";

// === Errors ===
export {
  BaseError,
  ValidationError,
  ConfigurationError,
  AggregatorError,
  ProviderError,
  ProviderErrorCode,
  classifyProviderFailure,
  type ProviderFailureKind,
} from "./errors/index.js";

// === Types ===
export type {
  DataType,
  RateLimits,
  ProviderStatus,
  MarketDataProvider,
  ResponseMetadata,
  MarketDataResponse,
  QuoteData,
  DividendData,
  EarningsData,
  EventData,
  RatingData,
  HistoricalPrice,
  OptionGreeks,
  OptionContract,
  OptionChain,
  CompanyProfile,
  NewsArticle,
  IpoEvent,
  SymbolSearchResult,
  InsiderTransaction,
  TechnicalIndicator,
  MarketMover,
  CryptoMarket,
  ForexRate,
  MacroIndicatorData,
  CacheEntry,
  LoadResult,
  SwrOptions,
  TTLConfig,
  CacheStats,
} from "./types/index.js";
export { SYSTEM_USER } from "./types/provider.js";
export { MacroIndicatorDataSchema } from "./types/macro.js";
