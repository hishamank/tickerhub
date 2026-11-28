/**
 * HttpClient — the single outbound-HTTP seam for REST providers.
 *
 * Every provider request goes through here so that it carries a deadline: a
 * hung upstream must not stall the fallback chain behind it. The transport is
 * injectable (tests, proxies, instrumentation) and otherwise resolves the
 * global `fetch` at call time.
 */

import { ProviderError, ProviderErrorCode } from "../errors/provider-error.js";

export const DEFAULT_HTTP_TIMEOUT_MS = 15_000;

export interface HttpClient {
  /**
   * `fetch` with a deadline. Rejects with a retryable `ProviderError(TIMEOUT)`
   * when the deadline passes; any other transport failure is rethrown as-is
   * for the provider to map. A caller-supplied `init.signal` replaces the
   * default deadline.
   */
  fetch(url: string | URL, init?: RequestInit): Promise<Response>;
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
    async fetch(url, init) {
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

/** Shared default client for providers constructed without a context. */
export const defaultHttpClient: HttpClient = createHttpClient();
