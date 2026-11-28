/**
 * ADR Fallback and Currency Enrichment
 *
 * Equity-specific routing policy for international tickers: when a symbol
 * yields nothing under its own name, retry under its mapped US ADR ticker, and
 * annotate quotes with the listing's native currency.
 */

import { Decimal } from "decimal.js";
import type { Logger } from "../ports/logger.js";
import { silentLogger } from "../logging/index.js";
import { resolveTickerMapping, needsFxConversion } from "../symbols/index.js";
import type { QuoteData } from "../types/index.js";
import { hasData, type QueryResult } from "./provider-query-engine.js";

/**
 * Enrich a quote with native currency info for international stocks.
 * Converts GBX (pence) to GBP for London-listed stocks.
 */
export function enrichWithCurrencyInfo(
  quote: QuoteData,
  originalSymbol: string,
): QuoteData {
  const resolution = resolveTickerMapping(originalSymbol);
  const nativeCurrency = resolution.currency;

  if (!needsFxConversion(nativeCurrency)) {
    return quote;
  }

  if (resolution.isMapped && quote.symbol === originalSymbol) {
    return { ...quote, nativeCurrency };
  }

  const quoteCurrency = quote.currency ?? nativeCurrency;
  if (quoteCurrency !== "USD" && needsFxConversion(quoteCurrency)) {
    let nativePrice = quote.price;
    if (
      originalSymbol.toUpperCase().endsWith(".L") &&
      quoteCurrency.toUpperCase() === "GBP"
    ) {
      nativePrice = new Decimal(nativePrice).div(100).toNumber();
    }
    return { ...quote, nativePrice, nativeCurrency: quoteCurrency };
  }

  return { ...quote, nativeCurrency };
}

/**
 * Run a symbol query, retrying under the mapped ADR ticker if the primary
 * symbol yields no data. A result found via the ADR is re-labelled with the
 * requested symbol and its listing's currency/exchange.
 */
export async function withAdrFallback<T>(
  symbol: string,
  run: (symbol: string) => Promise<QueryResult<T>>,
  logger: Logger = silentLogger,
): Promise<QueryResult<T>> {
  const primary = await run(symbol);
  if (hasData(primary.data)) return primary;

  const mapping = resolveTickerMapping(symbol);
  if (!mapping.isMapped || mapping.resolved === symbol) return primary;

  logger.info(`Trying ADR mapping: ${symbol} → ${mapping.resolved}`);
  const adr = await run(mapping.resolved);
  const attempts = [...primary.attempts, ...adr.attempts];

  if (hasData(adr.data)) {
    return { ...adr, data: remapSymbol(adr.data, symbol), attempts };
  }
  return {
    data: primary.data,
    provider: null,
    answered: primary.answered || adr.answered,
    attempts,
  };
}

function remapSymbol<T>(data: T, originalSymbol: string): T {
  if (data && typeof data === "object" && "symbol" in data) {
    const resolution = resolveTickerMapping(originalSymbol);
    return {
      ...data,
      symbol: originalSymbol,
      currency: resolution.currency,
      exchange: resolution.exchange,
    } as T;
  }
  return data;
}
