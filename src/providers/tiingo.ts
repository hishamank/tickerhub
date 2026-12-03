/**
 * Tiingo Provider
 *
 * Implements the MarketDataProvider interface for the Tiingo API (end-of-day
 * prices, dividends, and historical data). Requires an API key.
 */

import { ConfigurationError } from "../errors/index.js";
import { describeError } from "../utils/redact.js";
import { BaseProvider } from "./base-provider.js";
import { httpStatusError } from "./provider-utils.js";
import type {
  ProviderContext,
  ProviderDefinition,
} from "./provider-definition.js";
import type { ProviderCredentials } from "../ports/credential-provider.js";
import type {
  QuoteData,
  DividendData,
  HistoricalPrice,
} from "../types/index.js";
import { ProviderError, ProviderErrorCode } from "../types/provider.js";
import {
  QuoteDataSchema,
  DividendDataSchema,
  validateData,
} from "../types/validation.js";


/** Tiingo's binding free-tier quota is hourly: back off for the window. */
const HOURLY_QUOTA_BACKOFF_SECONDS = 3600;

interface TiingoPrice {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  adjClose: number;
  volume: number;
  divCash?: number;
}

export class TiingoProvider extends BaseProvider {
  readonly name = "tiingo";

  private apiKey: string;
  private baseUrl = "https://api.tiingo.com/tiingo/daily";

  constructor(
    credentials: ProviderCredentials | null,
    context?: Partial<ProviderContext>,
  ) {
    super(context);

    const apiKey = credentials?.api_key;
    if (!apiKey) {
      throw new ConfigurationError("Tiingo API key is required");
    }

    this.apiKey = apiKey;
  }

  /**
   * Fetch current stock quote
   */
  async fetchQuote(symbol: string): Promise<QuoteData> {
    this.validateSymbol(symbol);

    try {
      const normalizedSymbol = symbol.toUpperCase();
      const url = `${this.baseUrl}/${normalizedSymbol}/prices?token=${this.apiKey}`;

      const response = await this.http.fetch(url);

      if (!response.ok) {
        throw httpStatusError("Tiingo", response, {
          retryAfterSeconds: HOURLY_QUOTA_BACKOFF_SECONDS,
          symbol: normalizedSymbol,
        });
      }

      const data = (await response.json()) as TiingoPrice[];

      if (!Array.isArray(data) || data.length === 0) {
        throw new ProviderError(
          ProviderErrorCode.SYMBOL_NOT_FOUND,
          `Symbol ${normalizedSymbol} not found`,
          false,
        );
      }

      const latest = data[0]!;

      const quoteData: QuoteData = {
        symbol: normalizedSymbol,
        price: latest.close,
        open: latest.open,
        high: latest.high,
        low: latest.low,
        close: latest.close,
        previousClose: latest.adjClose,
        volume: latest.volume,
        timestamp: new Date(latest.date),
        currency: "USD",
      };

      // Validate the response
      return validateData(
        QuoteDataSchema,
        quoteData,
        `Tiingo quote for ${symbol}`,
      );
    } catch (error) {
      if (error instanceof ProviderError) {
        throw error;
      }
      return this.handleHttpError(error, `fetchQuote(${symbol})`);
    }
  }

  /**
   * Fetch dividend history
   */
  async fetchDividends(
    symbol: string,
    startDate?: Date,
    endDate?: Date,
  ): Promise<DividendData[]> {
    this.validateSymbol(symbol);

    try {
      const normalizedSymbol = symbol.toUpperCase();

      // Format dates as YYYY-MM-DD
      const start =
        startDate || new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
      const end = endDate || new Date();
      const startStr = start.toISOString().split("T")[0];
      const endStr = end.toISOString().split("T")[0];

      const url = `${this.baseUrl}/${normalizedSymbol}/prices?token=${this.apiKey}&startDate=${startStr}&endDate=${endStr}&format=json&resampleFreq=daily`;

      const response = await this.http.fetch(url);

      if (!response.ok) {
        if (response.status === 404) return []; // unknown symbol
        throw httpStatusError("Tiingo", response, {
          retryAfterSeconds: HOURLY_QUOTA_BACKOFF_SECONDS,
        });
      }

      const data = (await response.json()) as TiingoPrice[];

      if (!Array.isArray(data)) {
        return [];
      }

      // Tiingo includes dividend info in the divCash field
      const dividends: DividendData[] = data
        .filter((item: TiingoPrice) => item.divCash && item.divCash > 0)
        .map((item: TiingoPrice) => ({
          exDate: new Date(item.date),
          amount: item.divCash!, // guaranteed by the preceding filter
          currency: "USD",
        }));

      // Validate each dividend
      return dividends.map((div) =>
        validateData(DividendDataSchema, div, `Tiingo dividend for ${symbol}`),
      );
    } catch (error) {
      if (error instanceof ProviderError) {
        throw error;
      }
      return this.handleHttpError(error, `fetchDividends(${symbol})`);
    }
  }

  /**
   * Fetch historical prices
   */
  async fetchHistoricalPrices(
    symbol: string,
    startDate: Date,
    endDate: Date,
  ): Promise<HistoricalPrice[]> {
    this.validateSymbol(symbol);

    try {
      const normalizedSymbol = symbol.toUpperCase();

      // Format dates as YYYY-MM-DD
      const startStr = startDate.toISOString().split("T")[0];
      const endStr = endDate.toISOString().split("T")[0];

      const url = `${this.baseUrl}/${normalizedSymbol}/prices?token=${this.apiKey}&startDate=${startStr}&endDate=${endStr}&format=json&resampleFreq=daily`;

      const response = await this.http.fetch(url);

      if (!response.ok) {
        if (response.status === 404) return []; // unknown symbol
        throw httpStatusError("Tiingo", response, {
          retryAfterSeconds: HOURLY_QUOTA_BACKOFF_SECONDS,
        });
      }

      const data = (await response.json()) as TiingoPrice[];

      if (!Array.isArray(data) || data.length === 0) {
        return [];
      }

      // Transform Tiingo data to HistoricalPrice format
      const prices: HistoricalPrice[] = data.map((item: TiingoPrice) => ({
        date: item.date.split("T")[0]!, // Extract date part
        open: item.open,
        high: item.high,
        low: item.low,
        close: item.close,
        volume: item.volume,
      }));

      return prices;
    } catch (error) {
      if (error instanceof ProviderError) {
        throw error;
      }
      return this.handleHttpError(error, `fetchHistoricalPrices(${symbol})`);
    }
  }

  /**
   * Health check - verify Tiingo API is accessible
   */
  override async healthCheck(): Promise<boolean> {
    try {
      const url = `${this.baseUrl}/AAPL/prices?token=${this.apiKey}`;
      const response = await this.http.fetch(url);
      return response.ok;
    } catch (error) {
      this.logger.error("Health check failed", {
        error: describeError(error, [this.apiKey]),
      });
      return false;
    }
  }
}

/** Free tier: 50 requests/hour, 1000/day. */
export const tiingoDefinition: ProviderDefinition = {
  name: "tiingo",
  requiresKey: true,
  credentialEnv: { apiKey: "TIINGO_API_KEY" },
  rateLimits: { perHour: 50, perDay: 1000 },
  reliabilityScore: 3.5,
  capabilities: [
    "prices",
    "dividends",
  ],
  create: (credentials, context) => new TiingoProvider(credentials, context),
};
