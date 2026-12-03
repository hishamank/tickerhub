/**
 * The failure contract, checked against the real providers.
 *
 * The aggregation core routes on how a failure is *classified*
 * (`classifyProviderFailure`): "no data" counts as an answer, a throttled or
 * refused key cools down, and only real unavailability counts against the
 * circuit breaker. That is only as good as the codes the providers actually
 * emit — so this suite drives every REST provider with each failure and pins
 * the classification the core will see.
 */

import { inspect } from "node:util";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BUILTIN_PROVIDER_DEFINITIONS } from "../catalog.js";
import { classifyProviderFailure } from "../../errors/provider-error.js";
import { ProviderError } from "../../types/provider.js";
import type { MarketDataProvider } from "../../types/index.js";

type Classification =
  | "no_data"
  | "rate_limited"
  | "unauthorized"
  | "unavailable"
  | "data";

const CREDENTIALS = { api_key: "key", api_secret: "secret" };

/** The call that exercises each provider's main routed capability. */
const PRIMARY_CALL: Record<string, (p: MarketDataProvider) => Promise<unknown>> = {
  finnhub: (p) => p.fetchQuote("AAPL"),
  fmp: (p) => p.fetchQuote("AAPL"),
  tiingo: (p) => p.fetchQuote("AAPL"),
  polygon: (p) => p.fetchQuote("AAPL"),
  "alpha-vantage": (p) => p.fetchQuote("AAPL"),
  "twelve-data": (p) => p.fetchQuote("AAPL"),
  alpaca: (p) => p.fetchQuote("AAPL"),
  tradier: (p) => p.fetchOptionChain!("AAPL", new Date("2026-06-19")),
  "nasdaq-data-link": (p) => p.fetchMacroIndicator!("GDP"),
  marketstack: (p) => p.fetchQuote("AAPL"),
  coingecko: (p) => p.fetchCryptoQuote!("BTC"),
};

// Yahoo goes through an SDK rather than `fetch`; see yahoo-finance.test.ts.
const REST_PROVIDERS = BUILTIN_PROVIDER_DEFINITIONS.filter(
  (d) => d.name !== "yahoo-finance",
);

function respondWith(status: number, body: unknown = {}, headers = {}): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: status >= 200 && status < 300,
      status,
      statusText: `HTTP ${status}`,
      headers: new Headers(headers),
      json: async () => body,
      text: async () => JSON.stringify(body),
    })),
  );
}

async function classify(name: string): Promise<Classification> {
  const definition = REST_PROVIDERS.find((d) => d.name === name)!;
  const provider = definition.create(CREDENTIALS, {
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    http: { fetch: (url, init) => fetch(url, init) },
  });
  try {
    const result = await PRIMARY_CALL[name]!(provider);
    const empty = result == null || (Array.isArray(result) && result.length === 0);
    return empty ? "no_data" : "data";
  } catch (error) {
    return classifyProviderFailure(error);
  }
}

const names = REST_PROVIDERS.map((d) => d.name);

beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

describe("provider failure contract", () => {
  it("covers every REST provider", () => {
    expect(Object.keys(PRIMARY_CALL).sort()).toEqual([...names].sort());
  });

  describe.each(names)("%s", (name) => {
    it("HTTP 429 → rate_limited (cools the key down, never trips the breaker)", async () => {
      respondWith(429);
      expect(await classify(name)).toBe("rate_limited");
    });

    it("HTTP 401 → unauthorized (cools the key down, never trips the breaker)", async () => {
      respondWith(401);
      expect(await classify(name)).toBe("unauthorized");
    });

    it("HTTP 403 → unauthorized (a refusal, never a cacheable empty answer)", async () => {
      // Bad key or plan-gated endpoint: the key cools down for that data type
      // and the core falls back. Degrading it to "no data" would report an
      // authoritative empty result and skip stale-if-error.
      respondWith(403);
      expect(await classify(name)).toBe("unauthorized");
    });

    it("HTTP 404 → no_data (an answer: the provider stays healthy)", async () => {
      respondWith(404);
      expect(await classify(name)).toBe("no_data");
    });

    it("HTTP 500 → unavailable (counts against the breaker)", async () => {
      respondWith(500);
      expect(await classify(name)).toBe("unavailable");
    });

    it("a dropped connection → unavailable, as a ProviderError or raw failure", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new TypeError("fetch failed", {
            cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED" }),
          });
        }),
      );
      expect(await classify(name)).toBe("unavailable");
    });

    it("a 200 with an empty body is never mistaken for data", async () => {
      respondWith(200, {});
      expect(await classify(name)).not.toBe("data");
    });
  });

  it("never puts the API key in an error message", async () => {
    for (const name of names) {
      for (const status of [401, 403, 404, 429, 500]) {
        respondWith(status);
        const definition = REST_PROVIDERS.find((d) => d.name === name)!;
        const provider = definition.create(
          { api_key: "SECRET-KEY-VALUE", api_secret: "SECRET-SECRET-VALUE" },
          {
            logger: { debug() {}, info() {}, warn() {}, error() {} },
            http: { fetch: (url, init) => fetch(url, init) },
          },
        );
        const error = await PRIMARY_CALL[name]!(provider).then(
          () => null,
          (e: unknown) => e,
        );
        if (error instanceof ProviderError) {
          expect(error.message, `${name} ${status}`).not.toMatch(/SECRET-/);
        }
      }
    }
  });

  it.each(["finnhub", "fmp", "polygon"])(
    "%s redacts a bare key its refusal echoes back",
    async (name) => {
      const echo = "Subscription missing for credential SECRET-KEY-VALUE";
      respondWith(403, { error: echo, "Error Message": echo });
      const provider = REST_PROVIDERS.find((d) => d.name === name)!.create(
        { api_key: "SECRET-KEY-VALUE" },
        {
          logger: { debug() {}, info() {}, warn() {}, error() {} },
          http: { fetch: (url, init) => fetch(url, init) },
        },
      );
      const error = await provider.fetchDividends!("AAPL").catch((e: Error) => e);
      expect(error).toMatchObject({ code: "ENTITLEMENT_REQUIRED" });
      expect((error as Error).message).not.toContain("SECRET-KEY-VALUE");
    },
  );

  // One ordinary key and one short one: length must not matter.
  const leakCases = names.flatMap((name) =>
    ["SYNTHETIC-KEY-1", "kEy9"].map((key) => [name, key] as const),
  );

  describe.each(leakCases)("%s keeps the key %s to itself", (name, key) => {
    const credentials = { api_key: key, api_secret: "SYNTHETIC-SECRET-2" };
    const leak = new RegExp(`${key}|SYNTHETIC-SECRET-2`);
    // Only Alpaca uses (and so can be echoed) the secret.
    const echo = `Invalid key ${key}${name === "alpaca" ? " SYNTHETIC-SECRET-2" : ""}`;

    async function run(): Promise<{ text: string; calls: number }> {
      const logged: unknown[] = [];
      const log = (...args: unknown[]) => void logged.push(args);
      const provider = REST_PROVIDERS.find((d) => d.name === name)!.create(
        credentials,
        {
          logger: { debug: log, info: log, warn: log, error: log },
          http: { fetch: (url, init) => fetch(url, init) },
        },
      );
      const errors: unknown[] = [];
      const collect = (e: unknown) => void errors.push(e);
      await PRIMARY_CALL[name]!(provider).catch(collect);
      await provider.fetchQuote("BTC").catch(collect);
      await provider.fetchHistoricalPrices?.("AAPL", new Date(0), new Date()).catch(collect);
      await provider.fetchCryptoMarkets?.().catch(collect);
      await provider.healthCheck?.().catch(collect);
      const text = inspect([logged, errors], { depth: 12, showHidden: true });
      return { text, calls: vi.mocked(fetch).mock.calls.length };
    }

    it("when the transport error echoes them", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new Error(`request refused: ${echo}`);
        }),
      );
      const { text, calls } = await run();
      expect(calls).toBeGreaterThan(0);
      expect(text).not.toMatch(leak);
    });

    it.each([200, 403])("when a %i error body echoes them", async (status) => {
      respondWith(status, {
        status: "error",
        code: 401,
        message: echo,
        error: name === "marketstack" ? { message: echo } : echo,
        "Error Message": echo,
        Note: echo,
        Information: echo,
      });
      const { text, calls } = await run();
      expect(calls).toBeGreaterThan(0);
      expect(text).not.toMatch(leak);
    });
  });
});
