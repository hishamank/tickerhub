import { describe, it, expect, vi, afterEach } from "vitest";
import { createHttpClient, DEFAULT_HTTP_TIMEOUT_MS } from "./http-client.js";
import { ProviderError, ProviderErrorCode } from "../errors/provider-error.js";

afterEach(() => vi.unstubAllGlobals());

describe("createHttpClient", () => {
  it("attaches a deadline to every request", async () => {
    const transport = vi.fn(
      async (_url: string | URL, _init?: RequestInit) => new Response("ok"),
    );
    await createHttpClient({ fetch: transport as typeof fetch }).fetch("https://example.test", {
      headers: { a: "b" },
    });
    const init = transport.mock.calls[0]?.[1];
    expect(init).toBeDefined();
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.headers).toEqual({ a: "b" });
  });

  it("maps a missed deadline to a retryable TIMEOUT ProviderError", async () => {
    const hung = (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(init.signal?.reason),
        );
      });
    const client = createHttpClient({ fetch: hung as typeof fetch, timeoutMs: 5 });

    const error = await client.fetch("https://example.test").catch((e) => e);

    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({
      code: ProviderErrorCode.TIMEOUT,
      retryable: true,
    });
    expect((error as Error).message).toContain("5ms");
  });

  it("rethrows other transport failures untouched", async () => {
    const failure = new TypeError("fetch failed");
    const client = createHttpClient({
      fetch: async () => {
        throw failure;
      },
    });
    await expect(client.fetch("https://example.test")).rejects.toBe(failure);
  });

  it("lets a caller-supplied signal replace the default deadline", async () => {
    const transport = vi.fn(
      async (_url: string | URL, _init?: RequestInit) => new Response("ok"),
    );
    const controller = new AbortController();
    await createHttpClient({ fetch: transport as typeof fetch }).fetch("https://example.test", {
      signal: controller.signal,
    });
    expect(transport.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });

  it("resolves the global fetch at call time when no transport is injected", async () => {
    const client = createHttpClient();
    const stub = vi.fn(async () => new Response("late-bound"));
    vi.stubGlobal("fetch", stub);
    expect(await (await client.fetch("https://example.test")).text()).toBe(
      "late-bound",
    );
  });

  it("defaults to a 15 second deadline", () => {
    expect(DEFAULT_HTTP_TIMEOUT_MS).toBe(15_000);
  });
});
