import type {
  AvailabilityStatus,
  ComponentPriceSummary,
  FirestoreStoreOfferDoc,
  FirestoreSyncLogDoc,
  FirestoreSyncMetaDoc,
  HardwareCategory,
  OfferCondition,
  PriceConfidence,
  PriceHistoryDoc,
  PriceSource,
  SellerType,
  StoreId,
  SyncMetaStatus,
  SyncTrigger,
} from '../types/hardware';

// Re-check: pure TypeScript domain module — zero React, DOM, or Firebase imports.

export const ALLOWED_CATEGORIES: readonly HardwareCategory[] = [
  'CPU',
  'Video Card',
  'Hard Drive',
  'RAM',
] as const;

export const CANONICAL_STORE_IDS: readonly StoreId[] = [
  'lifeinformatica',
  'reichelt_es',
  'alternate_es',
  'ldlc_es',
  'materiel_net',
  'pccomponentes',
  'mediamarkt',
  'appinformatica',
  'coolmod',
  'amazon_es',
  'idealo_es',
] as const;

export const SYNC_META_SLUGS: Record<HardwareCategory, string> = {
  CPU: 'cpu',
  'Video Card': 'video_card',
  'Hard Drive': 'hard_drive',
  RAM: 'ram',
};

export const COMPONENT_ID_PREFIXES: Record<HardwareCategory, string> = {
  CPU: 'cpu',
  'Video Card': 'video-card',
  'Hard Drive': 'hard-drive',
  RAM: 'ram',
};

export const COMPONENT_PATCH_FIELDS = [
  'componentId',
  'category',
  'name',
  'brand',
  'benchmarkScore',
  'secondaryMetricValue',
  'specs',
  'releaseYear',
  'summary',
  'bestPriceEur',
  'bestShippingEur',
  'bestTotalEur',
  'bestStoreId',
  'offerCount',
  'storeCount',
  'passmarkUrl',
  'priceStats',
  'priceSource',
  'updatedAt',
  'updatedByUid',
] as const;

export const COMPONENT_PRESERVED_EXTERNAL_FIELDS = [
  'ean',
  'gtin',
  'mpn',
  'manufacturerSku',
] as const;

export const OFFER_PATCH_FIELDS = [
  'componentId',
  'offerId',
  'storeId',
  'variant',
  'sellerName',
  'sellerType',
  'condition',
  'priceEur',
  'shippingEur',
  'totalPriceEur',
  'currency',
  'inStock',
  'availabilityStatus',
  'lastSeenAt',
  'checkedAtIso',
  'priceSource',
  'url',
  'originalUrl',
  'updatedAt',
  'updatedByUid',
] as const;

export const OFFER_PRESERVED_EXTERNAL_FIELDS = [
  'createdAt',
  'affiliateNetwork',
  'affiliateUrl',
] as const;

export const SYNC_META_PATCH_FIELDS = [
  'category',
  'status',
  'lastAttemptAt',
  'lastSuccessAt',
  'lastSyncedAt',
  'scheduleLabel',
  'nextSyncLabel',
  'itemCount',
  'offerCount',
  'storeCount',
  'sourceUrls',
  'sourceTitles',
  'failedSources',
  'errorSummary',
  'updatedByUid',
] as const;

export const PRICE_HISTORY_PATCH_FIELDS = [
  'date',
  'currency',
  'minPriceEur',
  'medianPriceEur',
  'meanPriceEur',
  'bestTotalEur',
  'bestStoreId',
  'sampleCount',
  'offerCount',
  'storeCount',
  'shippingKnownCount',
  'sourceCoverage',
  'capturedAt',
] as const;

export const SYNC_LOG_FIELDS = [
  'runId',
  'startedAt',
  'finishedAt',
  'status',
  'categories',
  'componentsProcessed',
  'offersProcessed',
  'offersCreated',
  'offersUpdated',
  'offersUnchanged',
  'offersMarkedStale',
  'failedSources',
  'errorSummary',
  'durationMs',
  'createdAt',
  'createdByUid',
  'category',
  'itemsSynced',
  'offersSynced',
  'trigger',
  'message',
] as const;

export const DEFAULT_STALE_THRESHOLD_MS = 72 * 60 * 60 * 1000; // 72 hours

export const SUMMARY_TIE_BREAK_RULE =
  'in_stock > known_shipping > lowest_total_eur > lowest_price_eur > newest_checked_at > store_id_asc';

const TRACKING_QUERY_PARAMS = new Set([
  'fbclid',
  'gclid',
  'gclsrc',
  'dclid',
  'yclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'srsltid',
  'ref',
  'ref_',
  'tag',
  'aff',
  'affiliate',
  'campaign',
  'source',
  'smid',
]);

const SAFE_DOC_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const HTTP_URL_REGEX = /^https?:\/\//i;
const DATE_KEY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const STORE_ID_SET = new Set<string>(CANONICAL_STORE_IDS);

export function isValidStoreId(value: unknown): value is StoreId {
  return typeof value === 'string' && STORE_ID_SET.has(value);
}

export function isValidDateKey(value: unknown): value is string {
  return typeof value === 'string' && DATE_KEY_REGEX.test(value);
}

export function isValidPriceEur(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 50000;
}

export function isValidShippingEur(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 500;
}

export function sanitizeSecretFreeText(raw: unknown, maxLen = 240): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/-----BEGIN [^-]+-----[\s\S]*?-----END [^-]+-----/g, '[REDACTED_KEY]')
    .replace(/(api[_-]?key|token|secret|password|private[_-]?key)\s*[:=]\s*[^\s,;]+/gi, '$1=[REDACTED]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function normalizeSlugPart(value: unknown, fallback = 'default', maxLen = 36): string {
  const cleaned = String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen);
  return cleaned || fallback;
}

/**
 * Pure 32-bit FNV-1a hash encoded as 8-char hex so it works identically in browsers,
 * Node.js ESM, and edge runtimes without pulling node:crypto.
 */
export function stableHashHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function buildCanonicalComponentId(category: HardwareCategory, rawId?: string, name?: string): string {
  const prefix = COMPONENT_ID_PREFIXES[category];
  if (typeof rawId === 'string' && SAFE_DOC_ID_REGEX.test(rawId) && rawId.startsWith(`${prefix}-`)) {
    return rawId;
  }
  const slug = normalizeSlugPart(name || rawId || 'item', 'item', 64);
  return `${prefix}-${slug}`;
}

export function normalizeOfferUrl(rawUrl: string): {url: string; originalUrl: string} {
  const originalUrl = typeof rawUrl === 'string' ? rawUrl.trim().slice(0, 500) : '';
  if (!originalUrl || !HTTP_URL_REGEX.test(originalUrl)) {
    return {url: originalUrl, originalUrl};
  }
  try {
    const parsed = new URL(originalUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return {url: originalUrl, originalUrl};
    }
    const entries = [...parsed.searchParams.entries()];
    const kept: Array<[string, string]> = [];
    for (const [k, v] of entries) {
      const lowerKey = k.toLowerCase();
      if (lowerKey.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lowerKey)) {
        continue;
      }
      kept.push([k, v]);
    }
    kept.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
    parsed.search = '';
    for (const [k, v] of kept) {
      parsed.searchParams.append(k, v);
    }
    parsed.hash = '';
    const normalized = parsed.toString().slice(0, 500);
    return {url: normalized, originalUrl};
  } catch {
    return {url: originalUrl, originalUrl};
  }
}

export interface StableOfferIdInput {
  componentId: string;
  storeId: StoreId;
  variant?: string;
  sellerName?: string;
  condition?: OfferCondition;
}

/**
 * Generates a deterministic Firestore document ID for an offer based strictly on
 * structural identity fields (never price, never volatile tracking URLs).
 */
export function buildStableOfferId(input: StableOfferIdInput): string {
  const componentPart = normalizeSlugPart(input.componentId, 'comp', 42);
  const storePart = normalizeSlugPart(input.storeId, 'store', 20);
  const variantNorm = normalizeSlugPart(input.variant, 'std', 48);
  const sellerNorm = normalizeSlugPart(input.sellerName, storePart, 36);
  const conditionNorm: OfferCondition = input.condition === 'refurbished' ? 'refurbished' : 'new';

  const fingerprint = `${componentPart}|${storePart}|${variantNorm}|${sellerNorm}|${conditionNorm}`;
  const hash = stableHashHex(fingerprint);
  const base = `${storePart}-${conditionNorm === 'refurbished' ? 'ref-' : ''}${variantNorm.slice(0, 24)}-${hash}`;
  return base.slice(0, 120);
}

export interface OfferCollisionReport {
  hasCollisions: boolean;
  collisions: Array<{
    offerId: string;
    fingerprints: string[];
  }>;
}

/**
 * Detects if two structurally distinct offers ever collide on the same offerId.
 */
export function detectOfferCollisions(
  offers: Array<Pick<FirestoreStoreOfferDoc, 'offerId' | 'componentId' | 'storeId' | 'variant' | 'sellerName' | 'condition'>>
): OfferCollisionReport {
  const byId = new Map<string, Set<string>>();
  for (const o of offers) {
    const fp = [
      normalizeSlugPart(o.componentId, 'comp', 42),
      normalizeSlugPart(o.storeId, 'store', 20),
      normalizeSlugPart(o.variant, 'std', 48),
      normalizeSlugPart(o.sellerName, o.storeId, 36),
      o.condition === 'refurbished' ? 'refurbished' : 'new',
    ].join('|');
    const set = byId.get(o.offerId) ?? new Set<string>();
    set.add(fp);
    byId.set(o.offerId, set);
  }
  const collisions: OfferCollisionReport['collisions'] = [];
  for (const [offerId, fps] of byId.entries()) {
    if (fps.size > 1) {
      collisions.push({offerId, fingerprints: [...fps]});
    }
  }
  return {hasCollisions: collisions.length > 0, collisions};
}

/**
 * Computes total EUR price ONLY when both product price and shipping cost are explicitly known.
 * Unknown shipping (null/undefined) returns null so it can never masquerade as free shipping.
 */
export function computeTotalPriceEur(
  priceEur: number | null | undefined,
  shippingEur: number | null | undefined
): number | null {
  if (!isValidPriceEur(priceEur)) return null;
  if (shippingEur === null || shippingEur === undefined) return null;
  if (!isValidShippingEur(shippingEur)) return null;
  return Number(Math.min(50500, priceEur + shippingEur).toFixed(2));
}

export function normalizeNullableShipping(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 500) return null;
  return Number(num.toFixed(2));
}

export function normalizeAvailabilityStatus(
  rawStatus: unknown,
  inStock: boolean | null
): AvailabilityStatus {
  if (
    rawStatus === 'confirmed_in_stock' ||
    rawStatus === 'confirmed_out_of_stock' ||
    rawStatus === 'confirmed_unavailable' ||
    rawStatus === 'unconfirmed_last_sync' ||
    rawStatus === 'stale_suspect'
  ) {
    return rawStatus;
  }
  if (inStock === true) return 'confirmed_in_stock';
  if (inStock === false) return 'confirmed_out_of_stock';
  return 'unconfirmed_last_sync';
}

export function normalizePriceSource(raw: unknown): PriceSource {
  if (
    raw === 'direct_html' ||
    raw === 'search_index' ||
    raw === 'affiliate_feed' ||
    raw === 'manual_import'
  ) {
    return raw;
  }
  return 'direct_html';
}

export interface IncomingOfferData {
  componentId: string;
  storeId: StoreId;
  variant?: string;
  sellerName?: string;
  sellerType?: SellerType;
  condition?: OfferCondition;
  priceEur: number;
  shippingEur?: number | null;
  inStock?: boolean | null;
  availabilityStatus?: AvailabilityStatus;
  checkedAtIso?: string;
  priceSource?: PriceSource;
  url: string;
  originalUrl?: string;
  offerId?: string;
  createdAt?: string;
  affiliateNetwork?: FirestoreStoreOfferDoc['affiliateNetwork'];
  affiliateUrl?: string;
}

export function normalizeOfferDoc(
  input: IncomingOfferData,
  options: {
    nowIso: string;
    updatedByUid: string;
    defaultSellerName?: string;
    fallbackVariant?: string;
  }
): FirestoreStoreOfferDoc | null {
  if (!isValidStoreId(input.storeId)) return null;
  if (!isValidPriceEur(input.priceEur)) return null;

  const priceEur = Number(input.priceEur.toFixed(2));
  const shippingEur = normalizeNullableShipping(input.shippingEur);
  const totalPriceEur = computeTotalPriceEur(priceEur, shippingEur);
  const condition: OfferCondition = input.condition === 'refurbished' ? 'refurbished' : 'new';
  const sellerType: SellerType = input.sellerType === 'marketplace' ? 'marketplace' : 'store';
  const sellerName = (input.sellerName || options.defaultSellerName || input.storeId).trim().slice(0, 120);
  const variant = (input.variant || options.fallbackVariant || input.componentId).trim().slice(0, 180);
  const inStock: boolean | null =
    typeof input.inStock === 'boolean' ? input.inStock : null;
  const availabilityStatus = normalizeAvailabilityStatus(input.availabilityStatus, inStock);
  const checkedAtIso =
    typeof input.checkedAtIso === 'string' && input.checkedAtIso.trim().length >= 10
      ? input.checkedAtIso.trim().slice(0, 40)
      : options.nowIso;
  const rawOriginal = input.originalUrl || input.url;
  const {url, originalUrl} = normalizeOfferUrl(rawOriginal);
  const offerId =
    typeof input.offerId === 'string' && SAFE_DOC_ID_REGEX.test(input.offerId)
      ? input.offerId
      : buildStableOfferId({
          componentId: input.componentId,
          storeId: input.storeId,
          variant,
          sellerName,
          condition,
        });

  const doc: FirestoreStoreOfferDoc = {
    componentId: input.componentId,
    offerId,
    storeId: input.storeId,
    variant,
    sellerName,
    sellerType,
    condition,
    priceEur,
    shippingEur,
    totalPriceEur,
    currency: 'EUR',
    inStock,
    availabilityStatus,
    lastSeenAt:
      availabilityStatus === 'confirmed_in_stock' || availabilityStatus === 'confirmed_out_of_stock'
        ? checkedAtIso
        : options.nowIso,
    checkedAtIso,
    priceSource: normalizePriceSource(input.priceSource),
    url: url || originalUrl,
    originalUrl: originalUrl || url,
    createdAt: input.createdAt || options.nowIso,
    updatedAt: options.nowIso,
    updatedByUid: options.updatedByUid,
  };

  if (input.affiliateNetwork) doc.affiliateNetwork = input.affiliateNetwork;
  if (input.affiliateUrl) doc.affiliateUrl = input.affiliateUrl;
  return doc;
}

export function isOfferContentChanged(
  prev: FirestoreStoreOfferDoc,
  next: FirestoreStoreOfferDoc
): boolean {
  return (
    prev.priceEur !== next.priceEur ||
    prev.shippingEur !== next.shippingEur ||
    prev.totalPriceEur !== next.totalPriceEur ||
    prev.inStock !== next.inStock ||
    prev.availabilityStatus !== next.availabilityStatus ||
    prev.url !== next.url ||
    prev.variant !== next.variant ||
    prev.sellerName !== next.sellerName ||
    prev.sellerType !== next.sellerType ||
    prev.condition !== next.condition ||
    prev.priceSource !== next.priceSource
  );
}

export interface OfferMergeResult {
  mergedOffers: FirestoreStoreOfferDoc[];
  created: FirestoreStoreOfferDoc[];
  updated: FirestoreStoreOfferDoc[];
  unchanged: FirestoreStoreOfferDoc[];
  markedStale: FirestoreStoreOfferDoc[];
}

/**
 * Merges incoming offers with previously persisted offers without ever deleting
 * or zeroing records on transient source failures or partial responses.
 */
export function mergeOffersWithPrevious(params: {
  existingOffers: FirestoreStoreOfferDoc[];
  incomingOffers: FirestoreStoreOfferDoc[];
  failedStoreIds?: Iterable<StoreId>;
  checkedStores?: Iterable<StoreId>;
  nowIso: string;
  updatedByUid: string;
  staleThresholdMs?: number;
}): OfferMergeResult {
  const {
    existingOffers,
    incomingOffers,
    nowIso,
    updatedByUid,
    staleThresholdMs = DEFAULT_STALE_THRESHOLD_MS,
  } = params;
  const failedSet = new Set<StoreId>(params.failedStoreIds ?? []);
  const nowMs = Date.parse(nowIso);

  const byId = new Map<string, FirestoreStoreOfferDoc>();
  for (const prev of existingOffers) {
    byId.set(prev.offerId, prev);
  }

  const incomingIds = new Set<string>();
  const created: FirestoreStoreOfferDoc[] = [];
  const updated: FirestoreStoreOfferDoc[] = [];
  const unchanged: FirestoreStoreOfferDoc[] = [];
  const markedStale: FirestoreStoreOfferDoc[] = [];
  const mergedMap = new Map<string, FirestoreStoreOfferDoc>();

  for (const rawNext of incomingOffers) {
    incomingIds.add(rawNext.offerId);
    const prev = byId.get(rawNext.offerId);
    if (!prev) {
      created.push(rawNext);
      mergedMap.set(rawNext.offerId, rawNext);
      continue;
    }

    const merged: FirestoreStoreOfferDoc = {
      ...prev,
      ...rawNext,
      createdAt: prev.createdAt || rawNext.createdAt,
      // Preserve future affiliate fields if incoming scrape does not supply them
      affiliateNetwork: rawNext.affiliateNetwork ?? prev.affiliateNetwork,
      affiliateUrl: rawNext.affiliateUrl ?? prev.affiliateUrl,
      lastSeenAt:
        rawNext.availabilityStatus === 'confirmed_in_stock' ||
        rawNext.availabilityStatus === 'confirmed_out_of_stock'
          ? rawNext.checkedAtIso
          : prev.lastSeenAt,
    };
    if (!merged.affiliateNetwork) delete merged.affiliateNetwork;
    if (!merged.affiliateUrl) delete merged.affiliateUrl;

    if (isOfferContentChanged(prev, merged)) {
      updated.push(merged);
    } else {
      unchanged.push(merged);
    }
    mergedMap.set(merged.offerId, merged);
  }

  for (const prev of existingOffers) {
    if (incomingIds.has(prev.offerId)) continue;

    const lastSeenMs = Date.parse(prev.lastSeenAt || prev.checkedAtIso);
    const isOld =
      Number.isFinite(nowMs) &&
      Number.isFinite(lastSeenMs) &&
      nowMs - lastSeenMs >= staleThresholdMs;

    let nextStatus: AvailabilityStatus;
    if (isOld) {
      nextStatus = 'stale_suspect';
    } else if (failedSet.has(prev.storeId)) {
      nextStatus = 'unconfirmed_last_sync';
    } else {
      // Missing from a partial response: keep offer alive, never zero or delete
      nextStatus = 'unconfirmed_last_sync';
    }

    const preserved: FirestoreStoreOfferDoc = {
      ...prev,
      availabilityStatus: nextStatus,
      inStock: prev.inStock,
      updatedAt: nowIso,
      updatedByUid,
    };

    if (prev.availabilityStatus !== nextStatus) {
      markedStale.push(preserved);
    } else {
      unchanged.push(preserved);
    }
    mergedMap.set(preserved.offerId, preserved);
  }

  return {
    mergedOffers: [...mergedMap.values()],
    created,
    updated,
    unchanged,
    markedStale,
  };
}

/**
 * Only confirmed, active offers with valid prices participate in current price summaries.
 * Unconfirmed last-sync, stale-suspect, and confirmed-unavailable offers are excluded.
 */
export function isOfferEligibleForSummary(offer: FirestoreStoreOfferDoc): boolean {
  if (!isValidPriceEur(offer.priceEur)) return false;
  if (
    offer.availabilityStatus === 'unconfirmed_last_sync' ||
    offer.availabilityStatus === 'stale_suspect' ||
    offer.availabilityStatus === 'confirmed_unavailable'
  ) {
    return false;
  }
  return true;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const val = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Number(val.toFixed(2));
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return Number((sum / values.length).toFixed(2));
}

function computeConfidence(sampleCount: number, storeCount: number): PriceConfidence {
  if (sampleCount === 0) return 'none';
  if (sampleCount >= 3 && storeCount >= 3) return 'high';
  if (sampleCount >= 2 || storeCount >= 2) return 'medium';
  return 'low';
}

export function compareOffersForBest(a: FirestoreStoreOfferDoc, b: FirestoreStoreOfferDoc): number {
  const aInStock = a.availabilityStatus === 'confirmed_in_stock' ? 1 : 0;
  const bInStock = b.availabilityStatus === 'confirmed_in_stock' ? 1 : 0;
  if (aInStock !== bInStock) return bInStock - aInStock;

  const aHasTotal = a.totalPriceEur !== null;
  const bHasTotal = b.totalPriceEur !== null;
  if (aHasTotal !== bHasTotal) return aHasTotal ? -1 : 1;

  if (aHasTotal && bHasTotal && a.totalPriceEur !== b.totalPriceEur) {
    return a.totalPriceEur! - b.totalPriceEur!;
  }

  if (a.priceEur !== b.priceEur) {
    return a.priceEur - b.priceEur;
  }

  const aTime = Date.parse(a.checkedAtIso) || 0;
  const bTime = Date.parse(b.checkedAtIso) || 0;
  if (aTime !== bTime) return bTime - aTime;

  return a.storeId.localeCompare(b.storeId);
}

/**
 * Recomputes component price summary from eligible offers using deterministic tie-breaking.
 * Never fabricates 0 when no valid offer exists and never treats unknown shipping as 0.
 */
export function computeComponentPriceSummary(
  offers: FirestoreStoreOfferDoc[],
  fallbackCheckedAtIso: string | null = null
): ComponentPriceSummary {
  // Deduplicate by offerId keeping the newest record
  const deduped = new Map<string, FirestoreStoreOfferDoc>();
  for (const offer of offers) {
    const existing = deduped.get(offer.offerId);
    if (!existing || (Date.parse(offer.checkedAtIso) || 0) >= (Date.parse(existing.checkedAtIso) || 0)) {
      deduped.set(offer.offerId, offer);
    }
  }

  const eligible = [...deduped.values()].filter(isOfferEligibleForSummary);
  if (eligible.length === 0) {
    return {
      bestPriceEur: null,
      bestShippingEur: null,
      bestTotalEur: null,
      bestStoreId: '',
      bestOfferId: null,
      offerCount: 0,
      storeCount: 0,
      shippingKnownCount: 0,
      medianPriceEur: null,
      meanPriceEur: null,
      discardedCount: Math.max(0, deduped.size - eligible.length),
      confidence: 'none',
      checkedAtIso: fallbackCheckedAtIso,
      tieBreakRule: SUMMARY_TIE_BREAK_RULE,
    };
  }

  const ranked = [...eligible].sort(compareOffersForBest);
  const best = ranked[0];
  const prices = eligible.map((o) => o.priceEur);
  const withKnownShipping = eligible.filter((o) => o.totalPriceEur !== null);
  const lowestKnownTotal =
    withKnownShipping.length > 0
      ? [...withKnownShipping].sort(compareOffersForBest)[0]
      : null;

  const storeCount = new Set(eligible.map((o) => o.storeId)).size;
  const bestPriceEur = Number(Math.min(...prices).toFixed(2));
  const latestCheckedIso =
    eligible
      .map((o) => o.checkedAtIso)
      .filter(Boolean)
      .sort()
      .pop() ?? fallbackCheckedAtIso;

  return {
    bestPriceEur,
    bestShippingEur: lowestKnownTotal ? lowestKnownTotal.shippingEur : best.shippingEur,
    bestTotalEur: lowestKnownTotal ? lowestKnownTotal.totalPriceEur : null,
    bestStoreId: lowestKnownTotal ? lowestKnownTotal.storeId : best.storeId,
    bestOfferId: lowestKnownTotal ? lowestKnownTotal.offerId : best.offerId,
    offerCount: eligible.length,
    storeCount,
    shippingKnownCount: withKnownShipping.length,
    medianPriceEur: median(prices),
    meanPriceEur: mean(prices),
    discardedCount: Math.max(0, deduped.size - eligible.length),
    confidence: computeConfidence(eligible.length, storeCount),
    checkedAtIso: latestCheckedIso,
    tieBreakRule: SUMMARY_TIE_BREAK_RULE,
  };
}

export function buildUtcDateKey(isoOrDate: string | Date): string {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) {
    return new Date().toISOString().slice(0, 10);
  }
  return date.toISOString().slice(0, 10);
}

/**
 * Builds one daily price history point from a validated summary.
 * Returns null if there is no valid price observation (never writes 0).
 */
export function buildDailyPriceHistoryPoint(params: {
  summary: ComponentPriceSummary;
  dateKey: string;
  sourceCoverage: number;
  capturedAtIso: string;
}): PriceHistoryDoc | null {
  const {summary, dateKey, sourceCoverage, capturedAtIso} = params;
  if (!isValidDateKey(dateKey)) return null;
  if (summary.offerCount <= 0 || !isValidPriceEur(summary.bestPriceEur)) {
    return null;
  }

  return {
    date: dateKey,
    currency: 'EUR',
    minPriceEur: summary.bestPriceEur,
    medianPriceEur: summary.medianPriceEur,
    meanPriceEur: summary.meanPriceEur,
    bestTotalEur: summary.bestTotalEur,
    bestStoreId: summary.bestStoreId,
    sampleCount: summary.offerCount,
    offerCount: summary.offerCount,
    storeCount: summary.storeCount,
    shippingKnownCount: summary.shippingKnownCount,
    sourceCoverage: Math.max(0, Math.min(CANONICAL_STORE_IDS.length, Math.round(sourceCoverage))),
    capturedAt: capturedAtIso,
  };
}

/**
 * Strictly idempotent check: returns true only when next is valid and differs from
 * the previous point in any meaningful price, shipping, store, or coverage field.
 */
export function shouldWritePriceHistoryPoint(
  previous: PriceHistoryDoc | null | undefined,
  next: PriceHistoryDoc | null | undefined
): boolean {
  if (!next || next.offerCount <= 0 || !isValidPriceEur(next.minPriceEur)) {
    return false;
  }
  if (!previous) return true;
  return (
    previous.minPriceEur !== next.minPriceEur ||
    previous.medianPriceEur !== next.medianPriceEur ||
    previous.meanPriceEur !== next.meanPriceEur ||
    previous.bestTotalEur !== next.bestTotalEur ||
    previous.bestStoreId !== next.bestStoreId ||
    previous.offerCount !== next.offerCount ||
    previous.storeCount !== next.storeCount ||
    previous.shippingKnownCount !== next.shippingKnownCount ||
    previous.sourceCoverage !== next.sourceCoverage
  );
}

export function buildSyncMetaDoc(params: {
  category: HardwareCategory;
  status: SyncMetaStatus;
  lastAttemptAtIso: string;
  previousLastSuccessAtIso?: string | null;
  scheduleLabel: string;
  nextSyncLabel: string;
  itemCount: number;
  offerCount: number;
  storeCount: number;
  sourceUrls: string[];
  sourceTitles: string[];
  failedSources: string[];
  errorSummary?: string;
  updatedByUid: string;
}): FirestoreSyncMetaDoc {
  const safeUrls = params.sourceUrls
    .filter((u) => HTTP_URL_REGEX.test(u))
    .slice(0, 10)
    .map((u) => u.slice(0, 500));
  const safeTitles = params.sourceTitles
    .slice(0, safeUrls.length)
    .map((t) => sanitizeSecretFreeText(t, 160));
  const safeFailed = [...new Set(params.failedSources.map((s) => sanitizeSecretFreeText(s, 60)).filter(Boolean))].slice(0, 20);
  const lastSuccessAt =
    params.status === 'success'
      ? params.lastAttemptAtIso
      : params.previousLastSuccessAtIso ?? null;

  return {
    category: params.category,
    status: params.status,
    lastAttemptAt: params.lastAttemptAtIso,
    lastSuccessAt,
    lastSyncedAt: lastSuccessAt ?? params.lastAttemptAtIso,
    scheduleLabel: sanitizeSecretFreeText(params.scheduleLabel, 80) || '1 vez al día (cada 24 horas)',
    nextSyncLabel: sanitizeSecretFreeText(params.nextSyncLabel, 80) || 'Próxima automática: en 24 horas',
    itemCount: Math.max(0, Math.min(50, Math.round(params.itemCount))),
    offerCount: Math.max(0, Math.min(1000, Math.round(params.offerCount))),
    storeCount: Math.max(0, Math.min(CANONICAL_STORE_IDS.length, Math.round(params.storeCount))),
    sourceUrls: safeUrls,
    sourceTitles: safeTitles,
    failedSources: safeFailed,
    errorSummary: sanitizeSecretFreeText(params.errorSummary ?? '', 240),
    updatedByUid: params.updatedByUid,
  };
}

export function buildSyncRunLogDoc(params: {
  runId: string;
  startedAtIso: string;
  finishedAtIso: string;
  status: SyncMetaStatus;
  categories: HardwareCategory[];
  componentsProcessed: number;
  offersProcessed: number;
  offersCreated: number;
  offersUpdated: number;
  offersUnchanged: number;
  offersMarkedStale: number;
  failedSources: string[];
  errorSummary?: string;
  createdByUid: string;
  trigger?: SyncTrigger;
  legacyCategory?: HardwareCategory;
  legacyMessage?: string;
}): FirestoreSyncLogDoc {
  const startMs = Date.parse(params.startedAtIso);
  const endMs = Date.parse(params.finishedAtIso);
  const durationMs =
    Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : 0;
  const safeError = sanitizeSecretFreeText(params.errorSummary ?? '', 240);
  const safeFailed = [...new Set(params.failedSources.map((s) => sanitizeSecretFreeText(s, 60)).filter(Boolean))].slice(0, 20);

  const doc: FirestoreSyncLogDoc = {
    runId: normalizeSlugPart(params.runId, `run-${Date.now()}`, 80),
    startedAt: params.startedAtIso,
    finishedAt: params.finishedAtIso,
    status: params.status,
    categories: params.categories,
    componentsProcessed: Math.max(0, Math.round(params.componentsProcessed)),
    offersProcessed: Math.max(0, Math.round(params.offersProcessed)),
    offersCreated: Math.max(0, Math.round(params.offersCreated)),
    offersUpdated: Math.max(0, Math.round(params.offersUpdated)),
    offersUnchanged: Math.max(0, Math.round(params.offersUnchanged)),
    offersMarkedStale: Math.max(0, Math.round(params.offersMarkedStale)),
    failedSources: safeFailed,
    errorSummary: safeError,
    durationMs,
    createdAt: params.finishedAtIso,
    createdByUid: params.createdByUid,
  };

  if (params.legacyCategory) doc.category = params.legacyCategory;
  if (params.trigger) doc.trigger = params.trigger;
  doc.itemsSynced = doc.componentsProcessed;
  doc.offersSynced = doc.offersProcessed;
  if (params.legacyMessage) {
    doc.message = sanitizeSecretFreeText(params.legacyMessage, 240);
  }
  return doc;
}
