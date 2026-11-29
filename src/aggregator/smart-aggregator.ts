/**
 * Smart Aggregator — the equity routing policy over the shared query engine.
 *
 * Each method names a data type, the provider capability that serves it, and
 * the equity-specific policy around it (ADR fallback, currency enrichment). The
 * generic selection/fallback loop lives in ProviderQueryEngine; per-call
 * resilience (circuit breaker, health, rate limits) lives in ProviderExecutor.
 *
 * Methods resolve to a `QueryResult`: the data plus which provider served it
 * and whether any provider answered. They do not reject on provider failures.
 */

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
  MacroIndicatorData,
} from "../types/index.js";
import { SYSTEM_USER } from "../types/provider.js";
import type { Logger } from "../ports/logger.js";
import { silentLogger } from "../logging/index.js";
import type { ProviderRegistry } from "../config/provider-registry.js";
import type {
  ProviderExecutor,
  ProviderHealthSummary,
} from "./provider-executor.js";
import {
  capability,
  type ProviderQueryEngine,
  type QueryResult,
} from "./provider-query-engine.js";
import { CryptoAggregator } from "./crypto-aggregator.js";
import { ForexAggregator } from "./forex-aggregator.js";
import { enrichWithCurrencyInfo, withAdrFallback } from "./adr-fallback.js";

export interface SmartAggregatorDeps {
  engine: ProviderQueryEngine;
  executor: ProviderExecutor;
  registry: ProviderRegistry;
  logger?: Logger;
}

export class SmartAggregator {
  private readonly engine: ProviderQueryEngine;
  private readonly executor: ProviderExecutor;
  private readonly registry: ProviderRegistry;
  private readonly logger: Logger;

  /** Crypto asset-class namespace (shares the query engine). */
  readonly crypto: CryptoAggregator;
  /** Forex asset-class namespace (shares the query engine). */
  readonly forex: ForexAggregator;

  constructor(deps: SmartAggregatorDeps) {
    this.engine = deps.engine;
    this.executor = deps.executor;
    this.registry = deps.registry;
    this.logger = deps.logger ?? silentLogger;
    this.crypto = new CryptoAggregator(this.engine);
    this.forex = new ForexAggregator(this.engine);
  }

  /** Equity quote. Crypto routes through `crypto.fetchQuote`. */
  async fetchQuote(
    symbol: string,
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<QuoteData | null>> {
    const result = await withAdrFallback(
      symbol,
      (s) => this.engine.query("prices", userId, capability("fetchQuote", s)),
      this.logger,
    );
    return result.data
      ? { ...result, data: enrichWithCurrencyInfo(result.data, symbol) }
      : result;
  }

  async fetchDividends(
    symbol: string,
    userId: string = SYSTEM_USER,
    limit?: number,
  ): Promise<QueryResult<DividendData[]>> {
    const result = await withAdrFallback(
      symbol,
      (s) =>
        this.engine.queryList(
          "dividends",
          userId,
          capability("fetchDividends", s),
        ),
      this.logger,
    );
    return limit ? { ...result, data: result.data.slice(0, limit) } : result;
  }

  fetchEarnings(
    symbol: string,
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<EarningsData[]>> {
    return withAdrFallback(
      symbol,
      (s) =>
        this.engine.queryList(
          "earnings",
          userId,
          capability("fetchEarnings", s),
        ),
      this.logger,
    );
  }

  fetchRatings(
    symbol: string,
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<RatingData | null>> {
    return withAdrFallback(
      symbol,
      (s) =>
        this.engine.query("ratings", userId, capability("fetchRatings", s)),
      this.logger,
    );
  }

  fetchEvents(
    symbol: string,
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<EventData[]>> {
    return withAdrFallback(
      symbol,
      (s) =>
        this.engine.queryList("events", userId, capability("fetchEvents", s)),
      this.logger,
    );
  }

  fetchHistoricalPrices(
    symbol: string,
    userId: string = SYSTEM_USER,
    from: Date,
    to: Date,
  ): Promise<QueryResult<HistoricalPrice[]>> {
    return withAdrFallback(
      symbol,
      (s) =>
        this.engine.queryList(
          "prices",
          userId,
          capability("fetchHistoricalPrices", s, from, to),
        ),
      this.logger,
    );
  }

  fetchOptionChain(
    symbol: string,
    userId: string = SYSTEM_USER,
    expirationDate: Date,
  ): Promise<QueryResult<OptionChain | null>> {
    return this.engine.query(
      "options",
      userId,
      capability("fetchOptionChain", symbol, expirationDate),
    );
  }

  fetchProfile(
    symbol: string,
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<CompanyProfile | null>> {
    return withAdrFallback(
      symbol,
      (s) =>
        this.engine.query("profile", userId, capability("fetchProfile", s)),
      this.logger,
    );
  }

  fetchNews(
    symbol: string,
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<NewsArticle[]>> {
    return this.engine.queryList(
      "news",
      userId,
      capability("fetchNews", symbol),
    );
  }

  fetchIpoCalendar(
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<IpoEvent[]>> {
    return this.engine.queryList("ipo", userId, capability("fetchIpoCalendar"));
  }

  searchSymbols(
    query: string,
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<SymbolSearchResult[]>> {
    return this.engine.queryList(
      "search",
      userId,
      capability("searchSymbols", query),
    );
  }

  fetchInsiderTransactions(
    symbol: string,
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<InsiderTransaction[]>> {
    return this.engine.queryList(
      "insider",
      userId,
      capability("fetchInsiderTransactions", symbol),
    );
  }

  fetchTechnicalIndicator(
    symbol: string,
    indicator: string,
    userId: string = SYSTEM_USER,
    interval?: string,
  ): Promise<QueryResult<TechnicalIndicator | null>> {
    return this.engine.query(
      "technicals",
      userId,
      capability("fetchTechnicalIndicator", symbol, indicator, interval),
    );
  }

  fetchMarketMovers(
    direction: "gainers" | "losers" | "actives",
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<MarketMover[]>> {
    return this.engine.queryList(
      "movers",
      userId,
      capability("fetchMarketMovers", direction),
    );
  }

  /** Macroeconomic indicator series, by indicator code. */
  fetchMacroIndicator(
    indicator: string,
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<MacroIndicatorData | null>> {
    return this.engine.query(
      "macro",
      userId,
      capability("fetchMacroIndicator", indicator),
    );
  }

  getProviderHealth(providerName: string): ProviderHealthSummary {
    return this.executor.getProviderHealth(providerName);
  }

  getRegisteredProviders(): Promise<string[]> {
    return this.registry.getEnabledProviders();
  }

  resetRateLimits(): void {
    this.executor.resetRateLimits();
  }
}
