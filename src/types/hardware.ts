export type HardwareCategory = 'CPU' | 'Video Card' | 'Hard Drive' | 'RAM';

export type StoreId =
  | 'lifeinformatica'
  | 'reichelt_es'
  | 'alternate_es'
  | 'ldlc_es'
  | 'materiel_net'
  | 'pccomponentes'
  | 'mediamarkt'
  | 'appinformatica'
  | 'coolmod'
  | 'amazon_es'
  | 'idealo_es';

export type PriceConfidence = 'high' | 'medium' | 'low' | 'none';

export type OfferCondition = 'new' | 'refurbished';

export type SellerType = 'store' | 'marketplace';

export type SortOption =
  | 'score_desc'
  | 'value_desc'
  | 'price_asc'
  | 'price_desc'
  | 'name_asc';

export type PriceAvailabilityFilter = 'all' | 'with_price' | 'without_price';

export type OfferConditionFilter = 'all' | 'new' | 'refurbished';

export type OfferSortOption = 'total_asc' | 'price_asc' | 'checked_desc';

export type HistoryPeriod = '7d' | '30d' | '90d' | 'all';

export type SyncTrigger = 'manual' | 'scheduled' | 'import';

export type AvailabilityStatus =
  | 'confirmed_in_stock'
  | 'confirmed_out_of_stock'
  | 'confirmed_unavailable'
  | 'unconfirmed_last_sync'
  | 'stale_suspect';

export type PriceSource = 'direct_html' | 'search_index' | 'affiliate_feed' | 'manual_import';

export type SyncMetaStatus = 'success' | 'partial' | 'failed' | 'running';

export type SyncActorType = 'admin_user' | 'service_account';

export type AffiliateNetwork =
  | 'awin'
  | 'tradedoubler'
  | 'admitad'
  | 'tradetracker'
  | 'propelbon'
  | 'amazon_es';

export interface StoreInfo {
  id: StoreId;
  name: string;
  shortName: string;
  domain: string;
  monogram: string;
  accentHex: string;
  accentBgHex: string;
  typicalShippingLabel: string;
  searchBaseUrl: string;
}

export interface CategoryMeta {
  id: HardwareCategory;
  slug: string;
  label: string;
  spanishTitle: string;
  spanishDescription: string;
  benchmarkUnit: string;
  benchmarkLabel: string;
  secondaryMetricLabel: string;
  passmarkUrl: string;
  imageUrl: string;
  imageAlt: string;
}

export interface GroundedSource {
  url: string;
  title: string;
}

export interface StoreOffer {
  id: string;
  componentId: string;
  storeId: StoreId;
  variant: string;
  priceEur: number;
  /**
   * 0 means confirmed free shipping; >0 means known shipping cost;
   * null means shipping cost is unknown / pending confirmation.
   */
  shippingEur: number | null;
  condition: OfferCondition;
  sellerType: SellerType;
  sellerName: string;
  inStock: boolean;
  checkedAtIso: string;
  url: string;
  priceSource?: PriceSource;
  originalUrl?: string;
  currency?: 'EUR';
  availabilityStatus?: AvailabilityStatus;
  lastSeenAt?: string;
  createdAt?: string;
  affiliateNetwork?: AffiliateNetwork;
  affiliateUrl?: string;
}

export interface OfferWithTotal extends StoreOffer {
  /**
   * Null when shippingEur is unknown so unknown-shipping offers never masquerade as free shipping.
   */
  totalPriceEur: number | null;
}

export interface PriceValidationStats {
  medianPriceEur: number | null;
  meanPriceEur: number | null;
  lowestTotalEur: number | null;
  sampleCount: number;
  discardedCount: number;
  confidence: PriceConfidence;
  checkedAtIso: string | null;
}

export interface PriceSyncStatus {
  running: boolean;
  completed: number;
  total: number;
  foundWithPrice: number;
  updatedAtIso: string | null;
}

export interface StoreCheckStatus {
  storeId: StoreId;
  storeName: string;
  status: 'ok' | 'no_match' | 'blocked' | 'error';
  offersFound: number;
  note: string;
  searchUrl: string;
}

export interface HardwareComponent {
  id: string;
  category: HardwareCategory;
  name: string;
  brand: string;
  benchmarkScore: number;
  secondaryMetricValue: string;
  specs: string[];
  releaseYear: number;
  summary: string;
  passmarkUrl?: string;
  ean?: string;
  gtin?: string;
  mpn?: string;
  manufacturerSku?: string;
  priceSource?: PriceSource;
  offers: StoreOffer[];
  priceStats?: PriceValidationStats;
}

export interface ComponentWithStats extends HardwareComponent {
  sortedOffers: OfferWithTotal[];
  bestOffer: OfferWithTotal | null;
  lowestTotalEur: number | null;
  highestTotalEur: number | null;
  bestStoreId: StoreId | null;
  performancePerEuro: number | null;
  offerCount: number;
  storeCount: number;
  categoryRankByScore: number;
  categoryRankByValue: number | null;
  latestCheckIso: string | null;
}

export interface SyncMetaRecord {
  category: HardwareCategory;
  lastSyncedIso: string | null;
  scheduleLabel: string;
  nextSyncLabel: string;
  itemCount: number;
  offerCount: number;
  sources: GroundedSource[];
  status?: SyncMetaStatus;
  lastAttemptAtIso?: string | null;
  lastSuccessAtIso?: string | null;
  storeCount?: number;
  failedSources?: string[];
  errorSummary?: string;
}

export interface SyncLogRecord {
  id: string;
  category: HardwareCategory;
  itemsSynced: number;
  offersSynced: number;
  trigger: SyncTrigger;
  status: 'ok' | 'partial' | 'error';
  message: string;
  createdAtIso: string | null;
  createdByUid?: string;
  actorType?: SyncActorType;
  actorLabel?: string;
  runId?: string;
  startedAtIso?: string;
  finishedAtIso?: string;
  categories?: HardwareCategory[];
  componentsProcessed?: number;
  offersProcessed?: number;
  offersCreated?: number;
  offersUpdated?: number;
  offersUnchanged?: number;
  offersMarkedStale?: number;
  failedSources?: string[];
  errorSummary?: string;
  durationMs?: number;
}

export interface LiveRankingsResult {
  category: HardwareCategory;
  search: string;
  checkedAtIso: string;
  nextRefreshIso?: string;
  cached?: boolean;
  components: ComponentWithStats[];
  sources: GroundedSource[];
  priceSync?: PriceSyncStatus;
}

export interface LiveOffersResult {
  componentId: string;
  name: string;
  checkedAtIso: string;
  benchmarkScore: number | null;
  secondaryMetricValue: string | null;
  offers: OfferWithTotal[];
  storeStatuses?: StoreCheckStatus[];
  sources: GroundedSource[];
  priceStats?: PriceValidationStats;
}

// ============================================================
// Phase 2A — Canonical Firestore Document Models
// ============================================================

export interface FirestoreComponentDoc {
  componentId?: string;
  category: HardwareCategory;
  name: string;
  brand: string;
  benchmarkScore: number;
  secondaryMetricValue: string;
  specs: string[];
  releaseYear: number;
  summary: string;
  bestPriceEur: number | null;
  bestShippingEur: number | null;
  bestTotalEur: number | null;
  bestStoreId: StoreId | '';
  offerCount: number;
  storeCount: number;
  updatedAt: string;
  updatedByUid: string;
  ean?: string;
  gtin?: string;
  mpn?: string;
  manufacturerSku?: string;
  passmarkUrl?: string;
  priceStats?: PriceValidationStats;
  priceSource?: PriceSource;
}

export interface FirestoreStoreOfferDoc {
  componentId: string;
  offerId: string;
  storeId: StoreId;
  variant: string;
  sellerName: string;
  sellerType: SellerType;
  condition: OfferCondition;
  priceEur: number;
  /**
   * 0 means confirmed free shipping; >0 means known shipping cost;
   * null means shipping cost is unknown and MUST NOT be treated as 0.
   */
  shippingEur: number | null;
  /**
   * Null when shippingEur is unknown so unknown-shipping offers never compete as free shipping.
   */
  totalPriceEur: number | null;
  currency: 'EUR';
  inStock: boolean | null;
  availabilityStatus: AvailabilityStatus;
  lastSeenAt: string;
  checkedAtIso: string;
  priceSource: PriceSource;
  url: string;
  originalUrl: string;
  /**
   * Optional on legacy documents written before createdAt tracking existed.
   * Never fabricated on updates.
   */
  createdAt?: string;
  updatedAt: string;
  updatedByUid: string;
  affiliateNetwork?: AffiliateNetwork;
  affiliateUrl?: string;
}

export interface FirestoreSyncMetaDoc {
  category: HardwareCategory;
  status: SyncMetaStatus;
  lastAttemptAt: string;
  lastSuccessAt: string | null;
  lastSyncedAt: string;
  scheduleLabel: string;
  nextSyncLabel: string;
  itemCount: number;
  offerCount: number;
  storeCount: number;
  sourceUrls: string[];
  sourceTitles: string[];
  failedSources: string[];
  errorSummary: string;
  updatedByUid: string;
}

export interface FirestoreSyncLogDoc {
  runId: string;
  startedAt: string;
  finishedAt: string;
  status: SyncMetaStatus;
  categories: HardwareCategory[];
  componentsProcessed: number;
  offersProcessed: number;
  offersCreated: number;
  offersUpdated: number;
  offersUnchanged: number;
  offersMarkedStale: number;
  failedSources: string[];
  errorSummary: string;
  durationMs: number;
  createdAt: string;
  createdByUid: string;
  actorType?: SyncActorType;
  actorLabel?: string;
  // Legacy compatibility fields for existing AdminView queries
  category?: HardwareCategory;
  itemsSynced?: number;
  offersSynced?: number;
  trigger?: SyncTrigger;
  message?: string;
}

export interface PriceHistoryDoc {
  date: string;
  currency: 'EUR';
  minPriceEur: number;
  medianPriceEur: number | null;
  meanPriceEur: number | null;
  bestTotalEur: number | null;
  bestStoreId: StoreId | '';
  sampleCount: number;
  offerCount: number;
  storeCount: number;
  shippingKnownCount: number;
  sourceCoverage: number;
  capturedAt: string;
}

export interface ComponentPriceSummary {
  bestPriceEur: number | null;
  bestShippingEur: number | null;
  bestTotalEur: number | null;
  bestStoreId: StoreId | '';
  bestOfferId: string | null;
  offerCount: number;
  storeCount: number;
  shippingKnownCount: number;
  medianPriceEur: number | null;
  meanPriceEur: number | null;
  discardedCount: number;
  confidence: PriceConfidence;
  checkedAtIso: string | null;
  tieBreakRule: string;
}

