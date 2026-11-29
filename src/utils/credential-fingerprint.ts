/**
 * Stable, non-reversible identifier for a credential set.
 *
 * Rate-limit budgets and pooled provider instances are scoped per credential
 * set. Raw keys must never be used as map keys or persisted, so both are keyed
 * by this fingerprint instead.
 *
 * The derivation is a persisted format: `SqliteRateLimitStore` rows are keyed
 * by it, so changing it would orphan existing daily/monthly budgets. Keys are
 * serialized in sorted order so the fingerprint does not depend on property
 * insertion order; for single-key and already-sorted credential sets this is
 * byte-identical to the original `JSON.stringify(credentials)` derivation.
 */

import { createHash } from "node:crypto";

/** Fingerprint shared by every keyless caller. */
export const KEYLESS_FINGERPRINT = "no-key";

export function credentialFingerprint(
  credentials: Record<string, string> | null,
): string {
  if (!credentials) return KEYLESS_FINGERPRINT;
  return createHash("sha256")
    .update(JSON.stringify(credentials, Object.keys(credentials).sort()))
    .digest("hex")
    .slice(0, 16);
}
