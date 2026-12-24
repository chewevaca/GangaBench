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
  SyncActorType,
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

export const SYNC_ACTOR_TYPES: readonly SyncActorType[] = [
  'admin_user',
  'service_account',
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
  'actorType',
  'actorLabel',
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
const DATE_KEY_REGEX = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const STRICT_ISO_REGEX =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?:T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d{1,9}))?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/;

const STORE_ID_SET = new Set<string>(CANONICAL_STORE_IDS);

export function isValidStoreId(value: unknown): value is StoreId {
  return typeof value === 'string' && STORE_ID_SET.has(value);
}

export function isValidDateKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = DATE_KEY_REGEX.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

/**
 * Strictly normalizes an instant into UTC ISO-8601 (ending in 'Z').
 * Accepts ISO-8601 strings, Date, Firestore Timestamp-like objects ({ toDate() }),
 * REST { timestampValue }, or { seconds, nanoseconds }.
 * Returns null on missing/invalid inputs — NEVER fabricates the current date.
 */
export function normalizeIsoTimestamp(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }

  if (typeof value === 'object') {
    const obj = value as {
      toDate?: () => Date;
      timestampValue?: unknown;
      seconds?: unknown;
      nanoseconds?: unknown;
    };
    if (typeof obj.toDate === 'function') {
      try {
        const d = obj.toDate();
        return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
      } catch {
        return null;
      }
    }
    if (typeof obj.timestampValue === 'string') {
      return normalizeIsoTimestamp(obj.timestampValue);
    }
    if (typeof obj.seconds === 'number' && Number.isFinite(obj.seconds)) {
      const nanos =
        typeof obj.nanoseconds === 'number' && Number.isFinite(obj.nanoseconds)
          ? obj.nanoseconds
          : 0;
      const ms = obj.seconds * 1000 + Math.floor(nanos / 1_000_000);
      const d = new Date(ms);
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    return null;
  }

  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < 10 || trimmed.length > 45) return null;

  const match = STRICT_ISO_REGEX.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dateCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    dateCheck.getUTCFullYear() !== year ||
    dateCheck.getUTCMonth() !== month - 1 ||
    dateCheck.getUTCDate() !== day
  ) {
    return null;
  }

  const isoCandidate = trimmed.includes('T')
    ? match[8]
      ? trimmed
      : `${trimmed}Z`
    : `${trimmed}T00:00:00.000Z`;
  const parsed = new Date(isoCandidate);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

export function isValidIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && normalizeIsoTimestamp(value) !== null;
}

export function compareIsoTimestampsDesc(
  a: string | null | undefined,
  b: string | null | undefined
): number {
  const aIso = normalizeIsoTimestamp(a);
  const bIso = normalizeIsoTimestamp(b);
  if (!aIso && !bIso) return 0;
  if (!aIso) return 1;
  if (!bIso) return -1;
  const aMs = Date.parse(aIso);
  const bMs = Date.parse(bIso);
  return bMs - aMs;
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
    preserveMissingCreatedAt?: boolean;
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
  const normalizedNowIso = normalizeIsoTimestamp(options.nowIso) ?? options.nowIso;
  const checkedAtIso = normalizeIsoTimestamp(input.checkedAtIso) ?? normalizedNowIso;
  const normalizedCreatedAt = normalizeIsoTimestamp(input.createdAt);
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
        : normalizedNowIso,
    checkedAtIso,
    priceSource: normalizePriceSource(input.priceSource),
    url: url || originalUrl,
    originalUrl: originalUrl || url,
    updatedAt: normalizedNowIso,
    updatedByUid: options.updatedByUid,
  };

  if (normalizedCreatedAt) {
    doc.createdAt = normalizedCreatedAt;
  } else if (!options.preserveMissingCreatedAt) {
    doc.createdAt = normalizedNowIso;
  }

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

export type OfferDeduplicationConflictReason =
  | 'incompatible_identity'
  | 'price_mismatch'
  | 'shipping_mismatch'
  | 'availability_mismatch'
  | 'seller_type_mismatch'
  | 'timestamp_mismatch';

export interface OfferDeduplicationConflict {
  offerId: string;
  reasons: OfferDeduplicationConflictReason[];
  candidateCount: number;
  selectedCheckedAtIso: string;
  selectedPriceEur: number;
  selectedShippingEur: number | null;
  selectedAvailabilityStatus: AvailabilityStatus;
  fingerprints: string[];
}

export interface OfferDeduplicationReport {
  inputCount: number;
  outputCount: number;
  duplicatesRemoved: number;
  discardedInvalid: number;
  conflicts: OfferDeduplicationConflict[];
}

export interface OfferDeduplicationResult {
  offers: FirestoreStoreOfferDoc[];
  report: OfferDeduplicationReport;
}

export interface OfferMergeResult {
  mergedOffers: FirestoreStoreOfferDoc[];
  created: FirestoreStoreOfferDoc[];
  updated: FirestoreStoreOfferDoc[];
  unchanged: FirestoreStoreOfferDoc[];
  markedStale: FirestoreStoreOfferDoc[];
  deduplicationReport?: OfferDeduplicationReport;
}

const AVAILABILITY_CONFIRMATION_RANK: Record<AvailabilityStatus, number> = {
  confirmed_in_stock: 5,
  confirmed_out_of_stock: 4,
  confirmed_unavailable: 3,
  unconfirmed_last_sync: 2,
  stale_suspect: 1,
};

function offerIdentityFingerprint(
  o: Pick<FirestoreStoreOfferDoc, 'componentId' | 'storeId' | 'variant' | 'sellerName' | 'condition'>
): string {
  return [
    normalizeSlugPart(o.componentId, 'comp', 42),
    normalizeSlugPart(o.storeId, 'store', 20),
    normalizeSlugPart(o.variant, 'std', 48),
    normalizeSlugPart(o.sellerName, o.storeId, 36),
    o.condition === 'refurbished' ? 'refurbished' : 'new',
  ].join('|');
}

function isValidOfferForConsolidation(offer: unknown): offer is FirestoreStoreOfferDoc {
  if (!offer || typeof offer !== 'object') return false;
  const o = offer as Partial<FirestoreStoreOfferDoc>;
  return (
    typeof o.offerId === 'string' &&
    o.offerId.trim().length > 0 &&
    isValidStoreId(o.storeId) &&
    isValidPriceEur(o.priceEur)
  );
}

function canonicalOfferSortKey(o: FirestoreStoreOfferDoc): string {
  return [
    offerIdentityFingerprint(o),
    o.sellerType ?? '',
    String(o.priceEur),
    o.shippingEur === null || o.shippingEur === undefined ? 'NULL' : String(o.shippingEur),
    o.totalPriceEur === null || o.totalPriceEur === undefined ? 'NULL' : String(o.totalPriceEur),
    o.availabilityStatus ?? '',
    normalizeIsoTimestamp(o.checkedAtIso) ?? '',
    normalizeIsoTimestamp(o.lastSeenAt) ?? '',
    normalizeIsoTimestamp(o.createdAt) ?? '',
    o.priceSource ?? '',
    o.url ?? '',
    o.originalUrl ?? '',
    o.affiliateNetwork ?? '',
    o.affiliateUrl ?? '',
  ].join('\x1f');
}

function offerMetadataCompleteness(o: FirestoreStoreOfferDoc): number {
  let score = 0;
  if (o.url) score += 1;
  if (o.originalUrl) score += 1;
  if (o.sellerName) score += 1;
  if (o.affiliateNetwork) score += 1;
  if (o.affiliateUrl) score += 1;
  if (normalizeIsoTimestamp(o.createdAt)) score += 1;
  if (normalizeIsoTimestamp(o.lastSeenAt)) score += 1;
  return score;
}

/**
 * Total, order-independent comparator for consolidating two offers sharing the same offerId.
 * Priority:
 *  1. Newer valid checkedAtIso (an older observation never wins by having a lower price).
 *  2. Higher availability confirmation rank (confirmed_in_stock > confirmed_out_of_stock > ...).
 *  3. Known shipping (0 or >0) over unknown (null) at equal timestamp & availability.
 *  4. Lower known totalPriceEur (when both known).
 *  5. Lower priceEur.
 *  6. Higher metadata completeness.
 *  7. Lexicographical canonical fingerprint key (guarantees determinism across any permutation).
 */
function compareOfferCandidatesDesc(a: FirestoreStoreOfferDoc, b: FirestoreStoreOfferDoc): number {
  const aIso = normalizeIsoTimestamp(a.checkedAtIso);
  const bIso = normalizeIsoTimestamp(b.checkedAtIso);
  const aMs = aIso ? Date.parse(aIso) : -Infinity;
  const bMs = bIso ? Date.parse(bIso) : -Infinity;
  if (aMs !== bMs) return bMs - aMs;

  const aRank = AVAILABILITY_CONFIRMATION_RANK[a.availabilityStatus] ?? 0;
  const bRank = AVAILABILITY_CONFIRMATION_RANK[b.availabilityStatus] ?? 0;
  if (aRank !== bRank) return bRank - aRank;

  const aHasShipping = a.shippingEur !== null && a.shippingEur !== undefined && isValidShippingEur(a.shippingEur);
  const bHasShipping = b.shippingEur !== null && b.shippingEur !== undefined && isValidShippingEur(b.shippingEur);
  if (aHasShipping !== bHasShipping) return aHasShipping ? -1 : 1;

  const aHasTotal = a.totalPriceEur !== null && a.totalPriceEur !== undefined && Number.isFinite(a.totalPriceEur);
  const bHasTotal = b.totalPriceEur !== null && b.totalPriceEur !== undefined && Number.isFinite(b.totalPriceEur);
  if (aHasTotal && bHasTotal && a.totalPriceEur !== b.totalPriceEur) {
    return a.totalPriceEur! - b.totalPriceEur!;
  }

  if (a.priceEur !== b.priceEur) return a.priceEur - b.priceEur;

  const aMeta = offerMetadataCompleteness(a);
  const bMeta = offerMetadataCompleteness(b);
  if (aMeta !== bMeta) return bMeta - aMeta;

  const aKey = canonicalOfferSortKey(a);
  const bKey = canonicalOfferSortKey(b);
  return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
}

/**
 * Deterministically deduplicates and consolidates incoming offers sharing the same offerId
 * within a single batch, independent of input order.
 * - Never combines structurally incompatible offers (different seller/store/variant/condition/component).
 * - Never chooses an older observation just because its price is lower.
 * - Never treats shippingEur: null as free shipping (0) or invents missing values.
 * - Preserves earliest valid createdAt and latest valid lastSeenAt (monotonic) among compatible peers.
 */
export function deduplicateIncomingOffers(
  incomingOffers: FirestoreStoreOfferDoc[]
): OfferDeduplicationResult {
  const inputCount = Array.isArray(incomingOffers) ? incomingOffers.length : 0;
  let discardedInvalid = 0;
  const groups = new Map<string, FirestoreStoreOfferDoc[]>();

  for (const raw of Array.isArray(incomingOffers) ? incomingOffers : []) {
    if (!isValidOfferForConsolidation(raw)) {
      discardedInvalid += 1;
      continue;
    }
    const list = groups.get(raw.offerId) ?? [];
    list.push(raw);
    groups.set(raw.offerId, list);
  }

  const sortedOfferIds = [...groups.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const consolidatedOffers: FirestoreStoreOfferDoc[] = [];
  const conflicts: OfferDeduplicationConflict[] = [];
  let duplicatesRemoved = 0;

  for (const offerId of sortedOfferIds) {
    const group = groups.get(offerId)!;
    if (group.length === 1) {
      consolidatedOffers.push(group[0]);
      continue;
    }

    duplicatesRemoved += group.length - 1;
    const sorted = [...group].sort(compareOfferCandidatesDesc);
    const winner = sorted[0];
    const winnerFp = offerIdentityFingerprint(winner);
    const allFingerprints = [...new Set(sorted.map(offerIdentityFingerprint))].sort();
    const compatiblePeers = sorted.filter((c) => offerIdentityFingerprint(c) === winnerFp);
    const hasIncompatibleIdentity = allFingerprints.length > 1;

    const reasons = new Set<OfferDeduplicationConflictReason>();
    if (hasIncompatibleIdentity) {
      reasons.add('incompatible_identity');
    }

    if (compatiblePeers.length > 1) {
      const distinctPrices = new Set(compatiblePeers.map((c) => c.priceEur));
      const distinctShipping = new Set(
        compatiblePeers.map((c) => (c.shippingEur === null || c.shippingEur === undefined ? 'NULL' : String(c.shippingEur)))
      );
      const distinctAvail = new Set(compatiblePeers.map((c) => c.availabilityStatus));
      const distinctSellerTypes = new Set(compatiblePeers.map((c) => c.sellerType));
      const distinctTimestamps = new Set(
        compatiblePeers.map((c) => normalizeIsoTimestamp(c.checkedAtIso) ?? '')
      );

      if (distinctPrices.size > 1) reasons.add('price_mismatch');
      if (distinctShipping.size > 1) reasons.add('shipping_mismatch');
      if (distinctAvail.size > 1) reasons.add('availability_mismatch');
      if (distinctSellerTypes.size > 1) reasons.add('seller_type_mismatch');
      if (
        distinctTimestamps.size > 1 &&
        (distinctPrices.size > 1 || distinctAvail.size > 1 || distinctShipping.size > 1)
      ) {
        reasons.add('timestamp_mismatch');
      }
    }

    // Consolidate ONLY across structurally compatible peers — never merge incompatible sellers.
    const validCreatedAt = compatiblePeers
      .map((c) => normalizeIsoTimestamp(c.createdAt))
      .filter((ts): ts is string => ts !== null)
      .sort((a, b) => Date.parse(a) - Date.parse(b));
    const earliestCreatedAt = validCreatedAt[0];

    const confirmedPeers = compatiblePeers.filter(
      (c) =>
        c.availabilityStatus === 'confirmed_in_stock' ||
        c.availabilityStatus === 'confirmed_out_of_stock'
    );
    const lastSeenPool = confirmedPeers.length > 0 ? confirmedPeers : compatiblePeers;
    const validLastSeen = lastSeenPool
      .map((c) => normalizeIsoTimestamp(c.lastSeenAt) ?? normalizeIsoTimestamp(c.checkedAtIso))
      .filter((ts): ts is string => ts !== null)
      .sort((a, b) => Date.parse(b) - Date.parse(a));
    const latestLastSeen = validLastSeen[0];

    const affiliateNetwork =
      winner.affiliateNetwork ?? compatiblePeers.find((c) => c.affiliateNetwork)?.affiliateNetwork;
    const affiliateUrl =
      winner.affiliateUrl ?? compatiblePeers.find((c) => c.affiliateUrl)?.affiliateUrl;
    const originalUrl =
      winner.originalUrl || compatiblePeers.find((c) => c.originalUrl)?.originalUrl || winner.url;
    const normalizedShipping = normalizeNullableShipping(winner.shippingEur);
    const recomputedTotal = computeTotalPriceEur(winner.priceEur, normalizedShipping);

    const consolidated: FirestoreStoreOfferDoc = {
      ...winner,
      shippingEur: normalizedShipping,
      totalPriceEur: recomputedTotal,
      originalUrl,
      lastSeenAt: latestLastSeen ?? winner.lastSeenAt,
    };

    if (earliestCreatedAt) {
      consolidated.createdAt = earliestCreatedAt;
    } else {
      delete consolidated.createdAt;
    }
    if (affiliateNetwork) {
      consolidated.affiliateNetwork = affiliateNetwork;
    } else {
      delete consolidated.affiliateNetwork;
    }
    if (affiliateUrl) {
      consolidated.affiliateUrl = affiliateUrl;
    } else {
      delete consolidated.affiliateUrl;
    }

    if (reasons.size > 0) {
      conflicts.push({
        offerId,
        reasons: [...reasons].sort(),
        candidateCount: group.length,
        selectedCheckedAtIso: normalizeIsoTimestamp(consolidated.checkedAtIso) ?? consolidated.checkedAtIso,
        selectedPriceEur: consolidated.priceEur,
        selectedShippingEur: consolidated.shippingEur,
        selectedAvailabilityStatus: consolidated.availabilityStatus,
        fingerprints: allFingerprints,
      });
    }

    consolidatedOffers.push(consolidated);
  }

  return {
    offers: consolidatedOffers,
    report: {
      inputCount,
      outputCount: consolidatedOffers.length,
      duplicatesRemoved,
      discardedInvalid,
      conflicts,
    },
  };
}

/**
 * Merges incoming offers with previously persisted offers without ever deleting
 * or zeroing records on transient source failures or partial responses.
 * Deduplicates incomingOffers deterministically within the batch before comparing
 * against existingOffers so at most one logical operation is emitted per offerId.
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
  const hasCheckedStoresFilter = params.checkedStores !== undefined && params.checkedStores !== null;
  const checkedSet = new Set<StoreId>(params.checkedStores ?? []);
  const nowMs = Date.parse(nowIso);

  const byId = new Map<string, FirestoreStoreOfferDoc>();
  for (const prev of existingOffers) {
    byId.set(prev.offerId, prev);
  }

  const dedupedIncoming = deduplicateIncomingOffers(incomingOffers);

  const incomingIds = new Set<string>();
  const created: FirestoreStoreOfferDoc[] = [];
  const updated: FirestoreStoreOfferDoc[] = [];
  const unchanged: FirestoreStoreOfferDoc[] = [];
  const markedStale: FirestoreStoreOfferDoc[] = [];
  const mergedMap = new Map<string, FirestoreStoreOfferDoc>();

  for (const rawNext of dedupedIncoming.offers) {
    incomingIds.add(rawNext.offerId);
    const prev = byId.get(rawNext.offerId);
    if (!prev) {
      created.push(rawNext);
      mergedMap.set(rawNext.offerId, rawNext);
      continue;
    }

    const prevLastSeenIso = normalizeIsoTimestamp(prev.lastSeenAt);
    const nextCheckedIso = normalizeIsoTimestamp(rawNext.checkedAtIso);
    let mergedLastSeen = prev.lastSeenAt;
    if (
      rawNext.availabilityStatus === 'confirmed_in_stock' ||
      rawNext.availabilityStatus === 'confirmed_out_of_stock'
    ) {
      if (nextCheckedIso && (!prevLastSeenIso || Date.parse(nextCheckedIso) >= Date.parse(prevLastSeenIso))) {
        mergedLastSeen = nextCheckedIso;
      } else if (!prevLastSeenIso) {
        mergedLastSeen = rawNext.checkedAtIso;
      }
    }

    const merged: FirestoreStoreOfferDoc = {
      ...prev,
      ...rawNext,
      // Preserve future affiliate fields if incoming scrape does not supply them
      affiliateNetwork: rawNext.affiliateNetwork ?? prev.affiliateNetwork,
      affiliateUrl: rawNext.affiliateUrl ?? prev.affiliateUrl,
      lastSeenAt: mergedLastSeen,
    };
    // Preserve original createdAt verbatim; if legacy prev lacked createdAt, do NOT fabricate one on update.
    if (prev.createdAt) {
      merged.createdAt = prev.createdAt;
    } else {
      delete merged.createdAt;
    }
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

    // Never mark an offer stale or overwrite its state if its store failed or was not checked
    // in this partial run. Preserve lastSeenAt, availabilityStatus, inStock, and priceEur intact.
    if (failedSet.has(prev.storeId) || (hasCheckedStoresFilter && !checkedSet.has(prev.storeId))) {
      unchanged.push(prev);
      mergedMap.set(prev.offerId, prev);
      continue;
    }

    const lastSeenMs = Date.parse(prev.lastSeenAt || prev.checkedAtIso);
    const isOld =
      Number.isFinite(nowMs) &&
      Number.isFinite(lastSeenMs) &&
      nowMs - lastSeenMs >= staleThresholdMs;

    const nextStatus: AvailabilityStatus = isOld ? 'stale_suspect' : 'unconfirmed_last_sync';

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
    deduplicationReport: dedupedIncoming.report,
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
 * UI sorting comparator: offers with known totalPriceEur (shipping confirmed as 0 or >0)
 * ALWAYS appear before offers with unknown shipping (totalPriceEur === null), preventing
 * unknown shipping from ever ranking as free shipping.
 */
export function compareOffersByKnownTotal(
  a: {totalPriceEur: number | null; priceEur: number; storeId: string; inStock?: boolean | null},
  b: {totalPriceEur: number | null; priceEur: number; storeId: string; inStock?: boolean | null}
): number {
  const aHasTotal = a.totalPriceEur !== null && Number.isFinite(a.totalPriceEur);
  const bHasTotal = b.totalPriceEur !== null && Number.isFinite(b.totalPriceEur);
  if (aHasTotal !== bHasTotal) return aHasTotal ? -1 : 1;

  if (aHasTotal && bHasTotal && a.totalPriceEur !== b.totalPriceEur) {
    return a.totalPriceEur! - b.totalPriceEur!;
  }

  if (a.priceEur !== b.priceEur) {
    return a.priceEur - b.priceEur;
  }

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

/**
 * Extracts a UTC business date key (YYYY-MM-DD) from an ISO string, Date, or Firestore timestamp.
 * Returns null when the input is missing or invalid — NEVER substitutes today's date.
 */
export function buildUtcDateKey(isoOrDate: unknown): string | null {
  const iso = normalizeIsoTimestamp(isoOrDate);
  if (!iso) return null;
  const dateKey = iso.slice(0, 10);
  return isValidDateKey(dateKey) ? dateKey : null;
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
  actorType?: SyncActorType;
  actorLabel?: string;
  trigger?: SyncTrigger;
  legacyCategory?: HardwareCategory;
  legacyMessage?: string;
}): FirestoreSyncLogDoc {
  const startIso = normalizeIsoTimestamp(params.startedAtIso) ?? params.startedAtIso;
  const endIso = normalizeIsoTimestamp(params.finishedAtIso) ?? params.finishedAtIso;
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  const durationMs =
    Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, endMs - startMs) : 0;
  const safeError = sanitizeSecretFreeText(params.errorSummary ?? '', 240);
  const safeFailed = [...new Set(params.failedSources.map((s) => sanitizeSecretFreeText(s, 60)).filter(Boolean))].slice(0, 20);
  const inferredActorType: SyncActorType =
    params.actorType ??
    (params.createdByUid === 'cron-service' || params.trigger === 'scheduled'
      ? 'service_account'
      : 'admin_user');
  const resolvedActorLabel = sanitizeSecretFreeText(
    params.actorLabel ??
      (inferredActorType === 'service_account' ? params.createdByUid || 'cron-service' : 'admin-ui'),
    80
  );

  const doc: FirestoreSyncLogDoc = {
    runId: normalizeSlugPart(params.runId, `run-${Date.now()}`, 80),
    startedAt: startIso,
    finishedAt: endIso,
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
    createdAt: endIso,
    createdByUid: params.createdByUid,
    actorType: inferredActorType,
  };

  if (resolvedActorLabel) doc.actorLabel = resolvedActorLabel;

  if (params.legacyCategory) doc.category = params.legacyCategory;
  if (params.trigger) doc.trigger = params.trigger;
  doc.itemsSynced = doc.componentsProcessed;
  doc.offersSynced = doc.offersProcessed;
  if (params.legacyMessage) {
    doc.message = sanitizeSecretFreeText(params.legacyMessage, 240);
  }
  return doc;
}
