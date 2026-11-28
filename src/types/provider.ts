/**
 * Provider Types
 *
 * The contract every market data provider implements, the data-type taxonomy
 * the aggregator routes on, and the response envelope the service returns.
 */

/**
 * Data types supported by the market data system
 */
export type DataType =
  | "prices"
  | "dividends"
  | "earnings"
  | "events"
  | "ratings"
  | "options"
  | "macro"
  | "profile"
  | "news"
  | "ipo"
  | "search"
  | "insider"
  | "technicals"
  | "movers"
  | "crypto_quote"
  | "crypto_historical"
  | "crypto_markets"
  | "forex_rate"
  | "forex_historical";

// ProviderError lives with the rest of the error hierarchy; re-exported here
// because it is part of the provider contract.
export { ProviderError, ProviderErrorCode } from "../errors/provider-error.js";

/** The caller identity used when no per-user credential scope applies. */
export const SYSTEM_USER = "system";

/**
 * Request quota per window. A missing or null window is unlimited.
 */
export interface RateLimits {
  perMinute?: number | null;
  perHour?: number | null;
  perDay?: number | null;
  perMonth?: number | null;
}

/**
 * Provider health status
 */
export type ProviderStatus = "enabled" | "disabled" | "degraded";

/**
 * The behavior contract every market data provider implements.
 *
 * A provider is pure behavior: `fetchQuote` plus whichever optional methods it
 * supports. Routing metadata (rate limits, the data types it is routed for,
 * credential requirements) lives on its `ProviderDefinition`, not here — an
 * optional method that is absent is simply a capability the provider lacks.
 */
export interface MarketDataProvider {
  /** Unique provider name */
  readonly name: string;

  /**
   * Fetch current stock quote (required for all providers)
   * Returns null if quote cannot be fetched (e.g., due to API errors)
   */
  fetchQuote(symbol: string): Promise<QuoteData | null>;

  /**
   * Fetch dividend history (optional)
   */
  fetchDividends?(
    symbol: string,
    startDate?: Date,
    endDate?: Date,
  ): Promise<DividendData[]>;

  /**
   * Fetch earnings dates (optional)
   */
  fetchEarnings?(symbol: string): Promise<EarningsData[]>;

  /**
   * Fetch corporate events (optional)
   */
  fetchEvents?(symbol: string): Promise<EventData[]>;

  /**
   * Fetch analyst ratings (optional)
   */
  fetchRatings?(symbol: string): Promise<RatingData | null>;

  /**
   * Fetch historical prices (optional)
   */
  fetchHistoricalPrices?(
    symbol: string,
    from: Date,
    to: Date,
  ): Promise<HistoricalPrice[]>;

  /**
   * Fetch macroeconomic indicator data (optional)
   */
  fetchMacroIndicator?(indicator: string): Promise<MacroIndicatorData | null>;

  /**
   * Fetch option chain for an underlying and expiration date (optional)
   */
  fetchOptionChain?(
    symbol: string,
    expirationDate: Date,
  ): Promise<OptionChain | null>;

  /**
   * Fetch company profile / fundamentals snapshot (optional)
   */
  fetchProfile?(symbol: string): Promise<CompanyProfile | null>;

  /**
   * Fetch recent company news (optional)
   */
  fetchNews?(symbol: string): Promise<NewsArticle[]>;

  /**
   * Fetch the IPO calendar (optional). `symbol` is ignored by most providers.
   */
  fetchIpoCalendar?(symbol?: string): Promise<IpoEvent[]>;

  /**
   * Search for matching symbols (optional). `query` may be a ticker or name.
   */
  searchSymbols?(query: string): Promise<SymbolSearchResult[]>;

  /**
   * Fetch insider transactions (optional)
   */
  fetchInsiderTransactions?(symbol: string): Promise<InsiderTransaction[]>;

  /**
   * Fetch a technical-indicator series (optional)
   */
  fetchTechnicalIndicator?(
    symbol: string,
    indicator: string,
    interval?: string,
  ): Promise<TechnicalIndicator | null>;

  /**
   * Fetch market movers — gainers/losers/most-active (optional)
   */
  fetchMarketMovers?(
    direction: "gainers" | "losers" | "actives",
  ): Promise<MarketMover[]>;

  // ── Crypto namespace ───────────────────────────────────────────────
  /** Fetch a crypto quote (optional) */
  fetchCryptoQuote?(symbol: string): Promise<QuoteData | null>;
  /** Fetch crypto historical prices (optional) */
  fetchCryptoHistorical?(
    symbol: string,
    from: Date,
    to: Date,
  ): Promise<HistoricalPrice[]>;
  /** Fetch ranked crypto markets (optional) */
  fetchCryptoMarkets?(limit?: number): Promise<CryptoMarket[]>;

  // ── Forex namespace ────────────────────────────────────────────────
  /** Fetch a forex rate (optional) */
  fetchForexRate?(from: string, to: string): Promise<ForexRate | null>;
  /** Fetch forex historical prices (optional) */
  fetchForexHistorical?(
    from: string,
    to: string,
    start: Date,
    end: Date,
  ): Promise<HistoricalPrice[]>;

  /**
   * Health check (optional, defaults to simple ping)
   */
  healthCheck?(): Promise<boolean>;
}

/**
 * Response metadata included with all market data responses.
 *
 * `source` is the unambiguous discriminator: `"cache"` when served from the SWR
 * cache, `"provider"` when freshly aggregated. `provider` labels the serving
 * layer (`"cache"` / `"aggregator"`); `servedBy` names the upstream provider
 * that actually produced the data. `cached`/`stale` describe the cache entry's
 * freshness.
 */
export interface ResponseMetadata {
  source: "cache" | "provider";
  provider: string;
  /**
   * The provider that produced the data (e.g. `"yahoo-finance"`). Absent when
   * no provider had data, or for cache entries written before provenance was
   * recorded.
   */
  servedBy?: string;
  cached: boolean;
  stale: boolean;
  retrievedAt: Date;
  latencyMs: number;
  warnings?: string[];
}

/**
 * Market data response wrapper
 */
export interface MarketDataResponse<T> {
  data: T;
  metadata: ResponseMetadata;
}

import type {
  QuoteData,
  DividendData,
  EarningsData,
  EventData,
  RatingData,
  HistoricalPrice,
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
} from "./data.js";

import type { MacroIndicatorData } from "./macro.js";
