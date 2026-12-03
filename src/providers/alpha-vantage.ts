/**
 * Alpha Vantage Provider
 *
 * Implements the MarketDataProvider interface for Alpha Vantage API.
 * Requires API key.
 *
 * Dividends and corporate events are not implemented: the free tier has no
 * endpoint for either (dividends need the premium TIME_SERIES_DAILY_ADJUSTED).
 */

import { ConfigurationError } from "../errors/index.js";
import { BaseProvider } from "./base-provider.js";
import { httpStatusError } from "./provider-utils.js";
import type {
  ProviderContext,
  ProviderDefinition,
} from "./provider-definition.js";
import type { ProviderCredentials } from "../ports/credential-provider.js";
import type {
  QuoteData,
  EarningsData,
  TechnicalIndicator,
  ForexRate,
  HistoricalPrice,
} from "../types/index.js";
import { ProviderError, ProviderErrorCode } from "../types/provider.js";
import {
  QuoteDataSchema,
  EarningsDataSchema,
  validateData,
} from "../types/validation.js";
import type {
  AlphaVantageQuoteResponse,
  AlphaVantageEarningsResponse,
  AlphaVantageEarningsItem,
} from "./alpha-vantage-types.js";
import {
  avTechnicalIndicator,
  avForexRate,
  avForexHistorical,
  type AvGet,
} from "./alpha-vantage-extra.js";


/** How long to back off: the free tier binds per minute and per day. */
const MINUTE_BACKOFF_SECONDS = 60;
const DAILY_BACKOFF_SECONDS = 3600;

/**
 * Alpha Vantage answers 200 even when it refuses the call, putting the reason
 * in a `Note` / `Information` / `Error Message` field. Left unchecked, a
 * throttled call looks like "no data for this symbol".
 */
function throwIfRejected(payload: unknown): void {
  if (payload === null || typeof payload !== "object") return;
  const { Note, Information, "Error Message": errorMessage } =
    payload as Record<string, unknown>;

  const notice = [Note, Information].find((v) => typeof v === "string");
  if (typeof notice === "string") {
    if (/premium/i.test(notice)) {
      throw new ProviderError(
        ProviderErrorCode.AUTHENTICATION_FAILED,
        "Alpha Vantage: this endpoint requires a premium plan",
        false,
      );
    }
    throw new ProviderError(
      ProviderErrorCode.RATE_LIMIT_EXCEEDED,
      "Alpha Vantage rate limit exceeded",
      true,
      /per day|daily/i.test(notice)
        ? DAILY_BACKOFF_SECONDS
        : MINUTE_BACKOFF_SECONDS,
    );
  }
  if (typeof errorMessage === "string") {
    throw new ProviderError(
      ProviderErrorCode.INVALID_REQUEST,
      "Alpha Vantage rejected the request as invalid",
      false,
    );
  }
}

export class AlphaVantageProvider extends BaseProvider {
  readonly name = "alpha-vantage";

  private apiKey: string;
  private baseUrl = "https://www.alphavantage.co/query";

  /**
   * The one way this provider calls Alpha Vantage: adds the key, maps HTTP
   * statuses, and — because Alpha Vantage reports throttling and plan limits
   * inside a 200 response — inspects the payload before returning it.
   */
  private readonly getter: AvGet = async <T,>(
    params: Record<string, string>,
  ): Promise<T> => {
    const qs = new URLSearchParams({
      ...params,
      apikey: this.apiKey,
    }).toString();
    try {
      const response = await this.http.fetch(`${this.baseUrl}?${qs}`);
      if (!response.ok) throw httpStatusError("Alpha Vantage", response);

      const payload = (await response.json()) as T;
      throwIfRejected(payload);
      return payload;
    } catch (error) {
      return this.handleHttpError(error, `Alpha Vantage ${params.function}`);
    }
  };

  constructor(
    credentials: ProviderCredentials | null,
    context?: Partial<ProviderContext>,
  ) {
    super(context);

    const apiKey = credentials?.api_key;
    if (!apiKey) {
      throw new ConfigurationError("Alpha Vantage API key is required");
    }

    this.apiKey = apiKey;
    this.secrets = [this.apiKey];
  }

  /**
   * Fetch current stock quote
   */
  async fetchQuote(symbol: string): Promise<QuoteData> {
    this.validateSymbol(symbol);

    try {
      const normalizedSymbol = symbol.toUpperCase();
      const data = await this.getter<AlphaVantageQuoteResponse>({
        function: "GLOBAL_QUOTE",
        symbol: normalizedSymbol,
      });

      const quote = data["Global Quote"];
      if (!quote || Object.keys(quote).length === 0) {
        throw new ProviderError(
          ProviderErrorCode.SYMBOL_NOT_FOUND,
          `Symbol ${normalizedSymbol} not found`,
          false,
        );
      }

      const quoteData: QuoteData = {
        symbol: normalizedSymbol,
        price: parseFloat(quote["05. price"]),
        open: parseFloat(quote["02. open"]),
        high: parseFloat(quote["03. high"]),
        low: parseFloat(quote["04. low"]),
        previousClose: parseFloat(quote["08. previous close"]),
        change: parseFloat(quote["09. change"]),
        changePercent: parseFloat(quote["10. change percent"].replace("%", "")),
        volume: parseInt(quote["06. volume"]),
        timestamp: new Date(quote["07. latest trading day"]),
        currency: "USD",
      };

      // Validate the response
      return validateData(
        QuoteDataSchema,
        quoteData,
        `Alpha Vantage quote for ${symbol}`,
      );
    } catch (error) {
      if (error instanceof ProviderError) {
        throw error;
      }
      return this.handleHttpError(error, `fetchQuote(${symbol})`);
    }
  }

  /**
   * Fetch earnings data
   */
  async fetchEarnings(symbol: string): Promise<EarningsData[]> {
    this.validateSymbol(symbol);

    try {
      const normalizedSymbol = symbol.toUpperCase();
      const data = await this.getter<AlphaVantageEarningsResponse>({
        function: "EARNINGS",
        symbol: normalizedSymbol,
      });

      if (!data.quarterlyEarnings || !Array.isArray(data.quarterlyEarnings)) {
        return []; // No earnings found
      }

      // Transform Alpha Vantage earnings data
      const earnings: EarningsData[] = data.quarterlyEarnings.map(
        (item: AlphaVantageEarningsItem) => {
          const date = new Date(item.reportedDate || item.fiscalDateEnding);
          const fiscalYear = parseInt(item.fiscalDateEnding.split("-")[0]!);

          // Extract quarter number from fiscalDateEnding (YYYY-MM-DD)
          const month = parseInt(item.fiscalDateEnding.split("-")[1]!);
          const quarter = Math.ceil(month / 3);

          return {
            date,
            fiscalQuarter: `Q${quarter}`,
            fiscalYear,
            ...(item.estimatedEPS !== "None" &&
              item.estimatedEPS !== null && {
                estimate: parseFloat(item.estimatedEPS),
              }),
            ...(item.reportedEPS !== "None" &&
              item.reportedEPS !== null && {
                actual: parseFloat(item.reportedEPS),
              }),
            ...(item.surprise !== "None" &&
              item.surprise !== null && {
                surprise: parseFloat(item.surprise),
              }),
            ...(item.surprisePercentage !== "None" &&
              item.surprisePercentage !== null && {
                surprisePercent: parseFloat(item.surprisePercentage),
              }),
          };
        },
      );

      // Validate each earning
      return earnings.map((earning) =>
        validateData(
          EarningsDataSchema,
          earning,
          `Alpha Vantage earnings for ${symbol}`,
        ),
      );
    } catch (error) {
      if (error instanceof ProviderError) {
        throw error;
      }
      return this.handleHttpError(error, `fetchEarnings(${symbol})`);
    }
  }

  fetchTechnicalIndicator(
    symbol: string,
    indicator: string,
    interval?: string,
  ): Promise<TechnicalIndicator | null> {
    this.validateSymbol(symbol);
    return avTechnicalIndicator(this.getter, symbol, indicator, interval);
  }

  fetchForexRate(from: string, to: string): Promise<ForexRate | null> {
    return avForexRate(this.getter, from, to);
  }

  fetchForexHistorical(
    from: string,
    to: string,
    start: Date,
    end: Date,
  ): Promise<HistoricalPrice[]> {
    return avForexHistorical(this.getter, from, to, start, end);
  }

  /**
   * Health check - verify Alpha Vantage API is accessible
   */
  override async healthCheck(): Promise<boolean> {
    try {
      const url = `${this.baseUrl}?function=GLOBAL_QUOTE&symbol=AAPL&apikey=${this.apiKey}`;
      const response = await this.http.fetch(url);
      return response.ok;
    } catch (error) {
      this.logger.error("Health check failed", {
        error: this.describeError(error),
      });
      return false;
    }
  }
}

/** Free tier: 5 requests/minute, 25/day (cut from 500 → 100 → 25 over 2023–24). */
export const alphaVantageDefinition: ProviderDefinition = {
  name: "alpha-vantage",
  requiresKey: true,
  credentialEnv: { apiKey: "ALPHA_VANTAGE_API_KEY" },
  rateLimits: { perMinute: 5, perDay: 25 },
  reliabilityScore: 3.0,
  capabilities: [
    "prices",
    "earnings",
    "technicals",
    "forex_rate",
    "forex_historical",
  ],
  create: (credentials, context) => new AlphaVantageProvider(credentials, context),
};
