/**
 * ProviderExecutor — runs one provider call under the resilience policy.
 *
 * Each call goes through, in order:
 *  1. the credential's cooldown — a key the provider just throttled, or
 *     refused for this data type, is not retried until the cooldown passes;
 *  2. the provider's circuit breaker — an open circuit is skipped outright;
 *  3. the rate limiter — budget is reserved before the call, so every dispatched
 *     request counts whether it succeeds or not, and concurrent requests cannot
 *     overshoot the quota. The reservation pays for the call's first HTTP
 *     request; each further one is charged as it is sent;
 *  4. the call itself, timed and recorded into the health monitor (failures
 *     only when they are provider-scoped — see below).
 *
 * The result is an `ExecutionOutcome`, never a throw: the query engine decides
 * what a failure means for the request as a whole. Failures are classified by
 * `classifyProviderFailure`, which separates three scopes: the *request* (the
 * provider answered "no such symbol" — healthy, and it has answered), the
 * *credential* (out of quota, or refused — back off that key only), and the
 * *provider* (unreachable — the only kind that counts against the breaker).
 *
 * Transient-failure recovery is cross-provider fallback (and stale-on-error in
 * the SWR cache), so no per-call retry is layered on here.
 */

import { CircuitBreaker, CircuitState } from "../resilience/index.js";
import {
  ProviderError,
  classifyProviderFailure,
} from "../errors/provider-error.js";
import {
  RequestBudgetExhaustedError,
  withRequestBudget,
} from "../http/request-budget.js";
import { redactSecrets } from "../utils/redact.js";
import { silentLogger } from "../logging/index.js";
import type { Logger } from "../ports/logger.js";
import type { ProviderCredentials } from "../ports/credential-provider.js";
import type { DataType, ProviderStatus } from "../types/provider.js";
import type {
  HealthMonitor,
  ProviderAvailability,
} from "../health/health-monitor.js";
import type { RateLimitTracker } from "../rate-limiting/tracker.js";
import {
  ProviderCooldowns,
  type CooldownReason,
  type CooldownTarget,
} from "./provider-cooldowns.js";
import type { ProviderMetadata } from "../config/provider-registry.js";

export type ExecutionOutcome<T> =
  /** The provider returned a value (which may still be empty). */
  | { kind: "ok"; value: T; latencyMs: number }
  /** The provider answered that it has nothing for this request. */
  | { kind: "no_data"; reason: string }
  /** The provider was not called, or the quota ran out partway through. */
  | { kind: "skipped"; reason: "circuit_open" | CooldownReason }
  /** The provider was called and could not answer. */
  | { kind: "failed"; reason: string };

export interface CircuitBreakerSettings {
  /** Consecutive failures before a provider's circuit opens. Default: 5. */
  failureThreshold?: number;
  /** How long an open circuit waits before probing again. Default: 60s. */
  resetTimeoutMs?: number;
}

export interface ProviderHealthSummary {
  /**
   * `observed` when the figures come from real attempts in this process;
   * `registry-default` when there are none yet and they are placeholders.
   */
  provenance: "observed" | "registry-default";
  status: ProviderStatus;
  /** Success rate over the recent window (0.0–1.0); 1.0 before any request. */
  successRate: number;
  avgLatency: number;
}

export interface ProviderExecutorOptions {
  healthMonitor: HealthMonitor;
  rateLimitTracker: RateLimitTracker;
  logger?: Logger;
  circuitBreaker?: CircuitBreakerSettings;
}

const AVAILABILITY_BY_STATE: Record<CircuitState, ProviderAvailability> = {
  [CircuitState.CLOSED]: "available",
  [CircuitState.HALF_OPEN]: "recovering",
  [CircuitState.OPEN]: "unavailable",
};

/** Back-off when a provider reports 429 without saying how long to wait. */
const RATE_LIMIT_COOLDOWN_SECONDS = 60;
/** Back-off before re-trying a credential on a data type the provider refused. */
const UNAUTHORIZED_COOLDOWN_SECONDS = 5 * 60;

/** The error's message with the call's own credentials redacted. */
const errorMessage = (
  error: unknown,
  credentials: ProviderCredentials | null,
): string =>
  redactSecrets(
    error instanceof Error ? error.message : String(error),
    Object.values(credentials ?? {}),
  );

/** Marks an "answered: no data" error so it passes the breaker as a success. */
class NoData {
  constructor(readonly error: unknown) {}
}

export class ProviderExecutor {
  /** One circuit breaker per provider, applied uniformly to every call. */
  private readonly circuitBreakers = new Map<string, CircuitBreaker>();
  private readonly cooldowns = new ProviderCooldowns();
  private readonly healthMonitor: HealthMonitor;
  private readonly rateLimitTracker: RateLimitTracker;
  private readonly logger: Logger;
  private readonly breakerSettings: Required<CircuitBreakerSettings>;

  constructor(options: ProviderExecutorOptions) {
    this.healthMonitor = options.healthMonitor;
    this.rateLimitTracker = options.rateLimitTracker;
    this.logger = options.logger ?? silentLogger;
    this.breakerSettings = {
      failureThreshold: options.circuitBreaker?.failureThreshold ?? 5,
      resetTimeoutMs: options.circuitBreaker?.resetTimeoutMs ?? 60_000,
    };
  }

  /** Run one provider call under the breaker, rate limiter, and health monitor. */
  async execute<T>(
    provider: ProviderMetadata,
    credentials: ProviderCredentials | null,
    dataType: DataType,
    operation: () => Promise<T>,
  ): Promise<ExecutionOutcome<T>> {
    const target = { provider: provider.name, credentials, scope: dataType };
    const cooldown = this.cooldowns.active(target);
    if (cooldown) return { kind: "skipped", reason: cooldown };

    const breaker = this.breakerFor(provider.name);
    if (!breaker.allowsRequest()) {
      return { kind: "skipped", reason: "circuit_open" };
    }
    if (
      !this.rateLimitTracker.tryAcquire(
        credentials,
        provider.name,
        provider.rateLimits,
      )
    ) {
      this.logger.debug(`Rate limit exhausted for ${provider.name}, skipping`);
      return { kind: "skipped", reason: "rate_limited" };
    }

    // The unit reserved above pays for the first request.
    let prepaid = true;
    const claim = (): boolean => {
      if (prepaid) {
        prepaid = false;
        return true;
      }
      return this.rateLimitTracker.tryAcquire(
        credentials,
        provider.name,
        provider.rateLimits,
      );
    };

    const startedAt = Date.now();
    try {
      // A "no data" answer must reach the breaker as a success: the provider
      // is healthy, and a half-open probe that gets one should close it.
      const result = await breaker.execute<T | NoData>(async () => {
        try {
          return await withRequestBudget(claim, operation);
        } catch (error) {
          if (classifyProviderFailure(error) === "no_data") {
            return new NoData(error);
          }
          throw error;
        }
      });

      this.recordHealth(provider.name, startedAt, true);
      if (result instanceof NoData) {
        return { kind: "no_data", reason: errorMessage(result.error, credentials) };
      }
      return { kind: "ok", value: result, latencyMs: Date.now() - startedAt };
    } catch (error) {
      // Our own quota ran out mid-call: the provider did not throttle the key, so
      // there is nothing to cool down and nothing to hold against it.
      if (error instanceof RequestBudgetExhaustedError) {
        return { kind: "skipped", reason: "rate_limited" };
      }
      const reason = errorMessage(error, credentials);
      // Only real unavailability counts against the provider's health: a
      // throttled or refused credential says nothing about the provider.
      if (classifyProviderFailure(error) === "unavailable") {
        this.recordHealth(provider.name, startedAt, false, reason);
      }

      this.startCooldown(target, error);
      return { kind: "failed", reason };
    }
  }

  /** Current health snapshot for a provider. */
  getProviderHealth(providerName: string): ProviderHealthSummary {
    const metrics = this.healthMonitor.getMetrics(providerName);
    if (!metrics) {
      return {
        provenance: "registry-default",
        status: "enabled",
        successRate: 1.0,
        avgLatency: 0,
      };
    }
    return {
      provenance: "observed",
      status: metrics.status,
      successRate: this.healthMonitor.getSuccessRate(providerName) ?? 1.0,
      avgLatency: metrics.avgLatencyMs,
    };
  }

  /** Clear recorded quota usage and any credential cooldowns. */
  resetRateLimits(): void {
    this.rateLimitTracker.reset();
    this.cooldowns.clear();
  }

  /**
   * Back off a credential the provider throttled or refused. A spent quota
   * covers the whole provider; a refusal covers only the data type refused
   * (a 403 may just mean the plan does not include that endpoint).
   */
  private startCooldown(target: Required<CooldownTarget>, error: unknown): void {
    const kind = classifyProviderFailure(error);
    if (kind === "rate_limited") {
      const seconds =
        (error instanceof ProviderError ? error.retryAfter : undefined) ??
        RATE_LIMIT_COOLDOWN_SECONDS;
      this.cooldowns.start({ ...target, scope: undefined }, seconds, kind);
      this.logger.warn(
        `${target.provider} reported its rate limit exceeded; backing off ${seconds}s`,
      );
    } else if (kind === "unauthorized") {
      this.cooldowns.start(target, UNAUTHORIZED_COOLDOWN_SECONDS, kind);
      this.logger.warn(
        `${target.provider} refused the credentials for ${target.scope}; ` +
          `not retrying for ${UNAUTHORIZED_COOLDOWN_SECONDS}s`,
      );
    }
  }

  private recordHealth(
    providerName: string,
    startedAt: number,
    success: boolean,
    error?: string,
  ): void {
    this.healthMonitor.recordRequest(providerName, {
      success,
      latencyMs: Date.now() - startedAt,
      timestamp: new Date(),
      ...(error !== undefined && { error }),
    });
  }

  /**
   * Get (or lazily create) the circuit breaker for a provider. Only real
   * unavailability trips it — a throttled or rejected credential is not a
   * failing provider — and its state transitions drive the provider's health
   * status.
   */
  private breakerFor(providerName: string): CircuitBreaker {
    let breaker = this.circuitBreakers.get(providerName);
    if (!breaker) {
      breaker = new CircuitBreaker({
        name: providerName,
        ...this.breakerSettings,
        logger: this.logger,
        isFailure: (error) => classifyProviderFailure(error) === "unavailable",
        onStateChange: (state) =>
          this.healthMonitor.setAvailability(
            providerName,
            AVAILABILITY_BY_STATE[state],
          ),
      });
      this.circuitBreakers.set(providerName, breaker);
    }
    return breaker;
  }
}
