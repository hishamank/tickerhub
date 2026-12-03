/**
 * Shared provider helpers as free functions, so fetch/mapping logic can be
 * extracted out of provider classes while still sharing validation and HTTP
 * error mapping. `BaseProvider` delegates its protected helpers to these.
 */

import { ProviderError, ProviderErrorCode } from "../types/provider.js";
import { redactSecrets } from "../utils/redact.js";

/**
 * Basic symbol-format validation. Throws ProviderError on invalid input.
 *
 * The charset covers the symbol styles providers actually use: plain US
 * tickers (AAPL), exchange-suffixed internationals (NOVO-B.CO, DFM.AE),
 * Yahoo-style indices and FX/futures (^GSPC, ^VIX, AED=X, GC=F), and
 * crypto pair forms (BTC-USD). 15 characters is the sane ceiling across
 * those styles.
 */
const SYMBOL_PATTERN = /^[A-Z0-9.\-=^]+$/i;
const PAIR_SYMBOL_PATTERN = /^[A-Z0-9./=^-]+$/i;
const MAX_SYMBOL_LENGTH = 15;

export function validateSymbol(
  symbol: string,
  options: { allowSlash?: boolean } = {},
): void {
  if (!symbol || symbol.trim().length === 0) {
    throw new ProviderError(
      ProviderErrorCode.INVALID_REQUEST,
      "Symbol cannot be empty",
      false,
    );
  }
  if (symbol.length > MAX_SYMBOL_LENGTH) {
    throw new ProviderError(
      ProviderErrorCode.INVALID_REQUEST,
      `Symbol too long (max ${MAX_SYMBOL_LENGTH} characters)`,
      false,
    );
  }
  const pattern = options.allowSlash ? PAIR_SYMBOL_PATTERN : SYMBOL_PATTERN;
  if (!pattern.test(symbol)) {
    throw new ProviderError(
      ProviderErrorCode.INVALID_REQUEST,
      "Symbol contains invalid characters",
      false,
    );
  }
}

/** The parts of a `Response` the status mapping reads. */
interface StatusResponse {
  status: number;
  headers?: { get(name: string): string | null } | undefined;
}

export interface HttpStatusErrorOptions {
  /** Back-off for a 429 that carries no `Retry-After` header. Default: 60s. */
  retryAfterSeconds?: number;
  /** The requested symbol, named in the 404 message. */
  symbol?: string;
}

/** Seconds from a `Retry-After` header (delta-seconds or HTTP date), if valid. */
function parseRetryAfter(response: StatusResponse): number | undefined {
  const header = response.headers?.get("retry-after");
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds);
  const date = Date.parse(header);
  return Number.isNaN(date)
    ? undefined
    : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

/**
 * The standard `ProviderError` for a non-2xx response: 429 → rate limited
 * (honouring `Retry-After`), 401/403 → authentication, 404 → symbol not found,
 * anything else → a retryable network error. Providers handle the statuses
 * they treat specially first, then throw this for the rest.
 */
export function httpStatusError(
  provider: string,
  response: StatusResponse,
  options: HttpStatusErrorOptions = {},
): ProviderError {
  const { status } = response;
  if (status === 429) {
    return new ProviderError(
      ProviderErrorCode.RATE_LIMIT_EXCEEDED,
      `${provider} rate limit exceeded`,
      true,
      parseRetryAfter(response) ?? options.retryAfterSeconds ?? 60,
    );
  }
  if (status === 401 || status === 403) {
    return new ProviderError(
      ProviderErrorCode.AUTHENTICATION_FAILED,
      `${provider} authentication failed - check API key`,
      false,
    );
  }
  if (status === 404) {
    return new ProviderError(
      ProviderErrorCode.SYMBOL_NOT_FOUND,
      options.symbol
        ? `Symbol ${options.symbol} not found on ${provider}`
        : `${provider} symbol not found`,
      false,
    );
  }
  return new ProviderError(
    ProviderErrorCode.NETWORK_ERROR,
    `${provider} API returned ${status}`,
    true,
  );
}

/** Node network failure codes, as found on `error.cause.code` or in messages. */
const NETWORK_FAILURE =
  /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|UND_ERR_SOCKET/;

/** A refusal because the key's plan does not include the requested data. */
export function entitlementError(
  provider: string,
  subject: string,
  detail: string,
): ProviderError {
  return new ProviderError(
    ProviderErrorCode.ENTITLEMENT_REQUIRED,
    `${provider} plan does not include ${subject}: ${detail}`,
    false,
  );
}

/**
 * Convert an HTTP/network error into a ProviderError. Never returns. Key-bearing
 * query parameters and any literal `secrets` are redacted from the message.
 */
export function handleHttpError(
  error: unknown,
  context: string,
  secrets: readonly string[] = [],
): never {
  if (error instanceof ProviderError) {
    throw error;
  }

  if (error instanceof Error) {
    // `fetch` reports the real cause (e.g. ECONNREFUSED) on `error.cause`.
    const cause = (error as { cause?: { code?: unknown } }).cause;
    const message = redactSecrets(error.message, secrets);
    const detail = `${error.message} ${typeof cause?.code === "string" ? cause.code : ""}`;

    if (NETWORK_FAILURE.test(detail)) {
      throw new ProviderError(
        ProviderErrorCode.NETWORK_ERROR,
        `Network error in ${context}: ${message}`,
        true,
      );
    }
    if (error.name === "TimeoutError" || /timeout/i.test(detail)) {
      throw new ProviderError(
        ProviderErrorCode.TIMEOUT,
        `Timeout in ${context}: ${message}`,
        true,
      );
    }
    throw new ProviderError(
      ProviderErrorCode.PROVIDER_ERROR,
      `Error in ${context}: ${message}`,
      true,
    );
  }

  throw new ProviderError(
    ProviderErrorCode.PROVIDER_ERROR,
    `Unknown error in ${context}`,
    true,
  );
}
