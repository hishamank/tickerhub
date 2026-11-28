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
});
