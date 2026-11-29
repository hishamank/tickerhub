/**
 * Date-preserving encoding for cached values.
 *
 * Cache backends that serialize (Redis, SQLite) round-trip through JSON, which
 * turns every `Date` into a string and silently breaks the declared types of
 * cached market data (`QuoteData.timestamp`, `DividendData.exDate`, …). The SWR
 * layer therefore stores dates in a tagged form and restores them on read, so
 * a cache hit has exactly the shape of a fresh fetch on every backend.
 *
 * Both functions return a deep copy, which also isolates cached state from
 * caller mutation on by-reference backends (in-memory).
 */

const DATE_TAG = "$date";

type Tagged = { [DATE_TAG]: string };

function isTaggedDate(value: object): value is Tagged {
  const keys = Object.keys(value);
  return (
    keys.length === 1 &&
    keys[0] === DATE_TAG &&
    typeof (value as Tagged)[DATE_TAG] === "string"
  );
}

function mapValues(
  value: object,
  fn: (value: unknown) => unknown,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) out[key] = fn(item);
  return out;
}

/** Replace every `Date` with `{ $date: <ISO string> }` (invalid dates → null). */
export function encodeDates(value: unknown): unknown {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? null
      : { [DATE_TAG]: value.toISOString() };
  }
  if (Array.isArray(value)) return value.map(encodeDates);
  if (value !== null && typeof value === "object") {
    return mapValues(value, encodeDates);
  }
  return value;
}

/** Inverse of {@link encodeDates}. Untagged values pass through unchanged. */
export function decodeDates(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeDates);
  if (value !== null && typeof value === "object") {
    if (value instanceof Date) return new Date(value.getTime());
    if (isTaggedDate(value)) return new Date(value[DATE_TAG]);
    return mapValues(value, decodeDates);
  }
  return value;
}
