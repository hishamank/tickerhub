import { describe, it, expect, vi } from "vitest";
import { withRetry } from "./retry.js";
import { CircuitBreaker, CircuitOpenError } from "./circuit-breaker.js";
import { CircuitState } from "./types.js";

describe("withRetry", () => {
  it("returns on first success without retrying", async () => {
    const fn = vi.fn(async () => "ok");
    expect(await withRetry(fn, { maxRetries: 3, baseDelayMs: 0, jitter: false })).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("retries up to maxRetries then throws the last error", async () => {
    const fn = vi.fn(async () => {
      throw new Error("boom");
    });
    await expect(
      withRetry(fn, { maxRetries: 2, baseDelayMs: 0, jitter: false }),
    ).rejects.toThrow("boom");
    expect(fn).toHaveBeenCalledTimes(3); // initial + 2 retries
  });

  it("eventually succeeds after transient failures", async () => {
    let calls = 0;
    const fn = vi.fn(async () => {
      calls++;
      if (calls < 3) throw new Error("transient");
      return "done";
    });
    expect(await withRetry(fn, { maxRetries: 5, baseDelayMs: 0, jitter: false })).toBe("done");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("stops immediately when shouldRetry returns false", async () => {
    const fn = vi.fn(async () => {
      throw new Error("fatal");
    });
    await expect(
      withRetry(fn, { maxRetries: 5, baseDelayMs: 0, shouldRetry: () => false }),
    ).rejects.toThrow("fatal");
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("CircuitBreaker", () => {
  it("opens after the failure threshold and rejects with CircuitOpenError", async () => {
    const cb = new CircuitBreaker({ failureThreshold: 2, resetTimeoutMs: 60_000 });
    const fail = async () => {
      throw new Error("x");
    };
    await expect(cb.execute(fail)).rejects.toThrow("x");
    await expect(cb.execute(fail)).rejects.toThrow("x");
    expect(cb.getState()).toBe(CircuitState.OPEN);
    await expect(cb.execute(async () => "y")).rejects.toBeInstanceOf(CircuitOpenError);
  });

  it("does not count errors excluded by isFailure", async () => {
    const cb = new CircuitBreaker({
      failureThreshold: 1,
      isFailure: (e) => !(e instanceof RangeError),
    });
    await expect(
      cb.execute(async () => {
        throw new RangeError("ignored");
      }),
    ).rejects.toThrow("ignored");
    expect(cb.getState()).toBe(CircuitState.CLOSED);
  });

  it("transitions to HALF_OPEN then CLOSED after a successful reset", async () => {
    vi.useFakeTimers();
    const cb = new CircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 1000 });
    await expect(
      cb.execute(async () => {
        throw new Error("x");
      }),
    ).rejects.toThrow();
    expect(cb.getState()).toBe(CircuitState.OPEN);
    vi.advanceTimersByTime(1001);
    expect(await cb.execute(async () => "recovered")).toBe("recovered");
    expect(cb.getState()).toBe(CircuitState.CLOSED);
    vi.useRealTimers();
  });

  it("re-opens when the half-open probe fails", async () => {
    vi.useFakeTimers();
    try {
      const cb = new CircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 1000 });
      const fail = async () => {
        throw new Error("x");
      };
      await expect(cb.execute(fail)).rejects.toThrow();
      vi.advanceTimersByTime(1001);
      await expect(cb.execute(fail)).rejects.toThrow("x");
      expect(cb.getState()).toBe(CircuitState.OPEN);
    } finally {
      vi.useRealTimers();
    }
  });

  it("admits a single probe while half-open", async () => {
    vi.useFakeTimers();
    try {
      const cb = new CircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 1000 });
      await expect(
        cb.execute(async () => {
          throw new Error("x");
        }),
      ).rejects.toThrow();
      vi.advanceTimersByTime(1001);

      let release!: (value: string) => void;
      const probe = cb.execute(
        () => new Promise<string>((resolve) => (release = resolve)),
      );
      expect(cb.getState()).toBe(CircuitState.HALF_OPEN);
      expect(cb.allowsRequest()).toBe(false);
      await expect(cb.execute(async () => "second")).rejects.toBeInstanceOf(
        CircuitOpenError,
      );

      release("recovered");
      expect(await probe).toBe("recovered");
      expect(cb.getState()).toBe(CircuitState.CLOSED);
      expect(cb.allowsRequest()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("allowsRequest reflects an open circuit until its reset timeout", async () => {
    vi.useFakeTimers();
    try {
      const cb = new CircuitBreaker({ failureThreshold: 1, resetTimeoutMs: 1000 });
      expect(cb.allowsRequest()).toBe(true);
      await expect(
        cb.execute(async () => {
          throw new Error("x");
        }),
      ).rejects.toThrow();
      expect(cb.allowsRequest()).toBe(false);
      vi.advanceTimersByTime(1001);
      expect(cb.allowsRequest()).toBe(true); // a probe would be admitted
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports every state transition", async () => {
    vi.useFakeTimers();
    try {
      const transitions: string[] = [];
      const cb = new CircuitBreaker({
        failureThreshold: 1,
        resetTimeoutMs: 1000,
        onStateChange: (next, previous) =>
          transitions.push(`${previous}->${next}`),
      });
      await expect(
        cb.execute(async () => {
          throw new Error("x");
        }),
      ).rejects.toThrow();
      vi.advanceTimersByTime(1001);
      await cb.execute(async () => "ok");
      expect(transitions).toEqual([
        "CLOSED->OPEN",
        "OPEN->HALF_OPEN",
        "HALF_OPEN->CLOSED",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
