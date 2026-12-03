import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { FMPProvider } from "../fmp.js";
import { ProviderError, ProviderErrorCode } from "../../types/provider.js";

/** A 403 is a refusal (here: a plan denial), never an empty answer. */
async function expectEntitlementDenied(call: Promise<unknown>): Promise<void> {
  const error: unknown = await call.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ProviderError);
  expect((error as ProviderError).code).toBe(
    ProviderErrorCode.ENTITLEMENT_REQUIRED,
  );
}

describe("FMPProvider", () => {
  let provider: FMPProvider;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let fetchMock: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let originalFetch: any;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve([]),
      } as Response),
    );
    globalThis.fetch = fetchMock;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalFetch !== undefined) {
      globalThis.fetch = originalFetch;
    }
  });

  describe("fetchQuote", () => {
    it("should throw ENTITLEMENT_REQUIRED on 403 response", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 403,
      });

      provider = new FMPProvider({ api_key: "test-api-key" });
      await expectEntitlementDenied(provider.fetchQuote("AAPL"));
      expect(fetchMock).toHaveBeenCalled();
    });

    it("should throw on 401 (invalid API key)", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 401,
      });

      provider = new FMPProvider({ api_key: "test-api-key" });

      await expect(provider.fetchQuote("AAPL")).rejects.toThrow();
    });

    it("should throw on 429 (rate limit)", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 429,
      });

      provider = new FMPProvider({ api_key: "test-api-key" });

      await expect(provider.fetchQuote("AAPL")).rejects.toThrow();
    });
  });

  describe("fetchDividends", () => {
    it("should throw ENTITLEMENT_REQUIRED on 403 response", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 403,
      });

      provider = new FMPProvider({ api_key: "test-api-key" });
      await expectEntitlementDenied(provider.fetchDividends("AAPL"));
    });
  });

  describe("fetchEarnings", () => {
    it("should throw ENTITLEMENT_REQUIRED on 403 response", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 403,
      });

      provider = new FMPProvider({ api_key: "test-api-key" });
      await expectEntitlementDenied(provider.fetchEarnings("AAPL"));
    });
  });

  describe("fetchRatings", () => {
    it("should throw ENTITLEMENT_REQUIRED on 403 response", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 403,
      });

      provider = new FMPProvider({ api_key: "test-api-key" });
      await expectEntitlementDenied(provider.fetchRatings("AAPL"));
    });

    it("should return null when no ratings data available", async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue([]),
      });

      provider = new FMPProvider({ api_key: "test-api-key" });
      const result = await provider.fetchRatings("AAPL");

      expect(result).toBeNull();
    });
  });

  describe("fetchHistoricalPrices", () => {
    it("should throw ENTITLEMENT_REQUIRED on 403 response", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 403,
      });

      provider = new FMPProvider({ api_key: "test-api-key" });
      await expectEntitlementDenied(
        provider.fetchHistoricalPrices(
          "AAPL",
          new Date("2024-01-01"),
          new Date("2024-01-31"),
        ),
      );
    });
  });

  describe("fetchProfile", () => {
    it("maps a company profile entry", async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve([
            {
              symbol: "AAPL",
              companyName: "Apple Inc.",
              currency: "USD",
              exchangeShortName: "NASDAQ",
              industry: "Consumer Electronics",
              sector: "Technology",
              country: "US",
              website: "https://apple.com",
              ceo: "Tim Cook",
              fullTimeEmployees: "161000",
              image: "https://logo.png",
              ipoDate: "1980-12-12",
              mktCap: 3_000_000_000_000,
              address: "One Apple Park Way",
              city: "Cupertino",
              state: "CA",
            },
          ]),
      });
      provider = new FMPProvider({ api_key: "test-api-key" });
      const profile = await provider.fetchProfile!("AAPL");
      expect(profile?.name).toBe("Apple Inc.");
      expect(profile?.exchange).toBe("NASDAQ");
      expect(profile?.employees).toBe(161000);
      expect(profile?.marketCap).toBe(3_000_000_000_000);
      expect(profile?.address).toBe("One Apple Park Way, Cupertino, CA");
    });

    it("throws ENTITLEMENT_REQUIRED on a 403 response", async () => {
      fetchMock.mockResolvedValue({ ok: false, status: 403 });
      provider = new FMPProvider({ api_key: "test-api-key" });
      await expectEntitlementDenied(provider.fetchProfile!("AAPL"));
    });
  });

  describe("extended capabilities on a 403 response", () => {
    it.each([
      ["fetchNews", (p: FMPProvider) => p.fetchNews("AAPL")],
      ["fetchIpoCalendar", (p: FMPProvider) => p.fetchIpoCalendar()],
      ["searchSymbols", (p: FMPProvider) => p.searchSymbols("apple")],
      ["fetchInsiderTransactions", (p: FMPProvider) => p.fetchInsiderTransactions("AAPL")],
      ["fetchMarketMovers", (p: FMPProvider) => p.fetchMarketMovers("gainers")],
      ["fetchForexRate", (p: FMPProvider) => p.fetchForexRate("EUR", "USD")],
    ])("%s throws ENTITLEMENT_REQUIRED", async (_name, call) => {
      fetchMock.mockResolvedValue({ ok: false, status: 403 });
      provider = new FMPProvider({ api_key: "test-api-key" });
      await expectEntitlementDenied(call(provider));
    });
  });

  describe("fetchMarketMovers", () => {
    it("maps gainers", async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve([
            { symbol: "AAPL", name: "Apple", price: 180, change: 5, changesPercentage: 2.8 },
          ]),
      });
      provider = new FMPProvider({ api_key: "test-api-key" });
      const movers = await provider.fetchMarketMovers!("gainers");
      expect(movers[0]?.symbol).toBe("AAPL");
      expect(movers[0]?.changePercent).toBe(2.8);
    });
  });

  describe("fetchForexRate", () => {
    it("maps a forex quote into a rate", async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve([{ symbol: "EURUSD", price: 1.085, bid: 1.0849, ask: 1.0851 }]),
      });
      provider = new FMPProvider({ api_key: "test-api-key" });
      const rate = await provider.fetchForexRate!("EUR", "USD");
      expect(rate?.from).toBe("EUR");
      expect(rate?.to).toBe("USD");
      expect(rate?.rate).toBe(1.085);
    });

    it("returns null when the pair is unknown", async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve([]),
      });
      provider = new FMPProvider({ api_key: "test-api-key" });
      expect(await provider.fetchForexRate!("EUR", "ZZZ")).toBeNull();
    });
  });

  describe("healthCheck", () => {
    it("should return false on 403 response", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 403,
      });

      provider = new FMPProvider({ api_key: "test-api-key" });
      const result = await provider.healthCheck();

      expect(result).toBe(false);
    });

    it("should return true when API is accessible", async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
      });

      provider = new FMPProvider({ api_key: "test-api-key" });
      const result = await provider.healthCheck();

      expect(result).toBe(true);
    });
  });
});
