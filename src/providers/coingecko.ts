/**
 * CoinGecko Provider
 *
 * Free cryptocurrency price data provider.
 * Works keyless, but accepts an optional Demo API key (COINGECKO_API_KEY) for
 * higher, stabler limits (~30 calls/min, 10k/month) via the x-cg-demo-api-key
 * header.
 *
 * API: https://www.coingecko.com/en/api/documentation
 */

import { Decimal } from "decimal.js";
import type {
  QuoteData,
  HistoricalPrice,
  CryptoMarket,
} from "../types/index.js";
import { ProviderError, ProviderErrorCode } from "../types/provider.js";
import { BaseProvider } from "./base-provider.js";
import type {
  ProviderContext,
  ProviderDefinition,
} from "./provider-definition.js";
import type { ProviderCredentials } from "../ports/credential-provider.js";
import { getCoinGeckoId } from "../symbols/index.js";
import {
  coingeckoHistorical,
  coingeckoMarkets,
  type CgGet,
} from "./coingecko-extra.js";


const COINGECKO_BASE_URL = "https://api.coingecko.com/api/v3";

interface CoinGeckoPriceResponse {
  [coinId: string]: {
    usd: number;
    usd_24h_change?: number;
  };
}

export class CoinGeckoProvider extends BaseProvider {
  readonly name = "coingecko";

  private readonly apiKey: string | null;

  /** The Demo key is optional: CoinGecko works keyless, throttled harder. */
  constructor(
    credentials: ProviderCredentials | null = null,
    context?: Partial<ProviderContext>,
  ) {
    super(context);
    this.apiKey = credentials?.api_key ?? null;
  }

  /**
   * Request headers, including the optional CoinGecko Demo API key. The Demo key
   * raises the free limits (~30/min, 10k/month) and stabilizes access; without
   * it the public endpoint still works but is throttled harder.
   */
  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.apiKey) {
      headers["x-cg-demo-api-key"] = this.apiKey;
    }
    return headers;
  }

  /**
   * Fetch current crypto price from CoinGecko
   * @param symbol - Crypto symbol (e.g., 'BTC', 'ETH', 'SOL')
   * @returns Quote data
   * @throws {ProviderError} If symbol is not supported or API error occurs
   */
  async fetchQuote(symbol: string): Promise<QuoteData> {
    const coingeckoId = getCoinGeckoId(symbol);

    if (!coingeckoId) {
      throw new ProviderError(
        ProviderErrorCode.SYMBOL_NOT_FOUND,
        `Crypto symbol ${symbol} not supported by CoinGecko`,
        false,
      );
    }

    try {
      const url = `${COINGECKO_BASE_URL}/simple/price?ids=${coingeckoId}&vs_currencies=usd&include_24hr_change=true`;

      const response = await this.http.fetch(url, {
        method: "GET",
        headers: this.buildHeaders(),
      });

      if (!response.ok) {
        if (response.status === 429) {
          throw new ProviderError(
            ProviderErrorCode.RATE_LIMIT_EXCEEDED,
            "CoinGecko rate limit exceeded",
            true,
            60,
          );
        }

        throw new ProviderError(
          ProviderErrorCode.PROVIDER_ERROR,
          `CoinGecko API error: ${response.status} ${response.statusText}`,
          true,
        );
      }

      const data = (await response.json()) as CoinGeckoPriceResponse;
      const priceData = data[coingeckoId];

      if (!priceData) {
        this.logger.warn(`[coingecko] No price data for ${coingeckoId}`);
        throw new ProviderError(
          ProviderErrorCode.PROVIDER_ERROR,
          `No price data available for ${coingeckoId}`,
          true,
        );
      }

      const price = new Decimal(priceData.usd);
      // Clamp change24h to max -99.9% to prevent division by zero or negative previousClose
      const change24h = Math.max(priceData.usd_24h_change ?? 0, -99.9);

      // Calculate approximate high/low from 24h change
      const previousClose = price.div(
        new Decimal(1).plus(new Decimal(change24h).div(100)),
      );
      const high = price.gt(previousClose) ? price : previousClose;
      const low = price.lt(previousClose) ? price : previousClose;

      const quote: QuoteData = {
        symbol: symbol.toUpperCase(),
        price: price.toNumber(),
        open: previousClose.toNumber(),
        high: high.toNumber(),
        low: low.toNumber(),
        close: previousClose.toNumber(),
        previousClose: previousClose.toNumber(),
        change: price.sub(previousClose).toNumber(),
        changePercent: change24h,
        volume: 0, // CoinGecko free tier doesn't include volume in simple price
        currency: "USD",
        timestamp: new Date(),
      };

      this.logger.debug(
        `[coingecko] Fetched price for ${symbol}: $${price.toFixed(2)}`,
      );
      return quote;
    } catch (error) {
      if (error instanceof ProviderError) {
        throw error;
      }

      this.logger.error(`[coingecko] Failed to fetch price for ${symbol}:`, error);
      throw new ProviderError(
        ProviderErrorCode.NETWORK_ERROR,
        `Network error: ${error instanceof Error ? error.message : String(error)}`,
        true,
      );
    }
  }

  /**
   * Fetch prices for multiple cryptocurrencies in a single call
   * @param symbols - Array of crypto symbols
   * @returns Map of symbol to quote data
   */
  async fetchBatchQuotes(symbols: string[]): Promise<Map<string, QuoteData>> {
    const coingeckoIds = symbols
      .map((symbol) => ({
        symbol: symbol.toUpperCase(),
        id: getCoinGeckoId(symbol),
      }))
      .filter(
        (item): item is { symbol: string; id: string } => item.id !== null,
      );

    if (coingeckoIds.length === 0) {
      return new Map();
    }

    try {
      const ids = coingeckoIds.map((item) => item.id).join(",");
      const url = `${COINGECKO_BASE_URL}/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`;

      const response = await this.http.fetch(url, {
        method: "GET",
        headers: this.buildHeaders(),
      });

      if (!response.ok) {
        throw new ProviderError(
          ProviderErrorCode.PROVIDER_ERROR,
          `CoinGecko API error: ${response.status} ${response.statusText}`,
          true,
        );
      }

      const data = (await response.json()) as CoinGeckoPriceResponse;
      const results = new Map<string, QuoteData>();

      for (const { symbol, id } of coingeckoIds) {
        const priceData = data[id];
        if (!priceData) continue;

        const price = new Decimal(priceData.usd);
        // Clamp change24h to max -99.9% to prevent division by zero or negative previousClose
        const change24h = Math.max(priceData.usd_24h_change ?? 0, -99.9);
        const previousClose = price.div(
          new Decimal(1).plus(new Decimal(change24h).div(100)),
        );
        const high = price.gt(previousClose) ? price : previousClose;
        const low = price.lt(previousClose) ? price : previousClose;

        results.set(symbol, {
          symbol,
          price: price.toNumber(),
          open: previousClose.toNumber(),
          high: high.toNumber(),
          low: low.toNumber(),
          close: previousClose.toNumber(),
          previousClose: previousClose.toNumber(),
          change: price.sub(previousClose).toNumber(),
          changePercent: change24h,
          volume: 0,
          currency: "USD",
          timestamp: new Date(),
        });
      }

      this.logger.debug(
        `[coingecko] Fetched batch prices for ${results.size} symbols`,
      );
      return results;
    } catch (error) {
      this.logger.error("[coingecko] Batch quote fetch failed:", error);
      throw new ProviderError(
        ProviderErrorCode.NETWORK_ERROR,
        `Network error: ${error instanceof Error ? error.message : String(error)}`,
        true,
      );
    }
  }

  /** GET JSON from CoinGecko, mapping non-2xx statuses to ProviderErrors. */
  private async getJson<T>(url: string): Promise<T> {
    const response = await this.http.fetch(url, { headers: this.buildHeaders() });
    if (!response.ok) {
      if (response.status === 429) {
        throw new ProviderError(
          ProviderErrorCode.RATE_LIMIT_EXCEEDED,
          "CoinGecko rate limit exceeded",
          true,
          60,
        );
      }
      throw new ProviderError(
        ProviderErrorCode.PROVIDER_ERROR,
        `CoinGecko API error: ${response.status} ${response.statusText}`,
        true,
      );
    }
    return (await response.json()) as T;
  }

  /** Bound path getter for the extended-capability helpers. */
  private readonly getPath: CgGet = <T,>(path: string): Promise<T> =>
    this.getJson<T>(`${COINGECKO_BASE_URL}${path}`);

  /** Crypto quote (alias of fetchQuote for the crypto namespace). */
  fetchCryptoQuote(symbol: string): Promise<QuoteData> {
    return this.fetchQuote(symbol);
  }

  /** Historical OHLC for a crypto symbol over a date range. */
  fetchCryptoHistorical(
    symbol: string,
    from: Date,
    to: Date,
  ): Promise<HistoricalPrice[]> {
    return coingeckoHistorical(this.getPath, symbol, from, to);
  }

  /** Ranked crypto markets by market cap. */
  fetchCryptoMarkets(limit: number = 50): Promise<CryptoMarket[]> {
    return coingeckoMarkets(this.getPath, limit);
  }

  /**
   * Health check - verify CoinGecko API is accessible
   */
  override async healthCheck(): Promise<boolean> {
    try {
      const response = await this.http.fetch(`${COINGECKO_BASE_URL}/ping`, {
        method: "GET",
        headers: this.buildHeaders(),
      });
      return response.ok;
    } catch {
      return false;
    }
  }
}

/** Works keyless; the optional Demo key gives ~30 requests/minute, 10k/month. */
export const coingeckoDefinition: ProviderDefinition = {
  name: "coingecko",
  requiresKey: false,
  credentialEnv: { apiKey: "COINGECKO_API_KEY" },
  rateLimits: { perMinute: 30, perMonth: 10000 },
  reliabilityScore: 4.0,
  capabilities: [
    "crypto_quote",
    "crypto_historical",
    "crypto_markets",
  ],
  create: (credentials, context) => new CoinGeckoProvider(credentials, context),
};
