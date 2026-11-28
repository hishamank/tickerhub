import { describe, it, expect, vi } from "vitest";
import { ProviderPool } from "./provider-pool.js";
import { ConfigurationError } from "../errors/index.js";
import { resolveProviderContext } from "../providers/provider-definition.js";
import type { Logger } from "../ports/logger.js";
import { fakeDefinition } from "../__tests__/helpers.js";

const pool = (maxInstances?: number) =>
  new ProviderPool({
    contextFor: () => resolveProviderContext(),
    ...(maxInstances !== undefined && { maxInstances }),
  });

describe("ProviderPool", () => {
  it("builds one instance per provider and credential set", () => {
    const definition = fakeDefinition("p1", {});
    const p = pool();
    const a = p.acquire(definition, { api_key: "a" });
    expect(p.acquire(definition, { api_key: "a" })).toBe(a);
    expect(p.acquire(definition, { api_key: "b" })).not.toBe(a);
    expect(p.acquire(definition, null)).not.toBe(a);
  });

  it("passes the per-provider context to the definition", () => {
    const logger: Logger = { debug() {}, info() {}, warn() {}, error() {} };
    const create = vi.fn(() => ({ name: "p1", fetchQuote: async () => null }));
    const contextFor = vi.fn(() => resolveProviderContext({ logger }));
    new ProviderPool({ contextFor }).acquire(
      fakeDefinition("p1", {}, { create }),
      null,
    );
    expect(contextFor).toHaveBeenCalledWith("p1");
    expect(create).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ logger }),
    );
  });

  it("returns null, without caching, when a provider cannot be built", () => {
    let attempts = 0;
    const definition = fakeDefinition(
      "p1",
      {},
      {
        create: () => {
          attempts++;
          throw new ConfigurationError("API key is required");
        },
      },
    );
    const p = pool();
    expect(p.acquire(definition, null)).toBeNull();
    expect(p.acquire(definition, null)).toBeNull();
    expect(attempts).toBe(2);
  });

  it("evicts the least-recently-used instance past its cap", () => {
    const definition = fakeDefinition("p1", {});
    const p = pool(2);
    const a = p.acquire(definition, { api_key: "a" });
    p.acquire(definition, { api_key: "b" });
    p.acquire(definition, { api_key: "a" }); // touch: "b" is now the oldest
    p.acquire(definition, { api_key: "c" }); // evicts "b"

    expect(p.acquire(definition, { api_key: "a" })).toBe(a);
  });

  it("clear drops every instance", () => {
    const definition = fakeDefinition("p1", {});
    const p = pool();
    const a = p.acquire(definition, null);
    p.clear();
    expect(p.acquire(definition, null)).not.toBe(a);
  });
});
