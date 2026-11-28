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
 * of them is counted. A provider that answers 429 anyway (its own counter and
 * ours can disagree — shared keys, restarts) is put on a cooldown via
 * `penalize`.
 */

import { silentLogger } from "../logging/index.js";
import type { Logger } from "../ports/logger.js";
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

/** Cooldown applied when a provider reports 429 without a Retry-After. */
const DEFAULT_COOLDOWN_SECONDS = 60;

type Credentials = Record<string, string> | null;

/** Remaining requests per window; -1 means "no limit / not tracked". */
export interface RemainingBudget {
  minute: number;
  hour: number;
  day: number;
  month: number;
}

export class RateLimitTracker {
  /** Provider-imposed cooldowns: `${fingerprint}:${provider}` → epoch ms. */
  private readonly cooldownUntil = new Map<string, number>();

  constructor(
    private readonly store: RateLimitStore,
    private readonly logger: Logger = silentLogger,
  ) {}

  /**
   * Consume one request if every limited window has budget and no cooldown is
   * active. Returns false — consuming nothing — when the provider must be
   * skipped.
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

  /**
   * True if a provider-imposed cooldown is active, or any window with a limit
   * is at/over quota in its active period.
   */
  isExhausted(
    credentials: Credentials,
    providerName: string,
    limits: RateLimits,
  ): boolean {
    const keyHash = credentialFingerprint(credentials);
    const now = Date.now();

    const cooldownKey = `${keyHash}:${providerName}`;
    const cooldown = this.cooldownUntil.get(cooldownKey);
    if (cooldown !== undefined) {
      if (now < cooldown) return true;
      this.cooldownUntil.delete(cooldownKey);
    }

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

  /**
   * Back off a provider that reported its quota spent (HTTP 429). The cooldown
   * is process-local: it covers the gap between our counters and the
   * provider's, not durable budget tracking.
   */
  penalize(
    credentials: Credentials,
    providerName: string,
    retryAfterSeconds: number = DEFAULT_COOLDOWN_SECONDS,
  ): void {
    const until = Date.now() + Math.max(0, retryAfterSeconds) * 1000;
    this.cooldownUntil.set(
      `${credentialFingerprint(credentials)}:${providerName}`,
      until,
    );
    this.logger.warn(
      `${providerName} reported its rate limit exceeded; backing off ${retryAfterSeconds}s`,
    );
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

  /** Clear all recorded usage and cooldowns. */
  reset(): void {
    this.store.reset();
    this.cooldownUntil.clear();
  }
}
