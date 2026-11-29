import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock the yahoo-finance2 library before importing the provider. The provider
// instantiates the default export at module load, so the mock must supply a
// class whose instances expose the methods we control.
const { quoteFn, historicalFn, quoteSummaryFn } = vi.hoisted(() => ({
  quoteFn: vi.fn(),
  historicalFn: vi.fn(),
  quoteSummaryFn: vi.fn(),
}));
vi.mock("yahoo-finance2", () => ({
  default: class {
    quote = quoteFn;
    historical = historicalFn;
    quoteSummary = quoteSummaryFn;
  },
}));

import { ProviderErrorCode } from "../../types/provider.js";
import { classifyProviderFailure } from "../../errors/provider-error.js";
import { createHttpClient } from "../../http/http-client.js";
import { YahooFinanceProvider, yahooFinanceDefinition } from "../yahoo-finance.js";

describe("YahooFinanceProvider", () => {
  beforeEach(() => {
    quoteFn.mockReset();
    historicalFn.mockReset();
    quoteSummaryFn.mockReset();
  });

  describe("deadline", () => {
    afterEach(() => vi.useRealTimers());

    it("rejects a hung Yahoo call with a retryable TIMEOUT after the HTTP deadline", async () => {
      vi.useFakeTimers();
      quoteFn.mockReturnValue(new Promise(() => {}));
      const provider = new YahooFinanceProvider(null, {
        http: createHttpClient({ timeoutMs: 500 }),
      });

      const pending = provider.fetchQuote("AAPL");
      const assertion = expect(pending).rejects.toMatchObject({
        code: ProviderErrorCode.TIMEOUT,
        retryable: true,
      });
      await vi.advanceTimersByTimeAsync(499);
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      await assertion;
      expect(vi.getTimerCount()).toBe(0);
    });

    it("bounds every SDK call, including the health check", async () => {
      vi.useFakeTimers();
      quoteFn.mockReturnValue(new Promise(() => {}));
      historicalFn.mockReturnValue(new Promise(() => {}));
      quoteSummaryFn.mockReturnValue(new Promise(() => {}));
      const provider = new YahooFinanceProvider(null, {
        http: createHttpClient({ timeoutMs: 100 }),
      });

      const calls = [
        provider.fetchDividends("AAPL"),
        provider.fetchEvents("AAPL"),
        provider.fetchEarnings("AAPL"),
        provider.fetchHistoricalPrices("AAPL", new Date(0), new Date(1)),
        provider.fetchProfile("AAPL"),
      ].map((call) =>
        expect(call).rejects.toMatchObject({ code: ProviderErrorCode.TIMEOUT }),
      );
      const health = provider.healthCheck();
      await vi.advanceTimersByTimeAsync(100);
      await Promise.all(calls);
      expect(await health).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("falls back to the default deadline for a client that does not expose one", async () => {
      vi.useFakeTimers();
      quoteFn.mockReturnValue(new Promise(() => {}));
      const provider = new YahooFinanceProvider(null, {
        http: { fetch: (url, init) => fetch(url, init) },
      });

      const assertion = expect(provider.fetchQuote("AAPL")).rejects.toMatchObject({
        code: ProviderErrorCode.TIMEOUT,
      });
      await vi.advanceTimersByTimeAsync(15_000);
      await assertion;
    });
  });

  it("exposes correct metadata and needs no key", () => {
    const p = new YahooFinanceProvider();
    expect(p.name).toBe("yahoo-finance");
    expect(yahooFinanceDefinition.capabilities).toContain("prices");
  });

  it("fetches and maps a quote", async () => {
    quoteFn.mockResolvedValue({
      regularMarketPrice: 150,
      regularMarketOpen: 148,
      regularMarketDayHigh: 151,
      regularMarketDayLow: 147,
      regularMarketPreviousClose: 149,
      regularMarketVolume: 1000,
      regularMarketTime: new Date(0),
      currency: "USD",
    });
    const q = await new YahooFinanceProvider().fetchQuote("AAPL");
    expect(q.symbol).toBe("AAPL");
    expect(q.price).toBe(150);
    expect(q.volume).toBe(1000);
  });

  it.each([
    "^GSPC", "^VIX", "AED=X", "GC=F",
    "^gspc", "^vix", "aed=x", "gc=f", "123456789012345",
  ])("fetches a mocked quote for %s through validation and mapping", async (symbol) => {
    quoteFn.mockResolvedValue({
      regularMarketPrice: 123,
      regularMarketTime: new Date(0),
      currency: "USD",
    });
    const quote = await new YahooFinanceProvider().fetchQuote(symbol);
    expect(quoteFn).toHaveBeenCalledTimes(1);
    expect(quoteFn).toHaveBeenCalledWith(symbol.toUpperCase());
    expect(quote).toMatchObject({
      symbol: symbol.toUpperCase(), price: 123, timestamp: new Date(0),
    });
  });

  it("rejects a 16-character symbol before calling Yahoo", async () => {
    await expect(new YahooFinanceProvider().fetchQuote("1234567890123456"))
      .rejects.toMatchObject({ code: ProviderErrorCode.INVALID_REQUEST, retryable: false });
    expect(quoteFn).not.toHaveBeenCalled();
  });

  it.each(Array.from({ length: 12 }, (_, month) => month))(
    "maps earnings in month %i to an integer fiscal quarter and preserves EPS fields",
    async (month) => {
      const date = new Date(2024, month, 15);
      quoteSummaryFn.mockResolvedValue({
        earningsHistory: { history: [{
          quarter: date, epsEstimate: 0, epsActual: 1.25,
          epsDifference: 1.25, surprisePercent: 0,
        }] },
      });
      const earnings = await new YahooFinanceProvider().fetchEarnings("aapl");
      expect(quoteSummaryFn).toHaveBeenCalledTimes(1);
      expect(quoteSummaryFn).toHaveBeenCalledWith("AAPL", {
        modules: ["earningsHistory", "earningsTrend"],
      });
      expect(earnings).toEqual([{
        date, fiscalQuarter: ["Q1", "Q2", "Q3", "Q4"][Math.floor(month / 3)],
        fiscalYear: 2024, estimate: 0, actual: 1.25,
        surprise: 1.25, surprisePercent: 0,
      }]);
      expect(earnings[0]?.fiscalQuarter).toMatch(/^Q[1-4]$/);
    },
  );

  it("throws SYMBOL_NOT_FOUND when the price is invalid", async () => {
    quoteFn.mockResolvedValue({ regularMarketPrice: null });
    await expect(new YahooFinanceProvider().fetchQuote("ZZZZ")).rejects.toThrow(
      /not found|invalid price/i,
    );
  });

  it("maps a company profile from quoteSummary modules", async () => {
    quoteSummaryFn.mockResolvedValue({
      assetProfile: {
        longBusinessSummary: "Designs phones.",
        sector: "Technology",
        industry: "Consumer Electronics",
        website: "https://apple.com",
        country: "United States",
        city: "Cupertino",
        fullTimeEmployees: 161000,
        companyOfficers: [{ name: "Tim Cook", title: "Chief Executive Officer" }],
      },
      price: {
        longName: "Apple Inc.",
        exchangeName: "NasdaqGS",
        currency: "USD",
        marketCap: 3_000_000_000_000,
      },
      defaultKeyStatistics: { sharesOutstanding: 15_000_000_000 },
    });
    const profile = await new YahooFinanceProvider().fetchProfile!("AAPL");
    expect(profile?.name).toBe("Apple Inc.");
    expect(profile?.sector).toBe("Technology");
    expect(profile?.ceo).toBe("Tim Cook");
    expect(profile?.employees).toBe(161000);
    expect(profile?.marketCap).toBe(3_000_000_000_000);
  });

  it("maps historical prices", async () => {
    historicalFn.mockResolvedValue([
      {
        date: new Date("2024-01-02T00:00:00Z"),
        open: 148,
        high: 151,
        low: 147,
        close: 150,
        volume: 1000,
      },
    ]);
    const prices = await new YahooFinanceProvider().fetchHistoricalPrices!(
      "AAPL",
      new Date("2024-01-01"),
      new Date("2024-01-03"),
    );
    expect(prices).toHaveLength(1);
    expect(prices[0]?.close).toBe(150);
    expect(prices[0]?.date).toBe("2024-01-02");
  });

  describe("SDK error classification", () => {
    const codeOf = (promise: Promise<unknown>) =>
      promise.then(
        () => "resolved",
        (error: unknown) => classifyProviderFailure(error),
      );

    it("treats Yahoo's 'quote not found' as no data, not an outage", async () => {
      // yahoo-finance2 throws a plain Error carrying Yahoo's description.
      quoteSummaryFn.mockRejectedValue(
        new Error("Quote not found for symbol: ZZZZ"),
      );
      expect(await codeOf(new YahooFinanceProvider().fetchProfile!("ZZZZ"))).toBe(
        "no_data",
      );
      expect(await codeOf(new YahooFinanceProvider().fetchEarnings("ZZZZ"))).toBe(
        "no_data",
      );
    });

    it("treats 'no data found, symbol may be delisted' as no data", async () => {
      historicalFn.mockRejectedValue(
        new Error("No data found, symbol may be delisted"),
      );
      expect(
        await codeOf(
          new YahooFinanceProvider().fetchHistoricalPrices!(
            "ZZZZ",
            new Date("2026-01-01"),
            new Date("2026-01-31"),
          ),
        ),
      ).toBe("no_data");
    });

    it("maps an HTTP 429 from Yahoo to rate_limited", async () => {
      quoteFn.mockRejectedValue(
        Object.assign(new Error("Too Many Requests"), {
          name: "HTTPError",
          code: 429,
        }),
      );
      expect(await codeOf(new YahooFinanceProvider().fetchQuote("AAPL"))).toBe(
        "rate_limited",
      );
    });

    it("maps an HTTP 404 from Yahoo to no data", async () => {
      quoteFn.mockRejectedValue(
        Object.assign(new Error("Not Found"), { name: "HTTPError", code: 404 }),
      );
      expect(await codeOf(new YahooFinanceProvider().fetchQuote("AAPL"))).toBe(
        "no_data",
      );
    });

    it("still treats an unrecognized failure as Yahoo being unavailable", async () => {
      quoteFn.mockRejectedValue(new Error("Failed to get crumb"));
      expect(await codeOf(new YahooFinanceProvider().fetchQuote("AAPL"))).toBe(
        "unavailable",
      );
    });
  });
});
