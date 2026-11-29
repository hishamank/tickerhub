import { describe, it, expect, vi, afterEach } from "vitest";
import { ProviderCooldowns } from "./provider-cooldowns.js";

afterEach(() => vi.useRealTimers());

const key = { api_key: "k1" };
const on = (provider: string, scope: string, credentials: typeof key | null = key) => ({
  provider,
  credentials,
  scope,
});

describe("ProviderCooldowns", () => {
  it("is inactive until started", () => {
    expect(new ProviderCooldowns().active(on("finnhub", "prices"))).toBeNull();
  });

  it("blocks a credential on a provider until the cooldown passes", () => {
    vi.useFakeTimers();
    const cooldowns = new ProviderCooldowns();
    cooldowns.start({ provider: "finnhub", credentials: key }, 30, "rate_limited");

    expect(cooldowns.active(on("finnhub", "prices"))).toBe("rate_limited");
    vi.advanceTimersByTime(29_000);
    expect(cooldowns.active(on("finnhub", "prices"))).toBe("rate_limited");
    vi.advanceTimersByTime(2_000);
    expect(cooldowns.active(on("finnhub", "prices"))).toBeNull();
  });

  it("a provider-wide cooldown covers every data type", () => {
    const cooldowns = new ProviderCooldowns();
    cooldowns.start({ provider: "finnhub", credentials: key }, 60, "rate_limited");
    expect(cooldowns.active(on("finnhub", "prices"))).toBe("rate_limited");
    expect(cooldowns.active(on("finnhub", "news"))).toBe("rate_limited");
  });

  it("a scoped cooldown covers only its data type", () => {
    const cooldowns = new ProviderCooldowns();
    cooldowns.start(on("finnhub", "ratings"), 60, "unauthorized");
    expect(cooldowns.active(on("finnhub", "ratings"))).toBe("unauthorized");
    expect(cooldowns.active(on("finnhub", "prices"))).toBeNull();
  });

  it("is scoped to the credential set and the provider", () => {
    const cooldowns = new ProviderCooldowns();
    cooldowns.start({ provider: "finnhub", credentials: key }, 60, "rate_limited");

    expect(cooldowns.active(on("finnhub", "prices", { api_key: "k2" }))).toBeNull();
    expect(cooldowns.active(on("finnhub", "prices", null))).toBeNull();
    expect(cooldowns.active(on("fmp", "prices"))).toBeNull();
  });

  it("clear lifts every cooldown", () => {
    const cooldowns = new ProviderCooldowns();
    cooldowns.start({ provider: "finnhub", credentials: key }, 3600, "rate_limited");
    cooldowns.start(on("finnhub", "ratings"), 3600, "unauthorized");
    cooldowns.clear();
    expect(cooldowns.active(on("finnhub", "ratings"))).toBeNull();
  });

  describe("bounded size", () => {
    const wide = (provider: string) => ({ provider, credentials: key });

    it("sweeps expired cooldowns before evicting active ones", () => {
      vi.useFakeTimers();
      const cooldowns = new ProviderCooldowns(2);
      // The expired entry is not the oldest: plain oldest-first eviction
      // would drop "older" instead.
      cooldowns.start(wide("older"), 60, "rate_limited");
      cooldowns.start(wide("expired"), 1, "rate_limited");
      vi.advanceTimersByTime(2_000);
      cooldowns.start(wide("newer"), 60, "rate_limited");

      expect(cooldowns.size).toBe(2);
      expect(cooldowns.active(on("older", "prices"))).toBe("rate_limited");
      expect(cooldowns.active(on("newer", "prices"))).toBe("rate_limited");
    });

    it("evicts the oldest active cooldowns past the cap", () => {
      const cooldowns = new ProviderCooldowns(2);
      cooldowns.start(wide("a"), 60, "rate_limited");
      cooldowns.start(wide("b"), 60, "rate_limited");
      cooldowns.start(wide("a"), 60, "rate_limited"); // refreshes a's recency
      cooldowns.start(wide("c"), 60, "rate_limited");

      expect(cooldowns.size).toBe(2);
      expect(cooldowns.active(on("b", "prices"))).toBeNull();
      expect(cooldowns.active(on("a", "prices"))).toBe("rate_limited");
      expect(cooldowns.active(on("c", "prices"))).toBe("rate_limited");
    });

    it("clamps the cap to at least one entry", () => {
      const cooldowns = new ProviderCooldowns(0);
      cooldowns.start(wide("a"), 60, "rate_limited");
      cooldowns.start(wide("b"), 60, "rate_limited");
      expect(cooldowns.size).toBe(1);
      expect(cooldowns.active(on("b", "prices"))).toBe("rate_limited");
    });
  });
});
