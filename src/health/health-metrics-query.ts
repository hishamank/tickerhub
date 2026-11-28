/**
 * Health Metrics Query
 *
 * Read model over the live health monitor and rate-limit tracker, for
 * monitoring and dashboards: per-provider metrics, remaining quota, recent
 * errors, and a system summary.
 */

import type { HealthMetrics, HealthMonitor } from "./health-monitor.js";
import type { RateLimitTracker } from "../rate-limiting/tracker.js";
import type { ProviderStatus } from "../types/provider.js";

export interface ProviderHealthMetrics {
  name: string;
  status: ProviderStatus;
  successCount: number;
  failureCount: number;
  avgLatencyMs: number;
  consecutiveFailures: number;
  lastSuccessAt: Date | null;
  lastFailureAt: Date | null;
  /** Success rate over the recent window, as a percentage (0–100). */
  successRate: number;
}

/**
 * Remaining rate-limit budget for a provider/credential pair. Values are
 * `undefined` when no limit of that period is tracked (i.e. unlimited or unused).
 */
export interface ProviderRateLimitStatus {
  provider: string;
  remaining: {
    perMinute?: number | undefined;
    perHour?: number | undefined;
    perDay?: number | undefined;
    perMonth?: number | undefined;
  };
}

/** A recent failed request for a provider. */
export interface ProviderErrorInfo {
  timestamp: Date;
  errorMessage: string;
}

export interface SystemHealthSummary {
  totalProviders: number;
  enabledProviders: number;
  disabledProviders: number;
  /** Success rate across all providers, as a percentage (0–100). */
  overallSuccessRate: number;
  avgLatencyMs: number;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

const percentage = (part: number, total: number): number =>
  total > 0 ? round2((part / total) * 100) : 0;

function toProviderMetrics(
  name: string,
  metrics: HealthMetrics,
): ProviderHealthMetrics {
  return {
    name,
    status: metrics.status,
    successCount: metrics.successCount,
    failureCount: metrics.failureCount,
    avgLatencyMs: metrics.avgLatencyMs,
    consecutiveFailures: metrics.consecutiveFailures,
    lastSuccessAt: metrics.lastSuccessAt ?? null,
    lastFailureAt: metrics.lastFailureAt ?? null,
    successRate: percentage(
      metrics.successCount,
      metrics.successCount + metrics.failureCount,
    ),
  };
}

export class HealthMetricsQuery {
  constructor(
    private readonly healthMonitor: HealthMonitor,
    private readonly rateLimitTracker: RateLimitTracker,
  ) {}

  /** Health metrics for every provider that has been called. */
  async getAllProviderMetrics(): Promise<ProviderHealthMetrics[]> {
    return [...this.healthMonitor.getAllMetrics()].map(([name, metrics]) =>
      toProviderMetrics(name, metrics),
    );
  }

  /** Health metrics for one provider, or null if it was never called. */
  async getProviderMetrics(
    providerName: string,
  ): Promise<ProviderHealthMetrics | null> {
    const metrics = this.healthMonitor.getMetrics(providerName);
    return metrics ? toProviderMetrics(providerName, metrics) : null;
  }

  /**
   * Get the remaining rate-limit budget for a provider. Pass the same
   * credentials used for requests (budgets are tracked per credential set);
   * omit for the shared/system bucket.
   */
  async getRateLimitStatus(
    providerName: string,
    credentials: Record<string, string> | null = null,
  ): Promise<ProviderRateLimitStatus> {
    const budget = this.rateLimitTracker.getRemainingBudget(
      credentials,
      providerName,
    );
    const tracked = (value: number): number | undefined =>
      value >= 0 ? value : undefined;
    return {
      provider: providerName,
      remaining: {
        perMinute: tracked(budget.minute),
        perHour: tracked(budget.hour),
        perDay: tracked(budget.day),
        perMonth: tracked(budget.month),
      },
    };
  }

  /**
   * Get recent failed requests for a provider (newest first), drawn from the
   * health monitor's in-memory request window.
   */
  async getRecentErrors(
    providerName: string,
    limit: number = 10,
  ): Promise<ProviderErrorInfo[]> {
    return this.healthMonitor
      .getRecentRequests(providerName)
      .filter((r) => !r.success)
      .slice(-limit)
      .reverse()
      .map((r) => ({
        timestamp: r.timestamp,
        errorMessage: r.error ?? "Unknown error",
      }));
  }

  /** Overall system health summary. */
  async getSystemHealthSummary(): Promise<SystemHealthSummary> {
    const all = await this.getAllProviderMetrics();
    const count = (status: ProviderStatus): number =>
      all.filter((m) => m.status === status).length;
    const sum = (pick: (m: ProviderHealthMetrics) => number): number =>
      all.reduce((total, m) => total + pick(m), 0);

    const successes = sum((m) => m.successCount);
    const failures = sum((m) => m.failureCount);

    return {
      totalProviders: all.length,
      enabledProviders: count("enabled"),
      disabledProviders: count("disabled"),
      overallSuccessRate: percentage(successes, successes + failures),
      avgLatencyMs:
        all.length > 0 ? round2(sum((m) => m.avgLatencyMs) / all.length) : 0,
    };
  }
}
