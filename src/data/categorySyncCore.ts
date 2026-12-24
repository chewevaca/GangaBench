import {
  AvailabilityStatus,
  FirestoreStoreOfferDoc,
  GroundedSource,
  HardwareCategory,
  HardwareComponent,
  StoreId,
  SyncMetaStatus,
  SyncTrigger,
} from '../types/hardware';
import {
  buildCanonicalComponentId,
  buildSyncMetaDoc,
  buildSyncRunLogDoc,
  computeComponentPriceSummary,
  deduplicateIncomingOffers,
  isOfferContentChanged,
  isOfferEligibleForSummary,
  isValidStoreId,
  normalizeIsoTimestamp,
  normalizeNullableShipping,
  normalizeOfferDoc,
  normalizePriceSource,
} from './catalogModel';
import {buildStoreSearchUrl, CATEGORY_MAP, STORES} from './stores';

// Pure TypeScript category sync planner/executor — zero React, DOM, Vite, or Firebase SDK imports.

export const SYNC_SCHEDULE_LABEL = '1 vez al día (cada 24 horas)';
export const SYNC_INTERVAL_HOURS = 24;

const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]+$/;
const HTTP_URL_REGEX = /^https?:\/\//i;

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

function extractSafeErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return String(error);
}

export interface CategorySyncBatchOp {
  type: 'component' | 'offer';
  path: string;
  componentId: string;
  offerId?: string;
  data: Record<string, unknown>;
  merge: true;
}

export interface CategorySyncAdapter {
  serverTimestamp: () => unknown;
  getComponentExists: (componentId: string) => Promise<boolean>;
  getExistingOffers: (componentId: string) => Promise<Map<string, Record<string, unknown>>>;
  commitDataBatch: (ops: CategorySyncBatchOp[], batchIndex: number) => Promise<void>;
  commitMetaBatch: (params: {
    metaSlug: string;
    metaData: Record<string, unknown>;
    logId: string;
    logData: Record<string, unknown>;
  }) => Promise<void>;
  onComplete?: (category: HardwareCategory) => void;
}

export interface CategorySyncWriteResult {
  itemsSaved: number;
  offersSaved: number;
  offersProcessed: number;
  offersCreated: number;
  offersUpdated: number;
  offersUnchanged: number;
  duplicatesRemoved: number;
  committedBatches: number;
}

function mapExistingOfferForDiff(
  componentId: string,
  offerId: string,
  existingData: Record<string, unknown>,
  fallback: FirestoreStoreOfferDoc,
  nowIso: string,
  uid: string
): FirestoreStoreOfferDoc | null {
  return normalizeOfferDoc(
    {
      componentId,
      offerId,
      storeId: isValidStoreId(existingData.storeId) ? existingData.storeId : fallback.storeId,
      variant: typeof existingData.variant === 'string' ? existingData.variant : fallback.variant,
      sellerName:
        typeof existingData.sellerName === 'string' ? existingData.sellerName : fallback.sellerName,
      sellerType: existingData.sellerType === 'marketplace' ? 'marketplace' : 'store',
      condition: existingData.condition === 'refurbished' ? 'refurbished' : 'new',
      priceEur:
        typeof existingData.priceEur === 'number' ? existingData.priceEur : fallback.priceEur,
      shippingEur: normalizeNullableShipping(existingData.shippingEur),
      inStock: typeof existingData.inStock === 'boolean' ? existingData.inStock : null,
      availabilityStatus: existingData.availabilityStatus as AvailabilityStatus | undefined,
      checkedAtIso: normalizeIsoTimestamp(existingData.checkedAtIso) ?? fallback.checkedAtIso,
      priceSource: existingData.priceSource as FirestoreStoreOfferDoc['priceSource'] | undefined,
      url: typeof existingData.url === 'string' ? existingData.url : fallback.url,
      originalUrl:
        typeof existingData.originalUrl === 'string' ? existingData.originalUrl : undefined,
      createdAt: normalizeIsoTimestamp(existingData.createdAt) ?? undefined,
      affiliateNetwork: existingData.affiliateNetwork as
        | FirestoreStoreOfferDoc['affiliateNetwork']
        | undefined,
      affiliateUrl:
        typeof existingData.affiliateUrl === 'string' ? existingData.affiliateUrl : undefined,
    },
    {nowIso, updatedByUid: uid, preserveMissingCreatedAt: true}
  );
}

/**
 * Core deterministic persistence logic for category sync/import (PR-M02).
 * Accepts an adapter so offline tests can verify every guarantee without touching real Firestore.
 */
export async function saveCategorySyncWithAdapter(
  params: {
    category: HardwareCategory;
    components: HardwareComponent[];
    sources: GroundedSource[];
    trigger: SyncTrigger;
    uid: string;
    message?: string;
    maxOpsPerBatch?: number;
  },
  adapter: CategorySyncAdapter
): Promise<CategorySyncWriteResult> {
  const {category, sources, trigger, uid} = params;
  const nowIso = new Date().toISOString();
  const MAX_OPS_PER_BATCH = Math.max(1, Math.min(350, params.maxOpsPerBatch ?? 350));

  // Deduplicate components deterministically by canonical ID (max 50)
  const uniqueComponents = new Map<string, {compId: string; rawComp: HardwareComponent}>();
  for (const rawComp of params.components) {
    const compId = buildCanonicalComponentId(category, rawComp.id, rawComp.name);
    if (!uniqueComponents.has(compId)) {
      uniqueComponents.set(compId, {compId, rawComp});
      if (uniqueComponents.size >= 50) break;
    }
  }
  const boundedComponents = [...uniqueComponents.values()];

  let pendingOps: CategorySyncBatchOp[] = [];
  let pendingComponentWrites = 0;
  let pendingOfferWrites = 0;
  let committedBatches = 0;
  let committedComponentWrites = 0;
  let committedOfferWrites = 0;

  let offersProcessed = 0;
  let offersCreated = 0;
  let offersUpdated = 0;
  let offersUnchanged = 0;
  let duplicatesRemoved = 0;
  const categoryStores = new Set<StoreId>();

  const commitIfFull = async (force = false) => {
    if (pendingOps.length === 0) return;
    if (!force && pendingOps.length < MAX_OPS_PER_BATCH) return;

    const batchIndex = committedBatches + 1;
    const opsToCommit = pendingOps;
    const compCountInBatch = pendingComponentWrites;
    const offerCountInBatch = pendingOfferWrites;
    pendingOps = [];
    pendingComponentWrites = 0;
    pendingOfferWrites = 0;

    try {
      await adapter.commitDataBatch(opsToCommit, batchIndex);
      committedBatches++;
      committedComponentWrites += compCountInBatch;
      committedOfferWrites += offerCountInBatch;
    } catch (error) {
      const detail = extractSafeErrorMessage(error);
      throw new Error(
        `Fallo en el lote de datos #${batchIndex} de ${category} (${committedComponentWrites} componentes y ${committedOfferWrites} ofertas ya confirmados previamente). sync_meta y sync_logs NO se actualizaron y la categoría NO se marca como completada. Reintentar es seguro e idempotente. Detalle: ${detail}`
      );
    }
  };

  for (const {compId, rawComp} of boundedComponents) {
    const rawNormalizedOffers: FirestoreStoreOfferDoc[] = (rawComp.offers ?? [])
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
            preserveMissingCreatedAt: true,
          }
        )
      )
      .filter((o): o is FirestoreStoreOfferDoc => o !== null);

    // PR-M02 (A): Deterministic offer deduplication before preparing Firestore writes
    const dedupResult = deduplicateIncomingOffers(rawNormalizedOffers);
    const dedupedOffers = dedupResult.offers;
    duplicatesRemoved += dedupResult.report.duplicatesRemoved;
    offersProcessed += dedupedOffers.length;

    let existingOffersById = new Map<string, Record<string, unknown>>();
    let componentExists = false;

    if (dedupedOffers.length > 0) {
      // PR-M02 (B): Never swallow read errors as an empty subcollection
      try {
        existingOffersById = await adapter.getExistingOffers(compId);
      } catch (error) {
        const detail = extractSafeErrorMessage(error);
        throw new Error(
          `No se pudieron leer las ofertas existentes de ${compId}; se aborta la sincronización para evitar sobrescribir createdAt o corromper datos (${committedComponentWrites} componentes y ${committedOfferWrites} ofertas ya confirmados). Detalle: ${detail}`
        );
      }
      for (const offer of dedupedOffers) {
        if (isOfferEligibleForSummary(offer)) {
          categoryStores.add(offer.storeId);
        }
      }
    } else {
      // PR-M02 (C): Verify whether component already exists so empty offers never erase saved summaries
      try {
        componentExists = await adapter.getComponentExists(compId);
      } catch (error) {
        const detail = extractSafeErrorMessage(error);
        throw new Error(
          `No se pudo comprobar si el componente ${compId} ya existe en Firestore; se aborta la sincronización para no sobrescribir su resumen de precios (${committedComponentWrites} componentes ya confirmados). Detalle: ${detail}`
        );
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
      updatedAt: adapter.serverTimestamp(),
      updatedByUid: uid,
    };

    if (dedupedOffers.length > 0) {
      const summary = computeComponentPriceSummary(dedupedOffers, nowIso);
      componentPayload.bestPriceEur = summary.bestPriceEur;
      componentPayload.bestShippingEur = summary.bestShippingEur;
      componentPayload.bestTotalEur = summary.bestTotalEur;
      componentPayload.bestStoreId = summary.bestStoreId;
      componentPayload.offerCount = summary.offerCount;
      componentPayload.storeCount = summary.storeCount;
    } else if (!componentExists) {
      // Genuinely new component without offers: write nullable/zero defaults allowed by model & rules.
      componentPayload.bestPriceEur = null;
      componentPayload.bestShippingEur = null;
      componentPayload.bestTotalEur = null;
      componentPayload.bestStoreId = '';
      componentPayload.offerCount = 0;
      componentPayload.storeCount = 0;
    }
    // Existing component with 0 incoming offers: omit summary fields so merge:true preserves prior values.

    if (rawComp.passmarkUrl) componentPayload.passmarkUrl = rawComp.passmarkUrl.slice(0, 500);
    if (rawComp.priceSource) componentPayload.priceSource = normalizePriceSource(rawComp.priceSource);
    if (rawComp.ean) componentPayload.ean = rawComp.ean.slice(0, 32);
    if (rawComp.gtin) componentPayload.gtin = rawComp.gtin.slice(0, 32);
    if (rawComp.mpn) componentPayload.mpn = rawComp.mpn.slice(0, 64);
    if (rawComp.manufacturerSku) {
      componentPayload.manufacturerSku = rawComp.manufacturerSku.slice(0, 64);
    }

    pendingOps.push({
      type: 'component',
      path: `components/${compId}`,
      componentId: compId,
      data: componentPayload,
      merge: true,
    });
    pendingComponentWrites++;

    for (const offer of dedupedOffers) {
      const existingData = existingOffersById.get(offer.offerId);
      const isExisting = existingData !== undefined;

      if (isExisting && existingData) {
        const prevLastSeen = normalizeIsoTimestamp(existingData.lastSeenAt);
        const isConfirmed =
          offer.availabilityStatus === 'confirmed_in_stock' ||
          offer.availabilityStatus === 'confirmed_out_of_stock';
        const nextLastSeen = isConfirmed
          ? offer.lastSeenAt
          : (prevLastSeen ?? offer.lastSeenAt);

        const prevNormalized = mapExistingOfferForDiff(
          compId,
          offer.offerId,
          existingData,
          offer,
          nowIso,
          uid
        );

        if (
          prevNormalized &&
          !isOfferContentChanged(prevNormalized, offer) &&
          prevLastSeen === nextLastSeen
        ) {
          offersUnchanged++;
          continue;
        }

        // Update existing offer: NEVER include createdAt and preserve immutable storeId.
        const offerPayload: Record<string, unknown> = {
          componentId: compId,
          offerId: offer.offerId,
          storeId: isValidStoreId(existingData.storeId) ? existingData.storeId : offer.storeId,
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
          lastSeenAt: nextLastSeen,
          priceSource: offer.priceSource,
          url: offer.url,
          originalUrl: offer.originalUrl,
          checkedAtIso: offer.checkedAtIso,
          updatedAt: adapter.serverTimestamp(),
          updatedByUid: uid,
        };
        if (offer.affiliateNetwork) {
          offerPayload.affiliateNetwork = offer.affiliateNetwork;
        }
        if (offer.affiliateUrl) {
          offerPayload.affiliateUrl = offer.affiliateUrl;
        }

        pendingOps.push({
          type: 'offer',
          path: `components/${compId}/offers/${offer.offerId}`,
          componentId: compId,
          offerId: offer.offerId,
          data: offerPayload,
          merge: true,
        });
        pendingOfferWrites++;
        offersUpdated++;
        await commitIfFull();
        continue;
      }

      // Genuinely new offer: set createdAt once.
      const createOfferPayload: Record<string, unknown> = {
        componentId: compId,
        offerId: offer.offerId,
        storeId: offer.storeId,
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
        lastSeenAt: offer.lastSeenAt,
        priceSource: offer.priceSource,
        url: offer.url,
        originalUrl: offer.originalUrl,
        checkedAtIso: offer.checkedAtIso,
        createdAt: adapter.serverTimestamp(),
        updatedAt: adapter.serverTimestamp(),
        updatedByUid: uid,
      };
      if (offer.affiliateNetwork) {
        createOfferPayload.affiliateNetwork = offer.affiliateNetwork;
      }
      if (offer.affiliateUrl) {
        createOfferPayload.affiliateUrl = offer.affiliateUrl;
      }

      pendingOps.push({
        type: 'offer',
        path: `components/${compId}/offers/${offer.offerId}`,
        componentId: compId,
        offerId: offer.offerId,
        data: createOfferPayload,
        merge: true,
      });
      pendingOfferWrites++;
      offersCreated++;
      await commitIfFull();
    }

    await commitIfFull();
  }

  await commitIfFull(true);

  const boundedSources = sources
    .filter((s) => HTTP_URL_REGEX.test(s.url))
    .slice(0, 10);
  const metaStatus: SyncMetaStatus = boundedComponents.length > 0 ? 'success' : 'partial';
  const metaSlug = CATEGORY_MAP[category].slug;

  const metaDoc = buildSyncMetaDoc({
    category,
    status: metaStatus,
    lastAttemptAtIso: nowIso,
    scheduleLabel: SYNC_SCHEDULE_LABEL,
    nextSyncLabel: computeNextSyncLabel(),
    itemCount: boundedComponents.length,
    offerCount: Math.min(1000, offersProcessed),
    storeCount: categoryStores.size,
    sourceUrls: boundedSources.map((s) => s.url),
    sourceTitles: boundedSources.map((s) => clampString(s.title, 160, s.url)),
    failedSources: [],
    errorSummary: '',
    updatedByUid: uid,
  });

  const logId = sanitizeId(`log-${metaSlug}-${Date.now()}`, 'log');
  const logDoc = buildSyncRunLogDoc({
    runId: logId,
    startedAtIso: nowIso,
    finishedAtIso: nowIso,
    status: metaStatus,
    categories: [category],
    componentsProcessed: boundedComponents.length,
    offersProcessed,
    offersCreated,
    offersUpdated,
    offersUnchanged,
    offersMarkedStale: 0,
    failedSources: [],
    errorSummary: '',
    createdByUid: uid,
    actorType: 'admin_user',
    actorLabel: 'admin-ui',
    trigger,
    legacyCategory: category,
    legacyMessage:
      params.message ??
      `Sincronizados ${boundedComponents.length} modelos (${offersCreated} ofertas creadas, ${offersUpdated} actualizadas, ${offersUnchanged} sin cambios).`,
  });

  try {
    await adapter.commitMetaBatch({
      metaSlug,
      metaData: {
        ...metaDoc,
        lastAttemptAt: adapter.serverTimestamp(),
        ...(metaStatus === 'success' ? {lastSuccessAt: adapter.serverTimestamp()} : {}),
        lastSyncedAt: adapter.serverTimestamp(),
      },
      logId,
      logData: {
        ...logDoc,
        createdAt: adapter.serverTimestamp(),
      },
    });
  } catch (error) {
    const detail = extractSafeErrorMessage(error);
    throw new Error(
      `Los lotes de datos (${committedComponentWrites} componentes y ${committedOfferWrites} ofertas) se escribieron, pero falló el registro final sync_meta/${metaSlug} y sync_logs/${logId}. La categoría NO se marca como completada; reintentar es seguro e idempotente. Detalle: ${detail}`
    );
  }

  adapter.onComplete?.(category);
  return {
    itemsSaved: boundedComponents.length,
    offersSaved: offersCreated + offersUpdated,
    offersProcessed,
    offersCreated,
    offersUpdated,
    offersUnchanged,
    duplicatesRemoved,
    committedBatches,
  };
}
