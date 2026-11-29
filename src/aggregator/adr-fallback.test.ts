import { describe, it, expect, vi } from "vitest";
import { enrichWithCurrencyInfo, withAdrFallback } from "./adr-fallback.js";
import type { QuoteData } from "../types/index.js";
import { answered, quote, unanswered } from "../__tests__/helpers.js";

describe("enrichWithCurrencyInfo", () => {
  it("leaves USD quotes untouched", () => {
    const q = quote(100);
    expect(enrichWithCurrencyInfo(q, "AAPL")).toBe(q);
  });

  it("converts GBX (pence) to GBP for unmapped .L symbols", () => {
    // An unmapped .L ticker takes the FX-conversion path (mapped tickers
    // short-circuit earlier). 10000 pence → 100 GBP.
    const q: QuoteData = { ...quote(10000, "XYZ.L"), currency: "GBP" };
    const enriched = enrichWithCurrencyInfo(q, "XYZ.L");
    expect(enriched.nativeCurrency).toBe("GBP");
    expect(enriched.nativePrice).toBe(100);
  });
});

describe("withAdrFallback", () => {
  it("returns the primary result when present, without trying the ADR", async () => {
    const run = vi.fn(async () => answered<QuoteData | null>(quote(1)));
    const result = await withAdrFallback("NOVO-B.CO", run);
    expect(result.data?.price).toBe(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("falls back to the mapped ADR ticker and remaps the symbol", async () => {
    // NOVO-B.CO maps to the US ADR "NVO".
    const result = await withAdrFallback<QuoteData | null>(
      "NOVO-B.CO",
      async (symbol) =>
        symbol === "NVO" ? answered(quote(5, "NVO"), "adr-source") : answered(null),
    );
    expect(result.data?.price).toBe(5);
    expect(result.data?.symbol).toBe("NOVO-B.CO"); // remapped back to the request
    expect(result.provider).toBe("adr-source");
    expect(result.attempts).toHaveLength(2); // both lookups are recorded
  });

  it("does not try an ADR for an unmapped symbol", async () => {
    const run = vi.fn(async () => answered<QuoteData | null>(null));
    const result = await withAdrFallback("AAPL", run);
    expect(result.data).toBeNull();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("returns the empty value when primary and ADR both yield nothing", async () => {
    const result = await withAdrFallback<QuoteData | null>(
      "NOVO-B.CO",
      async () => answered(null),
    );
    expect(result.data).toBeNull();
    expect(result.provider).toBeNull();
    expect(result.answered).toBe(true);
  });

  it("is unanswered only when neither lookup was answered", async () => {
    const neither = await withAdrFallback<QuoteData | null>(
      "NOVO-B.CO",
      async () => unanswered(null),
    );
    expect(neither.answered).toBe(false);

    const adrAnswered = await withAdrFallback<QuoteData | null>(
      "NOVO-B.CO",
      async (symbol) => (symbol === "NVO" ? answered(null) : unanswered(null)),
    );
    expect(adrAnswered.answered).toBe(true);
  });

  it("treats an empty list as no data", async () => {
    const result = await withAdrFallback<number[]>("NOVO-B.CO", async (symbol) =>
      symbol === "NVO" ? answered([1, 2]) : answered([]),
    );
    expect(result.data).toEqual([1, 2]);
  });
});
