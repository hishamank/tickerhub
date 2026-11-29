export { BaseError, type BaseErrorOptions } from "./base-error.js";
export { ValidationError, ConfigurationError, AggregatorError } from "./errors.js";
export {
  ProviderError,
  ProviderErrorCode,
  classifyProviderFailure,
  type ProviderFailureKind,
} from "./provider-error.js";
