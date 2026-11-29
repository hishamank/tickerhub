/**
 * ProviderPool — owns provider instance lifetime.
 *
 * Instances are built once per (provider, credential set) and reused, so a
 * provider's own state (SDK clients, connection reuse) survives across
 * requests instead of being rebuilt for each one. The pool is bounded: with
 * per-user credentials it evicts the least-recently-used instance rather than
 * growing without limit.
 */

import type { Logger } from "../ports/logger.js";
import type { ProviderCredentials } from "../ports/credential-provider.js";
import { silentLogger } from "../logging/index.js";
import type { MarketDataProvider } from "../types/provider.js";
import type {
  ProviderContext,
  ProviderDefinition,
} from "../providers/provider-definition.js";
import { credentialFingerprint } from "../utils/credential-fingerprint.js";

const DEFAULT_MAX_INSTANCES = 500;

export interface ProviderPoolOptions {
  /** Builds the collaborators handed to a provider of the given name. */
  contextFor: (providerName: string) => ProviderContext;
  logger?: Logger;
  /** Maximum pooled instances before LRU eviction. Default: 500. */
  maxInstances?: number;
}

export class ProviderPool {
  private readonly instances = new Map<string, MarketDataProvider>();
  private readonly contextFor: (providerName: string) => ProviderContext;
  private readonly logger: Logger;
  private readonly maxInstances: number;

  constructor(options: ProviderPoolOptions) {
    this.contextFor = options.contextFor;
    this.logger = options.logger ?? silentLogger;
    this.maxInstances = options.maxInstances ?? DEFAULT_MAX_INSTANCES;
  }

  /**
   * Get the instance for a definition and credential set, building it on first
   * use. Returns null if the provider cannot be built with these credentials.
   */
  acquire(
    definition: ProviderDefinition,
    credentials: ProviderCredentials | null,
  ): MarketDataProvider | null {
    const key = `${definition.name}:${credentialFingerprint(credentials)}`;

    const pooled = this.instances.get(key);
    if (pooled) {
      // Re-insert to mark as most recently used.
      this.instances.delete(key);
      this.instances.set(key, pooled);
      return pooled;
    }

    let instance: MarketDataProvider;
    try {
      instance = definition.create(
        credentials,
        this.contextFor(definition.name),
      );
    } catch (error) {
      this.logger.warn(`Could not create provider ${definition.name}`, {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }

    this.instances.set(key, instance);
    if (this.instances.size > this.maxInstances) {
      const oldest = this.instances.keys().next().value;
      if (oldest !== undefined) this.instances.delete(oldest);
    }
    return instance;
  }

  /** Drop every pooled instance. */
  clear(): void {
    this.instances.clear();
  }
}
