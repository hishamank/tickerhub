/**
 * ForexService — the SWR-cached `service.forex.*` namespace.
 */

import type { SwrCache } from "../cache/swr-cache.js";
import { SYSTEM_USER } from "../types/provider.js";
import {
  cachedQuery,
  isoDay,
  type CachedQueryOptions,
} from "./cached-query.js";
import type { ForexAggregator } from "../aggregator/forex-aggregator.js";
import type {
  ForexRate,
  HistoricalPrice,
  MarketDataResponse,
} from "../types/index.js";

export class ForexService {
  constructor(
    private readonly forex: ForexAggregator,
    private readonly cache: SwrCache,
  ) {}

  /** Get a forex rate (SWR-cached). */
  async getRate(
    from: string,
    to: string,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<ForexRate | null>> {
    return cachedQuery(
      this.cache,
      "getForexRate",
      [from.toUpperCase(), to.toUpperCase()],
      () => this.forex.fetchRate(from, to, userId),
      options,
      userId,
    );
  }

  /** Get forex historical prices (SWR-cached). */
  async getHistorical(
    from: string,
    to: string,
    start: Date,
    end: Date,
    userId: string = SYSTEM_USER,
    options?: CachedQueryOptions,
  ): Promise<MarketDataResponse<HistoricalPrice[]>> {
    return cachedQuery(
      this.cache,
      "getForexHistorical",
      [
        `${from.toUpperCase()}/${to.toUpperCase()}`,
        isoDay(start),
        isoDay(end),
      ],
      () => this.forex.fetchHistorical(from, to, start, end, userId),
      options,
      userId,
    );
  }
}
