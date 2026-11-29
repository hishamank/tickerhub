/**
 * Types Index
 *
 * Re-exports the package's domain and contract types.
 */

// Provider types
export type {
  DataType,
  RateLimits,
  ProviderStatus,
  MarketDataProvider,
  ResponseMetadata,
  MarketDataResponse,
} from './provider.js';

export { ProviderErrorCode, ProviderError } from './provider.js';

// Data types
export type {
  QuoteData,
  DividendData,
  EarningsData,
  EventData,
  RatingData,
  HistoricalPrice,
  OptionGreeks,
  OptionContract,
  OptionChain,
  CompanyProfile,
  NewsArticle,
  IpoEvent,
  SymbolSearchResult,
  InsiderTransaction,
  TechnicalIndicator,
  MarketMover,
  CryptoMarket,
  ForexRate,
} from './data.js';

// Macro types
export type { MacroIndicatorData } from './macro.js';

// Cache types
export type {
  CacheEntry,
  LoadResult,
  SwrOptions,
  TTLConfig,
  CacheStats,
} from './cache.js';
