import { describe, it, expect, vi } from "vitest";
import { ProviderAggregatorService } from "./provider-aggregator.service.js";
import { SwrCache } from "../cache/swr-cache.js";
import { InMemoryCache } from "../adapters/cache/in-memory-cache.js";
import type { SmartAggregator } from "../aggregator/smart-aggregator.js";
import type { QuoteData } from "../types/index.js";
import { answered, quote, unanswered } from "../__tests__/helpers.js";

function build(overrides: Partial<SmartAggregator> = {}) {
  const aggregator = {
    fetchQuote: vi.fn(async () =>
      answered<QuoteData | null>(quote(1), "yahoo-finance"),
    ),
    fetchDividends: vi.fn(async () =>
      answered([{ exDate: new Date(0), amount: 0.24, currency: "USD" }]),
    ),
    getProviderHealth: vi.fn(() => ({
      provenance: "observed" as const,
      status: "enabled" as const,
      successRate: 1,
      avgLatency: 0,
    })),
    getRegisteredProviders: vi.fn(async () => ["finnhub"]),
    resetRateLimits: vi.fn(),
    ...overrides,
  } as unknown as SmartAggregator;
  const cache = new SwrCache(new InMemoryCache());
  return {
    service: new ProviderAggregatorService(aggregator, cache),
    aggregator,
    cache,
  };
}

describe("ProviderAggregatorService", () => {
  it("returns a quote and caches it (second call is a cache hit)", async () => {
    const { service, aggregator } = build();
    const first = await service.getQuote("AAPL");
    expect(first.data?.price).toBe(1);
    expect(first.metadata.source).toBe("provider");

    const second = await service.getQuote("AAPL");
    expect(second.metadata.source).toBe("cache");
    expect(aggregator.fetchQuote).toHaveBeenCalledTimes(1);
  });

  it("reports which provider served the data, including on cache hits", async () => {
    const { service } = build();
    const fresh = await service.getQuote("AAPL");
    expect(fresh.metadata.servedBy).toBe("yahoo-finance");

    const cached = await service.getQuote("AAPL");
    expect(cached.metadata.source).toBe("cache");
    expect(cached.metadata.servedBy).toBe("yahoo-finance");
  });

  it("shares a cache entry across symbol casing", async () => {
    const { service, aggregator } = build();
    await service.getQuote("aapl");
    await service.getQuote("AAPL");
    expect(aggregator.fetchQuote).toHaveBeenCalledTimes(1);
  });

  it("forceRefresh bypasses the cache", async () => {
    const { service, aggregator } = build();
    await service.getQuote("AAPL");
    await service.getQuote("AAPL", "system", { forceRefresh: true });
    expect(aggregator.fetchQuote).toHaveBeenCalledTimes(2);
  });

  it("returns a definitive 'no data' answer without caching it", async () => {
    const fetchQuote = vi.fn(async () => answered<QuoteData | null>(null));
    const { service } = build({ fetchQuote } as Partial<SmartAggregator>);

    expect((await service.getQuote("ZZZZ")).data).toBeNull();
    const second = await service.getQuote("ZZZZ");

    expect(second.metadata.source).toBe("provider");
    expect(second.metadata.warnings).toBeUndefined(); // an answer, not an outage
    expect(fetchQuote).toHaveBeenCalledTimes(2);
  });

  it("does not cache an outage, and says why there is no data", async () => {
    const fetchQuote = vi.fn(async () =>
      unanswered<QuoteData | null>(null, [
        { provider: "finnhub", outcome: "skipped", reason: "missing_credentials" },
        { provider: "yahoo-finance", outcome: "failed", reason: "fetch failed" },
      ]),
    );
    const { service } = build({ fetchQuote } as Partial<SmartAggregator>);

    const first = await service.getQuote("AAPL");
    expect(first.data).toBeNull();
    expect(first.metadata.cached).toBe(false);
    expect(first.metadata.warnings?.[0]).toBe(
      "No provider answered: finnhub (skipped: missing_credentials), " +
        "yahoo-finance (failed: fetch failed)",
    );

    await service.getQuote("AAPL");
    expect(fetchQuote).toHaveBeenCalledTimes(2); // retried, not served from cache
  });

  it("does not hand one user's unanswered miss to a concurrent user", async () => {
    const pending: Array<() => void> = [];
    const fetchQuote = vi.fn(async (_symbol: string, userId: string) => {
      await new Promise<void>((r) => pending.push(r));
      return userId === "no-keys"
        ? unanswered<QuoteData | null>(null, [
            { provider: "finnhub", outcome: "skipped", reason: "missing_credentials" },
          ])
        : answered<QuoteData | null>(quote(7), "finnhub");
    });
    const { service } = build({ fetchQuote } as Partial<SmartAggregator>);

    const withoutKeys = service.getQuote("AAPL", "no-keys");
    const withKeys = service.getQuote("AAPL", "has-keys");
    await new Promise((r) => setTimeout(r, 0));
    expect(fetchQuote).toHaveBeenCalledTimes(2); // not coalesced across users
    pending.forEach((release) => release());

    const [a, b] = await Promise.all([withoutKeys, withKeys]);
    expect(a.data).toBeNull();
    expect(a.metadata.warnings?.[0]).toContain("missing_credentials");
    expect(b.data?.price).toBe(7);
    expect(b.metadata.servedBy).toBe("finnhub");

    // The good answer is cached for everyone, including the keyless user.
    const later = await service.getQuote("AAPL", "no-keys");
    expect(later.metadata.source).toBe("cache");
    expect(later.data?.price).toBe(7);
    expect(fetchQuote).toHaveBeenCalledTimes(2);
  });

  it("serves the last good value when providers go down after it expired", async () => {
    vi.useFakeTimers();
    try {
      let down = false;
      const fetchQuote = vi.fn(async () =>
        down
          ? unanswered<QuoteData | null>(null)
          : answered<QuoteData | null>(quote(99), "finnhub"),
      );
      const { service } = build({ fetchQuote } as Partial<SmartAggregator>);

      await service.getQuote("AAPL");
      down = true;
      vi.advanceTimersByTime(6 * 60_000); // past the 5-minute maxAge

      const response = await service.getQuote("AAPL");
      expect(response.data?.price).toBe(99);
      expect(response.metadata).toMatchObject({
        source: "cache",
        stale: true,
        servedBy: "finnhub",
      });
      expect(response.metadata.warnings?.join(" ")).toContain(
        "served the last cached value",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("getBatchQuotes returns the symbols that have a quote, keyed uppercase", async () => {
    const fetchQuote = vi.fn(async (symbol: string) =>
      answered<QuoteData | null>(symbol === "ZZZZ" ? null : quote(1, symbol)),
    );
    const { service } = build({ fetchQuote } as Partial<SmartAggregator>);

    const quotes = await service.getBatchQuotes(["aapl", "ZZZZ", "MSFT"]);

    expect([...quotes.keys()].sort()).toEqual(["AAPL", "MSFT"]);
  });

  it("applies the dividend limit and keys the cache on it", async () => {
    const fetchDividends = vi.fn(async () => answered([]));
    const { service } = build({ fetchDividends } as Partial<SmartAggregator>);

    await service.getDividends("AAPL");
    await service.getDividends("AAPL", "system", { limit: 5 });

    expect(fetchDividends).toHaveBeenNthCalledWith(1, "AAPL", "system", 20);
    expect(fetchDividends).toHaveBeenNthCalledWith(2, "AAPL", "system", 5);
  });

  it("invalidateSymbol clears cached data", async () => {
    const { service, aggregator } = build();
    await service.getQuote("AAPL");
    await service.invalidateSymbol("AAPL");
    await service.getQuote("AAPL");
    expect(aggregator.fetchQuote).toHaveBeenCalledTimes(2);
  });

  it("invalidateOperation clears one operation for a symbol", async () => {
    const { service, aggregator } = build();
    await service.getQuote("AAPL");
    await service.getDividends("AAPL");
    await service.invalidateOperation("getQuote", "aapl");
    await service.getQuote("AAPL");
    await service.getDividends("AAPL");
    expect(aggregator.fetchQuote).toHaveBeenCalledTimes(2);
    expect(aggregator.fetchDividends).toHaveBeenCalledTimes(1);
  });

  it("exposes a crypto namespace that aggregates and caches", async () => {
    const crypto = {
      fetchMarkets: vi.fn(async () =>
        answered([{ symbol: "BTC", price: 42500, rank: 1 }], "coingecko"),
      ),
    };
    const { service } = build({
      crypto,
    } as unknown as Partial<SmartAggregator>);

    const first = await service.crypto.getMarkets(10);
    expect(first.data[0]?.symbol).toBe("BTC");
    expect(first.metadata.source).toBe("provider");

    const second = await service.crypto.getMarkets(10);
    expect(second.metadata.source).toBe("cache");
    expect(crypto.fetchMarkets).toHaveBeenCalledTimes(1);
  });

  it("exposes a forex namespace that aggregates and caches", async () => {
    const forex = {
      fetchRate: vi.fn(async () =>
        answered({ from: "EUR", to: "USD", rate: 1.085, timestamp: new Date(0) }),
      ),
    };
    const { service } = build({ forex } as unknown as Partial<SmartAggregator>);

    const first = await service.forex.getRate("EUR", "USD");
    expect(first.data?.rate).toBe(1.085);
    expect(first.metadata.source).toBe("provider");

    const second = await service.forex.getRate("EUR", "USD");
    expect(second.metadata.source).toBe("cache");
    expect(forex.fetchRate).toHaveBeenCalledTimes(1);
  });

  it("delegates health, provider list, and rate-limit reset", async () => {
    const { service, aggregator } = build();
    expect(service.getProviderHealth("finnhub").status).toBe("enabled");
    expect(await service.getRegisteredProviders()).toEqual(["finnhub"]);
    service.resetRateLimits();
    expect(aggregator.resetRateLimits).toHaveBeenCalledOnce();
  });
});
