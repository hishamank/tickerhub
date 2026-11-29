import { describe, expect, it } from "vitest";
import {
  handleHttpError,
  httpStatusError,
  validateSymbol,
} from "./provider-utils.js";
import { ProviderError, ProviderErrorCode } from "../types/provider.js";
import { QuoteDataSchema } from "../types/validation.js";

describe("validateSymbol", () => {
  it.each([
    "^GSPC", "^VIX", "AED=X", "GC=F",
    "^gspc", "^vix", "aed=x", "gc=f",
    "AAPL", "NOVO-B.CO", "BTC-USD", "123456789012345",
  ])("accepts %s", (symbol) => {
    expect(() => validateSymbol(symbol)).not.toThrow();
  });

  it.each([
    "", " ", "\t", "\n", " AAPL", "AAPL ", "AA PL", "AA\tPL", "AA\nPL",
    "1234567890123456", "EUR/USD", "../AAPL", "AA\\PL",
    "AA:PL", "AA;PL", "AA<PL", "AA>PL", "AA@PL", "AA_PL",
    "AA?PL", "AA&PL", "AA#PL", "AA%PL", "AA$PL", "AA|PL",
    "AA*PL", "AA+PL", "AA(PL", "AA)PL", "AA[PL", "AA]PL",
    "AA{PL", "AA}PL", "AA!PL", "AA'PL", 'AA"PL', "AA`PL", "AA,PL", "ÄAPL",
  ])("rejects %j with a nonretryable INVALID_REQUEST", (symbol) => {
    expect(() => validateSymbol(symbol)).toThrow(ProviderError);
    try {
      validateSymbol(symbol);
    } catch (error) {
      expect(error).toMatchObject({
        code: ProviderErrorCode.INVALID_REQUEST,
        retryable: false,
      });
    }
  });
});

describe("QuoteDataSchema symbol length", () => {
  it.each([1, 10, 11, 15])("accepts %i characters", (length) => {
    expect(QuoteDataSchema.safeParse({
      symbol: "A".repeat(length), price: 1, timestamp: new Date(0),
    }).success).toBe(true);
  });

  it.each([0, 16])("rejects %i characters", (length) => {
    expect(QuoteDataSchema.safeParse({
      symbol: "A".repeat(length), price: 1, timestamp: new Date(0),
    }).success).toBe(false);
  });
});

describe("httpStatusError", () => {
  const response = (status: number, retryAfter?: string) => ({
    status,
    headers: new Headers(retryAfter ? { "retry-after": retryAfter } : {}),
  });

  it("maps 429 to a retryable rate-limit error with the default back-off", () => {
    expect(httpStatusError("Acme", response(429))).toMatchObject({
      code: ProviderErrorCode.RATE_LIMIT_EXCEEDED,
      message: "Acme rate limit exceeded",
      retryable: true,
      retryAfter: 60,
    });
  });

  it("uses the provider's back-off when given, and Retry-After above all", () => {
    expect(
      httpStatusError("Acme", response(429), { retryAfterSeconds: 3600 })
        .retryAfter,
    ).toBe(3600);
    expect(
      httpStatusError("Acme", response(429, "120"), { retryAfterSeconds: 3600 })
        .retryAfter,
    ).toBe(120);
  });

  it("reads an HTTP-date Retry-After", () => {
    const inThirtySeconds = new Date(Date.now() + 30_000).toUTCString();
    const { retryAfter } = httpStatusError("Acme", response(429, inThirtySeconds));
    expect(retryAfter).toBeGreaterThan(25);
    expect(retryAfter).toBeLessThanOrEqual(31);
  });

  it("ignores an unparseable Retry-After", () => {
    expect(httpStatusError("Acme", response(429, "soon")).retryAfter).toBe(60);
  });

  it("works with a response that has no headers", () => {
    expect(httpStatusError("Acme", { status: 429 }).retryAfter).toBe(60);
  });

  it.each([401, 403])("maps %i to a non-retryable authentication error", (status) => {
    expect(httpStatusError("Acme", response(status))).toMatchObject({
      code: ProviderErrorCode.AUTHENTICATION_FAILED,
      retryable: false,
    });
  });

  it("maps 404 to symbol-not-found, naming the symbol when known", () => {
    expect(httpStatusError("Acme", response(404))).toMatchObject({
      code: ProviderErrorCode.SYMBOL_NOT_FOUND,
      message: "Acme symbol not found",
    });
    expect(
      httpStatusError("Acme", response(404), { symbol: "ZZZZ" }).message,
    ).toBe("Symbol ZZZZ not found on Acme");
  });

  it("maps anything else to a retryable network error", () => {
    expect(httpStatusError("Acme", response(503))).toMatchObject({
      code: ProviderErrorCode.NETWORK_ERROR,
      message: "Acme API returned 503",
      retryable: true,
    });
  });
});

describe("handleHttpError", () => {
  const codeOf = (error: unknown): ProviderErrorCode => {
    try {
      handleHttpError(error, "ctx");
    } catch (thrown) {
      return (thrown as ProviderError).code;
    }
  };

  it("rethrows a ProviderError unchanged", () => {
    const original = new ProviderError(ProviderErrorCode.SYMBOL_NOT_FOUND, "x");
    expect(() => handleHttpError(original, "ctx")).toThrow(original);
  });

  it("classifies connection failures as NETWORK_ERROR", () => {
    expect(codeOf(new Error("connect ECONNREFUSED 127.0.0.1:443"))).toBe(
      ProviderErrorCode.NETWORK_ERROR,
    );
    expect(codeOf(new Error("connect ETIMEDOUT"))).toBe(
      ProviderErrorCode.NETWORK_ERROR,
    );
  });

  it("reads the failure code fetch puts on error.cause", () => {
    const fetchFailed = new TypeError("fetch failed", {
      cause: Object.assign(new Error("getaddrinfo"), { code: "ENOTFOUND" }),
    });
    expect(codeOf(fetchFailed)).toBe(ProviderErrorCode.NETWORK_ERROR);
  });

  it("classifies timeouts as TIMEOUT", () => {
    expect(codeOf(new Error("request timeout"))).toBe(ProviderErrorCode.TIMEOUT);
    const aborted = new Error("The operation was aborted");
    aborted.name = "TimeoutError";
    expect(codeOf(aborted)).toBe(ProviderErrorCode.TIMEOUT);
  });

  it("falls back to a retryable PROVIDER_ERROR", () => {
    expect(codeOf(new Error("unexpected token"))).toBe(
      ProviderErrorCode.PROVIDER_ERROR,
    );
    expect(codeOf("not an error")).toBe(ProviderErrorCode.PROVIDER_ERROR);
  });
});
