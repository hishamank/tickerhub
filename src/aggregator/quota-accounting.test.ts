/**
 * Quota accounting: a call spends one unit per HTTP request it sends, checked
 * before the request leaves. Real providers over fake HTTP; all payloads and
 * keys are synthetic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildCore, fakeDefinition, quote } from "../__tests__/helpers.js";
import { createHttpClient } from "../http/http-client.js";
import { finnhubDefinition } from "../providers/finnhub.js";
import { fmpDefinition } from "../providers/fmp.js";
import { polygonDefinition } from "../providers/polygon.js";
import type { ProviderDefinition } from "../providers/provider-definition.js";
import type { DataType } from "../types/index.js";

const CREDS = { api_key: "synthetic-quota-key" };
let fetchMock: ReturnType<typeof vi.fn>;

function reply(status: number, body: unknown = {}): Response {
  return new Response(JSON.stringify(body), { status });
}

function core(definition: ProviderDefinition, perMinute: number, type: DataType) {
  const built = buildCore({
    definitions: [{ ...definition, rateLimits: { perMinute } }],
    priorities: { [type]: [definition.name] },
    credentials: { resolve: async () => CREDS },
  });
  const remaining = () =>
    built.rateLimitTracker.getRemainingBudget(CREDS, definition.name).minute;
  return { ...built, remaining };
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const PREV_BAR = { results: [{ t: 1_711_584_000_000, c: 182, v: 1200 }] };
const RECOMMENDATIONS = [
  { strongBuy: 2, buy: 8, hold: 0, sell: 0, strongSell: 0, period: "2024-02-01" },
];

describe("quota accounting", () => {
  it("charges a single-request call exactly once", async () => {
    fetchMock.mockImplementation(async () => reply(200, []));
    const { aggregator, remaining } = core(fmpDefinition, 5, "dividends");

    await aggregator.fetchDividends("AAPL");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(remaining()).toBe(4);
  });

  it("charges the Polygon snapshot and its fallback separately", async () => {
    fetchMock
      .mockResolvedValueOnce(reply(403))
      .mockResolvedValueOnce(reply(200, PREV_BAR));
    const { aggregator, remaining } = core(polygonDefinition, 5, "prices");

    const result = await aggregator.fetchQuote("AAPL");

    expect(result.data?.priceBasis).toBe("end_of_day");
    expect(remaining()).toBe(3);
  });

  it("never sends a fallback the quota cannot cover, and does not cool the key down", async () => {
    fetchMock.mockImplementation(async () => reply(403));
    const { aggregator, healthMonitor, rateLimitTracker } = core(
      polygonDefinition,
      1,
      "prices",
    );

    const first = await aggregator.fetchQuote("AAPL");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.answered).toBe(false);
    expect(first.attempts[0]).toMatchObject({
      outcome: "skipped",
      reason: "rate_limited",
    });
    expect(healthMonitor.getMetrics("polygon")).toBeNull();

    // Only the local quota stood in the way: with it back, the key is usable.
    rateLimitTracker.reset();
    await aggregator.fetchQuote("AAPL");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("drops the optional Finnhub price target when no quota is left for it", async () => {
    fetchMock.mockImplementation(async () => reply(200, RECOMMENDATIONS));
    const { aggregator, remaining } = core(finnhubDefinition, 1, "ratings");

    const result = await aggregator.fetchRatings("AAPL");

    expect(result.data).toMatchObject({ consensus: "buy", numberOfAnalysts: 10 });
    expect(result.data?.targetPrice).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(remaining()).toBe(0);
  });

  it("does not overshoot when concurrent calls each need two requests", async () => {
    fetchMock.mockImplementation(async (url: URL) =>
      String(url).includes("/prev") ? reply(200, PREV_BAR) : reply(403),
    );
    const { aggregator } = core(polygonDefinition, 3, "prices");

    await Promise.all(
      ["AAPL", "MSFT", "GOOG"].map((symbol) => aggregator.fetchQuote(symbol)),
    );

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("still charges one unit to a provider that bypasses HttpClient", async () => {
    const { aggregator, remaining } = core(
      fakeDefinition("sdk", { fetchQuote: async () => quote(1) }),
      5,
      "prices",
    );

    await aggregator.fetchQuote("AAPL");

    expect(remaining()).toBe(4);
  });

  it("meters nothing when a client is used outside a provider call", async () => {
    fetchMock.mockImplementation(async () => reply(200));
    const http = createHttpClient();
    await http.fetch("https://x.test/");
    await http.fetch("https://x.test/");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("redacts a credential an upstream error echoes into attempts and health", async () => {
    const { aggregator, healthMonitor } = core(
      fakeDefinition("leaky", {
        fetchQuote: async () => {
          throw new Error(`upstream rejected ${CREDS.api_key}`);
        },
      }),
      5,
      "prices",
    );

    const result = await aggregator.fetchQuote("AAPL");

    expect(result.attempts[0]?.reason).toBe("upstream rejected [REDACTED]");
    expect(healthMonitor.getRecentRequests("leaky")[0]?.error).toBe(
      "upstream rejected [REDACTED]",
    );
  });
});
