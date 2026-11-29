import { describe, it, expect } from "vitest";
import {
  ProviderError,
  ProviderErrorCode,
  classifyProviderFailure,
} from "./provider-error.js";
import { BaseError } from "./base-error.js";
import { ValidationError } from "./errors.js";

describe("ProviderError", () => {
  it("is a BaseError carrying its code, retry hints and an HTTP-ish status", () => {
    const error = new ProviderError(
      ProviderErrorCode.RATE_LIMIT_EXCEEDED,
      "slow down",
      true,
      60,
    );
    expect(error).toBeInstanceOf(BaseError);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("ProviderError");
    expect(error).toMatchObject({
      code: "RATE_LIMIT_EXCEEDED",
      statusCode: 429,
      retryable: true,
      retryAfter: 60,
      isOperational: true,
    });
    expect(error.toJSON()).toMatchObject({ code: "RATE_LIMIT_EXCEEDED" });
  });

  it("defaults to non-retryable", () => {
    const error = new ProviderError(ProviderErrorCode.SYMBOL_NOT_FOUND, "nope");
    expect(error.retryable).toBe(false);
    expect(error.retryAfter).toBeUndefined();
  });
});

describe("classifyProviderFailure", () => {
  const of = (code: ProviderErrorCode) =>
    classifyProviderFailure(new ProviderError(code, "x"));

  it("treats 'no such symbol' and bad requests as an answer", () => {
    expect(of(ProviderErrorCode.SYMBOL_NOT_FOUND)).toBe("no_data");
    expect(of(ProviderErrorCode.INVALID_REQUEST)).toBe("no_data");
  });

  it("treats quota exhaustion and rejected keys as credential-scoped", () => {
    expect(of(ProviderErrorCode.RATE_LIMIT_EXCEEDED)).toBe("rate_limited");
    expect(of(ProviderErrorCode.AUTHENTICATION_FAILED)).toBe("unauthorized");
  });

  it("treats everything else as the provider being unavailable", () => {
    expect(of(ProviderErrorCode.NETWORK_ERROR)).toBe("unavailable");
    expect(of(ProviderErrorCode.TIMEOUT)).toBe("unavailable");
    expect(of(ProviderErrorCode.PROVIDER_ERROR)).toBe("unavailable");
    expect(classifyProviderFailure(new Error("boom"))).toBe("unavailable");
    expect(classifyProviderFailure(new ValidationError())).toBe("unavailable");
    expect(classifyProviderFailure("string failure")).toBe("unavailable");
  });
});
