# Architecture

tickerhub is a ports-and-adapters library. A small core decides *which provider
to ask, in what order, and what to do when it fails*; everything that touches
the outside world — HTTP, caches, storage, credentials, logging — sits behind
an interface and is wired in at one place.

## Layers

Dependencies point inward. Each arrow is enforced by ESLint
(`no-restricted-imports` in `eslint.config.js`), so a violation fails CI.

```
┌──────────────────────────────────────────────────────────────────────────┐
│ Composition root        src/factory.ts (createAggregator), src/index.ts  │
│ The only module that knows which adapter backs which port.               │
└───────────────┬──────────────────────────────────────────┬───────────────┘
                │ wires                                    │ wires
┌───────────────▼───────────────────────┐  ┌───────────────▼───────────────┐
│ Core                                  │  │ Adapters      src/adapters/   │
│  services/      public facade + cache │  │  in-memory cache / stores     │
│  aggregator/    routing + execution   │  │  env + config credentials     │
│  cache/         SWR, keys, TTL policy │  │  console / noop logger        │
│  config/        registry, priorities  │  │  sqlite/  redis/  (subpaths)  │
│  health/        monitor, read model   │  │                               │
│  rate-limiting/ quota tracker         │  │  implement ports; may read    │
│  providers/     catalog + 12 providers│  │  the provider catalog only    │
└───────────────┬───────────────────────┘  └───────────────┬───────────────┘
                │ depends on                               │ implements
┌───────────────▼──────────────────────────────────────────▼───────────────┐
│ Foundation                                                               │
│  ports/   Logger, Cache, CredentialProvider, ConfigStore,                │
│           HealthMetricsStore, RateLimitStore                             │
│  types/   data shapes, schemas, provider contract                        │
│  errors/  BaseError hierarchy, ProviderError + failure classification    │
│  http/    HttpClient (deadlines)      resilience/  CircuitBreaker, retry │
│  logging/ silent + scoped loggers     utils/ symbols/                    │
└──────────────────────────────────────────────────────────────────────────┘
```

Three rules follow from the picture:

- **The core never imports an adapter.** It receives ports through
  constructors. A core class built without a logger is silent; nothing is
  looked up from a global.
- **Providers know nothing about how they are used.** A provider imports the
  provider contract and foundation modules — not the registry, the cache, or
  the rate limiter.
- **Foundation modules know nothing about the core.**

## A request, end to end

`service.getQuote("AAPL")`:

```
ProviderAggregatorService.getQuote          services/
  └─ cachedQuery("getQuote", ["AAPL"], …)   key + TTL policy, provenance
       └─ SwrCache.load                     cache/
            fresh  → return cached
            stale  → return cached, refresh in background
            miss   → ↓
            └─ SmartAggregator.fetchQuote   aggregator/  (equity policy:
                 │                           ADR fallback, currency enrichment)
                 └─ ProviderQueryEngine.query("prices", capability("fetchQuote"))
                      for each provider in ProviderRegistry order:
                        CredentialProvider.resolve     → skip: missing_credentials
                        ProviderPool.acquire           → one instance per key
                        capability present?            → skip: unsupported
                        ProviderExecutor.execute
                          key cooling down?            → skip: rate_limited/unauthorized
                          circuit breaker open?        → skip: circuit_open
                          RateLimitTracker.tryAcquire  → skip: rate_limited
                          provider.fetchQuote(…)       → HttpClient (deadline)
                          record health
                      first non-empty result wins
```

The engine returns a `QueryResult`:

```ts
{ data, provider, answered, attempts }
```

`provider` is who served the data (surfaced as `metadata.servedBy`). `attempts`
records what happened with every provider considered. `answered` is the
distinction the rest of the system is built on — see the next section.

## Design decisions

### "No data" and "no answer" are different results

A provider that says *I have nothing for ZZZZ* has answered. A provider that
timed out has not. The engine tracks this as `QueryResult.answered`:

| Outcome | `answered` | Cached? |
|---|---|---|
| A provider returned data | true | yes |
| Providers answered, none had data | true | no — returned as is, asked again next time |
| Every provider was skipped or failed | false | **no** |

Only data is cached. An answered "no data" is returned without a warning and
leaves any older entry as it was. An unanswered result is never written either. If
an older entry exists it is served instead, flagged `stale` with a
warning; otherwise the empty value is returned with `metadata.warnings`
explaining which providers were skipped or failed and why. An outage therefore
cannot be cached as "this symbol has no dividends".

### Failures are scoped to what actually failed

`classifyProviderFailure` maps every `ProviderErrorCode` to one of four kinds,
and each kind affects exactly one scope:

| Kind | Codes | Scope | Effect |
|---|---|---|---|
| `no_data` | `SYMBOL_NOT_FOUND`, `INVALID_REQUEST` | the request | counts as an answer; provider stays healthy |
| `rate_limited` | `RATE_LIMIT_EXCEEDED` | the credential | that key cools down on the provider (`Retry-After`, else 60s) |
| `unauthorized` | `AUTHENTICATION_FAILED`, `ENTITLEMENT_REQUIRED` | the credential, for that data type | that key cools down for that data type (5 min) |
| `unavailable` | network, timeout, 5xx, malformed response | the provider | counts against its circuit breaker |

So a burst of unknown tickers does not open a healthy provider's circuit, and
one tenant's invalid key does not take a provider away from everyone else. A
refusal is scoped to the data type because providers also answer 403 for an
endpoint the key's plan does not include — that must not take the endpoints it
*does* include offline.

This only works if providers emit the right codes, so it is pinned against the
real ones: `providers/__tests__/failure-contract.test.ts` drives every REST
provider with 401, 403, 404, 429, 500, a dropped connection, and an empty 200,
and asserts the classification the core will see. Two provider quirks are
handled where they occur: Alpha Vantage reports throttling and plan limits
inside a 200 response, and the Yahoo SDK reports an unknown ticker as a plain
`Error`.

### One definition per provider

A `ProviderDefinition` is the single source of truth for a provider: name,
whether it needs a key and which env vars hold it, free-tier rate limits, the
data types it is routed for, and how to construct it. The registry metadata,
the credential env-var mapping, and the instance pool are all derived from the
catalog (`providers/catalog.ts`). The only cross-provider table is
`DEFAULT_PROVIDER_PRIORITIES` — order per data type cannot live on a single
provider — and `catalog.test.ts` keeps the two consistent in both directions.

A provider *instance* is pure behavior. Whether it has a capability is simply
whether the method exists (`capability("fetchDividends", …)`); `capabilities`
on the definition is the separate, deliberate decision of what to *route* to
it. A provider may implement a method that is intentionally unrouted.

### Routing order is per data type

A provider's rank for a data type is its explicit ConfigStore `priority` if an
override row exists, otherwise its position in that data type's default order.
Ties fall back to the default order, then reliability. Being first for
earnings says nothing about where a provider ranks for prices.

### Quota is reserved, not recorded

`RateLimitTracker.tryAcquire` checks and consumes in one synchronous step
before the call is dispatched. Concurrent requests cannot all pass the check
before any is counted, and a call that fails still spent quota. The tracker
owns the window arithmetic; the `RateLimitStore` port only holds per-window
state, so the SQLite adapter makes daily and monthly budgets survive restarts.

One call can send several HTTP requests (Polygon's quote fallback, Finnhub's price
target, Alpaca's pages). The reservation pays for the first; the executor installs
a per-call budget (`http/request-budget.ts`) that `HttpClient` claims from for each
further one. If the quota runs out midway the request is not sent and the attempt
is reported as `skipped: rate_limited`, with no cooldown, since the provider did
not throttle the key. A provider that bypasses `HttpClient` costs one unit per call.

### Stale-while-revalidate with an outage fallback

```
fetchedAt ──fresh──▶ staleAt ──stale──▶ expiresAt ──retained──▶ evicted
```

Fresh entries are served. Stale entries are served and refreshed in the
background. Expired entries are refetched before use, but are *retained*
(`staleIfError`, default equal to `maxAge`) and served if the refetch gets no
answer. Concurrent loads of one key share a single fetch, and a forced refresh
joins one already in flight.

Cached values pass through a date codec, so a `Date` survives a serializing
backend (Redis, SQLite) and a cache hit has exactly the shape of a fresh fetch.
`aggregator.close()` waits for in-flight refreshes to finish writing — call it
before closing a durable cache backend.

### Health status has one authority

The circuit breaker decides whether a provider can be called; its state
transitions drive the health monitor (`open` → `disabled`, `half-open` →
`degraded`). While the provider is available, a failure rate above the
threshold marks it `degraded`. There is no second, independent disable/recover
mechanism to disagree with the breaker.

### Persisted formats are stable

Three derived strings are stored by durable adapters and are treated as
formats, not implementation details: the cache key scheme
(`provider-aggregator:<operation>:<params>`), the `CacheEntry` fields, and the
credential fingerprint that keys rate-limit rows. Changing any of them would
orphan data in existing databases.

## Extension points

| To… | Do this |
|---|---|
| Add a provider | Write the class + its `ProviderDefinition`; add it to `catalog.ts` and to `DEFAULT_PROVIDER_PRIORITIES` (see [GUIDE.md](../GUIDE.md)) |
| Use a provider without forking | `createAggregator({ providers: [definition], priorities })` |
| Swap a backend | Implement the port; pass it to `createAggregator` |
| Per-user credentials | Implement `CredentialProvider.resolve(provider, userId)` |
| Tune freshness | `createAggregator({ ttl: { getQuote: { staleAfter: 5 } } })` |
| Tune resilience | `createAggregator({ circuitBreaker, http: { timeoutMs } })` |
| Observe | `aggregator.health` (live metrics, remaining quota, recent errors); `metadata.servedBy` / `metadata.warnings` per response |

## Source map

| Path | Responsibility |
|---|---|
| `factory.ts` | Composition root: defaults, wiring, lifecycle |
| `services/` | Public facade; `cached-query.ts` is the aggregation↔cache seam |
| `aggregator/smart-aggregator.ts` | Equity routing policy; `crypto-`/`forex-aggregator.ts` for the namespaces |
| `aggregator/provider-query-engine.ts` | Selection/fallback loop; `QueryResult` |
| `aggregator/provider-executor.ts` | Cooldown → breaker → quota → call → health |
| `aggregator/provider-pool.ts` | Instance lifetime per provider + credential set |
| `config/provider-registry.ts` | Definitions + ConfigStore overrides → ordered routing table |
| `providers/` | `provider-definition.ts`, `catalog.ts`, one file family per provider |
| `cache/` | `swr-cache.ts`, `ttl-config.ts`, `key-generator.ts`, `date-codec.ts` |
| `health/`, `rate-limiting/`, `resilience/` | Monitor + read model; quota tracker; breaker + retry |
| `adapters/` | Default and optional implementations of the ports |
