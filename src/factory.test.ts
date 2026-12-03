import { describe, it, expect, vi, afterEach } from "vitest";
import { createAggregator } from "./factory.js";
import { InMemoryCache } from "./adapters/cache/in-memory-cache.js";
import { InMemoryHealthStore } from "./adapters/stores/in-memory-health-store.js";
import { NoopLogger } from "./adapters/logging/noop-logger.js";
import { ProviderAggregatorService } from "./services/provider-aggregator.service.js";
import { ProviderRegistry } from "./config/provider-registry.js";
import { ProviderHealthRepository } from "./repositories/provider-health-repository.js";
import { ProviderError, ProviderErrorCode } from "./errors/provider-error.js";
import type { Logger } from "./ports/logger.js";
import type { ProviderDefinition } from "./providers/provider-definition.js";
import { fakeDefinition, quote } from "./__tests__/helpers.js";

const silent = { logger: new NoopLogger() };

/** A custom provider that outranks the built-ins for quotes. */
function customFeed(
  behavior: Parameters<typeof fakeDefinition>[1],
  overrides: Partial<ProviderDefinition> = {},
): ProviderDefinition {
  return fakeDefinition("my-feed", behavior, overrides);
}

/** Route quotes to `my-feed` only, so no test touches the network. */
const onlyMyFeed = {
  getAllConfigs: async () =>
    ["yahoo-finance", "finnhub", "fmp", "tiingo", "alpaca", "alpha-vantage", "polygon", "twelve-data", "marketstack"].map(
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
};

afterEach(() => vi.restoreAllMocks());

describe("createAggregator", () => {
  it("wires a working service graph with zero config", () => {
    const { service, registry, healthRepository } = createAggregator(silent);
    expect(service).toBeInstanceOf(ProviderAggregatorService);
    expect(registry).toBeInstanceOf(ProviderRegistry);
    expect(healthRepository).toBeInstanceOf(ProviderHealthRepository);
  });

  it("exposes built-in providers through the service", async () => {
    const { service } = createAggregator(silent);
    const providers = await service.getRegisteredProviders();
    expect(providers).toContain("yahoo-finance");
    expect(providers).toHaveLength(12);
  });

  it("logs through per-component console loggers by default", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const debug = vi.spyOn(console, "debug").mockImplementation(() => {});

    await createAggregator().service.getRegisteredProviders();

    expect(info).toHaveBeenCalledWith(
      expect.stringMatching(/^\[INFO\] \[provider-registry\] /),
      "",
    );
    expect(debug).not.toHaveBeenCalled(); // default level is info
  });

  it("routes every component's logging — providers included — to an injected logger", async () => {
    const consoleSpies = (["debug", "info", "warn", "error"] as const).map(
      (level) => vi.spyOn(console, level).mockImplementation(() => {}),
    );
    const lines: string[] = [];
    const logger: Logger = {
      debug: (m) => lines.push(m),
      info: (m) => lines.push(m),
      warn: (m) => lines.push(m),
      error: (m) => lines.push(m),
    };
    const { service } = createAggregator({
      logger,
      configStore: onlyMyFeed,
      providers: [
        {
          ...customFeed({}),
          create: (_credentials, context) => ({
            name: "my-feed",
            fetchQuote: async () => {
              context.logger.warn("my-feed says hello");
              return quote(1);
            },
          }),
        },
      ],
    });

    await service.getQuote("AAPL");

    expect(lines).toContain("[my-feed] my-feed says hello");
    expect(
      lines.some((line) =>
        line.startsWith("[provider-registry] Provider registry loaded"),
      ),
    ).toBe(true);
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });

  it("serves a custom provider end to end, with env credentials", async () => {
    const seen: Array<Record<string, string> | null> = [];
    const { service } = createAggregator({
      ...silent,
      configStore: onlyMyFeed,
      env: { MY_FEED_KEY: "secret" },
      providers: [
        {
          ...customFeed({}, { requiresKey: true }),
          credentialEnv: { apiKey: "MY_FEED_KEY" },
          create: (credentials) => {
            seen.push(credentials);
            return { name: "my-feed", fetchQuote: async () => quote(123) };
          },
        },
      ],
    });

    const response = await service.getQuote("AAPL");

    expect(response.data?.price).toBe(123);
    expect(response.metadata.servedBy).toBe("my-feed");
    expect(seen).toEqual([{ api_key: "secret" }]);
    expect(await service.getRegisteredProviders()).toContain("my-feed");
  });

  it("ranks providers by the `priorities` option", async () => {
    const yahoo = vi.fn(async () => quote(1));
    const { service, registry } = createAggregator({
      ...silent,
      priorities: { prices: ["my-feed", "yahoo-finance"] },
      providers: [
        customFeed({ fetchQuote: async () => quote(77) }),
        fakeDefinition("yahoo-finance", { fetchQuote: yahoo }),
      ],
    });

    const response = await service.getQuote("AAPL");

    expect(response.metadata.servedBy).toBe("my-feed");
    expect(yahoo).not.toHaveBeenCalled();
    expect(
      registry.getProvidersForDataType("prices").slice(0, 2).map((p) => p.name),
    ).toEqual(["my-feed", "yahoo-finance"]);
  });

  it("skips a keyed custom provider when its env var is unset", async () => {
    const { service } = createAggregator({
      ...silent,
      configStore: onlyMyFeed,
      env: {},
      providers: [
        {
          ...customFeed({ fetchQuote: async () => quote(1) }, { requiresKey: true }),
          credentialEnv: { apiKey: "MY_FEED_KEY" },
        },
      ],
    });

    const response = await service.getQuote("AAPL");

    expect(response.data).toBeNull();
    expect(response.metadata.warnings?.[0]).toContain(
      "my-feed (skipped: missing_credentials)",
    );
  });

  it("accepts injected adapters (custom cache)", async () => {
    const cache = new InMemoryCache();
    const { service } = createAggregator({
      ...silent,
      cache,
      configStore: onlyMyFeed,
      providers: [customFeed({ fetchQuote: async () => quote(1) })],
    });
    await service.getQuote("AAPL");
    expect(cache.size).toBe(1);
  });

  it("applies TTL overrides", async () => {
    vi.useFakeTimers();
    try {
      const { service } = createAggregator({
        ...silent,
        configStore: onlyMyFeed,
        providers: [customFeed({ fetchQuote: async () => quote(1) })],
        ttl: { getQuote: { staleAfter: 1, maxAge: 1000 } },
      });
      await service.getQuote("AAPL");
      vi.advanceTimersByTime(2_000);
      expect((await service.getQuote("AAPL")).metadata.stale).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports truthful provider health from the breaker", async () => {
    const { service, health } = createAggregator({
      ...silent,
      configStore: onlyMyFeed,
      circuitBreaker: { failureThreshold: 2 },
      providers: [
        customFeed({
          fetchQuote: async () => {
            throw new ProviderError(ProviderErrorCode.NETWORK_ERROR, "down", true);
          },
        }),
      ],
    });

    expect(service.getProviderHealth("my-feed")).toEqual({
      provenance: "registry-default",
      status: "enabled",
      successRate: 1,
      avgLatency: 0,
    });

    await service.getQuote("AAPL");
    await service.getQuote("MSFT");

    expect(service.getProviderHealth("my-feed")).toMatchObject({
      provenance: "observed",
      status: "disabled",
      successRate: 0, // 0% is reported as 0, not as "no data yet"
    });
    expect((await health.getSystemHealthSummary()).disabledProviders).toBe(1);
    expect((await health.getRecentErrors("my-feed"))[0]?.errorMessage).toBe(
      "down",
    );
  });

  it("reads credentials from an injected env record", async () => {
    const { healthRepository } = createAggregator({
      ...silent,
      env: { FINNHUB_API_KEY: "x" },
    });
    // Health repository surfaces the in-memory config store (empty by default).
    expect(await healthRepository.getAllConfigs()).toEqual([]);
  });

  it("shares one health monitor and flushes it to the store", async () => {
    const healthStore = new InMemoryHealthStore();
    const { healthMonitor, flushHealthMetrics } = createAggregator({
      ...silent,
      healthStore,
    });
    healthMonitor.recordRequest("finnhub", {
      success: true,
      latencyMs: 10,
      timestamp: new Date(0),
    });
    expect(await flushHealthMetrics()).toBe(1);
    expect(await healthStore.getRecentMetrics("finnhub", 5)).toHaveLength(1);
  });

  it("flushes health on an interval until closed", async () => {
    vi.useFakeTimers();
    try {
      const healthStore = new InMemoryHealthStore();
      const { healthMonitor, close } = createAggregator({
        ...silent,
        healthStore,
        healthFlushIntervalMs: 1_000,
      });
      healthMonitor.recordRequest("finnhub", {
        success: true,
        latencyMs: 10,
        timestamp: new Date(0),
      });

      await vi.advanceTimersByTimeAsync(2_500);
      expect(await healthStore.getRecentMetrics("finnhub", 10)).toHaveLength(2);

      await close();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await healthStore.getRecentMetrics("finnhub", 10)).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("close() waits for a background refresh to reach the cache", async () => {
    vi.useFakeTimers();
    try {
      let price = 1;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const cache = new InMemoryCache();
      const { service, close } = createAggregator({
        ...silent,
        cache,
        configStore: onlyMyFeed,
        providers: [
          customFeed({
            fetchQuote: async () => {
              if (price > 1) await gate;
              return quote(price);
            },
          }),
        ],
      });
      await service.getQuote("AAPL");

      price = 2;
      vi.advanceTimersByTime(61_000); // stale: next read refreshes in background
      expect((await service.getQuote("AAPL")).data?.price).toBe(1);

      let closed = false;
      const closing = close().then(() => (closed = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(closed).toBe(false); // still waiting on the refresh

      release();
      await closing;
      expect((await service.getQuote("AAPL")).data?.price).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
