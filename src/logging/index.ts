/**
 * Logging primitives for the core.
 *
 * Loggers are injected, never looked up: the composition root
 * (`createAggregator`) decides what each component logs to and hands it in.
 * A component built without a logger gets `silentLogger`.
 */

import type { Logger } from "../ports/logger.js";

/** Produces the logger for a named component (e.g. `"provider-registry"`). */
export type LoggerFactory = (scope: string) => Logger;

/** Null-object logger: the default for components built without one. */
export const silentLogger: Logger = Object.freeze({
  debug(): void {},
  info(): void {},
  warn(): void {},
  error(): void {},
});
