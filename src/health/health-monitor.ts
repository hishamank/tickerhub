/**
 * Health Monitor
 *
 * The live, in-memory health picture per provider: a sliding window of recent
 * requests and the metrics derived from it.
 *
 * Status has two sources, in order of authority:
 *  - availability, reported by the caller that owns the circuit breaker
 *    (`setAvailability`): a provider whose breaker is open is `disabled`, one
 *    being probed is `degraded`;
 *  - the failure rate of the window: an available provider failing more than
 *    `degradedFailureRate` of its recent requests is `degraded`.
 */

import type { ProviderStatus } from "../types/provider.js";

export interface HealthMetrics {
  successCount: number;
  failureCount: number;
  avgLatencyMs: number;
  consecutiveFailures: number;
  status: ProviderStatus;
  lastSuccessAt?: Date;
  lastFailureAt?: Date;
}

export interface RequestResult {
  success: boolean;
  latencyMs: number;
  timestamp: Date;
  error?: string;
}

/** Whether the provider can currently be called at all. */
export type ProviderAvailability = "available" | "recovering" | "unavailable";

export interface HealthMonitorOptions {
  /** Requests kept in the sliding window. Default: 10. */
  windowSize?: number;
  /** Failure rate above which an available provider is `degraded`. Default: 0.3. */
  degradedFailureRate?: number;
  /** Requests needed before the failure rate is trusted. Default: 5. */
  minRequestsForRate?: number;
}

interface ProviderState {
  metrics: HealthMetrics;
  recent: RequestResult[];
  availability: ProviderAvailability;
}

export class HealthMonitor {
  private readonly providers = new Map<string, ProviderState>();
  private readonly windowSize: number;
  private readonly degradedFailureRate: number;
  private readonly minRequestsForRate: number;

  constructor(options: HealthMonitorOptions = {}) {
    this.windowSize = options.windowSize ?? 10;
    this.degradedFailureRate = options.degradedFailureRate ?? 0.3;
    this.minRequestsForRate = options.minRequestsForRate ?? 5;
  }

  /** Record a request result for a provider and refresh its metrics. */
  recordRequest(providerName: string, result: RequestResult): void {
    const state = this.stateFor(providerName);
    const { metrics, recent } = state;

    recent.push(result);
    if (recent.length > this.windowSize) recent.shift();

    if (result.success) {
      metrics.consecutiveFailures = 0;
      metrics.lastSuccessAt = result.timestamp;
    } else {
      metrics.consecutiveFailures++;
      metrics.lastFailureAt = result.timestamp;
    }

    const successes = recent.filter((r) => r.success);
    metrics.successCount = successes.length;
    metrics.failureCount = recent.length - successes.length;
    if (successes.length > 0) {
      const totalLatency = successes.reduce((sum, r) => sum + r.latencyMs, 0);
      metrics.avgLatencyMs = Math.round(totalLatency / successes.length);
    }

    metrics.status = this.deriveStatus(state);
  }

  /**
   * Report whether the provider can be called (driven by its circuit breaker).
   * Overrides the failure-rate status while the provider is not `available`.
   */
  setAvailability(
    providerName: string,
    availability: ProviderAvailability,
  ): void {
    const state = this.stateFor(providerName);
    state.availability = availability;
    state.metrics.status = this.deriveStatus(state);
  }

  /** Current health metrics for a provider, or null if it was never called. */
  getMetrics(providerName: string): HealthMetrics | null {
    return this.providers.get(providerName)?.metrics ?? null;
  }

  /** Health metrics for every provider that has been called. */
  getAllMetrics(): Map<string, HealthMetrics> {
    const all = new Map<string, HealthMetrics>();
    for (const [name, state] of this.providers) all.set(name, state.metrics);
    return all;
  }

  /** The recent request window for a provider (oldest first). */
  getRecentRequests(providerName: string): RequestResult[] {
    return [...(this.providers.get(providerName)?.recent ?? [])];
  }

  /** Success rate over the window (0.0–1.0), or null if there is no data. */
  getSuccessRate(providerName: string): number | null {
    const metrics = this.getMetrics(providerName);
    if (!metrics) return null;
    const total = metrics.successCount + metrics.failureCount;
    return total === 0 ? null : metrics.successCount / total;
  }

  /** False only for a provider that is currently `disabled`. */
  isHealthy(providerName: string): boolean {
    return this.getMetrics(providerName)?.status !== "disabled";
  }

  /** Forget a provider's health history. */
  reset(providerName: string): void {
    this.providers.delete(providerName);
  }

  /** Forget all health history. */
  resetAll(): void {
    this.providers.clear();
  }

  private stateFor(providerName: string): ProviderState {
    let state = this.providers.get(providerName);
    if (!state) {
      state = {
        metrics: {
          successCount: 0,
          failureCount: 0,
          avgLatencyMs: 0,
          consecutiveFailures: 0,
          status: "enabled",
        },
        recent: [],
        availability: "available",
      };
      this.providers.set(providerName, state);
    }
    return state;
  }

  private deriveStatus(state: ProviderState): ProviderStatus {
    if (state.availability === "unavailable") return "disabled";
    if (state.availability === "recovering") return "degraded";

    const { successCount, failureCount } = state.metrics;
    const total = successCount + failureCount;
    if (total < this.minRequestsForRate) return "enabled";
    return failureCount / total > this.degradedFailureRate
      ? "degraded"
      : "enabled";
  }
}
