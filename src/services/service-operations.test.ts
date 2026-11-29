/**
 * Every service operation, end to end through the real composition root, with
 * a single fake provider that implements the whole provider contract. Guards
 * the wiring that is easiest to get wrong: which provider capability each
 * operation dispatches to, with which arguments, under which cache key.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createAggregator, type Aggregator } from "../factory.js";
import { NoopLogger } from "../adapters/logging/noop-logger.js";
import { DEFAULT_PROVIDER_PRIORITIES } from "../config/default-priorities.js";
import { TTL_CONFIG } from "../cache/ttl-config.js";
import type { DataType, MarketDataProvider } from "../types/index.js";
import type { MarketDataResponse } from "../types/provider.js";
import { quote } from "../__tests__/helpers.js";

const ALL_DATA_TYPES = Object.keys(DEFAULT_PROVIDER_PRIORITIES) as DataType[];

const FROM = new Date("2026-01-01T00:00:00Z");
const TO = new Date("2026-01-31T00:00:00Z");

function fullProvider() {
  const bar = { date: "2026-01-02", open: 1, high: 2, low: 1, close: 2 };
  return {
    name: "omni",
    fetchQuote: vi.fn(async (s: string) => quote(10, s)),
    fetchDividends: vi.fn(async () =>
      Array.from({ length: 30 }, () => ({ exDate: FROM, amount: 1 })),
    ),
    fetchEarnings: vi.fn(async () => [{ date: FROM }]),
    fetchEvents: vi.fn(async () => [{ type: "split", date: FROM }]),
    fetchRatings: vi.fn(async () => ({ consensus: "buy" })),
    fetchHistoricalPrices: vi.fn(async () => [bar]),
    fetchMacroIndicator: vi.fn(async () => ({ indicator: "GDP" })),
    fetchOptionChain: vi.fn(async () => ({ symbol: "AAPL" })),
    fetchProfile: vi.fn(async () => ({ symbol: "AAPL", name: "Apple" })),
    fetchNews: vi.fn(async () => [{ headline: "h", url: "u", publishedAt: FROM }]),
    fetchIpoCalendar: vi.fn(async () => [{ symbol: "NEW" }]),
    searchSymbols: vi.fn(async () => [{ symbol: "AAPL", name: "Apple" }]),
    fetchInsiderTransactions: vi.fn(async () => [{ name: "insider" }]),
    fetchTechnicalIndicator: vi.fn(async () => ({ indicator: "sma" })),
    fetchMarketMovers: vi.fn(async () => [{ symbol: "UP" }]),
    fetchCryptoQuote: vi.fn(async (s: string) => quote(50_000, s)),
    fetchCryptoHistorical: vi.fn(async () => [bar]),
    fetchCryptoMarkets: vi.fn(async () => [{ symbol: "BTC", rank: 1 }]),
    fetchForexRate: vi.fn(async () => ({ from: "EUR", to: "USD", rate: 1.1 })),
    fetchForexHistorical: vi.fn(async () => [bar]),
  };
}

type Omni = ReturnType<typeof fullProvider>;

function setup(): { omni: Omni; service: Aggregator["service"] } {
  const omni = fullProvider();
  const { service } = createAggregator({
    logger: new NoopLogger(),
    // Route every data type to the one fake provider.
    priorities: Object.fromEntries(ALL_DATA_TYPES.map((t) => [t, ["omni"]])),
    configStore: {
      getAllConfigs: async () =>
        [...new Set(Object.values(DEFAULT_PROVIDER_PRIORITIES).flat())].map(
          (name) => ({
            name,
            providerType: "market_data",
            requiresKey: false,
            rateLimitPerMinute: null,
            rateLimitPerHour: null,
            rateLimitPerDay: null,
            rateLimitPerMonth: null,
            reliabilityScore: 1,
            enabled: false,
            paidTier: false,
            supportedDataTypes: [],
            priority: 0,
          }),
        ),
    },
    providers: [
      {
        name: "omni",
        requiresKey: false,
        rateLimits: {},
        reliabilityScore: 5,
        capabilities: ALL_DATA_TYPES,
        create: () => omni as unknown as MarketDataProvider,
      },
    ],
  });
  return { omni, service };
}

interface Case {
  operation: keyof typeof TTL_CONFIG;
  method: keyof Omni;
  call: (s: Aggregator["service"]) => Promise<MarketDataResponse<unknown>>;
  args: unknown[];
}

const CASES: Case[] = [
  { operation: "getQuote", method: "fetchQuote", call: (s) => s.getQuote("aapl"), args: ["aapl"] },
  { operation: "getDividends", method: "fetchDividends", call: (s) => s.getDividends("AAPL"), args: ["AAPL"] },
  { operation: "getEarnings", method: "fetchEarnings", call: (s) => s.getEarnings("AAPL"), args: ["AAPL"] },
  { operation: "getRatings", method: "fetchRatings", call: (s) => s.getRatings("AAPL"), args: ["AAPL"] },
  { operation: "getEvents", method: "fetchEvents", call: (s) => s.getEvents("AAPL"), args: ["AAPL"] },
  { operation: "getHistoricalPrices", method: "fetchHistoricalPrices", call: (s) => s.getHistoricalPrices("AAPL", "system", FROM, TO), args: ["AAPL", FROM, TO] },
  { operation: "getMacroIndicator", method: "fetchMacroIndicator", call: (s) => s.getMacroIndicator("GDP"), args: ["GDP"] },
  { operation: "getCompanyProfile", method: "fetchProfile", call: (s) => s.getCompanyProfile("AAPL"), args: ["AAPL"] },
  { operation: "getOptionChain", method: "fetchOptionChain", call: (s) => s.getOptionChain("AAPL", TO), args: ["AAPL", TO] },
  { operation: "getNews", method: "fetchNews", call: (s) => s.getNews("AAPL"), args: ["AAPL"] },
  { operation: "getIpoCalendar", method: "fetchIpoCalendar", call: (s) => s.getIpoCalendar(), args: [] },
  { operation: "searchSymbols", method: "searchSymbols", call: (s) => s.searchSymbols("Apple"), args: ["Apple"] },
  { operation: "getInsiderTransactions", method: "fetchInsiderTransactions", call: (s) => s.getInsiderTransactions("AAPL"), args: ["AAPL"] },
  { operation: "getTechnicalIndicator", method: "fetchTechnicalIndicator", call: (s) => s.getTechnicalIndicator("AAPL", "SMA", "system", { interval: "weekly" }), args: ["AAPL", "SMA", "weekly"] },
  { operation: "getMarketMovers", method: "fetchMarketMovers", call: (s) => s.getMarketMovers("gainers"), args: ["gainers"] },
  { operation: "getCryptoQuote", method: "fetchCryptoQuote", call: (s) => s.crypto.getQuote("BTC"), args: ["BTC"] },
  { operation: "getCryptoHistorical", method: "fetchCryptoHistorical", call: (s) => s.crypto.getHistorical("BTC", FROM, TO), args: ["BTC", FROM, TO] },
  { operation: "getCryptoMarkets", method: "fetchCryptoMarkets", call: (s) => s.crypto.getMarkets(25), args: [25] },
  { operation: "getForexRate", method: "fetchForexRate", call: (s) => s.forex.getRate("EUR", "USD"), args: ["EUR", "USD"] },
  { operation: "getForexHistorical", method: "fetchForexHistorical", call: (s) => s.forex.getHistorical("EUR", "USD", FROM, TO), args: ["EUR", "USD", FROM, TO] },
];

describe("service operations", () => {
  let omni: Omni;
  let service: Aggregator["service"];

  beforeEach(() => {
    ({ omni, service } = setup());
  });

  it("covers every operation that has a TTL policy", () => {
    expect(CASES.map((c) => c.operation).sort()).toEqual(
      Object.keys(TTL_CONFIG).sort(),
    );
  });

  it.each(CASES)(
    "$operation dispatches to $method and caches the result",
    async ({ method, call, args }) => {
      const first = await call(service);

      expect(omni[method]).toHaveBeenCalledTimes(1);
      expect(omni[method]).toHaveBeenCalledWith(...args);
      expect(first.metadata).toMatchObject({
        source: "provider",
        servedBy: "omni",
      });
      expect(first.metadata.warnings).toBeUndefined();

      const second = await call(service);

      expect(omni[method]).toHaveBeenCalledTimes(1); // served from cache
      expect(second.metadata).toMatchObject({ source: "cache", servedBy: "omni" });
      expect(second.data).toEqual(first.data);
    },
  );

  it("keys historical prices by date range", async () => {
    await service.getHistoricalPrices("AAPL", "system", FROM, TO);
    await service.getHistoricalPrices("AAPL", "system", FROM, new Date("2026-02-28T00:00:00Z"));
    expect(omni.fetchHistoricalPrices).toHaveBeenCalledTimes(2);
  });

  it("keys technical indicators by indicator and interval", async () => {
    await service.getTechnicalIndicator("AAPL", "sma");
    await service.getTechnicalIndicator("AAPL", "SMA"); // same key (case-folded)
    await service.getTechnicalIndicator("AAPL", "rsi");
    await service.getTechnicalIndicator("AAPL", "sma", "system", { interval: "weekly" });
    expect(omni.fetchTechnicalIndicator).toHaveBeenCalledTimes(3);
    expect(omni.fetchTechnicalIndicator).toHaveBeenNthCalledWith(1, "AAPL", "sma", "daily");
  });

  it("truncates dividends to the requested limit (default 20)", async () => {
    expect((await service.getDividends("AAPL")).data).toHaveLength(20);
    expect(
      (await service.getDividends("AAPL", "system", { limit: 5 })).data,
    ).toHaveLength(5);
  });

  it("restores Dates on a cache hit", async () => {
    await service.getQuote("AAPL");
    const cached = await service.getQuote("AAPL");
    expect(cached.metadata.source).toBe("cache");
    expect(cached.data?.timestamp).toBeInstanceOf(Date);
  });

  it("getBatchQuotes fetches each symbol once and shares the per-symbol cache", async () => {
    const quotes = await service.getBatchQuotes(["AAPL", "MSFT", "aapl"]);
    expect([...quotes.keys()].sort()).toEqual(["AAPL", "MSFT"]);
    await service.getQuote("MSFT");
    expect(omni.fetchQuote).toHaveBeenCalledTimes(2);
  });
});
