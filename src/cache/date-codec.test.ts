import { describe, it, expect } from "vitest";
import { decodeDates, encodeDates } from "./date-codec.js";

describe("date codec", () => {
  it("round-trips nested Dates through JSON", () => {
    const value = {
      timestamp: new Date("2026-03-04T05:06:07.890Z"),
      rows: [{ date: new Date(0), close: 1.5, note: null }],
      label: "2026-03-04", // a date-looking string stays a string
    };
    const restored = decodeDates(JSON.parse(JSON.stringify(encodeDates(value))));
    expect(restored).toEqual(value);
  });

  it("leaves untagged data unchanged (entries written before the codec)", () => {
    const legacy = { timestamp: "2026-01-01T00:00:00.000Z", price: 1 };
    expect(decodeDates(legacy)).toEqual(legacy);
  });

  it("passes primitives and null through", () => {
    for (const value of [null, undefined, 0, "", "text", true]) {
      expect(encodeDates(value)).toBe(value);
      expect(decodeDates(value)).toBe(value);
    }
  });

  it("encodes an invalid Date as null rather than throwing", () => {
    expect(encodeDates({ at: new Date("nope") })).toEqual({ at: null });
  });

  it("returns a copy, so the source is never mutated or shared", () => {
    const source = { rows: [{ at: new Date(0) }] };
    const encoded = encodeDates(source) as typeof source;
    expect(encoded).not.toBe(source);
    expect(source.rows[0]?.at).toBeInstanceOf(Date);

    const decoded = decodeDates(source) as typeof source;
    expect(decoded.rows).not.toBe(source.rows);
    expect(decoded.rows[0]?.at).not.toBe(source.rows[0]?.at);
  });

  it("does not mistake a real object with a $date key and siblings for a tag", () => {
    const value = { $date: "2026-01-01T00:00:00.000Z", other: 1 };
    expect(decodeDates(value)).toEqual(value);
  });
});
