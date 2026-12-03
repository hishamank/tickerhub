import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { SwrCache } from "./swr-cache.js";
import { InMemoryCache } from "../adapters/cache/in-memory-cache.js";
import type { Cache } from "../ports/cache.js";

const OPTS = { staleAfter: 10, maxAge: 60 }; // seconds

describe("SwrCache", () => {
  let cache: InMemoryCache;
  let swr: SwrCache;

  beforeEach(() => {
    cache = new InMemoryCache();
    swr = new SwrCache(cache);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fetches and caches on a miss (source=provider)", async () => {
    const fetcher = vi.fn(async () => ({ price: 1 }));
    const res = await swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    expect(res.data).toEqual({ price: 1 });
    expect(res.metadata.source).toBe("provider");
    expect(res.metadata.cached).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("serves a fresh hit from cache without re-fetching", async () => {
    const fetcher = vi.fn(async () => ({ price: 1 }));
    await swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    const res = await swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    expect(res.metadata.source).toBe("cache");
    expect(res.metadata.stale).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("serves stale data and triggers a background refresh", async () => {
    vi.useFakeTimers();
    let value = 1;
    const fetcher = vi.fn(async () => ({ price: value }));
    await swr.get("getQuote", ["AAPL"], fetcher, OPTS); // value=1 cached

    value = 2;
    vi.advanceTimersByTime(11_000); // past staleAfter, before maxAge
    const res = await swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    expect(res.metadata.stale).toBe(true);
    expect(res.data).toEqual({ price: 1 }); // stale value returned immediately
    await vi.runAllTimersAsync();
    expect(fetcher).toHaveBeenCalledTimes(2); // background refresh fired
  });

  it("coalesces concurrent requests for the same key", async () => {
    let resolve!: (v: { price: number }) => void;
    const deferred = new Promise<{ price: number }>((r) => (resolve = r));
    const fetcher = vi.fn(() => deferred);
    const p1 = swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    const p2 = swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    // Let both requests pass the cache-miss check and reach the (coalesced) fetch.
    await new Promise((r) => setTimeout(r, 0));
    resolve({ price: 9 });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.data).toEqual({ price: 9 });
    expect(r2.data).toEqual({ price: 9 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("counts one background refresh for concurrent stale reads", async () => {
    vi.useFakeTimers();
    await swr.get("getQuote", ["AAPL"], async () => ({ price: 1 }), OPTS);
    vi.advanceTimersByTime(11_000); // stale, not expired
    swr.resetStats();

    let resolve!: (v: { price: number }) => void;
    const deferred = new Promise<{ price: number }>((r) => (resolve = r));
    const fetcher = vi.fn(() => deferred);
    const reads = await Promise.all(
      [1, 2, 3].map(() => swr.get("getQuote", ["AAPL"], fetcher, OPTS)),
    );
    expect(reads.every((r) => r.metadata.stale)).toBe(true);

    resolve({ price: 2 });
    await swr.drain();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await swr.getStats()).toMatchObject({
      staleServes: 3,
      backgroundRefreshes: 1,
    });
  });

  it("coalesces concurrent misses only within the same coalesceKey", async () => {
    const pending: Array<(v: { price: number }) => void> = [];
    const fetcher = vi.fn(
      () => new Promise<{ price: number }>((r) => pending.push(r)),
    );
    const load = (coalesceKey: string) =>
      swr.get("getQuote", ["AAPL"], fetcher, { ...OPTS, coalesceKey });

    const a1 = load("alice");
    const a2 = load("alice");
    const b = load("bob");
    await new Promise((r) => setTimeout(r, 0));
    expect(fetcher).toHaveBeenCalledTimes(2); // one per coalesceKey

    pending[0]?.({ price: 1 });
    pending[1]?.({ price: 2 });
    const [r1, r2, r3] = await Promise.all([a1, a2, b]);
    expect(r1.data).toEqual(r2.data); // alice's two loads shared one fetch
    expect(r3.metadata.source).toBe("provider");

    // The cache entry itself is shared: a third caller gets a hit.
    const hit = await load("carol");
    expect(hit.metadata.source).toBe("cache");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("throws on fetch error when no cache exists", async () => {
    const fetcher = vi.fn(async () => {
      throw new Error("boom");
    });
    await expect(swr.get("getQuote", ["X"], fetcher, OPTS)).rejects.toThrow(
      "boom",
    );
  });

  it("serves an expired entry, flagged stale, when the refetch fails", async () => {
    // Past maxAge the entry must be refetched, but it is retained as an
    // outage fallback (staleIfError, default = maxAge).
    vi.useFakeTimers();
    let fail = false;
    const fetcher = vi.fn(async () => {
      if (fail) throw new Error("boom");
      return { price: 1 };
    });
    await swr.get("getQuote", ["AAPL"], fetcher, OPTS);

    fail = true;
    vi.advanceTimersByTime(61_000); // past maxAge, within the retention window
    const res = await swr.get("getQuote", ["AAPL"], fetcher, OPTS);

    expect(fetcher).toHaveBeenCalledTimes(2); // a refetch was attempted first
    expect(res.data).toEqual({ price: 1 });
    expect(res.metadata).toMatchObject({ source: "cache", stale: true });
    expect(res.metadata.warnings).toEqual([
      "Refresh failed; served the last cached value",
    ]);
  });

  it("re-throws on fetch error once the retention window has passed", async () => {
    vi.useFakeTimers();
    let fail = false;
    const fetcher = vi.fn(async () => {
      if (fail) throw new Error("boom");
      return { price: 1 };
    });
    await swr.get("getQuote", ["AAPL"], fetcher, OPTS);

    fail = true;
    vi.advanceTimersByTime(121_000); // past maxAge + staleIfError → evicted
    await expect(swr.get("getQuote", ["AAPL"], fetcher, OPTS)).rejects.toThrow(
      "boom",
    );
  });

  it("forceRefresh bypasses the cache", async () => {
    let value = 1;
    const fetcher = vi.fn(async () => ({ price: value }));
    await swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    value = 2;
    const res = await swr.get("getQuote", ["AAPL"], fetcher, {
      ...OPTS,
      forceRefresh: true,
    });
    expect(res.data).toEqual({ price: 2 });
    expect(res.metadata.source).toBe("provider");
  });

  it("invalidates by symbol", async () => {
    const fetcher = vi.fn(async () => ({ price: 1 }));
    await swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    await swr.invalidateSymbol("AAPL");
    await swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    expect(fetcher).toHaveBeenCalledTimes(2); // cache cleared → re-fetch
  });

  it("a forced refresh joins a refresh already in flight", async () => {
    let resolve!: (v: { price: number }) => void;
    const fetcher = vi.fn(
      () => new Promise<{ price: number }>((r) => (resolve = r)),
    );
    const first = swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    await new Promise((r) => setTimeout(r, 0));
    const forced = swr.get("getQuote", ["AAPL"], fetcher, {
      ...OPTS,
      forceRefresh: true,
    });
    await new Promise((r) => setTimeout(r, 0));
    resolve({ price: 3 });
    expect((await first).data).toEqual({ price: 3 });
    expect((await forced).data).toEqual({ price: 3 });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("does not write a result that is not cacheable", async () => {
    const loader = vi.fn(async () => ({
      data: null,
      cacheable: false,
      warnings: ["nobody answered"],
    }));
    const first = await swr.load("getQuote", ["AAPL"], loader, OPTS);
    expect(first.metadata).toMatchObject({
      source: "provider",
      cached: false,
      warnings: ["nobody answered"],
    });
    await swr.load("getQuote", ["AAPL"], loader, OPTS);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("keeps a good stale entry when a background refresh is not cacheable", async () => {
    vi.useFakeTimers();
    let down = false;
    const loader = vi.fn(async () =>
      down
        ? { data: null as { price: number } | null, cacheable: false }
        : { data: { price: 1 }, provider: "finnhub" },
    );
    await swr.load("getQuote", ["AAPL"], loader, OPTS);

    down = true;
    vi.advanceTimersByTime(11_000); // stale → background refresh, which fails
    await swr.load("getQuote", ["AAPL"], loader, OPTS);
    await swr.drain();

    const res = await swr.load("getQuote", ["AAPL"], loader, OPTS);
    expect(res.data).toEqual({ price: 1 }); // not overwritten by the outage
    expect(res.metadata.servedBy).toBe("finnhub");
  });

  it("returns a skipWrite answer but leaves the older entry in place", async () => {
    let empty = false;
    const loader = vi.fn(async () =>
      empty
        ? { data: [] as number[], skipWrite: true }
        : { data: [1], provider: "finnhub" },
    );
    await swr.load("getDividends", ["AAPL"], loader, OPTS);

    empty = true;
    const forced = await swr.load("getDividends", ["AAPL"], loader, {
      ...OPTS,
      forceRefresh: true,
    });
    expect(forced.data).toEqual([]);
    expect(forced.metadata).toMatchObject({ source: "provider", stale: false });
    expect(forced.metadata.warnings).toBeUndefined();

    const next = await swr.load("getDividends", ["AAPL"], loader, OPTS);
    expect(next.data).toEqual([1]);
    expect(next.metadata.source).toBe("cache");
  });

  it("round-trips Dates through a serializing cache backend", async () => {
    // Redis/SQLite store JSON; without the date codec every Date would come
    // back as a string and break the declared types.
    const json = new Map<string, string>();
    const serializing: Cache = {
      get: async <T>(key: string) =>
        json.has(key) ? (JSON.parse(json.get(key)!) as T) : null,
      set: async (key, value) => void json.set(key, JSON.stringify(value)),
      deletePattern: async () => 0,
    };
    const durable = new SwrCache(serializing);
    const value = { timestamp: new Date("2026-01-02T03:04:05Z"), nested: [{ at: new Date(0) }] };

    await durable.get("getQuote", ["AAPL"], async () => value, OPTS);
    const hit = await durable.get("getQuote", ["AAPL"], async () => value, OPTS);

    expect(hit.metadata.source).toBe("cache");
    expect(hit.data.timestamp).toBeInstanceOf(Date);
    expect(hit.data).toEqual(value);
  });

  it("isolates cached data from caller mutation", async () => {
    const fetcher = async () => ({ items: [1, 2, 3] });
    const first = await swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    first.data.items.push(4);
    const hit = await swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    expect(hit.data.items).toEqual([1, 2, 3]);
  });

  it("survives a failing cache backend", async () => {
    const broken: Cache = {
      get: async () => {
        throw new Error("cache down");
      },
      set: async () => {
        throw new Error("cache down");
      },
      deletePattern: async () => 0,
    };
    const res = await new SwrCache(broken).get(
      "getQuote",
      ["AAPL"],
      async () => ({ price: 1 }),
      OPTS,
    );
    expect(res.data).toEqual({ price: 1 });
    expect(res.metadata.source).toBe("provider");
  });

  it("drain resolves once background refreshes have written", async () => {
    vi.useFakeTimers();
    let value = 1;
    const fetcher = vi.fn(async () => ({ price: value }));
    await swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    value = 2;
    vi.advanceTimersByTime(11_000);
    await swr.get("getQuote", ["AAPL"], fetcher, OPTS); // kicks off refresh

    await swr.drain();

    const res = await swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    expect(res.data).toEqual({ price: 2 });
    expect(res.metadata.stale).toBe(false);
  });

  it("applies per-operation TTL overrides from its options", async () => {
    vi.useFakeTimers();
    const tuned = new SwrCache(cache, {
      ttl: { getQuote: { staleAfter: 1, maxAge: 1000 } },
    });
    const fetcher = vi.fn(async () => ({ price: 1 }));
    await tuned.get("getQuote", ["AAPL"], fetcher);
    vi.advanceTimersByTime(2_000); // fresh for 60s by default; stale after 1s here
    const res = await tuned.get("getQuote", ["AAPL"], fetcher);
    expect(res.metadata.stale).toBe(true);
  });

  it("tracks hit/miss statistics", async () => {
    const fetcher = async () => ({ price: 1 });
    expect(await swr.getStats()).toMatchObject({ hitRate: 0, missRate: 0 });
    await swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    await swr.get("getQuote", ["AAPL"], fetcher, OPTS);
    expect(await swr.getStats()).toMatchObject({ hitRate: 0.5, missRate: 0.5 });
    swr.resetStats();
    expect(await swr.getStats()).toMatchObject({ hitRate: 0, missRate: 0 });
  });
});
