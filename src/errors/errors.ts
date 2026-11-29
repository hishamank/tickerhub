/**
 * Concrete error classes for the aggregator.
 *
 * `ValidationError` — input or provider data failed its schema;
 * `ConfigurationError` — the system is misconfigured (e.g. a missing API key);
 * `AggregatorError` — a generic operational error for failures that don't fit
 * a more specific class.
 *
 * `ProviderError` (with its `ProviderErrorCode` enum) lives next door in
 * `provider-error.ts`.
 */

import { BaseError } from "./base-error.js";

/** Input data failed validation rules. */
export class ValidationError extends BaseError {
  constructor(message = "Validation failed", context?: Record<string, unknown>) {
    super(message, {
      code: "VALIDATION_ERROR",
      statusCode: 400,
      isOperational: true,
      ...(context && { context }),
    });
  }
}

/** System misconfiguration detected (a programming error, not operational). */
export class ConfigurationError extends BaseError {
  constructor(
    message = "Configuration error",
    context?: Record<string, unknown>,
    cause?: Error,
  ) {
    super(message, {
      code: "CONFIGURATION_ERROR",
      statusCode: 500,
      isOperational: false,
      ...(context && { context }),
      ...(cause && { cause }),
    });
  }
}

/** Generic operational aggregator error. */
export class AggregatorError extends BaseError {
  constructor(
    message = "Aggregator error",
    context?: Record<string, unknown>,
    cause?: Error,
  ) {
    super(message, {
      code: "AGGREGATOR_ERROR",
      statusCode: 500,
      isOperational: true,
      ...(context && { context }),
      ...(cause && { cause }),
    });
  }
}
