# Provider free-tier capability & rate-limit reference

> Researched June 2026 against official docs/pricing pages. Free tiers change
> often — re-verify before relying on a limit. Sources are footnoted per
> provider at the bottom.

This is the source-of-truth research behind `DEFAULT_PROVIDER_PRIORITIES` and the
rate limits declared on each provider's `ProviderDefinition`. It documents, for
each provider, **what its free tier actually offers** and **what its real free
rate limits are**.

## Legend

- **F** — available on the free tier
- **F\*** — free but caveated (delayed data, trial-symbols-only, tiny history, unstable, etc.)
- **P** — exists but paid-only
- **—** — not offered by this provider

## Capability matrix

Columns are the 12 built-in providers. Rows are normalized data categories;
the **bold** rows were the taxonomy's original data types. The remaining rows
were added in v0.2.0 (`profile`, `news`, `ipo`, `search`, `insider`,
`technicals`, `movers`, plus the `crypto_*` and `forex_*` namespaces).

This matrix records what each free tier *offers*. What the package actually
*routes* to a provider is the narrower `capabilities` list on its definition
(`src/providers/<name>.ts`) — a provider is routed for a data type only where
its free tier serves it well and the endpoint is implemented.

| Category | yahoo | finnhub | fmp | polygon | alpha-v | tiingo | 12data | mktstack | alpaca | nasdaq | coingk | tradier |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| **prices/quote** | F\* | F | F\* | F\* | F\* | F | F\* | F\* | F\* | P | F\* | F |
| **historical-prices** | F | F\* | F\* | F\* | F\* | F | F\* | F\* | F | F\* | F\* | F |
| **dividends** | F | F | F | F | F | F | F\* | F | F | — | — | P |
| **earnings** | F | F | F | P | F | — | F\* | — | — | — | — | P |
| **ratings/analyst** | F | F | F | P | — | — | P | P | — | — | — | — |
| **events/splits** | F | F | F | F | F | F | F\* | F | F | — | — | P |
| **options** | F | P | P | F\* | P | — | — | — | F\* | — | — | **F** |
| **macro/economic** | — | F\* | F\* | F | F | — | — | — | — | F | — | — |
| news | F\* | F | F | F | F | F | — | — | F | — | — | — |
| company-profile/fundamentals | F | F | F | F | F\* | P | P | F\* | F\* | P | F | P |
| forex | F\* | F | F | F\* | F | F | F\* | F\* | — | — | F\* | — |
| crypto | F\* | F | F\* | F\* | F | F | F\* | — | F | F\* | F | — |
| insider-transactions | F | F | F | F | F | — | P | — | — | — | — | — |
| technical-indicators | — | F | P | F | F\* | — | F\* | — | — | — | — | — |
| ipo-calendar | — | F | F | F | F | — | F\* | — | — | — | — | P |
| sector/market (movers, status) | F | — | F | F | F | — | F\* | F | F | — | F | F |
| search/symbol-lookup | F | F | F | F | F | — | F | F | — | — | F | F |

**Reading it for the design:**
- Rows with many F's = "duplicate data" → priority-ordered failover. The free leaders: prices, historical, dividends, events/splits.
- `options` is effectively **Tradier-unique** on the free tier (Polygon/Alpaca are delayed/indicative). It is key-locked via `requiresKey`.
- `macro` free = Nasdaq (FRED), Alpha Vantage (broad), Polygon. Only Nasdaq Data Link is wired today.

## Rate limits

The aggregator enforces the `rateLimits` on each provider's definition
(`perMinute` / `perHour` / `perDay` / `perMonth`), overridable per provider via
the `ConfigStore`. Each definition is the single source of truth for its
provider; `src/providers/catalog.test.ts` pins the figures below that were
previously wrong.

| Provider | Key? | Real free limits (2026) | Enforced (`rateLimits`) | Notes |
|---|---|---|---|---|
| yahoo-finance | no | Undocumented IP throttle; cookie/crumb breakage | none | Best-effort |
| finnhub | key | 60/min **+ global 30/sec**; US-only | `perMinute: 60` | 30/sec burst not modelled |
| fmp | key | 250/**day**, no per-min, 500MB/30d | `perDay: 250` | |
| polygon | key | 5/min, delayed, ~2yr | `perMinute: 5` | Now "Massive"-branded |
| alpha-vantage | key | **25/day** + 5/min | `perMinute: 5, perDay: 25` | Was 500/day before v0.2.0 |
| tiingo | token | 50/**hour**, 1000/day, 500 symbols/mo, 1GB/mo | `perHour: 50, perDay: 1000` | Monthly symbol cap not modelled |
| twelve-data | key | 8/min, 800/day (credits; trial symbols only) | `perMinute: 8, perDay: 800` | Data scope caveat |
| marketstack | key | **100/MONTH**, EOD only, ≤1yr | `perMonth: 100` | Was 100/day before v0.2.0 |
| alpaca | key+secret | 200/min, IEX feed only | `perMinute: 200` | |
| nasdaq-data-link | key | **50,000/day** with key (50/day only if keyless) | `perDay: 50000` | Was 50/day before v0.2.0 |
| coingecko | optional key | Demo key: 30/min **+ 10k/month** | `perMinute: 30, perMonth: 10000` | Works keyless, throttled harder |
| tradier | token | 120/min prod, 60/min sandbox | `perMinute: 120` | The provider targets the sandbox host |

### Not modelled

The window model covers minute, hour, day, and month. Two real limits fall
outside it: Finnhub's global **30/sec** burst cap, and Tiingo's **500 unique
symbols/month**. Both are backstopped at runtime — a provider that answers 429
is backed off for its `Retry-After` — but neither is predicted in advance.

## Plan denials and degraded data

- **FMP** is called only through `/stable`; the legacy `/api/v3` and `/api/v4`
  paths answer 403 for newer accounts. A 402/403 raises `ENTITLEMENT_REQUIRED`
  with FMP's message. An earnings row without `fiscalYear` uses the report date's
  calendar year, which is wrong for non-calendar fiscal years and for results
  reported after the fiscal year ends.
- **Finnhub** price targets are premium. On a 403, or with no quota left for the
  second request, the free recommendation data is returned without them.
- **Polygon** snapshots can be outside a plan. On a 403 the quote falls back to
  `/v2/aggs/ticker/{T}/prev`, labelled `priceBasis: "end_of_day"`. This spends two
  of the 5 requests/minute. A 401 means a bad key and never falls back.

## Taxonomy extensions (shipped in v0.2.0)

These data types were added on the strength of broad free coverage. The
research candidates are listed for reference; the providers actually wired are
in `DEFAULT_PROVIDER_PRIORITIES`.

| Data type | Free providers (research candidates) |
|---|---|
| `news` | finnhub, fmp, polygon, alpha-vantage, tiingo, alpaca |
| `profile` (company profile/fundamentals) | yahoo, finnhub, fmp, polygon, alpha-vantage |
| `forex_*` | finnhub, fmp, polygon, alpha-vantage, tiingo, twelve-data |
| `crypto_*` | coingecko, finnhub, polygon, alpha-vantage, tiingo |
| `insider` | finnhub, fmp, polygon, alpha-vantage, yahoo |
| `technicals` | alpha-vantage, polygon, finnhub, twelve-data |
| `ipo` | finnhub, fmp, polygon, alpha-vantage |
| `search` | finnhub, fmp, polygon, alpha-vantage, twelve-data |
| `movers` (sector/market) | yahoo, polygon, alpha-vantage, alpaca, coingecko, fmp |

Wiring more of these candidates is the cheapest way to deepen failover: each is
one `fetchX` method on an existing provider plus a `capabilities` entry.

---

### Sources

- **Yahoo** (no official API; unstable): yahoo-finance2 npm + crumb/cookie issue tracker.
- **Finnhub**: finnhub.io/docs/api/rate-limit (60/min, global 30/sec, 429), finnhub.io/pricing.
- **FMP**: site.financialmodelingprep.com/pricing-plans + /faqs (250/day, 500MB/30d, EOD, ~5yr, US-only).
- **Polygon/Massive**: massive.com knowledge-base (5/min Basic, delayed, ~2yr); rebranded from polygon.io 2025-10-30 (api.polygon.io still valid).
- **Alpha Vantage**: alphavantage.co/support + /premium (25/day + 5/min; free was 500/day → 100 → 25 over 2023–24).
- **Tiingo**: tiingo.com/about/pricing (50/hr, 1000/day, 500 symbols/mo, 1GB/mo, non-commercial).
- **Twelve Data**: twelvedata.com/pricing + support trial article (8/min, 800/day credits, trial symbols).
- **Marketstack**: marketstack.com/pricing (100/month current; FAQ's 1000/mo is stale), EOD-only, ≤1yr.
- **Alpaca**: docs.alpaca.markets/us/docs/about-market-data-api + alpaca.markets/data (200/min, IEX feed, SIP paid).
- **Nasdaq Data Link**: docs.data.nasdaq.com/docs/rate-limits-1 (anon 50/day; authed free 50k/day; WIKI frozen ~2018).
- **CoinGecko**: coingecko.com/en/api/pricing + support article (Demo key, 30/min, 10k/month).
- **Tradier**: docs.tradier.com/docs/rate-limiting (120/min prod, 60/min sandbox; fundamentals are paid Beta).
</content>
