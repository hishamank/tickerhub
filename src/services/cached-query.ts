/**
 * The seam between aggregation and caching.
 *
 * Runs an aggregator query through the SWR cache, translating its
 * `QueryResult` into what the cache needs: who served the data, and whether the
 * result is data worth caching, a "no data" answer (returned, never stored), or
 * only a placeholder for an outage.
 */

import type { SwrCache } from "../cache/swr-cache.js";
import type { OperationName } from "../cache/ttl-config.js";
import {
  hasData,
  type ProviderAttempt,
  type QueryResult,
} from "../aggregator/provider-query-engine.js";
import type { LoadResult, SwrOptions } from "../types/cache.js";
import { SYSTEM_USER, type MarketDataResponse } from "../types/provider.js";

/** Options every cached service method accepts. */
export interface CachedQueryOptions {
  /** Bypass the cache and fetch from providers now. */
  forceRefresh?: boolean;
}

const MAX_REASON_LENGTH = 120;

function describeAttempt(attempt: ProviderAttempt): string {
  if (!attempt.reason) return `${attempt.provider} (${attempt.outcome})`;
  const reason =
    attempt.reason.length > MAX_REASON_LENGTH
      ? `${attempt.reason.slice(0, MAX_REASON_LENGTH)}…`
      : attempt.reason;
  return `${attempt.provider} (${attempt.outcome}: ${reason})`;
}

/** Explain why no provider answered, for `metadata.warnings`. */
function unansweredWarning(attempts: readonly ProviderAttempt[]): string {
  if (attempts.length === 0) {
    return "No provider is available for this request";
  }
  return `No provider answered: ${attempts.map(describeAttempt).join(", ")}`;
}

export function toLoadResult<T>(result: QueryResult<T>): LoadResult<T> {
  if (result.answered) {
    return {
      data: result.data,
      provider: result.provider,
      ...(!hasData(result.data) && { skipWrite: true }),
    };
  }
  return {
    data: result.data,
    provider: null,
    cacheable: false,
    warnings: [unansweredWarning(result.attempts)],
  };
}

/**
 * Serve `query` through the SWR cache under `operation`'s TTL policy.
 *
 * `userId` scopes request coalescing: the cache entry is shared by everyone,
 * but a concurrent miss only joins an in-flight fetch made for the same user,
 * since another user's credentials may produce a different (or no) answer.
 */
export function cachedQuery<T>(
  cache: SwrCache,
  operation: OperationName,
  key: unknown[],
  query: () => Promise<QueryResult<T>>,
  options: CachedQueryOptions | undefined,
  userId: string,
): Promise<MarketDataResponse<T>> {
  const swrOptions: SwrOptions = {
    ...(options?.forceRefresh && { forceRefresh: true }),
    ...(userId !== SYSTEM_USER && { coalesceKey: userId }),
  };
  return cache.load(
    operation,
    key,
    async () => toLoadResult(await query()),
    swrOptions,
  );
}

/** A date as its `YYYY-MM-DD` day, for cache keys. */
export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}
