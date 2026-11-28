/**
 * Built-in provider catalog.
 *
 * The one list of providers that ship with the package. Everything provider-
 * specific the rest of the system needs — registry metadata, credential
 * env-var mapping, instance construction — is derived from these definitions.
 */

import type {
  ProviderCredentialEnv,
  ProviderDefinition,
} from "./provider-definition.js";
import { yahooFinanceDefinition } from "./yahoo-finance.js";
import { finnhubDefinition } from "./finnhub.js";
import { fmpDefinition } from "./fmp.js";
import { tiingoDefinition } from "./tiingo.js";
import { polygonDefinition } from "./polygon.js";
import { alphaVantageDefinition } from "./alpha-vantage.js";
import { twelveDataDefinition } from "./twelve-data.js";
import { alpacaDefinition } from "./alpaca.js";
import { tradierDefinition } from "./tradier.js";
import { nasdaqDataLinkDefinition } from "./nasdaq-data-link.js";
import { marketstackDefinition } from "./marketstack.js";
import { coingeckoDefinition } from "./coingecko.js";

export const BUILTIN_PROVIDER_DEFINITIONS: readonly ProviderDefinition[] = [
  yahooFinanceDefinition,
  finnhubDefinition,
  fmpDefinition,
  tiingoDefinition,
  polygonDefinition,
  alphaVantageDefinition,
  twelveDataDefinition,
  alpacaDefinition,
  tradierDefinition,
  nasdaqDataLinkDefinition,
  marketstackDefinition,
  coingeckoDefinition,
];

/**
 * Merge custom definitions over the built-ins. A custom definition with a
 * built-in's name replaces it; new names are appended.
 */
export function mergeProviderDefinitions(
  custom: readonly ProviderDefinition[] = [],
): ProviderDefinition[] {
  const byName = new Map<string, ProviderDefinition>();
  for (const definition of [...BUILTIN_PROVIDER_DEFINITIONS, ...custom]) {
    byName.set(definition.name, definition);
  }
  return [...byName.values()];
}

/** Provider name → credential env vars, for the providers that declare them. */
export function credentialEnvMapping(
  definitions: readonly ProviderDefinition[],
): Record<string, ProviderCredentialEnv> {
  const mapping: Record<string, ProviderCredentialEnv> = {};
  for (const definition of definitions) {
    if (definition.credentialEnv) {
      mapping[definition.name] = definition.credentialEnv;
    }
  }
  return mapping;
}
