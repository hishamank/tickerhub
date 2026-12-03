# tickerhub

Provider-agnostic market data aggregation with stale-while-revalidate caching,
health monitoring, rate limiting, and a uniform circuit breaker — built on a
**ports & adapters** core so caching, credentials, and storage are all
pluggable. Zero-config out of the box (in-memory + environment credentials),
production-ready with Redis and SQLite.

Dependency-injected throughout, strict TypeScript, no `any`, dual ESM/CJS
build. The design is described in [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md).

## Install

```bash
npm install tickerhub
# optional backends (peer dependencies):
npm install better-sqlite3   # for the SQLite stores
npm install ioredis          # for the Redis cache
```

## Quick start

```ts
import { createAggregator } from "tickerhub";

// Zero-config: in-memory cache, env credentials, in-memory stores, console logs.
const { service } = createAggregator();

const quote = await service.getQuote("AAPL");
console.log(quote.data, quote.metadata.source); // "provider" | "cache"
console.log(quote.metadata.servedBy); // e.g. "yahoo-finance"

const dividends = await service.getDividends("MSFT");
const profile = await service.getCompanyProfile("AAPL");
const news = await service.getNews("AAPL");

// Asset-class namespaces — each exposes only the data types valid for it:
const btc = await service.crypto.getQuote("BTC");
const markets = await service.crypto.getMarkets(50);
const eurusd = await service.forex.getRate("EUR", "USD");
```

Every method returns `{ data, metadata }`; data is aggregated across providers
in quality order with automatic fallback and rate-limit-aware skipping. The full
method surface (quotes, dividends, earnings, ratings, events, historical,
options, macro, profile, news, IPO calendar, search, insider, technicals,
movers, plus the `crypto`/`forex` namespaces) lives on `service`.

`metadata` tells you where the data came from:

| Field | Meaning |
|---|---|
| `source` | `"provider"` (freshly aggregated) or `"cache"` |
| `servedBy` | The provider that produced the data, e.g. `"finnhub"` — also on cache hits |
| `cached` / `stale` | Whether the cache served it, and whether it is past its freshness window |
| `warnings` | Present when something degraded — e.g. no provider could answer, or a stale value was served during an outage |

When there is no data, `metadata.warnings` says why: a symbol no provider knows
returns `data: null` with no warning (and is asked again next time), while an outage or missing API keys
returns `data: null` plus e.g. `"No provider answered: finnhub (skipped:
missing_credentials), yahoo-finance (failed: fetch failed)"`.

Provider API keys are read from the environment by default — see
[`.env.example`](./.env.example). Providers without a key are simply skipped;
keyless providers (Yahoo Finance, CoinGecko) always work.

## Architecture: ports & adapters

The core domain (providers, aggregation, SWR cache, health) depends only on
interfaces. Every external concern is a **port** with a zero-config default
**adapter**; override only what you need. The layering is enforced by lint
rules — see [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md).

| Port | Default (zero-config) | Optional |
|------|----------------------|----------|
| `Logger` | `ConsoleLogger` (`info` and above) | `NoopLogger`, or your own |
| `Cache` | `InMemoryCache` (TTL Map) | `RedisCache` (`/redis`, peer `ioredis`), `SqliteCache` (`/sqlite`) |
| `CredentialProvider` | `EnvCredentialProvider` | `ConfigCredentialProvider`, custom (per-user) |
| `ConfigStore` | `InMemoryConfigStore` | `SqliteConfigStore` (`/sqlite`) |
| `HealthMetricsStore` | `InMemoryHealthStore` | `SqliteHealthStore` (`/sqlite`) |
| `RateLimitStore` | `InMemoryRateLimitStore` | `SqliteRateLimitStore` (`/sqlite`) |

```ts
import { createAggregator, ConfigCredentialProvider } from "tickerhub";
import { RedisCache } from "tickerhub/redis";
import { openSqliteStores } from "tickerhub/sqlite";
import Redis from "ioredis";

const { configStore, healthStore } = await openSqliteStores("./market-data.db");

const { service } = createAggregator({
  cache: new RedisCache(new Redis(process.env.REDIS_URL!)),
  credentials: new ConfigCredentialProvider({
    finnhub: { api_key: "..." },
    alpaca: { api_key: "...", api_secret: "..." },
  }),
  configStore,
  healthStore,
});
```

### Durable cache + rate limits (single SQLite file)

One DB file can back the response cache, rate-limit budgets, config, and health
— so monthly quotas (Marketstack, CoinGecko) and cached responses survive
restarts:

```ts
import { createAggregator } from "tickerhub";
import { openSqliteStores } from "tickerhub/sqlite";

const { cache, rateLimitStore, configStore, healthStore } =
  await openSqliteStores("./market-data.db");

const { service } = createAggregator({
  cache, // SqliteCache — SWR responses persist on disk
  rateLimitStore, // SqliteRateLimitStore — daily/monthly budgets survive restarts
  configStore,
  healthStore,
});
```

Call `await aggregator.close()` before closing a durable backend: it waits
for in-flight background refreshes to finish writing, so a refresh that was
still running is not lost.

```ts
const aggregator = createAggregator({ cache, rateLimitStore });
// ...
await aggregator.close();
db.close();
```

### Logging

Pass a `logger` to route every component's output — providers included —
through it; each message is prefixed with the `[component]` that wrote it.
Without one, each component logs through its own `ConsoleLogger` at `info` and
above. Use `new NoopLogger()` to silence the library.

### Multi-tenant credentials

`CredentialProvider.resolve(providerName, userId?)` receives an optional
`userId`. The built-in providers ignore it (single shared key set); implement
the interface to resolve per-user keys without touching core code:

```ts
class MyKeyVault implements CredentialProvider {
  async resolve(provider: string, userId?: string) {
    return userId ? this.lookup(userId, provider) : null;
  }
}
```

Rate-limit budgets, pooled provider instances, and back-off after a rejected
or throttled key are all scoped per credential set, so one tenant's bad key or
spent quota does not affect another's.

## Providers

Yahoo Finance, Finnhub, FMP, Polygon, Alpha Vantage, Tiingo, Twelve Data,
Marketstack, Alpaca, Nasdaq Data Link, CoinGecko (crypto), Tradier (options).
Selection is priority-ordered per data type with automatic fallback; see
`DEFAULT_PROVIDER_PRIORITIES`. Re-order with the `priorities` option, or
disable / re-rank / re-limit a provider at runtime via the `ConfigStore`.

### Custom providers

A provider is a `ProviderDefinition` — one object describing its credentials,
rate limits, the data types it serves, and how to build it. Pass your own to
use a provider without forking the package:

```ts
import { createAggregator, type ProviderDefinition } from "tickerhub";

const myFeed: ProviderDefinition = {
  name: "my-feed",
  requiresKey: true,
  credentialEnv: { apiKey: "MY_FEED_API_KEY" }, // read by the default env credentials
  rateLimits: { perMinute: 120 },
  reliabilityScore: 4,
  capabilities: ["prices"],
  create: (credentials, { http }) => ({
    name: "my-feed",
    async fetchQuote(symbol) {
      const res = await http.fetch(`https://api.example.com/quote/${symbol}`, {
        headers: { Authorization: `Bearer ${credentials?.api_key}` },
      });
      const body = (await res.json()) as { last: number };
      return { symbol, price: body.last, timestamp: new Date(), currency: "USD" };
    },
  }),
};

const { service } = createAggregator({
  providers: [myFeed],
  priorities: { prices: ["my-feed", "yahoo-finance", "finnhub"] },
});
```

It gets the same circuit breaker, quota tracking, health monitoring, and
caching as the built-ins. A definition named like a built-in replaces it.

The researched free-tier capability matrix and per-provider rate limits live in
[`docs/PROVIDERS.md`](./docs/PROVIDERS.md). Adding a provider **or a new data
type** is documented step-by-step in [GUIDE.md](./GUIDE.md). Keys for the
built-in providers are listed in [`.env.example`](./.env.example).

## Resilience

- **SWR cache** — fresh hits served instantly; stale entries served immediately
  while refreshed in the background; concurrent requests for the same key are
  coalesced. An expired entry is kept as an outage fallback and served (flagged
  `stale`, with a warning) if no provider can answer.
- **Empty results are never cached** — neither an outage nor a genuine "no data"
  answer is stored, so a network blip cannot turn into a day of empty dividends,
  and neither replaces good cached data. Symbols without data therefore cost
  provider quota on every call.
- **Circuit breaker** — applied uniformly to every provider call; trips after
  repeated *provider* failures (network, timeout, 5xx) and recovers via a
  single half-open probe. Unknown symbols, spent quotas, and rejected keys do
  not trip it.
- **Rate limiting** — per-key quota across minute/hour/day/month windows,
  reserved before each call so concurrent requests cannot overshoot. A call that
  sends several HTTP requests is charged for each. A provider
  that still answers 429 is backed off for its `Retry-After`. Use the
  `SqliteRateLimitStore` to make daily/monthly budgets durable across restarts.
- **Deadlines** — every REST call has a timeout (15s by default,
  `http: { timeoutMs }`), so a hung provider cannot stall the fallback chain.
- **Cross-provider fallback** — the aggregator tries the next provider when one
  returns nothing or errors.
- **Plan denials** — data outside your subscription raises `ENTITLEMENT_REQUIRED`
  (FMP, Finnhub, Polygon), distinct from a bad key. Polygon quotes denied this way
  fall back to the previous session's close: check `quote.priceBasis ===
  "end_of_day"` and `asOfDate` before treating a price as live.

Tune it:

```ts
createAggregator({
  ttl: { getQuote: { staleAfter: 5, maxAge: 30 } },
  http: { timeoutMs: 5_000 },
  circuitBreaker: { failureThreshold: 3, resetTimeoutMs: 30_000 },
});
```

## Health monitoring

The aggregator keeps a live health picture per provider, driven by its circuit
breaker: `enabled`, `degraded` (recovering, or failing more than 30% of recent
requests), or `disabled` (circuit open).

```ts
const { service, health, healthRepository, close } = createAggregator({
  healthFlushIntervalMs: 30_000, // snapshot to the HealthMetricsStore
  /* configStore, healthStore, ... */
});

service.getProviderHealth("finnhub");
// { status, successRate, avgLatency, provenance }
// provenance: "observed", or "registry-default" while the figures are placeholders

await health.getSystemHealthSummary(); // totals, overall success rate
await health.getRateLimitStatus("finnhub"); // remaining quota per window
await health.getRecentErrors("finnhub"); // newest first

// Prune metrics older than 7 days (e.g. from a daily job):
await healthRepository.deleteOlderThan(new Date(Date.now() - 7 * 864e5));

await close(); // stops the flush timer, waits for in-flight cache writes
```

Prefer to drive it yourself? Omit `healthFlushIntervalMs` and call
`flushHealthMetrics()` on your own schedule.

## Development

```bash
npm run check-types    # tsc --noEmit (strict)
npm run lint           # eslint (no-explicit-any, max-lines, layer boundaries)
npm test               # vitest
npm run test:coverage  # vitest with coverage thresholds
npm run build          # tsup → dist (ESM + CJS + d.ts)
npm run docs:api       # typedoc → docs/api (generated, gitignored)
npm run verify:package # pack + install + smoke test the tarball
```

## License

MIT
