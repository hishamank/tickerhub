# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed

- **FMP uses the `/stable` API only.** Every legacy `/api/v3` and `/api/v4` call
  moved to its stable endpoint, as FMP has retired the legacy paths for newer
  accounts. Ratings come from `ratings-snapshot`, so `consensus` derives from
  FMP's 1–5 score or letter grade and `targetPrice` is no longer set. Earnings
  report `fiscalQuarter: "Unknown"` when the payload has no quarter, and
  `fiscalYear` approximates from the report date when it has none.
- **Empty answers are no longer cached.** A definitive "no data" (`null` or `[]`)
  is returned without being stored, so the next call asks the providers again. It
  never overwrites a good cached entry. `LoadResult` gains `skipWrite` for this;
  `SwrCache.get` still caches whatever its fetcher resolves to.
- **Plan denials have their own code.** `ProviderErrorCode.ENTITLEMENT_REQUIRED`
  (non-retryable) covers FMP 402/403, Finnhub 403 and Polygon 403, which were
  `AUTHENTICATION_FAILED` (FMP 402 counted as an outage). It is classified as
  `unauthorized`, so the key cools down for that data type only. A 403 whose body
  reports an invalid key is still `AUTHENTICATION_FAILED`.
- **Quota follows real HTTP requests.** The reservation made before a call pays
  for its first request; every further request sent through `HttpClient` is
  charged too, and one the quota cannot cover is never sent.
- `getProviderHealth` adds `provenance`: `observed`, or `registry-default` when
  the figures are placeholders because nothing was recorded in this process.

### Added

- Polygon quotes fall back to the previous session's bar when the plan excludes
  snapshots. These are end-of-day data, labelled with `priceBasis: "end_of_day"`,
  `asOfDate` and `fallbackSource`, and carry no previous-close or change figures.

### Fixed

- Finnhub ratings keep the free recommendation data when the premium price target
  is denied by plan, or when no quota is left to ask for it.
- Finnhub reports an invalid token inside a 200 response as
  `AUTHENTICATION_FAILED`.
- API keys are redacted from provider error messages, response warnings, health
  records and health-check logs, including keys an upstream echoes back.
- Twelve Data historical prices are returned oldest-first.
- Polygon volumes are rounded to whole shares.

## [0.3.0] - 2026-11-29

An architecture pass. The service API (`createAggregator`, every
`service.*` method, the ports, the SQLite/Redis adapters, `SwrCache.get`,
`generateCacheKey`) is unchanged; the internals behind it were rebuilt, and
several lower-level exports changed or were removed (see **Changed** and
**Removed**). Persisted formats — cache keys, cache entries, rate-limit rows —
are compatible with existing SQLite/Redis data.

### Added

- **Provider provenance**: `metadata.servedBy` names the provider that produced
  the data, on fresh responses and cache hits alike.
- **Explained empty results**: when no provider can answer, `metadata.warnings`
  says which providers were skipped or failed and why (missing credentials,
  rate limited, circuit open, the upstream error).
- **Custom providers**: `createAggregator({ providers })` accepts
  `ProviderDefinition`s, which get the same breaker, quota tracking, health
  monitoring, and caching as the built-ins. `priorities` sets the order per data
  type.
- **Request deadlines**: every provider call carries a timeout (15s default;
  `http: { timeoutMs, fetch }`), via the shared `HttpClient` for REST providers
  and `withTimeout` for the Yahoo Finance SDK.
- **Lifecycle**: `aggregator.close()` waits for in-flight cache refreshes to
  finish writing and stops background work. `healthFlushIntervalMs` flushes
  health metrics on a timer.
- **Health read model**: `aggregator.health` (`HealthMetricsQuery`) exposes live
  metrics, remaining quota per window, and recent errors.
- **Tuning options**: `ttl` (per-operation cache TTLs), `circuitBreaker`
  (thresholds), and a `staleIfError` retention window on `TTLConfig`.
- `InMemoryCache` is bounded (`maxEntries`, default 10,000; LRU eviction).
  `SqliteCache` sweeps expired rows and exposes `purgeExpired()`.
- `ConsoleLogger` takes a minimum `level`.
- `docs/ARCHITECTURE.md`, and lint rules that enforce the layer boundaries it
  describes.

### Changed

- **Provider order now follows `DEFAULT_PROVIDER_PRIORITIES` per data type.**
  Previously a provider's rank was its best position across *all* data types,
  so `prices` and `dividends` ran in the wrong order (Alpha Vantage, with 25
  requests/day, was tried before Tiingo and Alpaca for quotes). A ConfigStore
  override's `priority` is now compared against a provider's position in that
  data type's default order.
- **An outage is no longer cached as "no data".** A result is cached only if a
  provider answered. Expired cache entries are retained (`staleIfError`,
  default = `maxAge`) and served, flagged `stale` with a warning, when a refetch
  gets no answer — where previously the fetch error propagated.
- **`createAggregator({ logger })` now reaches every component.** Loggers are
  injected; messages to an injected logger are prefixed with `[component]`.
  The default `ConsoleLogger` writes `info` and above (it wrote `debug` before).
- **Health status is real.** It is driven by the circuit breaker (`disabled`
  when open, `degraded` while recovering or above a 30% failure rate).
  Previously it was always `"enabled"`.
- **Breaking — aggregator results**: `SmartAggregator`, `CryptoAggregator`, and
  `ForexAggregator` methods resolve to a `QueryResult`
  (`{ data, provider, answered, attempts }`) instead of bare data, and
  `SmartAggregator` is constructed from `{ engine, executor, registry }`.
- **Breaking — provider contract**: provider constructors take
  `(credentials, context?)`. `supportedDataTypes` and `rateLimit` are gone from
  `MarketDataProvider` / `BaseProvider`; that metadata lives on the provider's
  `ProviderDefinition`.
- **Breaking — registry**: `new ProviderRegistry({ configStore, definitions })`.
  `ProviderMetadata` carries `rateLimits` (was four `rateLimitPer*` fields) and
  `priority: number | null`. A ConfigStore row whose name has no provider
  definition is ignored with a warning (it used to be listed and then fail on
  every request).
- **Breaking — misc signatures**: `new SwrCache(cache, { logger, ttl })`;
  `new RateLimitTracker(store)` (store required); `ProviderQueryEngine` exposes
  `query` / `queryList` (were `tryProviders` / `tryProvidersList`);
  `executeWithAdrFallback` is now `withAdrFallback`; `HealthMonitor.updateStatus`
  is now `setAvailability`.
- `ProviderError` extends `BaseError` and lives in `errors/` (still exported
  from the package root).
- CoinGecko is routed for crypto only — it was also being tried for equity
  quotes.
- Alpha Vantage is no longer routed for dividends, and its `fetchDividends` /
  `fetchEvents` methods are removed: neither had a free endpoint behind it, and
  the dividends call spent one of the 25 daily requests to return `[]`. Its in-provider 2s pacing is removed; the rate limiter
  enforces its quota.

### Fixed

- Accept Yahoo index, FX, and futures symbols (`^GSPC`, `^VIX`, `AED=X`,
  `GC=F`) and symbols up to 15 characters in shared validation and quote data.
- Reuse shared validation for Twelve Data while preserving slash-delimited
  pairs and rejecting unsupported punctuation.
- Map Yahoo earnings history months to integer fiscal quarters (`Q1`–`Q4`)
  while preserving the original EPS fields.
- **Unknown symbols no longer open a healthy provider's circuit breaker.** Only
  provider failures (network, timeout, 5xx) count; "symbol not found", spent
  quota, and rejected keys do not.
- **Rate limits are enforced under concurrency and count failed calls.** Budget
  is reserved before the call rather than recorded after a success, and a
  provider that answers 429 is backed off for its `Retry-After`.
- **A rejected or throttled API key is isolated to that key**, so one tenant's
  bad credentials cannot disable a provider for others. A refusal (401/403)
  cools the key down only for the data type refused, so a plan-gated endpoint
  does not take the provider's other endpoints offline.
- **Providers now emit the codes the core routes on**, pinned by a
  failure-contract suite run against every REST provider:
  - Alpha Vantage's throttle and plan notices arrive inside a 200 response and
    were read as "symbol not found"; they are now a rate-limit back-off (an
    hour for the daily limit) or a refusal.
  - Finnhub mapped every non-2xx status to a network error; 401/403/404/429
    are now distinguished.
  - FMP and Alpaca treated 404 (and CoinGecko 401/403/404) as an outage, and
    FMP/Alpaca degraded 403 to an empty answer instead of an authentication
    refusal; all REST providers now emit `AUTHENTICATION_FAILED` on 403.
  - The Yahoo SDK's "quote not found" / "symbol may be delisted" errors and
    HTTP 404/429 were treated as Yahoo being down.
- **`Date` fields survive Redis/SQLite caches.** Cached values came back with
  dates as strings, contradicting their types.
- A 0% provider success rate was reported as 100%.
- Provider instances are pooled per credential set instead of rebuilt on every
  attempt.
- The registry's 5-minute refresh never ran on the query path; ConfigStore
  changes are now picked up.
- A failing cache backend no longer fails the request.
- `getBatchQuotes` fetches with bounded concurrency.

### Removed

- The global logger seam: `getLogger`, `setLoggerFactory`, `resetLoggerFactory`.
- `ProviderFactory`, `BUILTIN_PROVIDERS`, and `PROVIDER_RELIABILITY_SCORES` —
  superseded by `BUILTIN_PROVIDER_DEFINITIONS`.
- `FailureDetector` and `RecoveryManager` (never wired in; the circuit breaker
  is the single disable/recover mechanism), with `DEFAULT_THRESHOLDS`,
  `DEFAULT_RECOVERY_CONFIG`, and their types.
- Module singletons `getRateLimitTracker` / `resetRateLimitTracker`, and the
  mutable global `setTTL` (use the `ttl` option).
- Unused types: `RateLimitConfig`, `ProviderConfig`, `ProviderPriorityConfig`,
  `ProviderReliabilityScores`, `MarketDataRequest`, `ProviderCapability`,
  `HealthStatus`.

## [0.2.0] - 2026-06-12

Free-tier correctness pass plus a large coverage expansion: more normalized data
types, asset-class namespaces, and durable SQLite persistence.

### Added

- **New data types** aggregated across providers in priority order:
  `profile` (company fundamentals), `news`, `ipo` (calendar), `search`
  (symbol lookup), `insider` (transactions), `technicals` (indicators), and
  `movers` (gainers/losers/actives). New service methods: `getCompanyProfile`,
  `getNews`, `getIpoCalendar`, `searchSymbols`, `getInsiderTransactions`,
  `getTechnicalIndicator`, `getMarketMovers`.
- **Asset-class namespaces** on the service: `service.crypto.*`
  (`getQuote`/`getHistorical`/`getMarkets`) and `service.forex.*`
  (`getRate`/`getHistorical`). Each exposes only the data types valid for it,
  backed by the same selection/fallback engine and SWR cache.
- **Durable SQLite persistence**: `SqliteCache` (a `Cache`-port adapter for
  response caching) and `SqliteRateLimitStore` (a new `RateLimitStore` port) so
  daily/monthly budgets survive restarts. `openSqliteStores()` now returns
  `{ cache, rateLimitStore }` alongside the config/health stores, and
  `createAggregator` accepts a `rateLimitStore` option.
- **Per-hour and per-month rate-limit windows** (in addition to minute/day).
  `RateLimitConfig`'s `requestsPerHour`/`monthlyLimit` are now enforced via the
  registry and tracker. Tiingo (50/hr), Marketstack (100/mo), and CoinGecko
  (10k/mo) limits are now represented and honored.
- **CoinGecko Demo key** support (optional `COINGECKO_API_KEY`, sent as
  `x-cg-demo-api-key`); CoinGecko still works keyless (throttled harder).
- `docs/PROVIDERS.md`: a researched free-tier capability & rate-limit reference.

### Changed

- **Corrected free-tier rate limits** (these change provider-skip behavior):
  Alpha Vantage `500/day` → **`25/day`**, Nasdaq Data Link `50/day` →
  **`50,000/day`** (the authenticated free limit), Marketstack `100/day` →
  **`100/month`**.
- `service.getQuote()` is now **equities-only**; crypto symbols route through
  `service.crypto.getQuote()` (the old auto-detection special-case was removed).
- `SmartAggregator`'s generic provider-iteration loop was extracted into a
  shared `ProviderQueryEngine`.

### Removed

- **`PROVIDER_RATE_LIMITS` / `getRateLimitConfig`** (`rate-limiting/rate-limit-config`)
  — a second, drifted copy of the limits the aggregator never read.
  `BUILTIN_PROVIDERS` (via `ProviderRegistry`) is the single source of truth.

## [0.1.0] - 2026-06-11

Initial release — extracted from a monorepo into a standalone, dependency-
injected library.

### Added

- **Ports & adapters core**: `Logger`, `Cache`, `CredentialProvider`,
  `ConfigStore`, and `HealthMetricsStore` ports with zero-config in-memory /
  environment defaults.
- **`createAggregator()`** composition root wiring the full service graph.
- **12 providers**: Yahoo Finance, Finnhub, FMP, Polygon, Alpha Vantage,
  Tiingo, Twelve Data, Marketstack, Alpaca, Nasdaq Data Link, CoinGecko,
  Tradier — priority-ordered selection with automatic fallback.
- **SWR cache** with background refresh, request coalescing, and
  stale-on-error degradation.
- **Uniform resilience**: a per-provider circuit breaker on every call, plus
  per-key rate-limit quota tracking.
- **Health monitoring** with `flushHealthMetrics()` for durable time series.
- **Optional backends** via subpath exports: `/sqlite` (better-sqlite3) and
  `/redis` (ioredis), lazily loaded so the core install is dependency-free.
- Dual ESM + CJS build with type declarations; CI across Node 18/20/22.

### Security

- The Finnhub provider calls the REST API via native `fetch` instead of
  `finnhub-ts`, which transitively pinned an EOL `axios@0.27` with unpatched
  high-severity advisories. The package now has **zero** production dependency
  vulnerabilities (`npm audit --omit=dev`).

### Notes

- Repository/homepage/bugs URLs in `package.json` are placeholders — set them
  to the real remote before publishing.
