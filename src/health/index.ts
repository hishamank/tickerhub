/**
 * Health Module
 *
 * Live provider health (HealthMonitor), its read model (HealthMetricsQuery),
 * and the snapshot-to-store flush.
 */

export {
  HealthMonitor,
  type HealthMetrics,
  type HealthMonitorOptions,
  type ProviderAvailability,
  type RequestResult,
} from "./health-monitor.js";
export {
  HealthMetricsQuery,
  type ProviderHealthMetrics,
  type ProviderRateLimitStatus,
  type ProviderErrorInfo,
} from "./health-metrics-query.js";
export { flushHealthMetrics } from "./flush.js";
