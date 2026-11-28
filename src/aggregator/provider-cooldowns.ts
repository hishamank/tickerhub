/**
 * ProviderCooldowns — temporary, per-credential blocks on a provider.
 *
 * Some failures are about the *credential*, not the provider: the key is out
 * of quota (HTTP 429) or rejected (401/403). Those must stop further calls
 * with that key without touching provider-wide state — in a multi-tenant
 * setup one tenant's bad key must not open the circuit for everyone else.
 *
 * Cooldowns are process-local: they bridge the gap until the provider would
 * accept the credential again, not durable state.
 */

import type { ProviderCredentials } from "../ports/credential-provider.js";
import { credentialFingerprint } from "../utils/credential-fingerprint.js";

export type CooldownReason = "rate_limited" | "unauthorized";

interface Cooldown {
  until: number;
  reason: CooldownReason;
}

export class ProviderCooldowns {
  private readonly cooldowns = new Map<string, Cooldown>();

  /** Block `provider` for this credential set for `seconds`. */
  start(
    provider: string,
    credentials: ProviderCredentials | null,
    seconds: number,
    reason: CooldownReason,
  ): void {
    this.cooldowns.set(this.key(provider, credentials), {
      until: Date.now() + Math.max(0, seconds) * 1000,
      reason,
    });
  }

  /** Why this credential set is currently blocked on `provider`, if it is. */
  active(
    provider: string,
    credentials: ProviderCredentials | null,
  ): CooldownReason | null {
    const key = this.key(provider, credentials);
    const cooldown = this.cooldowns.get(key);
    if (!cooldown) return null;
    if (Date.now() >= cooldown.until) {
      this.cooldowns.delete(key);
      return null;
    }
    return cooldown.reason;
  }

  clear(): void {
    this.cooldowns.clear();
  }

  private key(
    provider: string,
    credentials: ProviderCredentials | null,
  ): string {
    return `${provider}:${credentialFingerprint(credentials)}`;
  }
}
