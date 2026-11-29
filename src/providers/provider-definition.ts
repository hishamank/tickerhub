/**
 * Provider definitions — the single source of truth for a provider.
 *
 * A `ProviderDefinition` carries everything the aggregation core needs to know
 * about a provider without instantiating it: its name, whether it needs a key
 * (and which environment variables hold it), its free-tier rate limits, the
 * data types it is routed for, and how to build an instance. The registry, the
 * credential defaults, and the instance pool are all derived from it, so adding
 * a provider is one definition — nothing else has to be kept in sync.
 *
 * Built-in definitions live next to their provider classes and are collected in
 * `catalog.ts`. Custom ones are passed to `createAggregator({ providers })`.
 */

import type { Logger } from "../ports/logger.js";
import type { ProviderCredentials } from "../ports/credential-provider.js";
import type { HttpClient } from "../http/http-client.js";
import { defaultHttpClient } from "../http/http-client.js";
import { silentLogger } from "../logging/index.js";
import type {
  DataType,
  MarketDataProvider,
  RateLimits,
} from "../types/provider.js";

/** Collaborators the composition root hands to every provider instance. */
export interface ProviderContext {
  logger: Logger;
  http: HttpClient;
}

/** Environment variables that hold a provider's credentials. */
export interface ProviderCredentialEnv {
  /** Env var holding the primary API key. */
  apiKey: string;
  /** Optional env var holding a secret (e.g. Alpaca). */
  apiSecret?: string;
}

export interface ProviderDefinition {
  /** Canonical provider name: lowercase, hyphen-separated. */
  readonly name: string;
  /** Skip the provider when no credentials resolve for it. */
  readonly requiresKey: boolean;
  /** Where the default `EnvCredentialProvider` finds this provider's key. */
  readonly credentialEnv?: ProviderCredentialEnv;
  /** Free-tier quota per window; a missing window is unlimited. */
  readonly rateLimits: RateLimits;
  /** 0–5 quality score; the tiebreaker between equally-ranked providers. */
  readonly reliabilityScore: number;
  readonly paidTier?: boolean;
  /**
   * Data types this provider is routed for by default. This is a routing
   * decision, not an inventory of methods: a provider may implement a fetch
   * method that is deliberately left unrouted (low quality, paid-only).
   */
  readonly capabilities: readonly DataType[];
  /** Build an instance. May throw `ConfigurationError` on unusable credentials. */
  create(
    credentials: ProviderCredentials | null,
    context: ProviderContext,
  ): MarketDataProvider;
}

/** Fill in a partial context with silent logging and the default HTTP client. */
export function resolveProviderContext(
  context: Partial<ProviderContext> = {},
): ProviderContext {
  return {
    logger: context.logger ?? silentLogger,
    http: context.http ?? defaultHttpClient,
  };
}

/** Normalize a provider name to its canonical form (lowercase, hyphenated). */
export function normalizeProviderName(name: string): string {
  return name.toLowerCase().replace(/_/g, "-");
}
