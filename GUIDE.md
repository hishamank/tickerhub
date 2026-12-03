# Contributor guide: providers and data types

How to add a market data provider, a data type, or an asset-class namespace.
For the design behind these steps, read
[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) first.

> Only need a provider in your own app? You don't have to touch this repo —
> pass a `ProviderDefinition` to `createAggregator({ providers })` (see the
> README's "Custom providers").

## How a provider plugs in

```
service.getX(symbol)
  → SwrCache                                  // fresh / stale / miss
  → SmartAggregator.fetchX                    // routing policy for the data type
  → ProviderQueryEngine.query(dataType, capability("fetchX", …))
      for each provider in ProviderRegistry order:
        → CredentialProvider.resolve(name)    // skip if a key is required but missing
        → ProviderPool.acquire(definition)    // one instance per credential set
        → ProviderExecutor.execute(...)       // cooldown, circuit breaker, quota, health
        → return the first non-empty result
```

A provider is two things, kept in one file:

- a **class** extending `BaseProvider`: pure behavior — `fetchQuote` (required)
  plus whichever optional methods it supports;
- a **`ProviderDefinition`**: everything the system needs to know about the
  provider without instantiating it — credentials, rate limits, the data types
  it is routed for, and how to build it.

The definition is the single source of truth. The registry, the credential
env-var mapping, and the instance pool are derived from it.

## Add a provider

### 1. Write the class and its definition — `src/providers/<name>.ts`

```ts
import { ConfigurationError } from "../errors/index.js";
import { BaseProvider } from "./base-provider.js";
import { httpStatusError } from "./provider-utils.js";
import type {
  ProviderContext,
  ProviderDefinition,
} from "./provider-definition.js";
import type { ProviderCredentials } from "../ports/credential-provider.js";
import type { QuoteData } from "../types/index.js";
import { QuoteDataSchema, validateData } from "../types/validation.js";

export class MyProvider extends BaseProvider {
  readonly name = "my-provider";
  private readonly apiKey: string;

  constructor(
    credentials: ProviderCredentials | null,
    context?: Partial<ProviderContext>,
  ) {
    super(context); // provides this.http and this.logger
    const apiKey = credentials?.api_key;
    if (!apiKey) throw new ConfigurationError("My Provider API key is required");
    this.apiKey = apiKey;
  }

  async fetchQuote(symbol: string): Promise<QuoteData | null> {
    this.validateSymbol(symbol);
    try {
      const response = await this.http.fetch(
        `https://api.example.com/quote/${symbol}`,
        { headers: { Authorization: `Bearer ${this.apiKey}` } },
      );
      if (!response.ok) throw httpStatusError("My Provider", response, { symbol });

      const raw = (await response.json()) as { last: number; ts: number };
      return validateData(
        QuoteDataSchema,
        { symbol, price: raw.last, timestamp: new Date(raw.ts) },
        `My Provider quote for ${symbol}`,
      );
    } catch (error) {
      return this.handleHttpError(error, `fetchQuote(${symbol})`);
    }
  }
}

/** Free tier: 60 requests/minute. */
export const myProviderDefinition: ProviderDefinition = {
  name: "my-provider",
  requiresKey: true,
  credentialEnv: { apiKey: "MY_PROVIDER_API_KEY" },
  rateLimits: { perMinute: 60 },
  reliabilityScore: 3.5,
  capabilities: ["prices"],
  create: (credentials, context) => new MyProvider(credentials, context),
};
```

Rules of the road:

- **Use `this.http.fetch`, never the global `fetch`.** It carries the request
  deadline, charges each request to the quota, and is how the transport is
  injected.
- **Use `this.logger`.** Never a module-level logger; never `console`.
- **Throw the right `ProviderError` code** — the core routes on it:
  `SYMBOL_NOT_FOUND` / `INVALID_REQUEST` mean "I answered, there is no data"
  (the provider stays healthy); `RATE_LIMIT_EXCEEDED`, `AUTHENTICATION_FAILED`
  and `ENTITLEMENT_REQUIRED` (valid key, data outside its plan) back off the
  credential; anything else counts against
  the circuit breaker. `httpStatusError` maps the standard statuses for you.
  If the API reports failures inside a 200 response (as Alpha Vantage does),
  check the payload and throw — otherwise a throttled call looks like "no data".
- **Never put a key in an error or a log.** Set `this.secrets` in the constructor;
  `this.handleHttpError` then redacts it. Pass upstream text through
  `this.redact(text)`, and log `this.describeError(error)`, never the raw error.
- **Return `null` / `[]` for "no data"**, and validate what you return with
  the schemas in `types/validation.ts`.
- **Implement only the methods the provider supports.** A missing method *is*
  the absence of a capability; there are no throwing stubs.
- **`capabilities` is a routing decision**, not a method inventory: list a data
  type only if the provider's free tier serves it well (see
  `docs/PROVIDERS.md`).
- Keep the class thin — the 300-line `max-lines` rule is enforced. Put response
  interfaces in `<name>-types.ts` and pure transforms in `<name>-mappers.ts`,
  as the finnhub/fmp/yahoo/alpha-vantage providers do.

### 2. Register it — `src/providers/catalog.ts`

Add the definition to `BUILTIN_PROVIDER_DEFINITIONS`, and export the class from
`src/providers/index.ts` and `src/index.ts`.

### 3. Rank it — `src/config/default-priorities.ts`

Add the name to `DEFAULT_PROVIDER_PRIORITIES` for each data type in its
`capabilities` (order = priority). `catalog.test.ts` fails if a capability has
no rank, or a ranked provider lacks the capability.

### 4. Document the key and test it

Add the env var to `.env.example`. Add the provider to `PRIMARY_CALL` in
`src/providers/__tests__/failure-contract.test.ts` — that suite fails until
every REST provider is listed, and then checks that yours maps 401/403/404/429/
500 and transport failures to the classification the core expects. Then write
`src/providers/__tests__/my-provider.test.ts`: stub `fetch`
(`vi.stubGlobal("fetch", ...)`) and assert the happy path and the error/empty
paths. See `coingecko.test.ts` / `tiingo.test.ts` for the pattern.
Library-based providers (see `yahoo-finance.test.ts`) mock the SDK with
`vi.mock` + `vi.hoisted`.

## Add a data type

The taxonomy is a fixed set of normalized `DataType`s; each is served by one or
more providers and aggregated with failover. To add one (e.g. `profile`):

1. **Shape** — define the return type in `src/types/data.ts` and a Zod schema in
   `src/types/validation.ts`.
2. **Contract** — add the string to the `DataType` union in
   `src/types/provider.ts`, and an optional `fetchX?` method to the
   `MarketDataProvider` interface there.
3. **Routing** — add a `DEFAULT_PROVIDER_PRIORITIES.<type>` list
   (`src/config/default-priorities.ts`), and add the type to `capabilities` on
   the definitions of the providers that serve it.
4. **Providers** — implement `fetchX` only in the providers whose **free** tier
   serves it (see `docs/PROVIDERS.md`). Keep the class thin: response types in
   `<name>-types.ts`, the fetch+map logic in `<name>-extra.ts`, exposed as a
   one-line delegating method.
5. **Aggregator** — add a method to `SmartAggregator`:

   ```ts
   fetchX(symbol: string, userId: string = SYSTEM_USER) {
     return this.engine.query("x", userId, capability("fetchX", symbol));
     // list-valued:  this.engine.queryList("x", userId, capability("fetchX", symbol))
     // with ADR fallback for international tickers: wrap in withAdrFallback(symbol, (s) => …)
   }
   ```

6. **Service** — add a `TTL_CONFIG` entry in `src/cache/ttl-config.ts` (this
   makes the name a valid `OperationName`), then a `getX` method on
   `ProviderAggregatorService` that calls `cachedQuery(this.cache, "getX", key, …)`.
7. **Export** the new type from `src/index.ts`; **test** the provider mapping,
   and add a row to `CASES` in `src/services/service-operations.test.ts` — that
   suite fails until every operation with a TTL policy is covered end to end.

For an **asset-class namespace** (like `crypto`/`forex`), use scoped data types
(`crypto_quote`, `forex_rate`, …), add a sub-aggregator
(`src/aggregator/<class>-aggregator.ts`) sharing the `ProviderQueryEngine`, and
a sub-service (`src/services/<class>.service.ts`) exposed as `service.<class>`.

## Verify

```bash
npm run check-types && npm run lint && npm run test:coverage && npm run build
npm run verify:package   # pack + install the tarball + smoke test
```

`npm run lint` also enforces the layer boundaries: a provider that imports the
aggregator, or a core module that imports an adapter, fails here.
