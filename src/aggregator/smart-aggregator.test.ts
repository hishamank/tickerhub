import { describe, it, expect, vi } from "vitest";
import { ProviderError, ProviderErrorCode } from "../errors/provider-error.js";
import {
  buildCore,
  configRecord,
  fakeDefinition,
  quote,
} from "../__tests__/helpers.js";

const notFound = () =>
  new ProviderError(ProviderErrorCode.SYMBOL_NOT_FOUND, "unknown symbol");

describe("SmartAggregator", () => {
  it("falls back to the next provider when the first returns null", async () => {
    const p1 = vi.fn(async () => null);
    const p2 = vi.fn(async () => quote(42));
    const { aggregator } = buildCore({
      definitions: [
        fakeDefinition("p1", { fetchQuote: p1 }),
        fakeDefinition("p2", { fetchQuote: p2 }),
      ],
    });

    const result = await aggregator.fetchQuote("AAPL");

    expect(result.data?.price).toBe(42);
    expect(result.provider).toBe("p2");
    expect(result.answered).toBe(true);
    expect(result.attempts.map((a) => [a.provider, a.outcome])).toEqual([
      ["p1", "empty"],
      ["p2", "served"],
    ]);
    expect(p1).toHaveBeenCalledTimes(1);
    expect(p2).toHaveBeenCalledTimes(1);
  });

  it("falls back to the next provider when the first throws", async () => {
    const { aggregator } = buildCore({
      definitions: [
        fakeDefinition("p1", {
          fetchQuote: async () => {
            throw new Error("boom");
          },
        }),
        fakeDefinition("p2", { fetchQuote: async () => quote(7) }),
      ],
    });

    const result = await aggregator.fetchQuote("AAPL");

    expect(result.data?.price).toBe(7);
    expect(result.attempts[0]).toMatchObject({
      provider: "p1",
      outcome: "failed",
      reason: "boom",
    });
  });

  it("skips providers that require a key when none is resolved", async () => {
    const p1 = vi.fn(async () => quote(1));
    const p2 = vi.fn(async () => quote(2));
    const { aggregator } = buildCore({
      definitions: [
        fakeDefinition("p1", { fetchQuote: p1 }, { requiresKey: true }),
        fakeDefinition("p2", { fetchQuote: p2 }),
      ],
    });

    const result = await aggregator.fetchQuote("AAPL");

    expect(result.data?.price).toBe(2);
    expect(result.attempts[0]).toEqual({
      provider: "p1",
      outcome: "skipped",
      reason: "missing_credentials",
    });
    expect(p1).not.toHaveBeenCalled();
  });

  it("skips providers that do not implement the capability", async () => {
    const { aggregator } = buildCore({
      definitions: [
        fakeDefinition("no-dividends", {}, { capabilities: ["dividends"] }),
        fakeDefinition(
          "has-dividends",
          { fetchDividends: async () => [{ exDate: new Date(0), amount: 1 }] },
          { capabilities: ["dividends"] },
        ),
      ],
      priorities: { dividends: ["no-dividends", "has-dividends"] },
    });

    const result = await aggregator.fetchDividends("AAPL");

    expect(result.provider).toBe("has-dividends");
    expect(result.attempts[0]).toMatchObject({
      provider: "no-dividends",
      outcome: "skipped",
      reason: "unsupported",
    });
  });

  it("reports an answered-but-empty result when providers have no data", async () => {
    const { aggregator } = buildCore({
      definitions: [fakeDefinition("p1", { fetchQuote: async () => null })],
    });

    const result = await aggregator.fetchQuote("AAPL");

    expect(result).toMatchObject({ data: null, provider: null, answered: true });
  });

  it("treats SYMBOL_NOT_FOUND as an answer, not a failure", async () => {
    const { aggregator, healthMonitor } = buildCore({
      definitions: [
        fakeDefinition("p1", {
          fetchQuote: async () => {
            throw notFound();
          },
        }),
      ],
    });

    const result = await aggregator.fetchQuote("ZZZZ");

    expect(result.answered).toBe(true);
    expect(result.attempts[0]).toMatchObject({ provider: "p1", outcome: "empty" });
    // The provider answered correctly: it stays healthy.
    expect(healthMonitor.getSuccessRate("p1")).toBe(1);
  });

  it("reports unanswered when every provider fails", async () => {
    const { aggregator } = buildCore({
      definitions: [
        fakeDefinition("p1", {
          fetchQuote: async () => {
            throw new Error("down");
          },
        }),
      ],
    });

    const result = await aggregator.fetchQuote("AAPL");

    expect(result).toMatchObject({ data: null, provider: null, answered: false });
  });

  it("returns an empty list (not null) for list data types", async () => {
    const { aggregator } = buildCore({ definitions: [] });
    const result = await aggregator.fetchNews("AAPL");
    expect(result.data).toEqual([]);
    expect(result.answered).toBe(false);
  });

  it("opens the circuit breaker after repeated failures and stops calling", async () => {
    const failing = vi.fn(async () => {
      throw new Error("provider down");
    });
    const { aggregator, healthMonitor } = buildCore({
      definitions: [fakeDefinition("p1", { fetchQuote: failing })],
    });

    // Breaker trips after 5 failures; subsequent calls short-circuit.
    for (let i = 0; i < 6; i++) await aggregator.fetchQuote("AAPL");
    const callsAfterTrip = failing.mock.calls.length;
    const result = await aggregator.fetchQuote("AAPL");

    expect(callsAfterTrip).toBe(5);
    expect(failing.mock.calls.length).toBe(callsAfterTrip); // no new call
    expect(result.attempts[0]).toMatchObject({
      outcome: "skipped",
      reason: "circuit_open",
    });
    expect(aggregator.getProviderHealth("p1").status).toBe("disabled");
    expect(healthMonitor.isHealthy("p1")).toBe(false);
  });

  it("does not open the breaker for unknown symbols", async () => {
    const lookup = vi.fn(async () => {
      throw notFound();
    });
    const { aggregator } = buildCore({
      definitions: [fakeDefinition("p1", { fetchQuote: lookup })],
    });

    for (let i = 0; i < 10; i++) await aggregator.fetchQuote(`BAD${i}`);

    expect(lookup).toHaveBeenCalledTimes(10);
    expect(aggregator.getProviderHealth("p1").status).toBe("enabled");
  });

  it("stops calling a provider once its quota is spent, counting failures too", async () => {
    const failing = vi.fn(async () => {
      throw notFound();
    });
    const { aggregator } = buildCore({
      definitions: [
        fakeDefinition(
          "p1",
          { fetchQuote: failing },
          { rateLimits: { perMinute: 2 } },
        ),
      ],
    });

    for (let i = 0; i < 5; i++) await aggregator.fetchQuote("AAPL");

    expect(failing).toHaveBeenCalledTimes(2);
  });

  it("reserves quota before the call so concurrent requests cannot overshoot", async () => {
    const slow = vi.fn(
      () => new Promise<null>((resolve) => setTimeout(() => resolve(null), 5)),
    );
    const { aggregator } = buildCore({
      definitions: [
        fakeDefinition(
          "p1",
          { fetchQuote: slow },
          { rateLimits: { perMinute: 3 } },
        ),
      ],
    });

    await Promise.all(
      Array.from({ length: 10 }, () => aggregator.fetchQuote("AAPL")),
    );

    expect(slow).toHaveBeenCalledTimes(3);
  });

  it("backs off a provider that reports its rate limit exceeded", async () => {
    const throttled = vi.fn(async () => {
      throw new ProviderError(
        ProviderErrorCode.RATE_LIMIT_EXCEEDED,
        "429",
        true,
        30,
      );
    });
    const { aggregator } = buildCore({
      definitions: [fakeDefinition("p1", { fetchQuote: throttled })],
    });

    await aggregator.fetchQuote("AAPL");
    const second = await aggregator.fetchQuote("AAPL");

    expect(throttled).toHaveBeenCalledTimes(1);
    expect(second.attempts[0]).toMatchObject({
      outcome: "skipped",
      reason: "rate_limited",
    });
    // Quota exhaustion is not ill health: the breaker stays closed.
    expect(aggregator.getProviderHealth("p1").status).not.toBe("disabled");
  });

  it("isolates a rejected credential: no breaker trip, other keys keep working", async () => {
    const calls: string[] = [];
    const { aggregator } = buildCore({
      definitions: [
        fakeDefinition(
          "p1",
          {},
          {
            requiresKey: true,
            create: (credentials) => ({
              name: "p1",
              fetchQuote: async () => {
                calls.push(credentials?.api_key ?? "none");
                if (credentials?.api_key === "bad") {
                  throw new ProviderError(
                    ProviderErrorCode.AUTHENTICATION_FAILED,
                    "invalid key",
                  );
                }
                return quote(1);
              },
            }),
          },
        ),
      ],
      credentials: {
        resolve: async (_provider, userId) => ({
          api_key: userId === "mallory" ? "bad" : "good",
        }),
      },
    });

    // Far more rejections than the breaker threshold (5).
    for (let i = 0; i < 10; i++) await aggregator.fetchQuote("AAPL", "mallory");
    const rejected = await aggregator.fetchQuote("AAPL", "mallory");
    const served = await aggregator.fetchQuote("AAPL", "alice");

    // The bad key was tried once, then put on cooldown — not hammered.
    expect(calls.filter((key) => key === "bad")).toHaveLength(1);
    expect(rejected.attempts[0]).toMatchObject({
      outcome: "skipped",
      reason: "unauthorized",
    });
    // The provider itself is fine: another tenant is served.
    expect(served.data?.price).toBe(1);
    expect(aggregator.getProviderHealth("p1").status).not.toBe("disabled");
  });

  it("a refusal on one data type does not take the provider's other endpoints offline", async () => {
    // A 403 often just means the plan does not include that endpoint.
    const fetchRatings = vi.fn(async () => {
      throw new ProviderError(
        ProviderErrorCode.AUTHENTICATION_FAILED,
        "plan does not include ratings",
      );
    });
    const fetchQuote = vi.fn(async () => quote(9));
    const { aggregator } = buildCore({
      definitions: [
        fakeDefinition(
          "p1",
          { fetchQuote, fetchRatings },
          { capabilities: ["prices", "ratings"] },
        ),
      ],
      priorities: { ratings: ["p1"] },
    });

    await aggregator.fetchRatings("AAPL");
    const ratingsAgain = await aggregator.fetchRatings("AAPL");
    const quoteResult = await aggregator.fetchQuote("AAPL");

    expect(fetchRatings).toHaveBeenCalledTimes(1); // the refused endpoint cools down
    expect(ratingsAgain.attempts[0]).toMatchObject({
      outcome: "skipped",
      reason: "unauthorized",
    });
    expect(quoteResult.data?.price).toBe(9); // quotes are unaffected
  });

  it.each([
    ["RATE_LIMIT_EXCEEDED", ProviderErrorCode.RATE_LIMIT_EXCEEDED],
    ["AUTHENTICATION_FAILED", ProviderErrorCode.AUTHENTICATION_FAILED],
    ["ENTITLEMENT_REQUIRED", ProviderErrorCode.ENTITLEMENT_REQUIRED],
  ])("does not degrade provider health on repeated %s", async (_, code) => {
    const fetchQuote = vi.fn(async () => {
      throw new ProviderError(code, "credential refused");
    });
    const { aggregator, healthMonitor } = buildCore({
      definitions: [fakeDefinition("p1", { fetchQuote })],
    });

    for (let i = 0; i < 8; i++) {
      await aggregator.fetchQuote("AAPL");
      aggregator.resetRateLimits(); // lift the cooldown so the key is retried
    }

    expect(fetchQuote).toHaveBeenCalledTimes(8);
    expect(healthMonitor.getMetrics("p1")?.failureCount ?? 0).toBe(0);
    expect(aggregator.getProviderHealth("p1")).toMatchObject({
      status: "enabled",
      successRate: 1,
    });
  });

  it("still degrades provider health on repeated unavailability", async () => {
    let call = 0;
    const fetchQuote = vi.fn(async () => {
      throw new ProviderError(
        call++ % 2 === 0
          ? ProviderErrorCode.NETWORK_ERROR
          : ProviderErrorCode.TIMEOUT,
        "unreachable",
      );
    });
    const { aggregator, healthMonitor } = buildCore({
      definitions: [fakeDefinition("p1", { fetchQuote })],
      circuitBreaker: { failureThreshold: 100 }, // isolate health from the breaker
    });

    for (let i = 0; i < 6; i++) await aggregator.fetchQuote("AAPL");

    expect(healthMonitor.getMetrics("p1")?.failureCount).toBe(6);
    expect(aggregator.getProviderHealth("p1")).toMatchObject({
      status: "degraded",
      successRate: 0,
    });
  });

  it("resetRateLimits clears quota usage and credential cooldowns", async () => {
    let throttle = true;
    const fetchQuote = vi.fn(async () => {
      if (throttle) {
        throw new ProviderError(ProviderErrorCode.RATE_LIMIT_EXCEEDED, "429", true);
      }
      return quote(3);
    });
    const { aggregator } = buildCore({
      definitions: [fakeDefinition("p1", { fetchQuote })],
    });

    await aggregator.fetchQuote("AAPL"); // throttled → cooldown
    throttle = false;
    expect((await aggregator.fetchQuote("AAPL")).data).toBeNull(); // still cooling
    aggregator.resetRateLimits();
    expect((await aggregator.fetchQuote("AAPL")).data?.price).toBe(3);
  });

  it("reuses one provider instance across requests", async () => {
    const create = vi.fn(() => ({
      name: "p1",
      fetchQuote: async () => quote(1),
    }));
    const { aggregator } = buildCore({
      definitions: [fakeDefinition("p1", {}, { create })],
    });

    await aggregator.fetchQuote("AAPL");
    await aggregator.fetchQuote("MSFT");

    expect(create).toHaveBeenCalledTimes(1);
  });

  it("honours a ConfigStore override that disables a provider", async () => {
    const p1 = vi.fn(async () => quote(1));
    const { aggregator } = buildCore({
      definitions: [
        fakeDefinition("p1", { fetchQuote: p1 }),
        fakeDefinition("p2", { fetchQuote: async () => quote(2) }),
      ],
      configs: [configRecord("p1", { enabled: false })],
    });

    const result = await aggregator.fetchQuote("AAPL");

    expect(result.provider).toBe("p2");
    expect(p1).not.toHaveBeenCalled();
  });

  it("falls back to the mapped ADR ticker and relabels the result", async () => {
    // NOVO-B.CO maps to the US ADR "NVO".
    const { aggregator } = buildCore({
      definitions: [
        fakeDefinition("p1", {
          fetchQuote: async (symbol) =>
            symbol === "NVO" ? quote(5, "NVO") : null,
        }),
      ],
    });

    const result = await aggregator.fetchQuote("NOVO-B.CO");

    expect(result.data?.price).toBe(5);
    expect(result.data?.symbol).toBe("NOVO-B.CO");
    expect(result.provider).toBe("p1");
  });

  it("lists enabled providers", async () => {
    const { aggregator } = buildCore({
      definitions: [fakeDefinition("p1", {}), fakeDefinition("p2", {})],
    });
    expect(await aggregator.getRegisteredProviders()).toEqual(["p1", "p2"]);
  });
});
