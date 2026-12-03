/**
 * ProviderError — the error every provider raises for an upstream failure.
 *
 * The `code` is the contract the aggregation core routes on: it decides whether
 * a failure means "this provider has no data for the request" (an answer),
 * "this credential is out of quota or rejected" (back off the credential,
 * don't blame the provider), or "the provider is unhealthy" (count it against
 * the circuit breaker). See
 * {@link classifyProviderFailure}.
 */

import { BaseError } from "./base-error.js";

/** Standardized provider failure codes. */
export enum ProviderErrorCode {
  RATE_LIMIT_EXCEEDED = "RATE_LIMIT_EXCEEDED",
  SYMBOL_NOT_FOUND = "SYMBOL_NOT_FOUND",
  AUTHENTICATION_FAILED = "AUTHENTICATION_FAILED",
  /** Valid credentials, but the plan does not include this endpoint or data. */
  ENTITLEMENT_REQUIRED = "ENTITLEMENT_REQUIRED",
  NETWORK_ERROR = "NETWORK_ERROR",
  TIMEOUT = "TIMEOUT",
  INVALID_REQUEST = "INVALID_REQUEST",
  PROVIDER_ERROR = "PROVIDER_ERROR",
}

const STATUS_BY_CODE: Record<ProviderErrorCode, number> = {
  [ProviderErrorCode.RATE_LIMIT_EXCEEDED]: 429,
  [ProviderErrorCode.SYMBOL_NOT_FOUND]: 404,
  [ProviderErrorCode.AUTHENTICATION_FAILED]: 401,
  [ProviderErrorCode.ENTITLEMENT_REQUIRED]: 403,
  [ProviderErrorCode.NETWORK_ERROR]: 502,
  [ProviderErrorCode.TIMEOUT]: 504,
  [ProviderErrorCode.INVALID_REQUEST]: 400,
  [ProviderErrorCode.PROVIDER_ERROR]: 502,
};

export class ProviderError extends BaseError {
  // Narrows BaseError's `code: string` to the provider code enum.
  declare public readonly code: ProviderErrorCode;

  constructor(
    code: ProviderErrorCode,
    message: string,
    /** Whether the same request may succeed if repeated later. */
    public readonly retryable: boolean = false,
    /** Seconds the provider asked us to wait before retrying, if known. */
    public readonly retryAfter?: number,
  ) {
    super(message, {
      code,
      statusCode: STATUS_BY_CODE[code],
      isOperational: true,
    });
  }
}

/**
 * How the aggregation core should treat a failed provider call.
 *
 * - `no_data` — the provider answered: it has nothing for this request (unknown
 *   symbol, malformed request). The provider is healthy and its answer counts.
 * - `rate_limited` — this credential's quota is spent. Back off the credential;
 *   the provider is healthy.
 * - `unauthorized` — this credential was rejected, or its plan does not include
 *   the data. Back off the credential; the provider is healthy for everyone else.
 * - `unavailable` — the provider could not answer (network, timeout, malformed
 *   response). Counts against its circuit breaker.
 */
export type ProviderFailureKind =
  | "no_data"
  | "rate_limited"
  | "unauthorized"
  | "unavailable";

export function classifyProviderFailure(error: unknown): ProviderFailureKind {
  if (error instanceof ProviderError) {
    switch (error.code) {
      case ProviderErrorCode.SYMBOL_NOT_FOUND:
      case ProviderErrorCode.INVALID_REQUEST:
        return "no_data";
      case ProviderErrorCode.RATE_LIMIT_EXCEEDED:
        return "rate_limited";
      case ProviderErrorCode.AUTHENTICATION_FAILED:
      case ProviderErrorCode.ENTITLEMENT_REQUIRED:
        return "unauthorized";
      default:
        return "unavailable";
    }
  }
  return "unavailable";
}

/** True for a plan denial: valid credentials, data outside the subscription. */
export function isEntitlementDenied(error: unknown): boolean {
  return (
    error instanceof ProviderError &&
    error.code === ProviderErrorCode.ENTITLEMENT_REQUIRED
  );
}
