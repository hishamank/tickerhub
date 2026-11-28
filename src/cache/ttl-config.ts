/**
 * TTL Configuration
 *
 * Default freshness policy per service operation.
 *
 * Philosophy:
 * - Quotes: short TTL, real-time data
 * - Dividends/Earnings: long TTL, infrequent changes
 * - Historical: very long TTL, immutable data
 *
 * Override per aggregator with `createAggregator({ ttl })` (or the `ttl`
 * option of `SwrCache`); these defaults are never mutated.
 */

import type { TTLConfig } from "../types/cache.js";

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Real-time data: 1 min fresh, 5 min max. */
const REALTIME: TTLConfig = { staleAfter: MINUTE, maxAge: 5 * MINUTE };
/** Intraday aggregates: 5 min fresh, 15 min max. */
const INTRADAY: TTLConfig = { staleAfter: 5 * MINUTE, maxAge: 15 * MINUTE };
/** Changes at most daily: 1 hour fresh, 24 hours max. */
const DAILY: TTLConfig = { staleAfter: HOUR, maxAge: DAY };
/** Effectively immutable: 24 hours fresh, 7 days max. */
const STATIC: TTLConfig = { staleAfter: DAY, maxAge: 7 * DAY };

export const TTL_CONFIG = {
  getQuote: REALTIME,
  getDividends: DAILY,
  getEarnings: DAILY,
  getRatings: DAILY,
  getEvents: DAILY,
  getHistoricalPrices: STATIC,
  // Options: delayed, but more dynamic than dividends.
  getOptionChain: { staleAfter: 15 * MINUTE, maxAge: HOUR },
  getCompanyProfile: STATIC,
  getMacroIndicator: DAILY,
  getNews: { staleAfter: 10 * MINUTE, maxAge: HOUR },
  getIpoCalendar: DAILY,
  searchSymbols: STATIC,
  getInsiderTransactions: DAILY,
  getTechnicalIndicator: DAILY,
  getMarketMovers: INTRADAY,
  getCryptoQuote: REALTIME,
  getCryptoHistorical: STATIC,
  getCryptoMarkets: INTRADAY,
  getForexRate: REALTIME,
  getForexHistorical: STATIC,
} as const satisfies Record<string, TTLConfig>;

/** A service operation with a dedicated TTL policy. */
export type OperationName = keyof typeof TTL_CONFIG;

/** Per-operation TTL overrides; unspecified fields keep their defaults. */
export type TtlOverrides = Partial<Record<OperationName, Partial<TTLConfig>>> &
  Record<string, Partial<TTLConfig> | undefined>;

/** Policy for operations without a dedicated entry: 5 min fresh, 1 hour max. */
export const DEFAULT_TTL: TTLConfig = { staleAfter: 5 * MINUTE, maxAge: HOUR };

/** TTL policy for an operation, with optional overrides applied. */
export function getTTL(
  operation: string,
  overrides?: TtlOverrides,
): TTLConfig {
  const defaults =
    (TTL_CONFIG as Record<string, TTLConfig>)[operation] ?? DEFAULT_TTL;
  return { ...defaults, ...overrides?.[operation] };
}
