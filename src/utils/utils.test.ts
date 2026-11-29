import { describe, it, expect } from "vitest";
import { mapWithConcurrency } from "./concurrency.js";
import {
  credentialFingerprint,
  KEYLESS_FINGERPRINT,
} from "./credential-fingerprint.js";

describe("mapWithConcurrency", () => {
  it("preserves input order", async () => {
    const result = await mapWithConcurrency([30, 10, 20], 3, async (ms) => {
      await new Promise((r) => setTimeout(r, ms / 10));
      return ms;
    });
    expect(result).toEqual([30, 10, 20]);
  });

  it("never runs more than `limit` operations at once", async () => {
    let inFlight = 0;
    let peak = 0;
    await mapWithConcurrency(Array.from({ length: 20 }), 4, async () => {
      peak = Math.max(peak, ++inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight--;
    });
    expect(peak).toBe(4);
  });

  it("handles an empty input and rejects on failure", async () => {
    expect(await mapWithConcurrency([], 5, async (x) => x)).toEqual([]);
    await expect(
      mapWithConcurrency([1, 2], 2, async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
  });
});

describe("credentialFingerprint", () => {
  it("is stable, distinguishes credential sets, and never exposes the key", () => {
    const a = credentialFingerprint({ api_key: "secret-key-1" });
    expect(a).toBe(credentialFingerprint({ api_key: "secret-key-1" }));
    expect(a).not.toBe(credentialFingerprint({ api_key: "secret-key-2" }));
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(a).not.toContain("secret");
  });

  it("uses a fixed bucket for keyless callers", () => {
    expect(credentialFingerprint(null)).toBe(KEYLESS_FINGERPRINT);
  });

  it("keeps the persisted derivation (durable rate-limit rows are keyed by it)", () => {
    // sha256('{"api_key":"k1"}') truncated to 16 hex chars.
    expect(credentialFingerprint({ api_key: "k1" })).toBe("4ae954e6082fe38c");
  });

  it("does not depend on the credentials' key order", () => {
    const ordered = credentialFingerprint({ api_key: "k", api_secret: "s" });
    expect(credentialFingerprint({ api_secret: "s", api_key: "k" })).toBe(ordered);
  });
});
