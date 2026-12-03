/**
 * ProviderQueryEngine — the generic selection/fallback loop.
 *
 * For a data type, walks the registry's providers in priority order: resolves
 * credentials, skips providers that have none or lack the capability, runs the
 * call through the executor, and stops at the first provider that returns data.
 *
 * The result records which provider served the request and whether any provider
 * actually *answered*. That distinction is what lets the layers above tell "no
 * provider has this data" (an answer, returned as is) from "no provider could be
 * reached" (an outage that must not be cached as an empty result).
 */

import type { DataType, MarketDataProvider } from "../types/provider.js";
import type { Logger } from "../ports/logger.js";
import type { CredentialProvider } from "../ports/credential-provider.js";
import { silentLogger } from "../logging/index.js";
import type { ProviderRegistry } from "../config/provider-registry.js";
import type { ProviderExecutor } from "./provider-executor.js";
import type { ProviderPool } from "./provider-pool.js";

/** What happened with one provider while serving a query. */
export interface ProviderAttempt {
  provider: string;
  outcome: "served" | "empty" | "failed" | "skipped";
  /** Why the provider was skipped, failed, or had no data. */
  reason?: string;
  latencyMs?: number;
}

export interface QueryResult<T> {
  /** The first non-empty result, or the empty value (null / `[]`) if none. */
  data: T;
  /** The provider that produced `data`, or null. */
  provider: string | null;
  /**
   * True if at least one provider answered — with data or a definitive "no
   * data". False means every provider was skipped or failed.
   */
  answered: boolean;
  /** Every provider considered, in the order tried. */
  attempts: ProviderAttempt[];
}

/**
 * Binds a query to a provider: returns the call to make, or undefined if the
 * provider does not implement the capability.
 */
export type ProviderSelector<T> = (
  provider: MarketDataProvider,
) => (() => Promise<T>) | undefined;

export interface ProviderQueryEngineOptions {
  registry: ProviderRegistry;
  credentials: CredentialProvider;
  pool: ProviderPool;
  executor: ProviderExecutor;
  logger?: Logger;
}

/** True for a result worth returning: a non-null value or a non-empty array. */
export const hasData = (value: unknown): boolean =>
  Array.isArray(value) ? value.length > 0 : value != null;

/** The optional-or-required async methods of the provider contract. */
type ProviderMethods = {
  [K in keyof MarketDataProvider as Required<MarketDataProvider>[K] extends (
    ...args: never[]
  ) => Promise<unknown>
    ? K
    : never]-?: Required<MarketDataProvider>[K];
};

/**
 * Selector for a provider method by name: binds it to `args` if the provider
 * implements it. This is the single definition of "has the capability" — the
 * method exists.
 */
export function capability<K extends keyof ProviderMethods>(
  method: K,
  ...args: Parameters<ProviderMethods[K]>
): ProviderSelector<Awaited<ReturnType<ProviderMethods[K]>>> {
  type Result = Awaited<ReturnType<ProviderMethods[K]>>;
  return (provider) => {
    const fn = provider[method] as
      | ((...a: Parameters<ProviderMethods[K]>) => Promise<Result>)
      | undefined;
    return fn ? () => fn.apply(provider, args) : undefined;
  };
}

export class ProviderQueryEngine {
  private readonly registry: ProviderRegistry;
  private readonly credentials: CredentialProvider;
  private readonly pool: ProviderPool;
  private readonly executor: ProviderExecutor;
  private readonly logger: Logger;

  constructor(options: ProviderQueryEngineOptions) {
    this.registry = options.registry;
    this.credentials = options.credentials;
    this.pool = options.pool;
    this.executor = options.executor;
    this.logger = options.logger ?? silentLogger;
  }

  /**
   * Try every provider routed for `dataType`, in priority order, and return the
   * first non-empty result (a non-null value, or a non-empty array).
   *
   * Never rejects because of a provider: failures are recorded as attempts.
   * Rejects only if the registry cannot be loaded at all.
   */
  async query<T>(
    dataType: DataType,
    userId: string,
    select: ProviderSelector<T>,
  ): Promise<QueryResult<T | null>> {
    await this.registry.load();

    const attempts: ProviderAttempt[] = [];
    let answered = false;

    for (const meta of this.registry.getProvidersForDataType(dataType)) {
      const skip = (reason: string): void => {
        attempts.push({ provider: meta.name, outcome: "skipped", reason });
      };

      let credentials;
      try {
        credentials = await this.credentials.resolve(meta.name, userId);
      } catch (error) {
        this.logger.warn(`Credential resolution failed for ${meta.name}`, {
          error,
        });
        skip("credential_error");
        continue;
      }
      if (!credentials && meta.requiresKey) {
        skip("missing_credentials");
        continue;
      }

      const definition = this.registry.getDefinition(meta.name);
      const provider = definition
        ? this.pool.acquire(definition, credentials)
        : null;
      if (!provider) {
        skip("not_constructible");
        continue;
      }

      const call = select(provider);
      if (!call) {
        skip("unsupported");
        continue;
      }

      const outcome = await this.executor.execute(
        meta,
        credentials,
        dataType,
        call,
      );
      switch (outcome.kind) {
        case "ok":
          answered = true;
          if (hasData(outcome.value)) {
            attempts.push({
              provider: meta.name,
              outcome: "served",
              latencyMs: outcome.latencyMs,
            });
            return {
              data: outcome.value,
              provider: meta.name,
              answered,
              attempts,
            };
          }
          attempts.push({
            provider: meta.name,
            outcome: "empty",
            latencyMs: outcome.latencyMs,
          });
          break;
        case "no_data":
          answered = true;
          attempts.push({
            provider: meta.name,
            outcome: "empty",
            reason: outcome.reason,
          });
          break;
        case "skipped":
          skip(outcome.reason);
          break;
        case "failed":
          this.logger.warn(
            `Failed to fetch ${dataType} from ${meta.name}: ${outcome.reason}`,
          );
          attempts.push({
            provider: meta.name,
            outcome: "failed",
            reason: outcome.reason,
          });
          break;
      }
    }

    return { data: null, provider: null, answered, attempts };
  }

  /** `query` for list-valued data types: no result is `[]` rather than null. */
  async queryList<T>(
    dataType: DataType,
    userId: string,
    select: ProviderSelector<T[]>,
  ): Promise<QueryResult<T[]>> {
    const result = await this.query(dataType, userId, select);
    return { ...result, data: result.data ?? [] };
  }
}
