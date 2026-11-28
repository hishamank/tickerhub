import { describe, it, expect, vi, afterEach } from "vitest";
import { ProviderCooldowns } from "./provider-cooldowns.js";

afterEach(() => vi.useRealTimers());

const key = { api_key: "k1" };

describe("ProviderCooldowns", () => {
  it("is inactive until started", () => {
    expect(new ProviderCooldowns().active("finnhub", key)).toBeNull();
  });

  it("blocks a credential on a provider until the cooldown passes", () => {
    vi.useFakeTimers();
    const cooldowns = new ProviderCooldowns();
    cooldowns.start("finnhub", key, 30, "rate_limited");

    expect(cooldowns.active("finnhub", key)).toBe("rate_limited");
    vi.advanceTimersByTime(29_000);
    expect(cooldowns.active("finnhub", key)).toBe("rate_limited");
    vi.advanceTimersByTime(2_000);
    expect(cooldowns.active("finnhub", key)).toBeNull();
  });

  it("is scoped to the credential set and the provider", () => {
    const cooldowns = new ProviderCooldowns();
    cooldowns.start("finnhub", key, 60, "unauthorized");

    expect(cooldowns.active("finnhub", key)).toBe("unauthorized");
    expect(cooldowns.active("finnhub", { api_key: "k2" })).toBeNull();
    expect(cooldowns.active("finnhub", null)).toBeNull();
    expect(cooldowns.active("fmp", key)).toBeNull();
  });

  it("clear lifts every cooldown", () => {
    const cooldowns = new ProviderCooldowns();
    cooldowns.start("finnhub", key, 3600, "rate_limited");
    cooldowns.clear();
    expect(cooldowns.active("finnhub", key)).toBeNull();
  });
});
