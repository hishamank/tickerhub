/**
 * Provider Registry
 *
 * The routing table: which providers serve a data type, and in what order.
 *
 * It is built from two inputs:
 *  - provider definitions (built-in catalog + custom) — what exists and how it
 *    is routed by default;
 *  - ConfigStore override rows — operator changes layered on top (disable a
 *    provider, change its limits, re-rank it).
 *
 * A definition with no override row keeps its defaults, so keyless providers
 * stay available even when the store is empty. An override row for a name with
 * no definition is ignored: there is nothing to instantiate.
 *
 * Ordering is per data type. A provider's rank is its explicit ConfigStore
 * `priority` if it has an override row, otherwise its position in the default
 * order for that data type. Lower ranks go first; on a tie an explicit
 * priority beats a default position (so `priority: 0` outranks the default
 * first), then the default order, then the reliability score.
 */

import type { ConfigStore } from "../ports/config-store.js";
import type { Logger } from "../ports/logger.js";
import { silentLogger } from "../logging/index.js";
import type { DataType, RateLimits } from "../types/provider.js";
import {
  normalizeProviderName,
  type ProviderDefinition,
} from "../providers/provider-definition.js";
import { DEFAULT_PROVIDER_PRIORITIES } from "./default-priorities.js";

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const DEFAULT_PROVIDER_TYPE = "market_data";

export interface ProviderMetadata {
  name: string;
  providerType: string;
  requiresKey: boolean;
  rateLimits: RateLimits;
  reliabilityScore: number;
  enabled: boolean;
  paidTier: boolean;
  supportedDataTypes: readonly string[];
  /**
   * Explicit rank from a ConfigStore override, or null to use the provider's
   * position in the default order for each data type.
   */
  priority: number | null;
}

export interface ProviderRegistryOptions {
  configStore: ConfigStore;
  /** Every provider that can be instantiated (built-in + custom). */
  definitions: readonly ProviderDefinition[];
  logger?: Logger;
  /** Default provider order per data type. */
  priorities?: Readonly<Record<DataType, readonly string[]>>;
  /** How long a loaded snapshot is reused before the store is re-read. */
  ttlMs?: number;
}

interface Snapshot {
  providers: Map<string, ProviderMetadata>;
  loadedAt: number;
  /** Order in which the store read began; a later read always wins. */
  readSeq: number;
}

function fromDefinition(definition: ProviderDefinition): ProviderMetadata {
  return {
    name: definition.name,
    providerType: DEFAULT_PROVIDER_TYPE,
    requiresKey: definition.requiresKey,
    rateLimits: definition.rateLimits,
    reliabilityScore: definition.reliabilityScore,
    enabled: true,
    paidTier: definition.paidTier ?? false,
    supportedDataTypes: definition.capabilities,
    priority: null,
  };
}

export class ProviderRegistry {
  private readonly configStore: ConfigStore;
  private readonly definitions: Map<string, ProviderDefinition>;
  private readonly priorities: Readonly<Record<DataType, readonly string[]>>;
  private readonly logger: Logger;
  private readonly ttlMs: number;

  private snapshot: Snapshot | null = null;
  private loading: Promise<Snapshot> | null = null;
  private readSeq = 0;
  /** Override names already reported as lacking a definition. */
  private readonly reportedOrphans = new Set<string>();

  constructor(options: ProviderRegistryOptions) {
    this.configStore = options.configStore;
    this.definitions = new Map(
      options.definitions.map((d) => [normalizeProviderName(d.name), d]),
    );
    this.priorities = options.priorities ?? DEFAULT_PROVIDER_PRIORITIES;
    this.logger = options.logger ?? silentLogger;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  }

  /**
   * Ensure a fresh snapshot is loaded. Cheap when the current one is within
   * its TTL; concurrent callers share one store read. If a refresh fails, the
   * previous snapshot keeps serving for another TTL; the first load has nothing
   * to fall back on and rejects.
   */
  async load(): Promise<ReadonlyMap<string, ProviderMetadata>> {
    if (this.snapshot && Date.now() - this.snapshot.loadedAt < this.ttlMs) {
      return this.snapshot.providers;
    }
    const read = this.loading ?? this.beginRead();
    try {
      return this.commit(await read).providers;
    } catch (error) {
      if (!this.snapshot) throw error;
      this.logger.warn(
        "Failed to refresh provider registry, using the previous snapshot",
        { error },
      );
      // Keep the previous snapshot for another TTL rather than re-reading a
      // failing store on every request.
      this.snapshot.loadedAt = Date.now();
    }
    return this.snapshot.providers;
  }

  /**
   * Re-read the store now, without joining a read already in flight (it may
   * predate the change being picked up). The current snapshot is replaced only
   * once the read succeeds; on failure it keeps serving and this rejects.
   */
  async refresh(): Promise<void> {
    this.commit(await this.beginRead());
  }

  /**
   * Enabled providers serving `dataType`, best first. Reads the loaded
   * snapshot: returns `[]` until `load()` has resolved once.
   */
  getProvidersForDataType(dataType: DataType): ProviderMetadata[] {
    if (!this.snapshot) {
      this.logger.warn("Provider registry not loaded, call load() first");
      return [];
    }
    const defaultOrder = this.priorities[dataType] ?? [];
    const defaultIndex = (name: string): number => {
      const index = defaultOrder.indexOf(name);
      return index === -1 ? Number.POSITIVE_INFINITY : index;
    };

    return [...this.snapshot.providers.values()]
      .filter((p) => p.enabled && p.supportedDataTypes.includes(dataType))
      .sort((a, b) => {
        const aDefault = defaultIndex(a.name);
        const bDefault = defaultIndex(b.name);
        const byRank = (a.priority ?? aDefault) - (b.priority ?? bDefault);
        // `Infinity - Infinity` is NaN: two unranked providers are a tie.
        if (byRank < 0 || byRank > 0) return byRank;
        const aExplicit = a.priority !== null;
        if (aExplicit !== (b.priority !== null)) return aExplicit ? -1 : 1;
        if (aDefault !== bDefault) return aDefault < bDefault ? -1 : 1;
        if (a.reliabilityScore !== b.reliabilityScore) {
          return b.reliabilityScore - a.reliabilityScore;
        }
        return a.name.localeCompare(b.name);
      });
  }

  getProviderByName(name: string): ProviderMetadata | undefined {
    return this.snapshot?.providers.get(normalizeProviderName(name));
  }

  /** The definition used to instantiate a provider, if one is registered. */
  getDefinition(name: string): ProviderDefinition | undefined {
    return this.definitions.get(normalizeProviderName(name));
  }

  isProviderEnabled(name: string): boolean {
    return this.getProviderByName(name)?.enabled ?? false;
  }

  async getEnabledProviders(): Promise<string[]> {
    const providers = await this.load();
    return [...providers.values()].filter((p) => p.enabled).map((p) => p.name);
  }

  /** Start a store read that subsequent `load()` calls will share. */
  private beginRead(): Promise<Snapshot> {
    const read: Promise<Snapshot> = this.readSnapshot(++this.readSeq).finally(
      () => {
        if (this.loading === read) this.loading = null;
      },
    );
    this.loading = read;
    return read;
  }

  /** Install a snapshot unless a read that began later already landed. */
  private commit(snapshot: Snapshot): Snapshot {
    if (!this.snapshot || snapshot.readSeq >= this.snapshot.readSeq) {
      this.snapshot = snapshot;
    }
    return this.snapshot;
  }

  private async readSnapshot(readSeq: number): Promise<Snapshot> {
    const providers = new Map<string, ProviderMetadata>();
    for (const [name, definition] of this.definitions) {
      providers.set(name, fromDefinition(definition));
    }

    let overrides = 0;
    for (const row of await this.configStore.getAllConfigs()) {
      const name = normalizeProviderName(row.name);
      if (!this.definitions.has(name)) {
        this.reportOrphan(name);
        continue;
      }
      overrides++;
      providers.set(name, {
        name,
        providerType: row.providerType,
        requiresKey: row.requiresKey,
        rateLimits: {
          perMinute: row.rateLimitPerMinute,
          perHour: row.rateLimitPerHour,
          perDay: row.rateLimitPerDay,
          perMonth: row.rateLimitPerMonth,
        },
        reliabilityScore: row.reliabilityScore,
        enabled: row.enabled,
        paidTier: row.paidTier,
        supportedDataTypes: row.supportedDataTypes,
        priority: row.priority,
      });
    }

    this.logger.info(
      `Provider registry loaded: ${providers.size} providers (${overrides} overridden)`,
    );
    return { providers, loadedAt: Date.now(), readSeq };
  }

  private reportOrphan(name: string): void {
    if (this.reportedOrphans.has(name)) return;
    this.reportedOrphans.add(name);
    this.logger.warn(
      `Ignoring config for unknown provider "${name}": no provider definition ` +
        "is registered under that name",
    );
  }
}
