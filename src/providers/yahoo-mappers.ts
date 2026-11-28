/**
 * Pure transforms from yahoo-finance2 shapes to domain types.
 */

import { ProviderError, ProviderErrorCode } from "../types/provider.js";
import type {
  QuoteData,
  DividendData,
  EventData,
  HistoricalPrice,
  CompanyProfile,
} from "../types/index.js";

/** Drop `undefined`/null/empty values so optional fields stay absent. */
function clean<T extends Record<string, unknown>>(obj: T): T {
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (v === undefined || v === null || v === "") delete obj[k];
  }
  return obj;
}

/** A row from yahoo-finance2 `historical()` (fields vary by `events` option). */
export interface YahooHistoricalRow {
  date: Date;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  adjClose?: number;
  dividends?: number;
  split?: string;
}

/** The subset of a yahoo-finance2 `quote()` result that we map. */
export interface YahooQuoteLike {
  regularMarketPrice?: number;
  regularMarketOpen?: number;
  regularMarketDayHigh?: number;
  regularMarketDayLow?: number;
  regularMarketPreviousClose?: number;
  regularMarketChange?: number;
  regularMarketChangePercent?: number;
  regularMarketVolume?: number;
  regularMarketTime?: Date | number;
  currency?: string;
  preMarketPrice?: number;
  preMarketChange?: number;
  preMarketChangePercent?: number;
  postMarketPrice?: number;
  postMarketChange?: number;
  postMarketChangePercent?: number;
  marketState?: string;
}

/** Parse a Yahoo timestamp (Date or epoch seconds) to a Date. */
export function parseTimestamp(timestamp: Date | number | undefined): Date {
  if (timestamp instanceof Date) return timestamp;
  if (typeof timestamp === "number") return new Date(timestamp * 1000);
  return new Date();
}

export function mapQuote(quote: YahooQuoteLike, symbol: string): QuoteData {
  return {
    symbol,
    price: quote.regularMarketPrice!,
    ...(quote.regularMarketOpen !== undefined && {
      open: quote.regularMarketOpen,
    }),
    ...(quote.regularMarketDayHigh !== undefined && {
      high: quote.regularMarketDayHigh,
    }),
    ...(quote.regularMarketDayLow !== undefined && {
      low: quote.regularMarketDayLow,
    }),
    ...(quote.regularMarketPreviousClose !== undefined && {
      close: quote.regularMarketPreviousClose,
      previousClose: quote.regularMarketPreviousClose,
    }),
    ...(quote.regularMarketChange !== undefined && {
      change: quote.regularMarketChange,
    }),
    ...(quote.regularMarketChangePercent !== undefined && {
      changePercent: quote.regularMarketChangePercent,
    }),
    ...(quote.regularMarketVolume !== undefined && {
      volume: quote.regularMarketVolume,
    }),
    timestamp: parseTimestamp(quote.regularMarketTime),
    currency: quote.currency || "USD",
    ...(quote.preMarketPrice !== undefined && {
      preMarketPrice: quote.preMarketPrice,
    }),
    ...(quote.preMarketChange !== undefined && {
      preMarketChange: quote.preMarketChange,
    }),
    ...(quote.preMarketChangePercent !== undefined && {
      preMarketChangePercent: quote.preMarketChangePercent,
    }),
    ...(quote.postMarketPrice !== undefined && {
      postMarketPrice: quote.postMarketPrice,
    }),
    ...(quote.postMarketChange !== undefined && {
      postMarketChange: quote.postMarketChange,
    }),
    ...(quote.postMarketChangePercent !== undefined && {
      postMarketChangePercent: quote.postMarketChangePercent,
    }),
    ...(quote.marketState !== undefined && { marketState: quote.marketState }),
  };
}

export function mapDividends(rows: YahooHistoricalRow[]): DividendData[] {
  return rows
    .filter((item) => item.dividends !== undefined)
    .map((item) => ({
      exDate: new Date(item.date),
      amount: item.dividends!,
      currency: "USD",
    }));
}

export function mapSplitEvents(rows: YahooHistoricalRow[]): EventData[] {
  return rows
    .filter((item) => item.split !== undefined)
    .map((item) => {
      const [numerator = 0, denominator = 1] = item
        .split!.split(":")
        .map((n) => parseFloat(n));
      return {
        type: numerator > denominator ? "split" : "reverse_split",
        date: new Date(item.date),
        description: `${item.split} stock split`,
        details: { ratio: item.split },
      };
    });
}

export function mapHistorical(rows: YahooHistoricalRow[]): HistoricalPrice[] {
  return rows.map((item) => ({
    date: item.date.toISOString().split("T")[0]!,
    open: item.open,
    high: item.high,
    low: item.low,
    close: item.close,
    volume: item.volume,
  }));
}

/** The subset of a yahoo-finance2 `quoteSummary()` result we map for profiles. */
export interface YahooProfileLike {
  assetProfile?: {
    longBusinessSummary?: string;
    sector?: string;
    industry?: string;
    website?: string;
    country?: string;
    city?: string;
    state?: string;
    address1?: string;
    fullTimeEmployees?: number;
    phone?: string;
    companyOfficers?: Array<{ name?: string; title?: string }>;
  };
  price?: {
    longName?: string;
    shortName?: string;
    exchangeName?: string;
    currency?: string;
    marketCap?: number;
  };
  defaultKeyStatistics?: { sharesOutstanding?: number };
}

export function mapYahooProfile(
  r: YahooProfileLike,
  symbol: string,
): CompanyProfile {
  const ap = r.assetProfile;
  const pr = r.price;
  const ceo = ap?.companyOfficers?.find((o) =>
    /chief executive|ceo/i.test(o.title ?? ""),
  )?.name;
  const address = [ap?.address1, ap?.city, ap?.state, ap?.country]
    .filter(Boolean)
    .join(", ");
  return clean({
    symbol: symbol.toUpperCase(),
    name: pr?.longName ?? pr?.shortName,
    description: ap?.longBusinessSummary,
    exchange: pr?.exchangeName,
    currency: pr?.currency,
    country: ap?.country,
    sector: ap?.sector,
    industry: ap?.industry,
    website: ap?.website,
    employees: ap?.fullTimeEmployees,
    phone: ap?.phone,
    address: address || undefined,
    ceo,
    marketCap: pr?.marketCap,
    sharesOutstanding: r.defaultKeyStatistics?.sharesOutstanding,
  }) as CompanyProfile;
}

/** Messages Yahoo uses when it simply has nothing for the symbol. */
const YAHOO_NO_DATA =
  /quote not found|no data found|symbol may be delisted|no fundamentals data/i;

/**
 * Classify an error thrown by the `yahoo-finance2` SDK, or return undefined if
 * it is not one this mapping recognizes.
 *
 * The SDK surfaces Yahoo's own "no such symbol" answers as plain `Error`s
 * carrying Yahoo's description, and non-2xx responses as an `HTTPError` whose
 * `code` is the HTTP status. Without this, an unknown ticker would look like
 * Yahoo being down.
 */
export function classifyYahooError(error: unknown): ProviderError | undefined {
  if (!(error instanceof Error) || error instanceof ProviderError) {
    return undefined;
  }
  const status = (error as { code?: unknown }).code;

  if (status === 429 || /too many requests/i.test(error.message)) {
    return new ProviderError(
      ProviderErrorCode.RATE_LIMIT_EXCEEDED,
      "Yahoo Finance rate limit exceeded",
      true,
      60,
    );
  }
  if (status === 404 || YAHOO_NO_DATA.test(error.message)) {
    return new ProviderError(
      ProviderErrorCode.SYMBOL_NOT_FOUND,
      `Yahoo Finance has no data: ${error.message}`,
      false,
    );
  }
  if (status === 400 || error.name === "BadRequestError") {
    return new ProviderError(
      ProviderErrorCode.INVALID_REQUEST,
      `Yahoo Finance rejected the request: ${error.message}`,
      false,
    );
  }
  return undefined;
}
