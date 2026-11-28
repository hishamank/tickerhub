/**
 * Config Module
 *
 * The default routing order and the provider registry that applies it.
 */

export {
  getProviderPriority,
  DEFAULT_PROVIDER_PRIORITIES,
} from "./default-priorities.js";

export {
  ProviderRegistry,
  type ProviderMetadata,
  type ProviderRegistryOptions,
} from "./provider-registry.js";
