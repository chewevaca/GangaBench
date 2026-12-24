import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  writeBatch,
} from 'firebase/firestore/lite';
import {db, handleFirestoreError, OperationType} from '../firebase/config';
import {
  AvailabilityStatus,
  ComponentWithStats,
  FirestoreComponentDoc,
  FirestoreStoreOfferDoc,
  FirestoreSyncLogDoc,
  FirestoreSyncMetaDoc,
  GroundedSource,
  HardwareCategory,
  HardwareComponent,
  OfferCondition,
  OfferWithTotal,
  PriceHistoryDoc,
  SellerType,
  StoreId,
  StoreOffer,
  SyncActorType,
  SyncLogRecord,
  SyncMetaRecord,
  SyncMetaStatus,
  SyncTrigger,
} from '../types/hardware';
import {
  buildCanonicalComponentId,
  buildDailyPriceHistoryPoint,
  buildStableOfferId,
  buildSyncMetaDoc,
  buildSyncRunLogDoc,
  buildUtcDateKey,
  CANONICAL_STORE_IDS,
  compareIsoTimestampsDesc,
  compareOffersByKnownTotal,
  computeComponentPriceSummary,
  computeTotalPriceEur,
  isOfferContentChanged,
  isOfferEligibleForSummary,
  isValidDateKey,
  isValidPriceEur,
  isValidStoreId,
  mergeOffersWithPrevious,
  normalizeAvailabilityStatus,
  normalizeIsoTimestamp,
  normalizeNullableShipping,
  normalizeOfferDoc,
  normalizeOfferUrl,
  normalizePriceSource,
  sanitizeSecretFreeText,
} from './catalogModel';
import {buildStoreSearchUrl, CATEGORY_LIST, CATEGORY_MAP, STORE_IDS, STORES} from './stores';

export const SYNC_SCHEDULE_LABEL = '1 vez al día (cada 24 horas)';
export const SYNC_INTERVAL_HOURS = 24;

const READ_CACHE_TTL_MS = 10 * 60 * 1000;
const CATEGORY_CACHE_PREFIX = 'preciobench_cache_cat_';
const META_CACHE_KEY = 'preciobench_cache_meta_all';
const OFFERS_CACHE_PREFIX = 'preciobench_cache_offers_';
const HISTORY_CACHE_PREFIX = 'preciobench_cache_history_';

const memoryCategoryCache = new Map<
  HardwareCategory,
  {ts: number; data: {components: ComponentWithStats[]; meta: SyncMetaRecord | null}}
>();
const memoryOffersCache = new Map<string, {ts: number; data: OfferWithTotal[]}>();
const memoryHistoryCache = new Map<string, {ts: number; data: PriceHistoryDoc[]}>();
let memoryMetaCache: {ts: number; data: SyncMetaRecord[]} | null = null;

function readStorageCache<T>(key: string, maxAgeMs = READ_CACHE_TTL_MS): T | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {ts?: number; data?: T};
    if (typeof parsed.ts === 'number' && Date.now() - parsed.ts < maxAgeMs && parsed.data !== undefined) {
      return parsed.data;
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

function writeStorageCache<T>(key: string, data: T): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(key, JSON.stringify({ts: Date.now(), data}));
  } catch {
    // Ignore storage quota errors
  }
}

export function invalidateCatalogCache(category?: HardwareCategory, componentId?: string): void {
  memoryMetaCache = null;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(META_CACHE_KEY);
    }
  } catch {
    // Ignore
  }

  if (category) {
    memoryCategoryCache.delete(category);
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(`${CATEGORY_CACHE_PREFIX}${CATEGORY_MAP[category].slug}`);
      }
    } catch {
      // Ignore
    }
  } else {
    memoryCategoryCache.clear();
    try {
      if (typeof window !== 'undefined') {
        CATEGORY_LIST.forEach((c) => {
          window.localStorage.removeItem(`${CATEGORY_CACHE_PREFIX}${c.slug}`);
        });
      }
    } catch {
      // Ignore
    }
  }

  if (componentId) {
    memoryOffersCache.delete(componentId);
    memoryHistoryCache.delete(componentId);
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(`${OFFERS_CACHE_PREFIX}${componentId}`);
        window.localStorage.removeItem(`${HISTORY_CACHE_PREFIX}${componentId}`);
      }
    } catch {
      // Ignore
    }
  }
}

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const HTTP_URL_REGEX = /^https?:\/\//i;

function sanitizeId(raw: string, fallbackPrefix = 'item'): string {
  const cleaned = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
  if (cleaned && SAFE_ID_REGEX.test(cleaned)) {
    return cleaned;
  }
  return `${fallbackPrefix}-${Date.now()}`;
}

function clampString(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, maxLen);
}

function safeHttpUrl(raw: unknown, storeId: StoreId, fallbackQuery: string): string {
  if (typeof raw === 'string' && HTTP_URL_REGEX.test(raw.trim())) {
    try {
      const parsed = new URL(raw.trim());
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString().slice(0, 500);
      }
    } catch {
      // Fallback below
    }
  }
  return buildStoreSearchUrl(storeId, fallbackQuery).slice(0, 500);
}

function timestampToIso(val: unknown): string | null {
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  return normalizeIsoTimestamp(val);
}

const nextSyncDateFormatter = new Intl.DateTimeFormat('es-ES', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

function computeNextSyncLabel(baseDate = new Date()): string {
  const next = new Date(baseDate.getTime() + SYNC_INTERVAL_HOURS * 60 * 60 * 1000);
  return `Próxima automática: ${nextSyncDateFormatter.format(next)}`;
}

export function getNextDueIso(lastSyncedIso: string | null): string | null {
  if (!lastSyncedIso) return null;
  const last = new Date(lastSyncedIso).getTime();
  if (Number.isNaN(last)) return null;
  return new Date(last + SYNC_INTERVAL_HOURS * 60 * 60 * 1000).toISOString();
}

function rankCategoryItems(items: ComponentWithStats[]): ComponentWithStats[] {
  const byScore = [...items].sort((a, b) => b.benchmarkScore - a.benchmarkScore);
  byScore.forEach((item, index) => {
    item.categoryRankByScore = index + 1;
  });

  const byValue = [...items]
    .filter((item) => item.performancePerEuro !== null)
    .sort((a, b) => (b.performancePerEuro ?? 0) - (a.performancePerEuro ?? 0));
  byValue.forEach((item, index) => {
    item.categoryRankByValue = index + 1;
  });

  return items;
}

export function isSyncDue(lastSyncedIso: string | null): boolean {
  if (!lastSyncedIso) return true;
  const last = new Date(lastSyncedIso).getTime();
  if (Number.isNaN(last)) return true;
  const diffHours = (Date.now() - last) / (1000 * 60 * 60);
  return diffHours >= SYNC_INTERVAL_HOURS;
}

export async function fetchCategoryFromFirestore(
  category: HardwareCategory,
  options?: {forceRefresh?: boolean}
): Promise<{
  components: ComponentWithStats[];
  meta: SyncMetaRecord | null;
}> {
  const storageKey = `${CATEGORY_CACHE_PREFIX}${CATEGORY_MAP[category].slug}`;
  if (!options?.forceRefresh) {
    const mem = memoryCategoryCache.get(category);
    if (mem && Date.now() - mem.ts < READ_CACHE_TTL_MS) {
      return mem.data;
    }
    const stored = readStorageCache<{components: ComponentWithStats[]; meta: SyncMetaRecord | null}>(
      storageKey
    );
    if (stored) {
      memoryCategoryCache.set(category, {ts: Date.now(), data: stored});
      return stored;
    }
  }

  const metaPath = `sync_meta/${CATEGORY_MAP[category].slug}`;
  const componentsPath = 'components';

  let meta: SyncMetaRecord | null = null;
  try {
    const metaSnap = await getDoc(doc(db, 'sync_meta', CATEGORY_MAP[category].slug));
    if (metaSnap.exists()) {
      const data = metaSnap.data();
      const sourceUrls = Array.isArray(data.sourceUrls)
        ? (data.sourceUrls as unknown[]).filter((u): u is string => typeof u === 'string' && HTTP_URL_REGEX.test(u))
        : [];
      const sourceTitles = Array.isArray(data.sourceTitles)
        ? (data.sourceTitles as unknown[]).map((t) => (typeof t === 'string' ? t : ''))
        : [];
      meta = {
        category,
        lastSyncedIso: timestampToIso(data.lastSyncedAt),
        scheduleLabel: clampString(data.scheduleLabel, 80, SYNC_SCHEDULE_LABEL),
        nextSyncLabel: clampString(data.nextSyncLabel, 80, computeNextSyncLabel()),
        itemCount: typeof data.itemCount === 'number' ? data.itemCount : 0,
        offerCount: typeof data.offerCount === 'number' ? data.offerCount : 0,
        sources: sourceUrls.map((url, idx) => ({
          url,
          title: sourceTitles[idx] || url,
        })),
        status:
          data.status === 'success' ||
          data.status === 'partial' ||
          data.status === 'failed' ||
          data.status === 'running'
            ? (data.status as SyncMetaStatus)
            : undefined,
        lastAttemptAtIso: timestampToIso(data.lastAttemptAt),
        lastSuccessAtIso: timestampToIso(data.lastSuccessAt),
        storeCount: typeof data.storeCount === 'number' ? data.storeCount : undefined,
        failedSources: Array.isArray(data.failedSources)
          ? (data.failedSources as unknown[]).filter((s): s is string => typeof s === 'string')
          : undefined,
        errorSummary: typeof data.errorSummary === 'string' ? data.errorSummary : undefined,
      };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, metaPath);
  }

  let components: ComponentWithStats[] = [];
  try {
    const q = query(
      collection(db, componentsPath),
      where('category', '==', category),
      limit(50)
    );
    const snap = await getDocs(q);
    components = snap.docs.map((docSnap) => {
      const d = docSnap.data();
      const bestTotalEur =
        typeof d.bestTotalEur === 'number' && d.bestTotalEur > 0 ? d.bestTotalEur : null;
      const bestStoreRaw = typeof d.bestStoreId === 'string' ? d.bestStoreId : '';
      const bestStoreId = STORE_IDS.includes(bestStoreRaw as StoreId)
        ? (bestStoreRaw as StoreId)
        : null;
      const benchmarkScore = typeof d.benchmarkScore === 'number' ? d.benchmarkScore : 0;
      const specs = Array.isArray(d.specs)
        ? (d.specs as unknown[]).filter((s): s is string => typeof s === 'string').slice(0, 6)
        : [];
      const updatedIso = timestampToIso(d.updatedAt);

      return {
        id: docSnap.id,
        category,
        name: clampString(d.name, 140, docSnap.id),
        brand: clampString(d.brand, 60, 'Hardware'),
        benchmarkScore,
        secondaryMetricValue: clampString(d.secondaryMetricValue, 80, '—'),
        specs,
        releaseYear: typeof d.releaseYear === 'number' ? d.releaseYear : new Date().getFullYear(),
        summary: clampString(d.summary, 320, ''),
        passmarkUrl:
          typeof d.passmarkUrl === 'string' && HTTP_URL_REGEX.test(d.passmarkUrl)
            ? d.passmarkUrl.slice(0, 500)
            : undefined,
        ean: typeof d.ean === 'string' && d.ean.trim() ? d.ean.trim().slice(0, 32) : undefined,
        gtin: typeof d.gtin === 'string' && d.gtin.trim() ? d.gtin.trim().slice(0, 32) : undefined,
        mpn: typeof d.mpn === 'string' && d.mpn.trim() ? d.mpn.trim().slice(0, 64) : undefined,
        manufacturerSku:
          typeof d.manufacturerSku === 'string' && d.manufacturerSku.trim()
            ? d.manufacturerSku.trim().slice(0, 64)
            : undefined,
        priceSource: d.priceSource ? normalizePriceSource(d.priceSource) : undefined,
        priceStats:
          d.priceStats && typeof d.priceStats === 'object'
            ? (d.priceStats as HardwareComponent['priceStats'])
            : undefined,
        offers: [],
        sortedOffers: [],
        bestOffer: null,
        lowestTotalEur: bestTotalEur,
        highestTotalEur: bestTotalEur,
        bestStoreId,
        performancePerEuro:
          bestTotalEur && bestTotalEur > 0 ? benchmarkScore / bestTotalEur : null,
        offerCount: typeof d.offerCount === 'number' ? d.offerCount : 0,
        storeCount: typeof d.storeCount === 'number' ? d.storeCount : 0,
        categoryRankByScore: 0,
        categoryRankByValue: null,
        latestCheckIso: updatedIso,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, componentsPath);
  }

  const result = {
    components: rankCategoryItems(components),
    meta,
  };
  memoryCategoryCache.set(category, {ts: Date.now(), data: result});
  writeStorageCache(storageKey, result);
  return result;
}

export async function fetchAllSyncMeta(options?: {forceRefresh?: boolean}): Promise<SyncMetaRecord[]> {
  if (!options?.forceRefresh) {
    if (memoryMetaCache && Date.now() - memoryMetaCache.ts < READ_CACHE_TTL_MS) {
      return memoryMetaCache.data;
    }
    const stored = readStorageCache<SyncMetaRecord[]>(META_CACHE_KEY);
    if (stored) {
      memoryMetaCache = {ts: Date.now(), data: stored};
      return stored;
    }
  }
  const results: SyncMetaRecord[] = [];
  for (const cat of CATEGORY_LIST) {
    const path = `sync_meta/${cat.slug}`;
    try {
      const snap = await getDoc(doc(db, 'sync_meta', cat.slug));
      if (snap.exists()) {
        const data = snap.data();
        const sourceUrls = Array.isArray(data.sourceUrls)
          ? (data.sourceUrls as unknown[]).filter((u): u is string => typeof u === 'string' && HTTP_URL_REGEX.test(u))
          : [];
        const sourceTitles = Array.isArray(data.sourceTitles)
          ? (data.sourceTitles as unknown[]).map((t) => (typeof t === 'string' ? t : ''))
          : [];
        results.push({
          category: cat.id,
          lastSyncedIso: timestampToIso(data.lastSyncedAt),
          scheduleLabel: clampString(data.scheduleLabel, 80, SYNC_SCHEDULE_LABEL),
          nextSyncLabel: clampString(data.nextSyncLabel, 80, computeNextSyncLabel()),
          itemCount: typeof data.itemCount === 'number' ? data.itemCount : 0,
          offerCount: typeof data.offerCount === 'number' ? data.offerCount : 0,
          sources: sourceUrls.map((url, idx) => ({
            url,
            title: sourceTitles[idx] || url,
          })),
        });
      } else {
        results.push({
          category: cat.id,
          lastSyncedIso: null,
          scheduleLabel: SYNC_SCHEDULE_LABEL,
          nextSyncLabel: 'Pendiente de primera sincronización',
          itemCount: 0,
          offerCount: 0,
          sources: [],
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }
  }
  memoryMetaCache = {ts: Date.now(), data: results};
  writeStorageCache(META_CACHE_KEY, results);
  return results;
}

export async function fetchComponentOffersFromFirestore(
  componentId: string,
  options?: {forceRefresh?: boolean}
): Promise<OfferWithTotal[]> {
  const storageKey = `${OFFERS_CACHE_PREFIX}${componentId}`;
  if (!options?.forceRefresh) {
    const mem = memoryOffersCache.get(componentId);
    if (mem && Date.now() - mem.ts < READ_CACHE_TTL_MS) {
      return mem.data;
    }
    const stored = readStorageCache<OfferWithTotal[]>(storageKey);
    if (stored) {
      memoryOffersCache.set(componentId, {ts: Date.now(), data: stored});
      return stored;
    }
  }
  const path = `components/${componentId}/offers`;
  try {
    const q = query(
      collection(db, 'components', componentId, 'offers'),
      where('storeId', 'in', STORE_IDS),
      limit(50)
    );
    const snap = await getDocs(q);
    const offers: OfferWithTotal[] = snap.docs
      .map((docSnap) => {
        const d = docSnap.data();
        const storeId: StoreId = isValidStoreId(d.storeId) ? d.storeId : 'pccomponentes';
        const priceEur = typeof d.priceEur === 'number' ? d.priceEur : 0;
        const nullableShipping = normalizeNullableShipping(d.shippingEur);
        const computedTotal = computeTotalPriceEur(priceEur, nullableShipping);
        // Never treat unknown shipping as 0 or display a fake total when shipping is null.
        const totalPriceEur =
          nullableShipping === null
            ? null
            : typeof d.totalPriceEur === 'number' && d.totalPriceEur >= priceEur
              ? Number(d.totalPriceEur.toFixed(2))
              : computedTotal;
        const condition: OfferCondition = d.condition === 'refurbished' ? 'refurbished' : 'new';
        const sellerType: SellerType = d.sellerType === 'marketplace' ? 'marketplace' : 'store';
        const inStockBool = typeof d.inStock === 'boolean' ? d.inStock : null;
        const availabilityStatus: AvailabilityStatus = normalizeAvailabilityStatus(
          d.availabilityStatus,
          inStockBool
        );
        const {url, originalUrl} = normalizeOfferUrl(
          safeHttpUrl(d.url, storeId, componentId)
        );
        const checkedAtIso = timestampToIso(d.checkedAtIso) ?? '';
        const lastSeenAt = timestampToIso(d.lastSeenAt) ?? undefined;
        const createdAt = timestampToIso(d.createdAt) ?? undefined;

        return {
          id: docSnap.id,
          componentId,
          storeId,
          variant: clampString(d.variant, 180, componentId),
          priceEur,
          shippingEur: nullableShipping,
          totalPriceEur,
          condition,
          sellerType,
          sellerName: clampString(d.sellerName, 120, STORES[storeId].name),
          inStock: inStockBool !== false,
          checkedAtIso,
          url,
          originalUrl: typeof d.originalUrl === 'string' ? d.originalUrl : originalUrl,
          currency: 'EUR' as const,
          availabilityStatus,
          lastSeenAt,
          createdAt,
          priceSource: normalizePriceSource(d.priceSource),
          affiliateNetwork: d.affiliateNetwork,
          affiliateUrl: typeof d.affiliateUrl === 'string' ? d.affiliateUrl : undefined,
        };
      })
      .filter((o) => isValidPriceEur(o.priceEur));

    const sorted = offers.sort(compareOffersByKnownTotal);
    memoryOffersCache.set(componentId, {ts: Date.now(), data: sorted});
    writeStorageCache(storageKey, sorted);
    return sorted;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export const CRON_SERVICE_ACTOR_ID = 'cron-service';

function mapSyncLogDoc(docSnap: {id: string; data: () => Record<string, unknown>}): SyncLogRecord {
  const d = docSnap.data();
  const createdByUid = typeof d.createdByUid === 'string' ? d.createdByUid : undefined;
  const trigger: SyncTrigger =
    d.trigger === 'scheduled' || d.trigger === 'import'
      ? d.trigger
      : createdByUid === CRON_SERVICE_ACTOR_ID
        ? 'scheduled'
        : 'manual';
  const rawStatus = d.status;
  const status: 'ok' | 'partial' | 'error' =
    rawStatus === 'partial'
      ? 'partial'
      : rawStatus === 'error' || rawStatus === 'failed'
        ? 'error'
        : 'ok';
  const fallbackCat: HardwareCategory =
    Array.isArray(d.categories) && d.categories.length > 0
      ? (d.categories[0] as HardwareCategory)
      : 'CPU';
  const actorType: SyncActorType =
    d.actorType === 'service_account' || d.actorType === 'admin_user'
      ? d.actorType
      : createdByUid === CRON_SERVICE_ACTOR_ID || trigger === 'scheduled'
        ? 'service_account'
        : 'admin_user';
  const actorLabel =
    typeof d.actorLabel === 'string' && d.actorLabel.trim()
      ? d.actorLabel.trim().slice(0, 80)
      : actorType === 'service_account'
        ? CRON_SERVICE_ACTOR_ID
        : undefined;
  return {
    id: docSnap.id,
    category: (d.category as HardwareCategory) || fallbackCat,
    itemsSynced:
      typeof d.itemsSynced === 'number'
        ? d.itemsSynced
        : typeof d.componentsProcessed === 'number'
          ? d.componentsProcessed
          : 0,
    offersSynced:
      typeof d.offersSynced === 'number'
        ? d.offersSynced
        : typeof d.offersProcessed === 'number'
          ? d.offersProcessed
          : 0,
    trigger,
    status,
    message: clampString(d.message ?? d.errorSummary, 240, ''),
    createdAtIso: timestampToIso(d.createdAt),
    createdByUid,
    actorType,
    actorLabel,
    runId: typeof d.runId === 'string' ? d.runId : undefined,
    startedAtIso: timestampToIso(d.startedAt) ?? undefined,
    finishedAtIso: timestampToIso(d.finishedAt) ?? undefined,
    categories: Array.isArray(d.categories) ? (d.categories as HardwareCategory[]) : undefined,
    componentsProcessed:
      typeof d.componentsProcessed === 'number' ? d.componentsProcessed : undefined,
    offersProcessed: typeof d.offersProcessed === 'number' ? d.offersProcessed : undefined,
    offersCreated: typeof d.offersCreated === 'number' ? d.offersCreated : undefined,
    offersUpdated: typeof d.offersUpdated === 'number' ? d.offersUpdated : undefined,
    offersUnchanged: typeof d.offersUnchanged === 'number' ? d.offersUnchanged : undefined,
    offersMarkedStale: typeof d.offersMarkedStale === 'number' ? d.offersMarkedStale : undefined,
    failedSources: Array.isArray(d.failedSources) ? (d.failedSources as string[]) : undefined,
    errorSummary: typeof d.errorSummary === 'string' ? d.errorSummary : undefined,
    durationMs: typeof d.durationMs === 'number' ? d.durationMs : undefined,
  };
}

/**
 * Fetches both the signed-in admin's logs and automated cron-service logs using two bounded
 * queries that strictly satisfy firestore.rules (`existing().createdByUid is string`) without
 * weakening security rules or assigning cron runs to a fake Firebase Auth UID.
 */
export async function fetchSyncLogs(uid: string): Promise<SyncLogRecord[]> {
  const path = 'sync_logs';
  try {
    const adminQuery = query(
      collection(db, path),
      where('createdByUid', '==', uid),
      limit(15)
    );
    const shouldQueryCron = uid !== CRON_SERVICE_ACTOR_ID;
    const [adminSnap, cronSnap] = await Promise.all([
      getDocs(adminQuery),
      shouldQueryCron
        ? getDocs(
            query(
              collection(db, path),
              where('createdByUid', '==', CRON_SERVICE_ACTOR_ID),
              limit(15)
            )
          )
        : Promise.resolve(null),
    ]);

    const byId = new Map<string, SyncLogRecord>();
    for (const docSnap of adminSnap.docs) {
      byId.set(docSnap.id, mapSyncLogDoc(docSnap));
    }
    if (cronSnap) {
      for (const docSnap of cronSnap.docs) {
        if (!byId.has(docSnap.id)) {
          byId.set(docSnap.id, mapSyncLogDoc(docSnap));
        }
      }
    }

    return [...byId.values()]
      .sort((a, b) => compareIsoTimestampsDesc(a.createdAtIso, b.createdAtIso))
      .slice(0, 15);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function saveCategorySyncToFirestore(params: {
  category: HardwareCategory;
  components: HardwareComponent[];
  sources: GroundedSource[];
  trigger: SyncTrigger;
  uid: string;
  message?: string;
}): Promise<{itemsSaved: number; offersSaved: number}> {
  const {category, sources, trigger, uid} = params;
  const boundedComponents = params.components.slice(0, 50);
  const nowIso = new Date().toISOString();

  // Group Firestore operations into batches of <= 350 writes
  const MAX_OPS_PER_BATCH = 350;
  let batch = writeBatch(db);
  let opCount = 0;
  let totalOffers = 0;
  const categoryStores = new Set<StoreId>();

  const commitIfFull = async (force = false) => {
    if (opCount === 0) return;
    if (force || opCount >= MAX_OPS_PER_BATCH) {
      try {
        await batch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `components (${category})`);
      }
      batch = writeBatch(db);
      opCount = 0;
    }
  };

  for (const rawComp of boundedComponents) {
    const compId = buildCanonicalComponentId(category, rawComp.id, rawComp.name);
    const normalizedOffers: FirestoreStoreOfferDoc[] = (rawComp.offers ?? [])
      .slice(0, 50)
      .map((offer) =>
        normalizeOfferDoc(
          {
            componentId: compId,
            storeId: offer.storeId,
            variant: offer.variant || rawComp.name,
            sellerName: offer.sellerName || STORES[offer.storeId]?.name || offer.storeId,
            sellerType: offer.sellerType,
            condition: offer.condition,
            priceEur: offer.priceEur,
            shippingEur:
              offer.shippingEur !== undefined && offer.shippingEur !== null
                ? offer.shippingEur
                : null,
            inStock: typeof offer.inStock === 'boolean' ? offer.inStock : null,
            availabilityStatus: offer.availabilityStatus,
            checkedAtIso: offer.checkedAtIso || nowIso,
            priceSource: offer.priceSource,
            url: safeHttpUrl(offer.url, offer.storeId, `${rawComp.name} ${offer.variant ?? ''}`),
            originalUrl: offer.originalUrl,
            createdAt: offer.createdAt,
            affiliateNetwork: offer.affiliateNetwork,
            affiliateUrl: offer.affiliateUrl,
          },
          {
            nowIso,
            updatedByUid: uid,
            defaultSellerName: STORES[offer.storeId]?.name,
            fallbackVariant: rawComp.name,
          }
        )
      )
      .filter((o): o is FirestoreStoreOfferDoc => o !== null);

    const summary = computeComponentPriceSummary(normalizedOffers, nowIso);
    for (const offer of normalizedOffers) {
      if (isOfferEligibleForSummary(offer)) {
        categoryStores.add(offer.storeId);
      }
    }

    const benchmarkScore = Math.max(1, Math.min(500000, Math.round(rawComp.benchmarkScore || 1)));
    const releaseYear = Math.max(
      2000,
      Math.min(2035, Math.round(rawComp.releaseYear || new Date().getFullYear()))
    );
    const specs = (rawComp.specs ?? [])
      .filter((s) => typeof s === 'string' && s.trim().length > 0)
      .map((s) => s.trim().slice(0, 120))
      .slice(0, 6);

    const componentPayload: Record<string, unknown> = {
      componentId: compId,
      category,
      name: clampString(rawComp.name, 140, compId) || compId,
      brand: clampString(rawComp.brand, 60, 'Hardware') || 'Hardware',
      benchmarkScore,
      secondaryMetricValue: clampString(rawComp.secondaryMetricValue, 80, '—') || '—',
      specs,
      releaseYear,
      summary: clampString(rawComp.summary, 320, ''),
      // Absent prices are stored as null — never fabricated as 0.
      bestPriceEur: summary.bestPriceEur,
      bestShippingEur: summary.bestShippingEur,
      bestTotalEur: summary.bestTotalEur,
      bestStoreId: summary.bestStoreId,
      offerCount: summary.offerCount,
      storeCount: summary.storeCount,
      updatedAt: serverTimestamp(),
      updatedByUid: uid,
    };
    if (rawComp.passmarkUrl) componentPayload.passmarkUrl = rawComp.passmarkUrl.slice(0, 500);
    if (rawComp.priceSource) componentPayload.priceSource = normalizePriceSource(rawComp.priceSource);
    if (rawComp.ean) componentPayload.ean = rawComp.ean.slice(0, 32);
    if (rawComp.gtin) componentPayload.gtin = rawComp.gtin.slice(0, 32);
    if (rawComp.mpn) componentPayload.mpn = rawComp.mpn.slice(0, 64);
    if (rawComp.manufacturerSku) {
      componentPayload.manufacturerSku = rawComp.manufacturerSku.slice(0, 64);
    }

    // merge: true preserves future fields (ean, gtin, mpn, affiliate data, etc.)
    batch.set(doc(db, 'components', compId), componentPayload, {merge: true});
    opCount++;

    const existingOffersById = new Map<string, Record<string, unknown>>();
    if (normalizedOffers.length > 0) {
      try {
        const existingSnap = await getDocs(
          query(collection(db, 'components', compId, 'offers'), where('storeId', 'in', STORE_IDS), limit(50))
        );
        for (const docSnap of existingSnap.docs) {
          existingOffersById.set(docSnap.id, docSnap.data());
        }
      } catch {
        // Proceed conservatively (if component does not exist yet, offers will be created cleanly)
      }
    }

    for (const offer of normalizedOffers) {
      const existingData = existingOffersById.get(offer.offerId);
      const isExisting = existingData !== undefined;
      const offerPayload: Record<string, unknown> = {
        componentId: compId,
        offerId: offer.offerId,
        storeId: isExisting && isValidStoreId(existingData.storeId) ? existingData.storeId : offer.storeId,
        variant: offer.variant,
        priceEur: offer.priceEur,
        shippingEur: offer.shippingEur,
        totalPriceEur: offer.totalPriceEur,
        currency: offer.currency,
        condition: offer.condition,
        sellerType: offer.sellerType,
        sellerName: offer.sellerName,
        inStock: offer.inStock,
        availabilityStatus: offer.availabilityStatus,
        lastSeenAt:
          isExisting &&
          offer.availabilityStatus !== 'confirmed_in_stock' &&
          offer.availabilityStatus !== 'confirmed_out_of_stock'
            ? (timestampToIso(existingData.lastSeenAt) ?? offer.lastSeenAt)
            : offer.lastSeenAt,
        priceSource: offer.priceSource,
        url: offer.url,
        originalUrl: offer.originalUrl,
        checkedAtIso: offer.checkedAtIso,
        updatedAt: serverTimestamp(),
        updatedByUid: uid,
      };
      // Write createdAt ONLY on genuinely new offers; never overwrite or invent on existing docs.
      if (!isExisting) {
        offerPayload.createdAt = serverTimestamp();
      }
      if (offer.affiliateNetwork) {
        offerPayload.affiliateNetwork = offer.affiliateNetwork;
      }
      if (offer.affiliateUrl) {
        offerPayload.affiliateUrl = offer.affiliateUrl;
      }

      batch.set(doc(db, 'components', compId, 'offers', offer.offerId), offerPayload, {merge: true});
      opCount++;
      totalOffers++;
      await commitIfFull();
    }

    await commitIfFull();
  }

  await commitIfFull(true);

  const boundedSources = sources
    .filter((s) => HTTP_URL_REGEX.test(s.url))
    .slice(0, 10);
  const metaStatus: SyncMetaStatus = boundedComponents.length > 0 ? 'success' : 'partial';

  const metaDoc = buildSyncMetaDoc({
    category,
    status: metaStatus,
    lastAttemptAtIso: nowIso,
    scheduleLabel: SYNC_SCHEDULE_LABEL,
    nextSyncLabel: computeNextSyncLabel(),
    itemCount: boundedComponents.length,
    offerCount: Math.min(1000, totalOffers),
    storeCount: categoryStores.size,
    sourceUrls: boundedSources.map((s) => s.url),
    sourceTitles: boundedSources.map((s) => clampString(s.title, 160, s.url)),
    failedSources: [],
    errorSummary: '',
    updatedByUid: uid,
  });

  const metaBatch = writeBatch(db);
  metaBatch.set(
    doc(db, 'sync_meta', CATEGORY_MAP[category].slug),
    {
      ...metaDoc,
      lastAttemptAt: serverTimestamp(),
      ...(metaStatus === 'success' ? {lastSuccessAt: serverTimestamp()} : {}),
      lastSyncedAt: serverTimestamp(),
    },
    {merge: true}
  );

  const logId = sanitizeId(`log-${CATEGORY_MAP[category].slug}-${Date.now()}`, 'log');
  const logDoc = buildSyncRunLogDoc({
    runId: logId,
    startedAtIso: nowIso,
    finishedAtIso: nowIso,
    status: metaStatus,
    categories: [category],
    componentsProcessed: boundedComponents.length,
    offersProcessed: totalOffers,
    offersCreated: totalOffers,
    offersUpdated: 0,
    offersUnchanged: 0,
    offersMarkedStale: 0,
    failedSources: [],
    errorSummary: '',
    createdByUid: uid,
    actorType: 'admin_user',
    actorLabel: 'admin-ui',
    trigger,
    legacyCategory: category,
    legacyMessage:
      params.message ?? `Sincronizados ${boundedComponents.length} modelos y ${totalOffers} ofertas.`,
  });

  metaBatch.set(doc(db, 'sync_logs', logId), {
    ...logDoc,
    createdAt: serverTimestamp(),
  });

  try {
    await metaBatch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `sync_meta/${CATEGORY_MAP[category].slug}`);
  }

  invalidateCatalogCache(category);
  return {itemsSaved: boundedComponents.length, offersSaved: totalOffers};
}

export async function saveComponentOffersToFirestore(params: {
  component: ComponentWithStats;
  offers: StoreOffer[];
  benchmarkScore: number | null;
  secondaryMetricValue: string | null;
  uid: string;
}): Promise<OfferWithTotal[]> {
  const {component, uid} = params;
  const nowIso = new Date().toISOString();

  const normalizedDocs: FirestoreStoreOfferDoc[] = params.offers
    .slice(0, 50)
    .map((offer) =>
      normalizeOfferDoc(
        {
          componentId: component.id,
          storeId: offer.storeId,
          variant: offer.variant || component.name,
          sellerName: offer.sellerName || STORES[offer.storeId]?.name || offer.storeId,
          sellerType: offer.sellerType,
          condition: offer.condition,
          priceEur: offer.priceEur,
          shippingEur:
            offer.shippingEur !== undefined && offer.shippingEur !== null
              ? offer.shippingEur
              : null,
          inStock: typeof offer.inStock === 'boolean' ? offer.inStock : null,
          availabilityStatus: offer.availabilityStatus,
          checkedAtIso: offer.checkedAtIso || nowIso,
          priceSource: offer.priceSource,
          url: safeHttpUrl(offer.url, offer.storeId, `${component.name} ${offer.variant ?? ''}`),
          originalUrl: offer.originalUrl,
          createdAt: offer.createdAt,
          affiliateNetwork: offer.affiliateNetwork,
          affiliateUrl: offer.affiliateUrl,
        },
        {
          nowIso,
          updatedByUid: uid,
          defaultSellerName: STORES[offer.storeId]?.name,
          fallbackVariant: component.name,
        }
      )
    )
    .filter((o): o is FirestoreStoreOfferDoc => o !== null);

  const summary = computeComponentPriceSummary(normalizedDocs, nowIso);
  const nextScore =
    params.benchmarkScore !== null && params.benchmarkScore > 0
      ? Math.min(500000, Math.round(params.benchmarkScore))
      : component.benchmarkScore;
  const nextSecondary =
    params.secondaryMetricValue && params.secondaryMetricValue.trim()
      ? params.secondaryMetricValue.trim().slice(0, 80)
      : component.secondaryMetricValue;

  const batch = writeBatch(db);
  batch.set(
    doc(db, 'components', component.id),
    {
      componentId: component.id,
      benchmarkScore: nextScore,
      secondaryMetricValue: nextSecondary,
      bestPriceEur: summary.bestPriceEur,
      bestShippingEur: summary.bestShippingEur,
      bestTotalEur: summary.bestTotalEur,
      bestStoreId: summary.bestStoreId,
      offerCount: summary.offerCount,
      storeCount: summary.storeCount,
      updatedAt: serverTimestamp(),
      updatedByUid: uid,
    },
    {merge: true}
  );

  const existingOffersById = new Map<string, Record<string, unknown>>();
  if (normalizedDocs.length > 0) {
    try {
      const existingSnap = await getDocs(
        query(collection(db, 'components', component.id, 'offers'), where('storeId', 'in', STORE_IDS), limit(50))
      );
      for (const docSnap of existingSnap.docs) {
        existingOffersById.set(docSnap.id, docSnap.data());
      }
    } catch {
      // Conservative fallback
    }
  }

  for (const offer of normalizedDocs) {
    const existingData = existingOffersById.get(offer.offerId);
    const isExisting = existingData !== undefined;
    const offerPayload: Record<string, unknown> = {
      componentId: component.id,
      offerId: offer.offerId,
      storeId: isExisting && isValidStoreId(existingData.storeId) ? existingData.storeId : offer.storeId,
      variant: offer.variant,
      priceEur: offer.priceEur,
      shippingEur: offer.shippingEur,
      totalPriceEur: offer.totalPriceEur,
      currency: offer.currency,
      condition: offer.condition,
      sellerType: offer.sellerType,
      sellerName: offer.sellerName,
      inStock: offer.inStock,
      availabilityStatus: offer.availabilityStatus,
      lastSeenAt:
        isExisting &&
        offer.availabilityStatus !== 'confirmed_in_stock' &&
        offer.availabilityStatus !== 'confirmed_out_of_stock'
          ? (timestampToIso(existingData.lastSeenAt) ?? offer.lastSeenAt)
          : offer.lastSeenAt,
      priceSource: offer.priceSource,
      url: offer.url,
      originalUrl: offer.originalUrl,
      checkedAtIso: offer.checkedAtIso,
      updatedAt: serverTimestamp(),
      updatedByUid: uid,
    };
    if (!isExisting) {
      offerPayload.createdAt = serverTimestamp();
    }
    if (offer.affiliateNetwork) offerPayload.affiliateNetwork = offer.affiliateNetwork;
    if (offer.affiliateUrl) offerPayload.affiliateUrl = offer.affiliateUrl;
    batch.set(doc(db, 'components', component.id, 'offers', offer.offerId), offerPayload, {
      merge: true,
    });
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `components/${component.id}/offers`);
  }

  invalidateCatalogCache(component.category, component.id);

  return normalizedDocs
    .map((offer): OfferWithTotal => ({
      id: offer.offerId,
      componentId: offer.componentId,
      storeId: offer.storeId,
      variant: offer.variant,
      priceEur: offer.priceEur,
      shippingEur: offer.shippingEur,
      totalPriceEur: offer.totalPriceEur,
      condition: offer.condition,
      sellerType: offer.sellerType,
      sellerName: offer.sellerName,
      inStock: offer.inStock !== false,
      checkedAtIso: offer.checkedAtIso,
      url: offer.url,
      originalUrl: offer.originalUrl,
      currency: offer.currency,
      availabilityStatus: offer.availabilityStatus,
      lastSeenAt: offer.lastSeenAt,
      createdAt: offer.createdAt,
      priceSource: offer.priceSource,
      affiliateNetwork: offer.affiliateNetwork,
      affiliateUrl: offer.affiliateUrl,
    }))
    .sort(compareOffersByKnownTotal);
}

// ============================================================
// Phase 2B — Additional Reusable Persistence Operations
// ============================================================

export async function fetchComponentFromFirestore(
  componentId: string
): Promise<FirestoreComponentDoc | null> {
  const path = `components/${componentId}`;
  try {
    const snap = await getDoc(doc(db, 'components', componentId));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      componentId: typeof d.componentId === 'string' ? d.componentId : snap.id,
      category: d.category as HardwareCategory,
      name: clampString(d.name, 140, snap.id),
      brand: clampString(d.brand, 60, 'Hardware'),
      benchmarkScore: typeof d.benchmarkScore === 'number' ? d.benchmarkScore : 0,
      secondaryMetricValue: clampString(d.secondaryMetricValue, 80, '—'),
      specs: Array.isArray(d.specs) ? (d.specs as string[]) : [],
      releaseYear: typeof d.releaseYear === 'number' ? d.releaseYear : new Date().getFullYear(),
      summary: clampString(d.summary, 320, ''),
      bestPriceEur: typeof d.bestPriceEur === 'number' ? d.bestPriceEur : null,
      bestShippingEur: typeof d.bestShippingEur === 'number' ? d.bestShippingEur : null,
      bestTotalEur: typeof d.bestTotalEur === 'number' ? d.bestTotalEur : null,
      bestStoreId: isValidStoreId(d.bestStoreId) ? d.bestStoreId : '',
      offerCount: typeof d.offerCount === 'number' ? d.offerCount : 0,
      storeCount: typeof d.storeCount === 'number' ? d.storeCount : 0,
      updatedAt: timestampToIso(d.updatedAt) ?? '',
      updatedByUid: typeof d.updatedByUid === 'string' ? d.updatedByUid : '',
      ean: typeof d.ean === 'string' ? d.ean : undefined,
      gtin: typeof d.gtin === 'string' ? d.gtin : undefined,
      mpn: typeof d.mpn === 'string' ? d.mpn : undefined,
      manufacturerSku: typeof d.manufacturerSku === 'string' ? d.manufacturerSku : undefined,
      passmarkUrl: typeof d.passmarkUrl === 'string' ? d.passmarkUrl : undefined,
      priceSource: d.priceSource ? normalizePriceSource(d.priceSource) : undefined,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveComponentToFirestore(
  componentId: string,
  payload: Partial<FirestoreComponentDoc> & Pick<FirestoreComponentDoc, 'category' | 'name'>,
  uid: string
): Promise<void> {
  const path = `components/${componentId}`;
  const docData: Record<string, unknown> = {
    componentId,
    category: payload.category,
    name: clampString(payload.name, 140, componentId),
    updatedAt: serverTimestamp(),
    updatedByUid: uid,
  };
  const optionalKeys: Array<keyof FirestoreComponentDoc> = [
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
    'ean',
    'gtin',
    'mpn',
    'manufacturerSku',
  ];
  for (const key of optionalKeys) {
    if (payload[key] !== undefined) {
      docData[key] = payload[key];
    }
  }
  try {
    await setDoc(doc(db, 'components', componentId), docData, {merge: true});
    invalidateCatalogCache(payload.category, componentId);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function upsertComponentOfferToFirestore(
  componentId: string,
  offer: FirestoreStoreOfferDoc,
  uid: string
): Promise<string> {
  const nowIso = new Date().toISOString();
  const normalizedIncoming = normalizeOfferDoc(
    {
      ...offer,
      componentId,
      createdAt: undefined,
    },
    {
      nowIso,
      updatedByUid: uid,
      preserveMissingCreatedAt: true,
    }
  );
  if (!normalizedIncoming) {
    throw new Error('Oferta inválida: revisa storeId y priceEur antes de guardar.');
  }

  const offerId = normalizedIncoming.offerId;
  const path = `components/${componentId}/offers/${offerId}`;
  const offerRef = doc(db, 'components', componentId, 'offers', offerId);
  try {
    const existingSnap = await getDoc(offerRef);
    const isExisting = existingSnap.exists();
    const existingData = isExisting ? existingSnap.data() : null;

    if (isExisting && existingData) {
      const prevNormalized = normalizeOfferDoc(
        {
          componentId,
          offerId,
          storeId: isValidStoreId(existingData.storeId) ? existingData.storeId : normalizedIncoming.storeId,
          variant: typeof existingData.variant === 'string' ? existingData.variant : normalizedIncoming.variant,
          sellerName: typeof existingData.sellerName === 'string' ? existingData.sellerName : normalizedIncoming.sellerName,
          sellerType: existingData.sellerType === 'marketplace' ? 'marketplace' : 'store',
          condition: existingData.condition === 'refurbished' ? 'refurbished' : 'new',
          priceEur: typeof existingData.priceEur === 'number' ? existingData.priceEur : normalizedIncoming.priceEur,
          shippingEur: normalizeNullableShipping(existingData.shippingEur),
          inStock: typeof existingData.inStock === 'boolean' ? existingData.inStock : null,
          availabilityStatus: existingData.availabilityStatus,
          checkedAtIso: timestampToIso(existingData.checkedAtIso) ?? normalizedIncoming.checkedAtIso,
          priceSource: existingData.priceSource,
          url: typeof existingData.url === 'string' ? existingData.url : normalizedIncoming.url,
          originalUrl: typeof existingData.originalUrl === 'string' ? existingData.originalUrl : undefined,
          createdAt: timestampToIso(existingData.createdAt) ?? undefined,
          affiliateNetwork: existingData.affiliateNetwork,
          affiliateUrl: typeof existingData.affiliateUrl === 'string' ? existingData.affiliateUrl : undefined,
        },
        {nowIso, updatedByUid: uid, preserveMissingCreatedAt: true}
      );

      const prevLastSeen = timestampToIso(existingData.lastSeenAt);
      const nextChecked = normalizedIncoming.checkedAtIso;
      const isConfirmed =
        normalizedIncoming.availabilityStatus === 'confirmed_in_stock' ||
        normalizedIncoming.availabilityStatus === 'confirmed_out_of_stock';
      const nextLastSeen =
        isConfirmed && (!prevLastSeen || Date.parse(nextChecked) >= Date.parse(prevLastSeen))
          ? nextChecked
          : (prevLastSeen ?? normalizedIncoming.lastSeenAt);

      if (
        prevNormalized &&
        !isOfferContentChanged(prevNormalized, normalizedIncoming) &&
        prevLastSeen === nextLastSeen
      ) {
        return offerId;
      }

      // Strictly omit createdAt and preserve immutable storeId + affiliate fields on update.
      const updatePayload: Record<string, unknown> = {
        componentId,
        offerId,
        storeId: isValidStoreId(existingData.storeId) ? existingData.storeId : normalizedIncoming.storeId,
        variant: normalizedIncoming.variant,
        priceEur: normalizedIncoming.priceEur,
        shippingEur: normalizedIncoming.shippingEur,
        totalPriceEur: normalizedIncoming.totalPriceEur,
        currency: normalizedIncoming.currency,
        condition: normalizedIncoming.condition,
        sellerType: normalizedIncoming.sellerType,
        sellerName: normalizedIncoming.sellerName,
        inStock: normalizedIncoming.inStock,
        availabilityStatus: normalizedIncoming.availabilityStatus,
        lastSeenAt: nextLastSeen,
        priceSource: normalizedIncoming.priceSource,
        url: normalizedIncoming.url,
        originalUrl: normalizedIncoming.originalUrl,
        checkedAtIso: normalizedIncoming.checkedAtIso,
        updatedAt: serverTimestamp(),
        updatedByUid: uid,
      };
      const affiliateNetwork = normalizedIncoming.affiliateNetwork ?? existingData.affiliateNetwork;
      const affiliateUrl = normalizedIncoming.affiliateUrl ?? existingData.affiliateUrl;
      if (affiliateNetwork) updatePayload.affiliateNetwork = affiliateNetwork;
      if (affiliateUrl) updatePayload.affiliateUrl = affiliateUrl;

      await setDoc(offerRef, updatePayload, {merge: true});
      invalidateCatalogCache(undefined, componentId);
      return offerId;
    }

    const createPayload: Record<string, unknown> = {
      componentId,
      offerId,
      storeId: normalizedIncoming.storeId,
      variant: normalizedIncoming.variant,
      priceEur: normalizedIncoming.priceEur,
      shippingEur: normalizedIncoming.shippingEur,
      totalPriceEur: normalizedIncoming.totalPriceEur,
      currency: normalizedIncoming.currency,
      condition: normalizedIncoming.condition,
      sellerType: normalizedIncoming.sellerType,
      sellerName: normalizedIncoming.sellerName,
      inStock: normalizedIncoming.inStock,
      availabilityStatus: normalizedIncoming.availabilityStatus,
      lastSeenAt: normalizedIncoming.lastSeenAt,
      priceSource: normalizedIncoming.priceSource,
      url: normalizedIncoming.url,
      originalUrl: normalizedIncoming.originalUrl,
      checkedAtIso: normalizedIncoming.checkedAtIso,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedByUid: uid,
    };
    if (normalizedIncoming.affiliateNetwork) {
      createPayload.affiliateNetwork = normalizedIncoming.affiliateNetwork;
    }
    if (normalizedIncoming.affiliateUrl) {
      createPayload.affiliateUrl = normalizedIncoming.affiliateUrl;
    }

    await setDoc(offerRef, createPayload, {merge: true});
    invalidateCatalogCache(undefined, componentId);
    return offerId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function savePriceHistoryPointIfChanged(params: {
  componentId: string;
  offers: FirestoreStoreOfferDoc[];
  dateKey?: string;
  sourceCoverage?: number;
  capturedAtIso?: string;
}): Promise<{written: boolean; point: PriceHistoryDoc | null}> {
  const capturedAtIso = normalizeIsoTimestamp(params.capturedAtIso) ?? new Date().toISOString();
  const dateKey = params.dateKey ?? buildUtcDateKey(capturedAtIso);
  if (!dateKey || !isValidDateKey(dateKey)) {
    return {written: false, point: null};
  }
  const summary = computeComponentPriceSummary(params.offers, capturedAtIso);
  const candidate = buildDailyPriceHistoryPoint({
    summary,
    dateKey,
    sourceCoverage: params.sourceCoverage ?? summary.storeCount,
    capturedAtIso,
  });
  if (!candidate) {
    return {written: false, point: null};
  }

  const histPath = `components/${params.componentId}/price_history/${dateKey}`;
  try {
    const existingSnap = await getDoc(
      doc(db, 'components', params.componentId, 'price_history', dateKey)
    );
    if (existingSnap.exists()) {
      // Historical price points are strictly immutable once created.
      return {written: false, point: existingSnap.data() as PriceHistoryDoc};
    }
    await setDoc(
      doc(db, 'components', params.componentId, 'price_history', dateKey),
      {
        ...candidate,
        capturedAt: serverTimestamp(),
      }
    );
    return {written: true, point: candidate};
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, histPath);
  }
}

export async function updateSyncMetaStateToFirestore(params: {
  meta: FirestoreSyncMetaDoc;
}): Promise<void> {
  const slug = CATEGORY_MAP[params.meta.category].slug;
  const path = `sync_meta/${slug}`;
  const attemptIso = normalizeIsoTimestamp(params.meta.lastAttemptAt);
  const successIso = normalizeIsoTimestamp(params.meta.lastSuccessAt);
  try {
    await setDoc(
      doc(db, 'sync_meta', slug),
      {
        ...params.meta,
        lastAttemptAt: attemptIso ? Timestamp.fromDate(new Date(attemptIso)) : serverTimestamp(),
        lastSuccessAt: successIso ? Timestamp.fromDate(new Date(successIso)) : null,
        errorSummary: sanitizeSecretFreeText(params.meta.errorSummary, 240),
        lastSyncedAt: serverTimestamp(),
      },
      {merge: true}
    );
    invalidateCatalogCache(params.meta.category);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function saveSyncRunLogToFirestore(log: FirestoreSyncLogDoc): Promise<void> {
  const logId = sanitizeId(log.runId || `run-${Date.now()}`, 'run');
  const path = `sync_logs/${logId}`;
  try {
    await setDoc(doc(db, 'sync_logs', logId), {
      ...log,
      actorType: 'admin_user',
      errorSummary: sanitizeSecretFreeText(log.errorSummary, 240),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function mergeAndSaveComponentOffersLocally(params: {
  componentId: string;
  existingOffers: FirestoreStoreOfferDoc[];
  incomingOffers: FirestoreStoreOfferDoc[];
  failedStoreIds: StoreId[];
  nowIso: string;
  uid: string;
}): Promise<{
  summary: ReturnType<typeof computeComponentPriceSummary>;
  mergeResult: ReturnType<typeof mergeOffersWithPrevious>;
}> {
  const mergeResult = mergeOffersWithPrevious({
    existingOffers: params.existingOffers,
    incomingOffers: params.incomingOffers,
    failedStoreIds: params.failedStoreIds,
    nowIso: params.nowIso,
    updatedByUid: params.uid,
  });
  const summary = computeComponentPriceSummary(mergeResult.mergedOffers, params.nowIso);
  return {summary, mergeResult};
}

export async function fetchPriceHistoryFromFirestore(
  componentId: string,
  options?: {maxPoints?: number; forceRefresh?: boolean}
): Promise<PriceHistoryDoc[]> {
  const storageKey = `${HISTORY_CACHE_PREFIX}${componentId}`;
  if (!options?.forceRefresh) {
    const mem = memoryHistoryCache.get(componentId);
    if (mem && Date.now() - mem.ts < READ_CACHE_TTL_MS) {
      return mem.data;
    }
    const stored = readStorageCache<PriceHistoryDoc[]>(storageKey);
    if (stored) {
      memoryHistoryCache.set(componentId, {ts: Date.now(), data: stored});
      return stored;
    }
  }

  const boundedLimit = Math.max(1, Math.min(180, options?.maxPoints ?? 120));
  const path = `components/${componentId}/price_history`;
  try {
    const q = query(
      collection(db, 'components', componentId, 'price_history'),
      limit(boundedLimit)
    );
    const snap = await getDocs(q);
    const points: PriceHistoryDoc[] = [];
    for (const docSnap of snap.docs) {
      const d = docSnap.data();
      const dateKey =
        typeof d.date === 'string' && isValidDateKey(d.date)
          ? d.date
          : isValidDateKey(docSnap.id)
            ? docSnap.id
            : null;
      const minPriceEur =
        typeof d.minPriceEur === 'number' && isValidPriceEur(d.minPriceEur) ? d.minPriceEur : null;
      if (!dateKey || minPriceEur === null) {
        continue;
      }
      const bestTotalEur =
        typeof d.bestTotalEur === 'number' && isValidPriceEur(d.bestTotalEur)
          ? d.bestTotalEur
          : null;
      const medianPriceEur =
        typeof d.medianPriceEur === 'number' && isValidPriceEur(d.medianPriceEur)
          ? d.medianPriceEur
          : null;
      const meanPriceEur =
        typeof d.meanPriceEur === 'number' && isValidPriceEur(d.meanPriceEur)
          ? d.meanPriceEur
          : null;
      const bestStoreId: StoreId | '' = isValidStoreId(d.bestStoreId) ? d.bestStoreId : '';
      const capturedAt = timestampToIso(d.capturedAt) ?? `${dateKey}T00:00:00.000Z`;

      points.push({
        date: dateKey,
        currency: 'EUR',
        minPriceEur,
        medianPriceEur,
        meanPriceEur,
        bestTotalEur,
        bestStoreId,
        sampleCount: typeof d.sampleCount === 'number' && d.sampleCount >= 0 ? d.sampleCount : 0,
        offerCount: typeof d.offerCount === 'number' && d.offerCount >= 0 ? d.offerCount : 0,
        storeCount: typeof d.storeCount === 'number' && d.storeCount >= 0 ? d.storeCount : 0,
        shippingKnownCount:
          typeof d.shippingKnownCount === 'number' && d.shippingKnownCount >= 0
            ? d.shippingKnownCount
            : 0,
        sourceCoverage:
          typeof d.sourceCoverage === 'number' && d.sourceCoverage >= 0 ? d.sourceCoverage : 0,
        capturedAt,
      });
    }

    const sorted = points.sort((a, b) => a.date.localeCompare(b.date));
    memoryHistoryCache.set(componentId, {ts: Date.now(), data: sorted});
    writeStorageCache(storageKey, sorted);
    return sorted;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function checkFirestoreAdminMarker(uid: string): Promise<boolean> {
  try {
    const snap = await getDoc(doc(db, 'admins', uid));
    return snap.exists();
  } catch {
    return false;
  }
}

export {CANONICAL_STORE_IDS};
