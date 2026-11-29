/**
 * CryptoAggregator — the crypto asset-class namespace.
 *
 * Shares the ProviderQueryEngine with the equity aggregator (same
 * selection/fallback/rate-limit machinery) but exposes only crypto data types.
 */

import type {
  QuoteData,
  HistoricalPrice,
  CryptoMarket,
} from "../types/index.js";
import { SYSTEM_USER } from "../types/provider.js";
import {
  capability,
  type ProviderQueryEngine,
  type QueryResult,
} from "./provider-query-engine.js";

export class CryptoAggregator {
  constructor(private readonly engine: ProviderQueryEngine) {}

  fetchQuote(
    symbol: string,
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<QuoteData | null>> {
    return this.engine.query(
      "crypto_quote",
      userId,
      capability("fetchCryptoQuote", symbol),
    );
  }

  fetchHistorical(
    symbol: string,
    from: Date,
    to: Date,
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<HistoricalPrice[]>> {
    return this.engine.queryList(
      "crypto_historical",
      userId,
      capability("fetchCryptoHistorical", symbol, from, to),
    );
  }

  fetchMarkets(
    limit: number = 50,
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<CryptoMarket[]>> {
    return this.engine.queryList(
      "crypto_markets",
      userId,
      capability("fetchCryptoMarkets", limit),
    );
  }
}
