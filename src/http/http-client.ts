/**
 * HttpClient — the single outbound-HTTP seam for REST providers.
 *
 * Every provider request goes through here so that it carries a deadline: a
 * hung upstream must not stall the fallback chain behind it. Each request also
 * claims from the current call's quota (see `request-budget.ts`). The transport is
 * injectable (tests, proxies, instrumentation) and otherwise resolves the
 * global `fetch` at call time.
 */

import { ProviderError, ProviderErrorCode } from "../errors/provider-error.js";
import { claimRequest } from "./request-budget.js";

export const DEFAULT_HTTP_TIMEOUT_MS = 15_000;

export interface HttpClient {
  /**
   * `fetch` with a deadline. Rejects with a retryable `ProviderError(TIMEOUT)`
   * when the deadline passes; any other transport failure is rethrown as-is
   * for the provider to map. A caller-supplied `init.signal` replaces the
   * default deadline.
   */
  fetch(url: string | URL, init?: RequestInit): Promise<Response>;
  /**
   * The per-request deadline in milliseconds, for callers that cannot route
   * through `fetch` (SDK clients) and enforce it with `withTimeout`. Optional
   * so minimal `{ fetch }` stand-ins stay assignable.
   */
  readonly timeoutMs?: number;
}

export interface HttpClientOptions {
  /** Per-request deadline in milliseconds. Default: 15s. */
  timeoutMs?: number;
  /** Transport override. Default: the global `fetch`, resolved per call. */
  fetch?: typeof globalThis.fetch;
}

/** True for the rejection `AbortSignal.timeout` produces. */
export function isTimeoutError(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;

  return {
    timeoutMs,
    async fetch(url, init) {
      claimRequest();
      const transport = options.fetch ?? globalThis.fetch;
      const signal = init?.signal ?? AbortSignal.timeout(timeoutMs);
      try {
        return await transport(url, { ...init, signal });
      } catch (error) {
        if (isTimeoutError(error)) {
          throw new ProviderError(
            ProviderErrorCode.TIMEOUT,
            `Request timed out after ${timeoutMs}ms`,
            true,
          );
        }
        throw error;
      }
    },
  };
}

/**
 * Race `promise` against a deadline: rejects with a retryable
 * `ProviderError(TIMEOUT)` once `timeoutMs` passes. The timer is always
 * cleared, so a settled call leaves no open handle behind.
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  context: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new ProviderError(
          ProviderErrorCode.TIMEOUT,
          `${context} timed out after ${timeoutMs}ms`,
          true,
        ),
      );
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** Shared default client for providers constructed without a context. */
export const defaultHttpClient: HttpClient = createHttpClient();
