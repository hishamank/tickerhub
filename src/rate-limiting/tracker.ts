/**
 * Rate Limit Tracker
 *
 * Tracks per-key rate-limit consumption across minute/hour/day/month windows.
 * Budget is PER KEY (each credential set gets its own budget), not global;
 * keys are identified by a credential fingerprint, never the raw key.
 *
 * The window arithmetic lives here; the per-window state is held by an injected
 * RateLimitStore (in-memory by default, SQLite for durable budgets).
 *
 * `tryAcquire` is the hot-path entry point: it checks and consumes in one
 * synchronous step, so concurrent requests cannot all pass the check before any
 * of them is counted.
 */

import type {
  RateLimitStore,
  RateLimitWindow,
  RateLimitWindowState,
} from "../ports/rate-limit-store.js";
import type { RateLimits } from "../types/provider.js";
import { credentialFingerprint } from "../utils/credential-fingerprint.js";

export type { RateLimits };

const WINDOW_MS: Record<RateLimitWindow, number> = {
  minute: 60 * 1000,
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  month: 30 * 24 * 60 * 60 * 1000, // rolling 30-day window
};

const WINDOW_LIMIT: Record<RateLimitWindow, keyof RateLimits> = {
  minute: "perMinute",
  hour: "perHour",
  day: "perDay",
  month: "perMonth",
};

const WINDOWS = Object.keys(WINDOW_MS) as RateLimitWindow[];

type Credentials = Record<string, string> | null;

/** Remaining requests per window; -1 means "no limit / not tracked". */
export interface RemainingBudget {
  minute: number;
  hour: number;
  day: number;
  month: number;
}

export class RateLimitTracker {
  constructor(private readonly store: RateLimitStore) {}

  /**
   * Consume one request if every limited window has budget. Returns false —
   * consuming nothing — when the provider must be skipped.
   */
  tryAcquire(
    credentials: Credentials,
    providerName: string,
    limits: RateLimits,
  ): boolean {
    if (this.isExhausted(credentials, providerName, limits)) return false;
    this.record(credentials, providerName, limits);
    return true;
  }

  /** Record one consumed request against every window that has a limit. */
  record(
    credentials: Credentials,
    providerName: string,
    limits: RateLimits,
  ): void {
    const keyHash = credentialFingerprint(credentials);
    const now = Date.now();

    for (const window of WINDOWS) {
      const limit = limits[WINDOW_LIMIT[window]] ?? null;
      if (limit === null) continue;

      const state = this.store.get(keyHash, providerName, window);
      const next: RateLimitWindowState =
        state && now - state.windowStart < WINDOW_MS[window]
          ? { used: state.used + 1, limit, windowStart: state.windowStart }
          : { used: 1, limit, windowStart: now };
      this.store.set(keyHash, providerName, window, next);
    }
  }

  /** True if any window with a limit is at/over quota in its active period. */
  isExhausted(
    credentials: Credentials,
    providerName: string,
    limits: RateLimits,
  ): boolean {
    const keyHash = credentialFingerprint(credentials);
    const now = Date.now();

    for (const window of WINDOWS) {
      const limit = limits[WINDOW_LIMIT[window]] ?? null;
      if (limit === null) continue;

      const state = this.store.get(keyHash, providerName, window);
      if (!state) continue;
      if (now - state.windowStart >= WINDOW_MS[window]) continue; // expired → fresh
      if (state.used >= limit) return true;
    }

    return false;
  }

  /** Remaining budget per window for a provider (-1 if not limited/tracked). */
  getRemainingBudget(
    credentials: Credentials,
    providerName: string,
  ): RemainingBudget {
    const keyHash = credentialFingerprint(credentials);
    const now = Date.now();
    const remaining: RemainingBudget = {
      minute: -1,
      hour: -1,
      day: -1,
      month: -1,
    };

    for (const window of WINDOWS) {
      const state = this.store.get(keyHash, providerName, window);
      if (!state) continue;
      remaining[window] =
        now - state.windowStart >= WINDOW_MS[window]
          ? state.limit
          : Math.max(0, state.limit - state.used);
    }

    return remaining;
  }

  /** Clear all recorded usage. */
  reset(): void {
    this.store.reset();
  }
}
