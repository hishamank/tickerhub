/**
 * Circuit breaker.
 *
 * CLOSED → (failureThreshold consecutive failures) → OPEN → (resetTimeoutMs)
 * → HALF_OPEN → one probe: success closes it, failure re-opens it.
 *
 * While HALF_OPEN only a single probe is in flight; concurrent calls are
 * rejected like an OPEN circuit, so a recovering provider is not stampeded.
 */

import {
  CircuitState,
  DEFAULT_CIRCUIT_BREAKER_CONFIG,
  type CircuitBreakerConfig,
} from "./types.js";
import { BaseError } from "../errors/base-error.js";
import type { Logger } from "../ports/logger.js";

/** Thrown when a call is rejected because the breaker is OPEN. */
export class CircuitOpenError extends BaseError {
  constructor(name: string, context?: Record<string, unknown>) {
    super(`Circuit breaker "${name}" is OPEN`, {
      code: "CIRCUIT_OPEN",
      statusCode: 503,
      isOperational: true,
      ...(context && { context }),
    });
  }
}

type ResolvedConfig = Required<
  Omit<CircuitBreakerConfig, "logger" | "onStateChange">
>;

export class CircuitBreaker {
  private state: CircuitState = CircuitState.CLOSED;
  private failureCount = 0;
  private lastFailureTime = 0;
  private probeInFlight = false;
  private readonly config: ResolvedConfig;
  private readonly logger: Logger | undefined;
  private readonly onStateChange: CircuitBreakerConfig["onStateChange"];

  constructor(config: CircuitBreakerConfig = {}) {
    const { logger, onStateChange, ...rest } = config;
    this.config = { ...DEFAULT_CIRCUIT_BREAKER_CONFIG, name: "default", ...rest };
    this.logger = logger;
    this.onStateChange = onStateChange;
  }

  /**
   * True if `execute` would currently run the call rather than reject it.
   * Lets callers skip work (e.g. consuming rate-limit budget) for a call the
   * breaker is going to refuse anyway.
   */
  allowsRequest(): boolean {
    if (this.state === CircuitState.CLOSED) return true;
    if (this.state === CircuitState.HALF_OPEN) return !this.probeInFlight;
    return this.shouldAttemptReset();
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    if (!this.allowsRequest()) {
      throw new CircuitOpenError(this.config.name, { state: this.state });
    }
    if (this.state === CircuitState.OPEN) {
      this.transitionTo(CircuitState.HALF_OPEN);
    }
    const isProbe = this.state === CircuitState.HALF_OPEN;
    if (isProbe) this.probeInFlight = true;

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure(error);
      throw error;
    } finally {
      if (isProbe) this.probeInFlight = false;
    }
  }

  private shouldAttemptReset(): boolean {
    return Date.now() - this.lastFailureTime >= this.config.resetTimeoutMs;
  }

  private onSuccess(): void {
    if (this.state === CircuitState.HALF_OPEN) {
      this.transitionTo(CircuitState.CLOSED);
    }
    this.failureCount = 0;
  }

  private onFailure(error: unknown): void {
    try {
      if (!this.config.isFailure(error)) return;
    } catch {
      // If the filter throws, count the error (fail-safe).
    }
    this.failureCount++;
    this.lastFailureTime = Date.now();
    if (
      this.state === CircuitState.CLOSED &&
      this.failureCount >= this.config.failureThreshold
    ) {
      this.transitionTo(CircuitState.OPEN);
    } else if (this.state === CircuitState.HALF_OPEN) {
      this.transitionTo(CircuitState.OPEN);
    }
  }

  private transitionTo(newState: CircuitState): void {
    const oldState = this.state;
    this.state = newState;
    this.logger?.info(
      `Circuit breaker "${this.config.name}" state changed: ${oldState} -> ${newState}`,
    );
    this.onStateChange?.(newState, oldState);
  }

  getState(): CircuitState {
    return this.state;
  }
}
