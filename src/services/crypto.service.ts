/**
 * CryptoService — the SWR-cached `service.crypto.*` namespace.
 */

import type { SwrCache } from "../cache/swr-cache.js";
import { SYSTEM_USER } from "../types/provider.js";
import {
  cachedQuery,
  isoDay,
  type CachedQueryOptions,
} from "./cached-query.js";
import type { CryptoAggregator } from "../aggregator/crypto-aggregator.js";
import type {
  QuoteData,
  HistoricalPrice,
  CryptoMarket,
  MarketDataResponse,
} from "../types/index.js";

export class CryptoService {
  constructor(
    private readonly crypto: CryptoAggregator,
    private readonly cache: SwrCache,
  ) {}

  /** Get a crypto quote (SWR-cached). */
  async getQuote(
    symbol: string,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<QuoteData | null>> {
    return cachedQuery(
      this.cache,
      "getCryptoQuote",
      [symbol.toUpperCase()],
      () => this.crypto.fetchQuote(symbol, userId),
      options,
      userId,
    );
  }

  /** Get crypto historical prices (SWR-cached). */
  async getHistorical(
    symbol: string,
    from: Date,
    to: Date,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<HistoricalPrice[]>> {
    return cachedQuery(
      this.cache,
      "getCryptoHistorical",
      [
        symbol.toUpperCase(),
        isoDay(from),
        isoDay(to),
      ],
      () => this.crypto.fetchHistorical(symbol, from, to, userId),
      options,
      userId,
    );
  }

  /** Get ranked crypto markets (SWR-cached). */
  async getMarkets(
    limit: number = 50,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<CryptoMarket[]>> {
    return cachedQuery(
      this.cache,
      "getCryptoMarkets",
      [String(limit)],
      () => this.crypto.fetchMarkets(limit, userId),
      options,
      userId,
    );
  }
}
