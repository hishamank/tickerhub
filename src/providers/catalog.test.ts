import { describe, it, expect } from "vitest";
import {
  BUILTIN_PROVIDER_DEFINITIONS,
  credentialEnvMapping,
  mergeProviderDefinitions,
} from "./catalog.js";
import { DEFAULT_PROVIDER_PRIORITIES } from "../config/default-priorities.js";
import { fakeDefinition } from "../__tests__/helpers.js";

const byName = (name: string) =>
  BUILTIN_PROVIDER_DEFINITIONS.find((d) => d.name === name);

describe("built-in provider catalog", () => {
  it("ships the 12 built-in providers under unique canonical names", () => {
    const names = BUILTIN_PROVIDER_DEFINITIONS.map((d) => d.name);
    expect(names).toHaveLength(12);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  it("every provider that requires a key declares where to find it", () => {
    for (const definition of BUILTIN_PROVIDER_DEFINITIONS) {
      if (definition.requiresKey) {
        expect(
          definition.credentialEnv?.apiKey,
          `${definition.name} requires a key but declares no env var`,
        ).toBeTruthy();
      }
    }
  });

  it("builds a working instance of every provider", () => {
    for (const definition of BUILTIN_PROVIDER_DEFINITIONS) {
      const provider = definition.create(
        { api_key: "key", api_secret: "secret" },
        { logger: console, http: { fetch: async () => new Response() } },
      );
      expect(provider.name).toBe(definition.name);
    }
  });
});

describe("free-tier rate limits", () => {
  // Guards the researched figures in docs/PROVIDERS.md against regressions.
  it("alpha-vantage is 25/day (was wrongly 500)", () => {
    expect(byName("alpha-vantage")?.rateLimits.perDay).toBe(25);
  });

  it("nasdaq-data-link authenticated tier is 50k/day (was wrongly 50)", () => {
    expect(byName("nasdaq-data-link")?.rateLimits.perDay).toBe(50000);
  });

  it("marketstack is limited per month (100), not per day", () => {
    expect(byName("marketstack")?.rateLimits).toEqual({ perMonth: 100 });
  });

  it("tiingo tracks its hourly limit (50/hour)", () => {
    expect(byName("tiingo")?.rateLimits.perHour).toBe(50);
  });

  it("coingecko tracks its monthly Demo limit (10k/month)", () => {
    expect(byName("coingecko")?.rateLimits.perMonth).toBe(10000);
  });
});

describe("routing table ↔ catalog integrity", () => {
  it("every provider in a priority list exists and is routed for that data type", () => {
    for (const [dataType, providers] of Object.entries(
      DEFAULT_PROVIDER_PRIORITIES,
    )) {
      for (const name of providers) {
        expect(
          byName(name)?.capabilities,
          `${name} is in the ${dataType} order but is not routed for it`,
        ).toContain(dataType);
      }
    }
  });

  it("every capability a provider declares has a place in the default order", () => {
    const priorities: Record<string, readonly string[]> =
      DEFAULT_PROVIDER_PRIORITIES;
    for (const definition of BUILTIN_PROVIDER_DEFINITIONS) {
      for (const dataType of definition.capabilities) {
        expect(
          priorities[dataType],
          `${definition.name} is routed for ${dataType} but has no rank in its default order`,
        ).toContain(definition.name);
      }
    }
  });

  it("no priority list repeats a provider", () => {
    for (const providers of Object.values(DEFAULT_PROVIDER_PRIORITIES)) {
      expect(new Set(providers).size).toBe(providers.length);
    }
  });
});

describe("mergeProviderDefinitions", () => {
  it("appends custom providers to the built-ins", () => {
    const merged = mergeProviderDefinitions([fakeDefinition("my-feed", {})]);
    expect(merged).toHaveLength(13);
    expect(merged.at(-1)?.name).toBe("my-feed");
  });

  it("lets a custom definition replace a built-in of the same name", () => {
    const replacement = fakeDefinition("finnhub", {});
    const merged = mergeProviderDefinitions([replacement]);
    expect(merged).toHaveLength(12);
    expect(merged.find((d) => d.name === "finnhub")).toBe(replacement);
  });
});

describe("credentialEnvMapping", () => {
  it("maps each provider to its env vars and omits fully keyless ones", () => {
    const mapping = credentialEnvMapping(BUILTIN_PROVIDER_DEFINITIONS);
    expect(mapping.finnhub).toEqual({ apiKey: "FINNHUB_API_KEY" });
    expect(mapping.alpaca).toEqual({
      apiKey: "ALPACA_API_KEY",
      apiSecret: "ALPACA_API_SECRET",
    });
    expect(mapping["yahoo-finance"]).toBeUndefined();
  });
});
