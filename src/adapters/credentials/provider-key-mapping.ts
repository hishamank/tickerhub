/**
 * Provider → environment-variable mapping for credential resolution.
 *
 * Derived from the built-in provider catalog: each definition declares the
 * environment variable(s) that hold its credentials. Yahoo Finance is absent
 * (fully keyless). CoinGecko works keyless but accepts an optional Demo key
 * for higher, stabler limits.
 */

import {
  BUILTIN_PROVIDER_DEFINITIONS,
  credentialEnvMapping,
} from "../../providers/catalog.js";
import type { ProviderCredentialEnv } from "../../providers/provider-definition.js";

export { normalizeProviderName } from "../../providers/provider-definition.js";

export type ProviderEnvMapping = ProviderCredentialEnv;

/** Built-in mapping keyed by canonical provider name (lowercase, hyphenated). */
export const PROVIDER_ENV_MAPPING: Readonly<
  Record<string, ProviderEnvMapping>
> = credentialEnvMapping(BUILTIN_PROVIDER_DEFINITIONS);
