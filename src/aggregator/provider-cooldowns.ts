/**
 * ProviderCooldowns — temporary, per-credential blocks on a provider.
 *
 * Some failures are about the *credential*, not the provider: the key is out
 * of quota (HTTP 429) or was refused (401/403). Those must stop further calls
 * with that key without touching provider-wide state — in a multi-tenant
 * setup one tenant's bad key must not open the circuit for everyone else.
 *
 * A cooldown may be narrowed to a `scope` (a data type). A spent quota blocks
 * the key for the whole provider. A refusal blocks it only for the data type
 * that was refused, because providers also answer 403 for an endpoint the
 * key's plan does not include — which says nothing about the endpoints it does.
 *
 * Cooldowns are process-local: they bridge the gap until the provider would
 * accept the credential again, not durable state. The map is bounded, since
 * per-user credentials make the key space open-ended: past `maxEntries` it
 * drops expired cooldowns, then the oldest ones, down to the cap.
 */

import type { ProviderCredentials } from "../ports/credential-provider.js";
import { credentialFingerprint } from "../utils/credential-fingerprint.js";

export type CooldownReason = "rate_limited" | "unauthorized";

interface Cooldown {
  until: number;
  reason: CooldownReason;
}

export interface CooldownTarget {
  provider: string;
  credentials: ProviderCredentials | null;
  /** Narrow the cooldown to one data type; omit to cover the whole provider. */
  scope?: string;
}

const DEFAULT_MAX_ENTRIES = 2000;

export class ProviderCooldowns {
  private readonly cooldowns = new Map<string, Cooldown>();
  private readonly maxEntries: number;

  constructor(maxEntries: number = DEFAULT_MAX_ENTRIES) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  /** Block the target for `seconds`. */
  start(target: CooldownTarget, seconds: number, reason: CooldownReason): void {
    const key = this.key(target);
    // Re-insert so the map's iteration order tracks recency.
    this.cooldowns.delete(key);
    this.cooldowns.set(key, {
      until: Date.now() + Math.max(0, seconds) * 1000,
      reason,
    });
    if (this.cooldowns.size > this.maxEntries) this.evict();
  }

  /**
   * Why this credential is currently blocked on the provider for `scope`, if it
   * is: either a provider-wide cooldown or one specific to the scope.
   */
  active(target: Required<CooldownTarget>): CooldownReason | null {
    return (
      this.lookup(this.key({ ...target, scope: undefined })) ??
      this.lookup(this.key(target))
    );
  }

  clear(): void {
    this.cooldowns.clear();
  }

  /** Number of cooldowns held (including not-yet-swept expired ones). */
  get size(): number {
    return this.cooldowns.size;
  }

  /** Drop expired cooldowns, then the oldest ones, down to the cap. */
  private evict(): void {
    const now = Date.now();
    for (const [key, cooldown] of this.cooldowns) {
      if (now >= cooldown.until) this.cooldowns.delete(key);
    }
    for (const key of this.cooldowns.keys()) {
      if (this.cooldowns.size <= this.maxEntries) break;
      this.cooldowns.delete(key);
    }
  }

  private lookup(key: string): CooldownReason | null {
    const cooldown = this.cooldowns.get(key);
    if (!cooldown) return null;
    if (Date.now() >= cooldown.until) {
      this.cooldowns.delete(key);
      return null;
    }
    return cooldown.reason;
  }

  private key({ provider, credentials, scope }: CooldownTarget): string {
    const base = `${provider}:${credentialFingerprint(credentials)}`;
    return scope === undefined ? base : `${base}:${scope}`;
  }
}
