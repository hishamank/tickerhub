/**
 * ForexAggregator — the forex asset-class namespace.
 *
 * Shares the ProviderQueryEngine with the equity aggregator but exposes only
 * forex data types.
 */

import type { ForexRate, HistoricalPrice } from "../types/index.js";
import { SYSTEM_USER } from "../types/provider.js";
import {
  capability,
  type ProviderQueryEngine,
  type QueryResult,
} from "./provider-query-engine.js";

export class ForexAggregator {
  constructor(private readonly engine: ProviderQueryEngine) {}

  fetchRate(
    from: string,
    to: string,
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<ForexRate | null>> {
    return this.engine.query(
      "forex_rate",
      userId,
      capability("fetchForexRate", from, to),
    );
  }

  fetchHistorical(
    from: string,
    to: string,
    start: Date,
    end: Date,
    userId: string = SYSTEM_USER,
  ): Promise<QueryResult<HistoricalPrice[]>> {
    return this.engine.queryList(
      "forex_historical",
      userId,
      capability("fetchForexHistorical", from, to, start, end),
    );
  }
}
