import { describe, it, expect, vi } from "vitest";
import { ProviderRegistry } from "./provider-registry.js";
import { DEFAULT_PROVIDER_PRIORITIES } from "./default-priorities.js";
import { InMemoryConfigStore } from "../adapters/stores/in-memory-config-store.js";
import { BUILTIN_PROVIDER_DEFINITIONS } from "../providers/catalog.js";
import type { ConfigStore, ProviderConfigRecord } from "../ports/config-store.js";
import type { Logger } from "../ports/logger.js";
import type { DataType } from "../types/provider.js";
import { configRecord, fakeDefinition } from "../__tests__/helpers.js";

function builtinRegistry(configs: ProviderConfigRecord[] = []) {
  return new ProviderRegistry({
    configStore: new InMemoryConfigStore(configs),
    definitions: BUILTIN_PROVIDER_DEFINITIONS,
  });
}

const names = (registry: ProviderRegistry, dataType: DataType) =>
  registry.getProvidersForDataType(dataType).map((p) => p.name);

describe("ProviderRegistry", () => {
  it("loads built-in defaults when the store is empty", async () => {
    const registry = builtinRegistry();
    const enabled = await registry.getEnabledProviders();
    expect(enabled).toContain("yahoo-finance");
    expect(enabled).toContain("finnhub");
    expect(enabled).toHaveLength(12);
  });

  it("returns an empty list for a data type before load()", () => {
    expect(builtinRegistry().getProvidersForDataType("prices")).toEqual([]);
  });

  it("orders every data type exactly as its default priority list", async () => {
    const registry = builtinRegistry();
    await registry.load();
    for (const [dataType, expected] of Object.entries(
      DEFAULT_PROVIDER_PRIORITIES,
    )) {
      expect(names(registry, dataType as DataType), dataType).toEqual(expected);
    }
  });

  it("never routes equity quotes to the crypto provider", async () => {
    const registry = builtinRegistry();
    await registry.load();
    expect(names(registry, "prices")).not.toContain("coingecko");
  });

  it("lets a store override disable a built-in provider", async () => {
    const registry = builtinRegistry([
      configRecord("finnhub", { enabled: false }),
    ]);
    await registry.load();
    expect(registry.isProviderEnabled("finnhub")).toBe(false);
    expect(names(registry, "prices")).not.toContain("finnhub");
  });

  it("applies an override's rate limits and supported data types", async () => {
    const registry = builtinRegistry([
      configRecord("finnhub", {
        rateLimitPerMinute: 300,
        supportedDataTypes: ["news"],
      }),
    ]);
    await registry.load();
    expect(registry.getProviderByName("finnhub")?.rateLimits.perMinute).toBe(
      300,
    );
    expect(names(registry, "prices")).not.toContain("finnhub");
    expect(names(registry, "news")).toContain("finnhub");
  });

  it("ranks an override by its explicit priority against default positions", async () => {
    // marketstack is last for prices by default; rank -1 puts it first.
    const first = builtinRegistry([
      configRecord("marketstack", { requiresKey: true, priority: -1 }),
    ]);
    await first.load();
    expect(names(first, "prices")[0]).toBe("marketstack");

    // yahoo-finance is first by default; rank 99 puts it last.
    const last = builtinRegistry([
      configRecord("yahoo-finance", { priority: 99 }),
    ]);
    await last.load();
    expect(names(last, "prices").at(-1)).toBe("yahoo-finance");
  });

  it("an explicit priority 0 outranks the provider at default position 0", async () => {
    // yahoo-finance is first for prices by default (implicit rank 0).
    const registry = builtinRegistry([
      configRecord("marketstack", { requiresKey: true, priority: 0 }),
    ]);
    await registry.load();
    expect(names(registry, "prices").slice(0, 2)).toEqual([
      "marketstack",
      "yahoo-finance",
    ]);
  });

  it("accepts alias spellings in override rows", async () => {
    const registry = builtinRegistry([
      configRecord("Alpha_Vantage", { enabled: false }),
    ]);
    await registry.load();
    expect(registry.isProviderEnabled("alpha-vantage")).toBe(false);
  });

  it("registers custom definitions and orders unranked ones by reliability", async () => {
    const registry = new ProviderRegistry({
      configStore: new InMemoryConfigStore(),
      definitions: [
        fakeDefinition("low", {}, { reliabilityScore: 1 }),
        fakeDefinition("high", {}, { reliabilityScore: 5 }),
        fakeDefinition("ranked", {}, { reliabilityScore: 0 }),
      ],
      priorities: { prices: ["ranked"] } as never,
    });
    await registry.load();
    expect(names(registry, "prices")).toEqual(["ranked", "high", "low"]);
    expect(registry.getDefinition("high")?.name).toBe("high");
  });

  it("ignores (and reports once) a config row with no provider definition", async () => {
    const warn = vi.fn();
    const logger: Logger = { debug() {}, info() {}, warn, error() {} };
    const registry = new ProviderRegistry({
      configStore: new InMemoryConfigStore([configRecord("ghost")]),
      definitions: BUILTIN_PROVIDER_DEFINITIONS,
      logger,
      ttlMs: 0,
    });
    await registry.load();
    await registry.load();
    expect(await registry.getEnabledProviders()).not.toContain("ghost");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("ghost");
  });

  it("re-reads the store after the TTL, and on refresh()", async () => {
    const rows: ProviderConfigRecord[] = [];
    const store: ConfigStore = { getAllConfigs: vi.fn(async () => [...rows]) };
    const registry = new ProviderRegistry({
      configStore: store,
      definitions: BUILTIN_PROVIDER_DEFINITIONS,
      ttlMs: 60_000,
    });

    await registry.load();
    await registry.load();
    expect(store.getAllConfigs).toHaveBeenCalledTimes(1); // snapshot reused

    rows.push(configRecord("finnhub", { enabled: false }));
    await registry.refresh();
    expect(store.getAllConfigs).toHaveBeenCalledTimes(2);
    expect(registry.isProviderEnabled("finnhub")).toBe(false);
  });

  it("refresh() re-reads the store even while an older load() is in flight", async () => {
    let releaseStale!: (rows: ProviderConfigRecord[]) => void;
    const getAllConfigs = vi
      .fn<ConfigStore["getAllConfigs"]>()
      .mockImplementationOnce(
        () => new Promise((resolve) => (releaseStale = resolve)),
      )
      .mockImplementationOnce(async () => [
        configRecord("finnhub", { enabled: false }),
      ]);
    const registry = new ProviderRegistry({
      configStore: { getAllConfigs },
      definitions: BUILTIN_PROVIDER_DEFINITIONS,
    });

    const staleLoad = registry.load();
    await registry.refresh();
    expect(getAllConfigs).toHaveBeenCalledTimes(2);
    expect(registry.isProviderEnabled("finnhub")).toBe(false);

    // The older read lands last; it must not overwrite the refreshed snapshot.
    releaseStale([]);
    await staleLoad;
    expect(registry.isProviderEnabled("finnhub")).toBe(false);
    await registry.load(); // within TTL: served from the refreshed snapshot
    expect(getAllConfigs).toHaveBeenCalledTimes(2);
  });

  it("a failed refresh() rejects and keeps the previous snapshot", async () => {
    let fail = false;
    const registry = new ProviderRegistry({
      configStore: {
        getAllConfigs: async () => {
          if (fail) throw new Error("store down");
          return [configRecord("finnhub", { enabled: false })];
        },
      },
      definitions: BUILTIN_PROVIDER_DEFINITIONS,
    });
    await registry.load();
    fail = true;

    await expect(registry.refresh()).rejects.toThrow("store down");
    expect(names(registry, "prices")).toContain("yahoo-finance");
    expect(registry.isProviderEnabled("finnhub")).toBe(false);
  });

  it("shares one store read between concurrent loads", async () => {
    const store: ConfigStore = { getAllConfigs: vi.fn(async () => []) };
    const registry = new ProviderRegistry({
      configStore: store,
      definitions: BUILTIN_PROVIDER_DEFINITIONS,
    });
    await Promise.all([registry.load(), registry.load(), registry.load()]);
    expect(store.getAllConfigs).toHaveBeenCalledTimes(1);
  });

  it("keeps serving the previous snapshot when a refresh fails", async () => {
    let fail = false;
    const store: ConfigStore = {
      getAllConfigs: async () => {
        if (fail) throw new Error("store down");
        return [];
      },
    };
    const registry = new ProviderRegistry({
      configStore: store,
      definitions: BUILTIN_PROVIDER_DEFINITIONS,
      ttlMs: 0,
    });
    await registry.load();
    fail = true;
    await expect(registry.load()).resolves.toBeDefined();
    expect(names(registry, "prices")).toContain("yahoo-finance");
  });

  it("does not re-read a failing store on every request", async () => {
    vi.useFakeTimers();
    try {
      let fail = false;
      const getAllConfigs = vi.fn(async () => {
        if (fail) throw new Error("store down");
        return [];
      });
      const registry = new ProviderRegistry({
        configStore: { getAllConfigs },
        definitions: BUILTIN_PROVIDER_DEFINITIONS,
        ttlMs: 1_000,
      });
      await registry.load();
      fail = true;
      vi.advanceTimersByTime(1_500);

      await registry.load(); // refresh attempt fails
      await registry.load(); // previous snapshot is reused, no new read
      expect(getAllConfigs).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(1_500);
      await registry.load(); // retried after another TTL
      expect(getAllConfigs).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects the first load if the store is unavailable", async () => {
    const registry = new ProviderRegistry({
      configStore: {
        getAllConfigs: async () => {
          throw new Error("store down");
        },
      },
      definitions: BUILTIN_PROVIDER_DEFINITIONS,
    });
    await expect(registry.load()).rejects.toThrow("store down");
  });
});
