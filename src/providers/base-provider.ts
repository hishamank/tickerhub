/**
 * Base Provider Abstract Class
 *
 * Abstract base that all built-in market data providers extend. Holds the
 * injected collaborators (logger, HTTP client) and shared helpers (symbol
 * validation, HTTP error mapping, a default health check).
 *
 * Capability model: a provider implements ONLY the optional fetch methods it
 * actually supports. The base class intentionally does NOT provide throwing
 * stubs for the optional methods — a missing method is genuinely absent, and
 * the aggregator never dispatches to an unsupported capability.
 */

import type { Logger } from "../ports/logger.js";
import { describeError, redactSecrets } from "../utils/redact.js";
import type { HttpClient } from "../http/http-client.js";
import type { MarketDataProvider, QuoteData } from "../types/index.js";
import {
  resolveProviderContext,
  type ProviderContext,
} from "./provider-definition.js";
import {
  validateSymbol as validateSymbolUtil,
  handleHttpError as handleHttpErrorUtil,
} from "./provider-utils.js";

export abstract class BaseProvider implements MarketDataProvider {
  abstract readonly name: string;

  protected readonly logger: Logger;
  protected readonly http: HttpClient;
  /** Credential values to keep out of errors and logs; set by keyed providers. */
  protected secrets: readonly string[] = [];

  /**
   * @param context - Collaborators supplied by the composition root. Omitted
   *   when a provider is constructed directly: logging is then silent and the
   *   default HTTP client (15s deadline, global `fetch`) is used.
   */
  constructor(context?: Partial<ProviderContext>) {
    const resolved = resolveProviderContext(context);
    this.logger = resolved.logger;
    this.http = resolved.http;
  }

  /**
   * Required: fetch current stock quote.
   * Returns null if the quote cannot be fetched (e.g. 403 Forbidden).
   */
  abstract fetchQuote(symbol: string): Promise<QuoteData | null>;

  /**
   * Optional: health check. Default returns true; providers may override.
   */
  async healthCheck(): Promise<boolean> {
    return true;
  }

  /** Helper: validate symbol format (basic validation). */
  protected validateSymbol(symbol: string): void {
    validateSymbolUtil(symbol);
  }

  /** Helper: convert an HTTP/network error into a ProviderError, redacted. */
  protected handleHttpError(error: unknown, context: string): never {
    handleHttpErrorUtil(error, context, this.secrets);
  }

  /** Helper: remove this provider's credentials from upstream text. */
  protected redact(text: string): string {
    return redactSecrets(text, this.secrets);
  }

  /** Helper: a redacted summary of a caught error, for logging. */
  protected describeError(error: unknown): string {
    return describeError(error, this.secrets);
  }
}
