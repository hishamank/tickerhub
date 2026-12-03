/**
 * Keep credentials out of text bound for errors, logs, health records and
 * response warnings.
 */

const REDACTED = "[REDACTED]";

const SECRET_QUERY_PARAM =
  /\b(api[_-]?key|api[_-]?secret|access[_-]?key|access[_-]?token|token|secret)=[^&\s"'<>]+/gi;

/**
 * Remove key-bearing query parameters, plus any literal `secrets` (raw or
 * URL-encoded) that an upstream echoed back. Every non-empty secret is removed,
 * however short: a garbled message is better than a leaked key.
 */
export function redactSecrets(
  text: string,
  secrets: readonly string[] = [],
): string {
  const literals = secrets
    .filter((secret) => secret.length > 0)
    .flatMap((secret) => [secret, encodeURIComponent(secret)])
    // Longest first, so a secret containing another is removed whole.
    .sort((a, b) => b.length - a.length);

  let redacted = text;
  for (const literal of literals) {
    redacted = redacted.split(literal).join(REDACTED);
  }
  return redacted.replace(SECRET_QUERY_PARAM, `$1=${REDACTED}`);
}

const MAX_CAUSE_DEPTH = 3;

/**
 * A log-safe summary of a caught value: redacted names, messages and causes. Log
 * this instead of the raw error, whose other fields can hold a keyed URL.
 */
export function describeError(
  error: unknown,
  secrets: readonly string[] = [],
): string {
  const parts: string[] = [];
  let current = error;
  while (current !== undefined && parts.length <= MAX_CAUSE_DEPTH) {
    parts.push(
      current instanceof Error
        ? `${current.name}: ${current.message}`
        : String(current),
    );
    current = current instanceof Error ? current.cause : undefined;
  }
  return redactSecrets(parts.join(" <- "), secrets);
}
