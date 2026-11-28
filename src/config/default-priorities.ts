/**
 * Default Provider Priorities
 *
 * The default provider order per data type — the one piece of routing policy
 * that spans providers and so cannot live on a single provider's definition.
 *
 * Order is based on:
 * 1. Data quality for that specific type
 * 2. Rate limit generosity
 * 3. Reliability score
 *
 * A provider is only routed for a data type its definition lists under
 * `capabilities`; `catalog.test.ts` keeps this table and the catalog in sync.
 */

import type { DataType } from "../types/provider.js";

export const DEFAULT_PROVIDER_PRIORITIES: Readonly<
  Record<DataType, readonly string[]>
> = {
  // Quotes: Yahoo has no API key, best free limits. Alpaca has generous rate limits (IEX data, US-only).
  // Marketstack is last-resort fallback for international tickers (very restrictive free tier)
  prices: [
    "yahoo-finance",
    "finnhub",
    "fmp",
    "tiingo",
    "alpaca",
    "alpha-vantage",
    "polygon",
    "twelve-data",
    "marketstack",
  ],
  // Dividends: Yahoo most reliable, Tiingo good historical
  dividends: [
    "yahoo-finance",
    "tiingo",
    "finnhub",
    "fmp",
    "polygon",
    "alpha-vantage",
  ],

  // Earnings: Finnhub/FMP include revenue data
  earnings: ["finnhub", "fmp", "yahoo-finance", "alpha-vantage"],

  // Ratings: Only Finnhub and FMP support
  ratings: ["finnhub", "fmp"],

  // Options: Tradier is the primary value-add provider
  options: ["tradier"],

  // Events (splits): Yahoo and FMP have good coverage
  events: ["yahoo-finance", "fmp", "polygon"],

  // Macro (economic indicators): Nasdaq Data Link provides FRED data
  macro: ["nasdaq-data-link"],

  // Profile (company fundamentals): Yahoo keyless, Finnhub/FMP detailed
  profile: ["yahoo-finance", "finnhub", "fmp"],

  // News: Finnhub + FMP company news on free tiers
  news: ["finnhub", "fmp"],

  // IPO calendar
  ipo: ["finnhub", "fmp"],

  // Symbol search / lookup
  search: ["finnhub", "fmp"],

  // Insider transactions
  insider: ["finnhub", "fmp"],

  // Technical indicators: Alpha Vantage has the broadest free TA suite
  technicals: ["alpha-vantage"],

  // Market movers (gainers/losers/actives)
  movers: ["fmp"],

  // Crypto (asset-class namespace): CoinGecko is the keyless leader
  crypto_quote: ["coingecko"],
  crypto_historical: ["coingecko"],
  crypto_markets: ["coingecko"],

  // Forex (asset-class namespace)
  forex_rate: ["alpha-vantage", "fmp"],
  forex_historical: ["alpha-vantage"],
};

/** Default provider order for a data type (best first). */
export function getProviderPriority(dataType: DataType): readonly string[] {
  return DEFAULT_PROVIDER_PRIORITIES[dataType] ?? [];
}
