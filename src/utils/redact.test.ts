import { describe, expect, it } from "vitest";
import { describeError, redactSecrets } from "./redact.js";

describe("redactSecrets", () => {
  it.each(["apikey", "api_key", "apiKey", "access_key", "access_token", "token"])(
    "removes the value of a %s query parameter",
    (param) => {
      expect(redactSecrets(`GET https://x.test/q?a=1&${param}=abc123&b=2`)).toBe(
        `GET https://x.test/q?a=1&${param}=[REDACTED]&b=2`,
      );
    },
  );

  it("removes literal secrets, raw and URL-encoded", () => {
    const secret = "s3cret/+value";
    const text = `raw ${secret} encoded ${encodeURIComponent(secret)}`;
    expect(redactSecrets(text, [secret])).toBe(
      "raw [REDACTED] encoded [REDACTED]",
    );
  });

  it("removes a secret that contains another one whole", () => {
    expect(redactSecrets("key abcdefgh-tail", ["abcdefgh", "abcdefgh-tail"])).toBe(
      "key [REDACTED]",
    );
  });

  it("removes short secrets too, and ignores empty ones", () => {
    expect(redactSecrets("Premium required for abc1234", ["abc1234", ""])).toBe(
      "Premium required for [REDACTED]",
    );
  });
});

describe("describeError", () => {
  it("keeps the cause chain and stops on a cyclic one", () => {
    const error = new Error("outer") as Error & { cause?: unknown };
    error.cause = error;
    expect(describeError(error)).toMatch(/^Error: outer( <- Error: outer)+$/);
  });
});
