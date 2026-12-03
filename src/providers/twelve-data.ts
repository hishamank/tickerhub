/**
 * Twelve Data Provider
 *
 * Implements the MarketDataProvider interface for the Twelve Data API.
 * Requires API key. Covers stocks, forex, and crypto.
 *
 * Twelve Data uses slash notation for forex (EUR/USD) and crypto (BTC/USD),
 * so symbol validation is relaxed compared to stock-only providers.
 */

import { ConfigurationError } from "../errors/index.js";
import { httpStatusError, validateSymbol } from "./provider-utils.js";
import { BaseProvider } from "./base-provider.js";
import type {
  ProviderContext,
  ProviderDefinition,
} from "./provider-definition.js";
import type { ProviderCredentials } from "../ports/credential-provider.js";
import type {
  QuoteData,
  HistoricalPrice,
} from "../types/index.js";
import { ProviderError } from "../types/provider.js";
import { QuoteDataSchema, validateData } from "../types/validation.js";
import type {
  TwelveDataQuoteResponse,
  TwelveDataErrorResponse,
  TwelveDataTimeSeriesResponse,
} from "./twelve-data-types.js";
import { handleApiError } from "./twelve-data-types.js";


export class TwelveDataProvider extends BaseProvider {
  readonly name = "twelve-data";

  private apiKey: string;
  private baseUrl = "https://api.twelvedata.com";

  constructor(
    credentials: ProviderCredentials | null,
    context?: Partial<ProviderContext>,
  ) {
    super(context);

    const apiKey = credentials?.api_key;
    if (!apiKey) {
      throw new ConfigurationError("Twelve Data API key is required");
    }

    this.apiKey = apiKey;
    this.secrets = [this.apiKey];
  }

  protected override validateSymbol(symbol: string): void {
    // Twelve Data uses slash-delimited pairs; retain the shared length and
    // error handling while allowing that one additional character.
    validateSymbol(symbol, { allowSlash: true });
  }

  async fetchQuote(symbol: string): Promise<QuoteData | null> {
    this.validateSymbol(symbol);

    try {
      const url = `${this.baseUrl}/quote?symbol=${encodeURIComponent(symbol)}&apikey=${this.apiKey}`;

      const response = await this.http.fetch(url);

      if (!response.ok) {
        throw httpStatusError("Twelve Data", response, { symbol });
      }

      const data = (await response.json()) as
        | TwelveDataQuoteResponse
        | TwelveDataErrorResponse;

      if ("status" in data && data.status === "error") {
        this.rejectPayload(data as TwelveDataErrorResponse, symbol);
      }

      const quote = data as TwelveDataQuoteResponse;

      const quoteData: QuoteData = {
        symbol: quote.symbol,
        price: parseFloat(quote.close),
        open: parseFloat(quote.open),
        high: parseFloat(quote.high),
        low: parseFloat(quote.low),
        close: parseFloat(quote.close),
        previousClose: parseFloat(quote.previous_close),
        change: parseFloat(quote.change),
        changePercent: parseFloat(quote.percent_change),
        volume: parseInt(quote.volume, 10) || undefined,
        timestamp: quote.timestamp
          ? new Date(quote.timestamp * 1000)
          : new Date(quote.datetime ?? Date.now()),
        currency: quote.currency || "USD",
      };

      return validateData(
        QuoteDataSchema,
        quoteData,
        `Twelve Data quote for ${symbol}`,
      );
    } catch (error) {
      if (error instanceof ProviderError) {
        throw error;
      }
      return this.handleHttpError(error, `fetchQuote(${symbol})`);
    }
  }

  async fetchHistoricalPrices(
    symbol: string,
    from: Date,
    to: Date,
  ): Promise<HistoricalPrice[]> {
    this.validateSymbol(symbol);

    try {
      const startDate = from.toISOString().split("T")[0];
      const endDate = to.toISOString().split("T")[0];

      const url =
        `${this.baseUrl}/time_series?symbol=${encodeURIComponent(symbol)}` +
        `&interval=1day&start_date=${startDate}&end_date=${endDate}` +
        `&apikey=${this.apiKey}`;

      const response = await this.http.fetch(url);

      if (!response.ok) {
        throw httpStatusError("Twelve Data", response, { symbol });
      }

      const data = (await response.json()) as TwelveDataTimeSeriesResponse;

      if (data.status === "error") {
        this.rejectPayload(data, symbol);
      }

      if (!data.values || !Array.isArray(data.values) || data.values.length === 0) {
        return [];
      }

      // Twelve Data answers newest-first; the domain contract is oldest-first.
      return data.values
        .map((item) => ({
          date: item.datetime,
          open: parseFloat(item.open),
          high: parseFloat(item.high),
          low: parseFloat(item.low),
          close: parseFloat(item.close),
          volume: parseInt(item.volume, 10) || undefined,
        }))
        .sort((a, b) => a.date.localeCompare(b.date));
    } catch (error) {
      if (error instanceof ProviderError) {
        throw error;
      }
      return this.handleHttpError(error, `fetchHistoricalPrices(${symbol})`);
    }
  }

  /** Raise the typed error for a failure reported inside a 200 response. */
  private rejectPayload(
    data: Partial<TwelveDataErrorResponse>,
    symbol: string,
  ): never {
    handleApiError(
      {
        code: data.code ?? 400,
        message: this.redact(data.message ?? "Unknown error"),
        status: "error",
      },
      symbol,
      this.logger,
    );
  }

  override async healthCheck(): Promise<boolean> {
    try {
      const url = `${this.baseUrl}/quote?symbol=AAPL&apikey=${this.apiKey}`;
      const response = await this.http.fetch(url);

      if (!response.ok) return false;

      const data = (await response.json()) as
        | TwelveDataQuoteResponse
        | TwelveDataErrorResponse;

      if ("status" in data && data.status === "error") return false;

      return true;
    } catch (error) {
      this.logger.error("Health check failed", {
        error: this.describeError(error),
      });
      return false;
    }
  }
}

/** Free tier: 8 requests/minute, 800/day. */
export const twelveDataDefinition: ProviderDefinition = {
  name: "twelve-data",
  requiresKey: true,
  credentialEnv: { apiKey: "TWELVE_DATA_API_KEY" },
  rateLimits: { perMinute: 8, perDay: 800 },
  reliabilityScore: 3.5,
  capabilities: [
    "prices",
  ],
  create: (credentials, context) => new TwelveDataProvider(credentials, context),
};
