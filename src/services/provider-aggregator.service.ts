/**
 * Provider Aggregator Service
 *
 * The public facade: one SWR-cached method per data type. Each method names
 * its cache key and delegates to the aggregator; `cachedQuery` applies the
 * operation's TTL policy and carries provenance into the response metadata.
 * The aggregator and SWR cache are injected (see `createAggregator`).
 */

import type { SwrCache } from "../cache/swr-cache.js";
import type { SmartAggregator } from "../aggregator/smart-aggregator.js";
import type { ProviderHealthSummary } from "../aggregator/provider-executor.js";
import { SYSTEM_USER } from "../types/provider.js";
import { mapWithConcurrency } from "../utils/concurrency.js";
import {
  cachedQuery,
  isoDay,
  type CachedQueryOptions,
} from "./cached-query.js";
import { CryptoService } from "./crypto.service.js";
import { ForexService } from "./forex.service.js";

/** Quotes fetched in parallel by `getBatchQuotes`. */
const BATCH_CONCURRENCY = 10;
import type {
  QuoteData,
  DividendData,
  EarningsData,
  RatingData,
  EventData,
  HistoricalPrice,
  OptionChain,
  CompanyProfile,
  NewsArticle,
  IpoEvent,
  SymbolSearchResult,
  InsiderTransaction,
  TechnicalIndicator,
  MarketMover,
  MacroIndicatorData,
  MarketDataResponse,
} from "../types/index.js";

export class ProviderAggregatorService {
  /** Crypto asset-class namespace (`service.crypto.*`). */
  readonly crypto: CryptoService;
  /** Forex asset-class namespace (`service.forex.*`). */
  readonly forex: ForexService;

  constructor(
    private readonly aggregator: SmartAggregator,
    private readonly cache: SwrCache,
  ) {
    this.crypto = new CryptoService(aggregator.crypto, cache);
    this.forex = new ForexService(aggregator.forex, cache);
  }

  /** Get quote for a symbol (SWR-cached). */
  async getQuote(
    symbol: string,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<QuoteData | null>> {
    return cachedQuery(
      this.cache,
      "getQuote",
      [symbol.toUpperCase()],
      () => this.aggregator.fetchQuote(symbol, userId),
      options,
      userId,
    );
  }

  /** Get quotes for multiple symbols (SWR-cached per symbol). */
  async getBatchQuotes(
    symbols: string[],
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<Map<string, MarketDataResponse<QuoteData>>> {
    const results = new Map<string, MarketDataResponse<QuoteData>>();

    await mapWithConcurrency(symbols, BATCH_CONCURRENCY, async (symbol) => {
      const response = await this.getQuote(symbol, userId, options);
      if (response.data) {
        results.set(
          symbol.toUpperCase(),
          response as MarketDataResponse<QuoteData>,
        );
      }
    });

    return results;
  }

  /** Get dividends for a symbol (SWR-cached). */
  async getDividends(
    symbol: string,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions & { limit?: number },
  ): Promise<MarketDataResponse<DividendData[]>> {
    const limit = options?.limit ?? 20;

    return cachedQuery(
      this.cache,
      "getDividends",
      [symbol.toUpperCase(), { limit }],
      () => this.aggregator.fetchDividends(symbol, userId, limit),
      options,
      userId,
    );
  }

  /** Get earnings for a symbol (SWR-cached). */
  async getEarnings(
    symbol: string,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<EarningsData[]>> {
    return cachedQuery(
      this.cache,
      "getEarnings",
      [symbol.toUpperCase()],
      () => this.aggregator.fetchEarnings(symbol, userId),
      options,
      userId,
    );
  }

  /** Get analyst ratings for a symbol (SWR-cached). */
  async getRatings(
    symbol: string,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<RatingData | null>> {
    return cachedQuery(
      this.cache,
      "getRatings",
      [symbol.toUpperCase()],
      () => this.aggregator.fetchRatings(symbol, userId),
      options,
      userId,
    );
  }

  /** Get corporate events for a symbol (SWR-cached). */
  async getEvents(
    symbol: string,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<EventData[]>> {
    return cachedQuery(
      this.cache,
      "getEvents",
      [symbol.toUpperCase()],
      () => this.aggregator.fetchEvents(symbol, userId),
      options,
      userId,
    );
  }

  /** Get historical prices (SWR-cached). */
  async getHistoricalPrices(
    symbol: string,
    userId: string = SYSTEM_USER,
    from: Date,
    to: Date,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<HistoricalPrice[]>> {
    return cachedQuery(
      this.cache,
      "getHistoricalPrices",
      [symbol.toUpperCase(), isoDay(from), isoDay(to)],
      () => this.aggregator.fetchHistoricalPrices(symbol, userId, from, to),
      options,
      userId,
    );
  }

  /** Get macroeconomic indicator data (SWR-cached). */
  async getMacroIndicator(
    indicator: string,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<MacroIndicatorData | null>> {
    return cachedQuery(
      this.cache,
      "getMacroIndicator",
      [indicator.toUpperCase()],
      () => this.aggregator.fetchMacroIndicator(indicator, userId),
      options,
      userId,
    );
  }

  /** Get company profile / fundamentals (SWR-cached). */
  async getCompanyProfile(
    symbol: string,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<CompanyProfile | null>> {
    return cachedQuery(
      this.cache,
      "getCompanyProfile",
      [symbol.toUpperCase()],
      () => this.aggregator.fetchProfile(symbol, userId),
      options,
      userId,
    );
  }

  /** Get option chain for an underlying and expiration date (SWR-cached). */
  async getOptionChain(
    symbol: string,
    expirationDate: Date,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<OptionChain | null>> {
    return cachedQuery(
      this.cache,
      "getOptionChain",
      [symbol.toUpperCase(), isoDay(expirationDate)],
      () => this.aggregator.fetchOptionChain(symbol, userId, expirationDate),
      options,
      userId,
    );
  }

  /** Get recent company news (SWR-cached). */
  async getNews(
    symbol: string,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<NewsArticle[]>> {
    return cachedQuery(
      this.cache,
      "getNews",
      [symbol.toUpperCase()],
      () => this.aggregator.fetchNews(symbol, userId),
      options,
      userId,
    );
  }

  /** Get the IPO calendar (SWR-cached). */
  async getIpoCalendar(
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<IpoEvent[]>> {
    return cachedQuery(
      this.cache,
      "getIpoCalendar",
      ["ALL"],
      () => this.aggregator.fetchIpoCalendar(userId),
      options,
      userId,
    );
  }

  /** Search for matching symbols (SWR-cached). */
  async searchSymbols(
    query: string,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<SymbolSearchResult[]>> {
    return cachedQuery(
      this.cache,
      "searchSymbols",
      [query.toLowerCase()],
      () => this.aggregator.searchSymbols(query, userId),
      options,
      userId,
    );
  }

  /** Get insider transactions for a symbol (SWR-cached). */
  async getInsiderTransactions(
    symbol: string,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<InsiderTransaction[]>> {
    return cachedQuery(
      this.cache,
      "getInsiderTransactions",
      [symbol.toUpperCase()],
      () => this.aggregator.fetchInsiderTransactions(symbol, userId),
      options,
      userId,
    );
  }

  /** Get a technical-indicator series for a symbol (SWR-cached). */
  async getTechnicalIndicator(
    symbol: string,
    indicator: string,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions & { interval?: string },
  ): Promise<MarketDataResponse<TechnicalIndicator | null>> {
    const interval = options?.interval ?? "daily";
    return cachedQuery(
      this.cache,
      "getTechnicalIndicator",
      [symbol.toUpperCase(), indicator.toLowerCase(), interval],
      () =>
        this.aggregator.fetchTechnicalIndicator(
          symbol,
          indicator,
          userId,
          interval,
        ),
      options,
      userId,
    );
  }

  /** Get market movers — gainers/losers/most-active (SWR-cached). */
  async getMarketMovers(
    direction: "gainers" | "losers" | "actives",
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<MarketMover[]>> {
    return cachedQuery(
      this.cache,
      "getMarketMovers",
      [direction],
      () => this.aggregator.fetchMarketMovers(direction, userId),
      options,
      userId,
    );
  }

  /** Invalidate all cache for a symbol. */
  async invalidateSymbol(symbol: string): Promise<void> {
    await this.cache.invalidateSymbol(symbol);
  }

  /** Invalidate cache for a specific operation. */
  async invalidateOperation(operation: string, symbol?: string): Promise<void> {
    const pattern = symbol ? `${operation}:${symbol.toUpperCase()}` : operation;
    await this.cache.invalidate(pattern);
  }

  /** Get provider health status. */
  getProviderHealth(providerId: string): ProviderHealthSummary {
    return this.aggregator.getProviderHealth(providerId);
  }

  /** Get all registered providers. */
  async getRegisteredProviders(): Promise<string[]> {
    return this.aggregator.getRegisteredProviders();
  }

  /** Reset rate limits (call at the start of a worker run). */
  resetRateLimits(): void {
    this.aggregator.resetRateLimits();
  }
}
