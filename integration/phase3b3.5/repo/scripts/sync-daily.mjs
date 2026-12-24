#!/usr/bin/env node
/**
 * Tarea diaria automatizada (sin abrir navegador ni móvil).
 * Ejecuta POST ${APP_URL}/api/cron/sync-daily con Bearer CRON_SECRET.
 * Si FIREBASE_SERVICE_ACCOUNT_JSON está definido en Secrets,
 * persiste en Firestore vía REST API con OAuth2 JWT compartiendo la misma lógica pura
 * de src/data/catalogModel.ts (soportado nativamente en Node 22 strip-types).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  ALLOWED_CATEGORIES,
  CANONICAL_STORE_IDS,
  SYNC_META_SLUGS,
  COMPONENT_ID_PREFIXES,
  COMPONENT_PATCH_FIELDS,
  OFFER_PATCH_FIELDS,
  SYNC_META_PATCH_FIELDS,
  PRICE_HISTORY_PATCH_FIELDS,
  DEFAULT_STALE_THRESHOLD_MS,
  normalizeSlugPart,
  stableHashHex,
  sanitizeSecretFreeText,
  buildCanonicalComponentId,
  normalizeOfferUrl,
  buildStableOfferId,
  detectOfferCollisions,
  computeTotalPriceEur,
  normalizeNullableShipping,
  normalizeOfferDoc,
  mergeOffersWithPrevious,
  isOfferEligibleForSummary,
  computeComponentPriceSummary,
  buildUtcDateKey,
  buildDailyPriceHistoryPoint,
  shouldWritePriceHistoryPoint,
  buildSyncMetaDoc,
  buildSyncRunLogDoc,
  isValidStoreId,
  isValidDateKey,
  normalizeIsoTimestamp,
  SYNC_ACTOR_TYPES,
} from '../src/data/catalogModel.ts';

export {
  ALLOWED_CATEGORIES,
  CANONICAL_STORE_IDS,
  SYNC_META_SLUGS,
  COMPONENT_ID_PREFIXES,
  COMPONENT_PATCH_FIELDS,
  OFFER_PATCH_FIELDS,
  SYNC_META_PATCH_FIELDS,
  PRICE_HISTORY_PATCH_FIELDS,
  normalizeSlugPart,
  stableHashHex,
  sanitizeSecretFreeText,
  normalizeOfferUrl,
  buildStableOfferId,
};

const SAFE_DOC_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const DEFAULT_UPDATED_BY = 'cron-service';

// Firestore sync_logs PATCH fields strictly matching isValidRunSyncLog in firestore.rules
const FIRESTORE_RUN_SYNC_LOG_FIELDS = [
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
  'message',
];

function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function getServiceAccountAccessToken(sa, fetchImpl = fetch) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({alg: 'RS256', typ: 'JWT'}));
  const payload = base64Url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    })
  );
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  const signature = base64Url(signer.sign(sa.private_key));
  const assertion = `${header}.${payload}.${signature}`;

  const tokenRes = await fetchImpl('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  if (!tokenRes.ok) {
    throw new Error(`No se pudo obtener token OAuth2 de Firestore (${tokenRes.status}).`);
  }
  const tokenData = await tokenRes.json();
  return tokenData.access_token;
}

export function toFirestoreValue(val) {
  if (val === null || val === undefined) return {nullValue: null};
  if (typeof val === 'boolean') return {booleanValue: val};
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return {nullValue: null};
    return Number.isInteger(val) ? {integerValue: String(val)} : {doubleValue: val};
  }
  if (Array.isArray(val)) {
    return {arrayValue: {values: val.map(toFirestoreValue)}};
  }
  if (typeof val === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return {mapValue: {fields}};
  }
  return {stringValue: String(val)};
}

export function fromFirestoreValue(val) {
  if (!val || typeof val !== 'object') return null;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('timestampValue' in val) return normalizeIsoTimestamp(val.timestampValue);
  if ('stringValue' in val) return String(val.stringValue);
  if ('arrayValue' in val) {
    const arr = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return arr.map(fromFirestoreValue);
  }
  if ('mapValue' in val) {
    const out = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFirestoreValue(v);
    }
    return out;
  }
  return null;
}

export function fromFirestoreDoc(doc) {
  if (!doc || !doc.fields) return null;
  const out = {};
  for (const [k, v] of Object.entries(doc.fields)) {
    out[k] = fromFirestoreValue(v);
  }
  if (typeof doc.name === 'string') {
    out._docId = doc.name.split('/').pop();
  }
  return out;
}

export function slugify(str) {
  return normalizeSlugPart(str, '', 64);
}

export function getSyncMetaSlug(category) {
  const slug = SYNC_META_SLUGS[category];
  if (!slug) {
    throw new Error(`Categoría no válida para sync_meta: ${String(category)}`);
  }
  return slug;
}

export function buildComponentId(category, item) {
  if (!COMPONENT_ID_PREFIXES[category]) {
    throw new Error(`Categoría no válida para ID de componente: ${String(category)}`);
  }
  return buildCanonicalComponentId(category, item?.id, item?.name);
}

function assertValidDocId(docId, label = 'docId') {
  if (typeof docId !== 'string' || !SAFE_DOC_ID_REGEX.test(docId)) {
    throw new Error(`Identificador inválido para ${label}: "${sanitizeSecretFreeText(String(docId), 80)}"`);
  }
  return docId;
}

export function resolveFirebaseConfig(cfg) {
  const projectId = typeof cfg?.projectId === 'string' ? cfg.projectId.trim() : '';
  const firestoreDatabaseId =
    typeof cfg?.firestoreDatabaseId === 'string' ? cfg.firestoreDatabaseId.trim() : '';

  if (!projectId) {
    throw new Error(
      'Configuración de Firestore inválida: falta "projectId" en firebase-applet-config.json.'
    );
  }
  if (!firestoreDatabaseId) {
    throw new Error(
      'Configuración de Firestore inválida: falta "firestoreDatabaseId" en firebase-applet-config.json. No se permite fallback a (default).'
    );
  }
  if (firestoreDatabaseId === '(default)') {
    throw new Error(
      'Configuración de Firestore no permitida: este proyecto requiere la base personalizada y no (default).'
    );
  }
  return {projectId, firestoreDatabaseId};
}

export function loadFirebaseConfig(cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json')) {
  let raw;
  try {
    raw = fs.readFileSync(cfgPath, 'utf8');
  } catch (err) {
    throw new Error(
      `No se pudo leer firebase-applet-config.json en ${cfgPath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(
      `firebase-applet-config.json no contiene JSON válido: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  return resolveFirebaseConfig(parsed);
}

export function buildFirestoreBaseUrl(cfg) {
  const {projectId, firestoreDatabaseId} = resolveFirebaseConfig(cfg);
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(firestoreDatabaseId)}/documents`;
}

export function buildFirestorePatchUrl(baseUrl, collectionPath, docId, fieldPaths, options = {}) {
  assertValidDocId(docId, collectionPath);
  const params = new URLSearchParams();
  for (const field of fieldPaths) {
    params.append('updateMask.fieldPaths', field);
  }
  if (typeof options?.currentDocumentExists === 'boolean') {
    params.append('currentDocument.exists', options.currentDocumentExists ? 'true' : 'false');
  }
  return `${baseUrl}/${collectionPath}/${encodeURIComponent(docId)}?${params.toString()}`;
}

function buildAllowedFirestoreFields(rawMap, allowedFields, timestampFields = new Set()) {
  const allowedSet = new Set(allowedFields);
  const fields = {};
  for (const [key, value] of Object.entries(rawMap)) {
    if (!allowedSet.has(key) || value === undefined) continue;
    if (timestampFields.has(key) && value !== null) {
      const normalizedIso = normalizeIsoTimestamp(value);
      if (!normalizedIso) {
        throw new Error(`Timestamp inválido para campo "${key}": no se admite conversión silenciosa a fecha actual.`);
      }
      fields[key] = {timestampValue: normalizedIso};
    } else {
      fields[key] = toFirestoreValue(value);
    }
  }
  return {fields, fieldPaths: Object.keys(fields)};
}

export function buildComponentPatchPayload(category, item, optionsOrIso = new Date().toISOString()) {
  const opts = typeof optionsOrIso === 'string' ? {nowIso: optionsOrIso} : optionsOrIso || {};
  const nowIso = opts.nowIso || new Date().toISOString();
  const updatedByUid = opts.updatedByUid || DEFAULT_UPDATED_BY;
  const compId = buildComponentId(category, item);
  const isExisting = Boolean(opts.existingComponent);
  const summary = opts.summary || null;

  const rawMap = {
    componentId: compId,
    category,
    name: String(item.name || compId).trim().slice(0, 140),
    benchmarkScore: Math.max(1, Math.min(500000, Math.round(Number(item.benchmarkScore || 1)))),
    updatedAt: nowIso,
    updatedByUid,
  };

  if (typeof item.brand === 'string' && item.brand.trim()) {
    rawMap.brand = item.brand.trim().slice(0, 60);
  } else if (!isExisting) {
    rawMap.brand = 'Hardware';
  }
  if (typeof item.secondaryMetricValue === 'string' && item.secondaryMetricValue.trim()) {
    rawMap.secondaryMetricValue = item.secondaryMetricValue.trim().slice(0, 80);
  } else if (!isExisting) {
    rawMap.secondaryMetricValue = '—';
  }
  if (Array.isArray(item.specs) && item.specs.length > 0) {
    rawMap.specs = item.specs
      .filter((s) => typeof s === 'string' && s.trim())
      .map((s) => s.trim().slice(0, 120))
      .slice(0, 6);
  } else if (!isExisting) {
    rawMap.specs = [];
  }
  const parsedYear = Number(item.releaseYear);
  if (Number.isInteger(parsedYear) && parsedYear >= 2000 && parsedYear <= 2035) {
    rawMap.releaseYear = parsedYear;
  } else if (!isExisting) {
    rawMap.releaseYear = new Date(nowIso).getUTCFullYear();
  }
  if (typeof item.summary === 'string' && item.summary.trim()) {
    rawMap.summary = item.summary.trim().slice(0, 320);
  } else if (!isExisting) {
    rawMap.summary = '';
  }
  if (typeof item.passmarkUrl === 'string' && /^https?:\/\//i.test(item.passmarkUrl.trim())) {
    rawMap.passmarkUrl = item.passmarkUrl.trim().slice(0, 500);
  }
  if (item.priceSource === 'direct_html' || item.priceSource === 'search_index' || item.priceSource === 'affiliate_feed' || item.priceSource === 'manual_import') {
    rawMap.priceSource = item.priceSource;
  }

  const effectiveSummary = summary ?? (() => {
    const rawOffers = Array.isArray(item.offers) ? item.offers : [];
    const normalizedOffers = rawOffers
      .map((o) =>
        normalizeOfferDoc(
          {
            componentId: compId,
            ...o,
            shippingEur: o?.shippingEur === undefined ? null : o.shippingEur,
          },
          {nowIso, updatedByUid, fallbackVariant: item.name}
        )
      )
      .filter(Boolean);
    return computeComponentPriceSummary(normalizedOffers, nowIso);
  })();

  if (effectiveSummary.offerCount > 0 && effectiveSummary.bestPriceEur !== null) {
    rawMap.bestPriceEur = effectiveSummary.bestPriceEur;
    rawMap.bestShippingEur = effectiveSummary.bestShippingEur;
    rawMap.bestTotalEur = effectiveSummary.bestTotalEur;
    rawMap.bestStoreId = effectiveSummary.bestStoreId;
    rawMap.offerCount = effectiveSummary.offerCount;
    rawMap.storeCount = effectiveSummary.storeCount;
    rawMap.priceStats = {
      medianPriceEur: effectiveSummary.medianPriceEur,
      meanPriceEur: effectiveSummary.meanPriceEur,
      lowestTotalEur: effectiveSummary.bestTotalEur,
      sampleCount: effectiveSummary.offerCount,
      discardedCount: effectiveSummary.discardedCount,
      confidence: effectiveSummary.confidence,
      checkedAtIso: effectiveSummary.checkedAtIso,
    };
  } else {
    const legacyPrice = Number(item.lowestPriceEur);
    if (Number.isFinite(legacyPrice) && legacyPrice > 0) {
      const legacyShipping = normalizeNullableShipping(item.shippingEur);
      const legacyTotal = computeTotalPriceEur(legacyPrice, legacyShipping);
      const legacyStoreId = isValidStoreId(item.storeId) ? item.storeId : '';
      rawMap.bestPriceEur = Number(legacyPrice.toFixed(2));
      rawMap.bestShippingEur = legacyShipping;
      rawMap.bestTotalEur = legacyTotal;
      rawMap.bestStoreId = legacyStoreId;
      rawMap.offerCount = 1;
      rawMap.storeCount = legacyStoreId ? 1 : 0;
    } else if (!isExisting) {
      // New component without valid offers: represent absence cleanly as null (never fake 0)
      rawMap.bestPriceEur = null;
      rawMap.bestShippingEur = null;
      rawMap.bestTotalEur = null;
      rawMap.bestStoreId = '';
      rawMap.offerCount = 0;
      rawMap.storeCount = 0;
    }
    // Existing component with 0 eligible offers: omit price summary fields so existing valid prices are preserved!
  }

  return buildAllowedFirestoreFields(rawMap, COMPONENT_PATCH_FIELDS, new Set(['updatedAt']));
}

export function buildOfferPatchPayload(offer, isNewOffer = false) {
  const allowed = isNewOffer ? [...OFFER_PATCH_FIELDS, 'createdAt'] : [...OFFER_PATCH_FIELDS];
  const rawMap = {
    componentId: offer.componentId,
    offerId: offer.offerId,
    storeId: offer.storeId,
    variant: offer.variant,
    sellerName: offer.sellerName,
    sellerType: offer.sellerType,
    condition: offer.condition,
    priceEur: offer.priceEur,
    shippingEur: offer.shippingEur,
    totalPriceEur: offer.totalPriceEur,
    currency: offer.currency || 'EUR',
    inStock: offer.inStock,
    availabilityStatus: offer.availabilityStatus,
    lastSeenAt: offer.lastSeenAt,
    checkedAtIso: offer.checkedAtIso,
    priceSource: offer.priceSource,
    url: offer.url,
    originalUrl: offer.originalUrl,
    updatedAt: offer.updatedAt,
    updatedByUid: offer.updatedByUid,
  };
  if (isNewOffer && offer.createdAt) {
    rawMap.createdAt = offer.createdAt;
  }
  return buildAllowedFirestoreFields(rawMap, allowed, new Set(['updatedAt', 'createdAt']));
}

export function buildPriceHistoryPatchPayload(point) {
  return buildAllowedFirestoreFields(point, PRICE_HISTORY_PATCH_FIELDS, new Set(['capturedAt']));
}

export function buildSyncMetaPatchPayload(entryOrMeta, nowIso = new Date().toISOString()) {
  const isMetaDoc =
    typeof entryOrMeta?.status === 'string' &&
    ['success', 'partial', 'failed', 'running'].includes(entryOrMeta.status) &&
    typeof entryOrMeta?.lastAttemptAt === 'string';

  const meta = isMetaDoc
    ? entryOrMeta
    : buildSyncMetaDoc({
        category: entryOrMeta.category,
        status: Array.isArray(entryOrMeta.failedSources) && entryOrMeta.failedSources.length > 0 ? 'partial' : 'success',
        lastAttemptAtIso: nowIso,
        previousLastSuccessAtIso: entryOrMeta.previousLastSuccessAt ?? null,
        scheduleLabel: '1 vez al día (cada 24 horas)',
        nextSyncLabel: 'Próxima automática: en 24 horas',
        itemCount: Array.isArray(entryOrMeta.components) ? entryOrMeta.components.length : 0,
        offerCount: Array.isArray(entryOrMeta.components)
          ? entryOrMeta.components.reduce((acc, c) => acc + (Array.isArray(c?.offers) ? c.offers.length : 0), 0)
          : 0,
        storeCount: new Set(
          (entryOrMeta.components || []).flatMap((c) =>
            (Array.isArray(c?.offers) ? c.offers : [])
              .map((o) => o?.storeId)
              .filter((id) => isValidStoreId(id))
          )
        ).size,
        sourceUrls: Array.isArray(entryOrMeta.sources) ? entryOrMeta.sources.map((s) => s.url) : [],
        sourceTitles: Array.isArray(entryOrMeta.sources) ? entryOrMeta.sources.map((s) => s.title) : [],
        failedSources: Array.isArray(entryOrMeta.failedSources) ? entryOrMeta.failedSources : [],
        errorSummary: entryOrMeta.error || '',
        updatedByUid: DEFAULT_UPDATED_BY,
      });

  const tsFields = new Set(['lastAttemptAt', 'lastSyncedAt']);
  if (meta.lastSuccessAt !== null) tsFields.add('lastSuccessAt');
  return buildAllowedFirestoreFields(meta, SYNC_META_PATCH_FIELDS, tsFields);
}

export function buildSyncLogPatchPayload(syncLog) {
  const safeMap = {
    runId: syncLog.runId,
    startedAt: syncLog.startedAt,
    finishedAt: syncLog.finishedAt,
    status: syncLog.status,
    categories: syncLog.categories,
    componentsProcessed: syncLog.componentsProcessed,
    offersProcessed: syncLog.offersProcessed,
    offersCreated: syncLog.offersCreated,
    offersUpdated: syncLog.offersUpdated,
    offersUnchanged: syncLog.offersUnchanged,
    offersMarkedStale: syncLog.offersMarkedStale,
    failedSources: syncLog.failedSources,
    errorSummary: sanitizeSecretFreeText(syncLog.errorSummary || '', 240),
    durationMs: syncLog.durationMs,
    createdAt: syncLog.createdAt,
    createdByUid: syncLog.createdByUid,
  };
  const actorType = SYNC_ACTOR_TYPES.includes(syncLog.actorType)
    ? syncLog.actorType
    : syncLog.createdByUid === DEFAULT_UPDATED_BY
      ? 'service_account'
      : 'admin_user';
  safeMap.actorType = actorType;
  if (syncLog.actorLabel) {
    safeMap.actorLabel = sanitizeSecretFreeText(syncLog.actorLabel, 80);
  }
  if (syncLog.message) {
    safeMap.message = sanitizeSecretFreeText(syncLog.message, 240);
  }
  return buildAllowedFirestoreFields(safeMap, FIRESTORE_RUN_SYNC_LOG_FIELDS, new Set(['createdAt']));
}

/**
 * Single pure operation planner shared by BOTH simulatePipelineFromFixtures()
 * and writeResultsToFirestore(). Produces identical logical operations in both modes.
 */
export function planSyncOperations({
  results = [],
  previousState = {},
  startedAtIso = new Date().toISOString(),
  finishedAtIso = null,
  runId = null,
  updatedByUid = DEFAULT_UPDATED_BY,
  staleThresholdMs = DEFAULT_STALE_THRESHOLD_MS,
} = {}) {
  const normalizedStartIso = normalizeIsoTimestamp(startedAtIso);
  if (!normalizedStartIso) {
    throw new Error('startedAtIso inválido en planSyncOperations: se requiere una fecha ISO-8601 válida.');
  }
  const normalizedFinishedIso = finishedAtIso ? normalizeIsoTimestamp(finishedAtIso) : null;
  if (finishedAtIso && !normalizedFinishedIso) {
    throw new Error('finishedAtIso inválido en planSyncOperations: se requiere una fecha ISO-8601 válida.');
  }
  startedAtIso = normalizedStartIso;
  const dateKey = buildUtcDateKey(startedAtIso);
  if (!dateKey) {
    throw new Error('No se pudo derivar dateKey (YYYY-MM-DD) desde startedAtIso.');
  }
  const resolvedRunId = normalizeSlugPart(
    runId || `sync-${dateKey}-${stableHashHex(startedAtIso)}`,
    'sync-run',
    80
  );
  const prevComponents = previousState?.components || {};
  const prevOffersByComp = previousState?.offers || {};
  const prevHistoryByComp = previousState?.priceHistory || {};
  const prevMetaBySlug = previousState?.syncMeta || {};

  const componentPatches = [];
  const offerPatches = [];
  const offerCollisions = [];
  const priceHistoryWrites = [];
  const priceHistorySkipped = [];
  const syncMetaPatches = [];
  const allFailedSources = [];
  const processedCategories = [];
  const errorMessages = [];
  const skippedOperations = [];

  let offersCreated = 0;
  let offersUpdated = 0;
  let offersUnchanged = 0;
  let offersMarkedStale = 0;
  let hasSuccessCategory = false;
  let hasPartialCategory = false;
  let hasFailedCategory = false;

  for (const entry of Array.isArray(results) ? results : []) {
    if (!ALLOWED_CATEGORIES.includes(entry?.category)) {
      skippedOperations.push({type: 'category', reason: 'invalid_category', value: String(entry?.category ?? '')});
      continue;
    }

    const category = entry.category;
    processedCategories.push(category);
    const metaSlug = getSyncMetaSlug(category);
    const catFailedSources = Array.isArray(entry.failedSources)
      ? [...new Set(entry.failedSources.map((s) => sanitizeSecretFreeText(s, 60)).filter(Boolean))]
      : [];
    const catFailedStoreIds = catFailedSources.filter((s) => isValidStoreId(s));
    const hasCheckedStores = Array.isArray(entry.checkedStores);
    const catCheckedStores = hasCheckedStores
      ? entry.checkedStores.filter((s) => isValidStoreId(s))
      : undefined;

    for (const s of catFailedSources) allFailedSources.push(`${metaSlug}:${s}`);

    const prevSuccess = prevMetaBySlug[metaSlug]?.lastSuccessAt ?? null;
    const rawSources = Array.isArray(entry.sources) ? entry.sources : [];
    const sourceUrls = rawSources.map((s) => s?.url).filter((u) => typeof u === 'string');
    const sourceTitles = rawSources.map((s) => s?.title || s?.url || '').filter(Boolean);

    if (entry.status !== 'ok') {
      hasFailedCategory = true;
      const errMsg = sanitizeSecretFreeText(entry.error || `Fallo en ${category}`, 240);
      errorMessages.push(errMsg);
      const failedMetaDoc = buildSyncMetaDoc({
        category,
        status: 'failed',
        lastAttemptAtIso: startedAtIso,
        previousLastSuccessAtIso: prevSuccess,
        scheduleLabel: '1 vez al día (cada 24 horas)',
        nextSyncLabel: 'Próxima automática: en 24 horas',
        itemCount: 0,
        offerCount: 0,
        storeCount: 0,
        sourceUrls,
        sourceTitles,
        failedSources: catFailedSources,
        errorSummary: errMsg,
        updatedByUid,
      });
      const builtFailedMeta = buildSyncMetaPatchPayload(failedMetaDoc, startedAtIso);
      syncMetaPatches.push({docId: metaSlug, category, ...failedMetaDoc, ...builtFailedMeta});
      continue;
    }

    const catStores = new Set();
    let catOfferCount = 0;
    let catHadCollision = false;
    const comps = Array.isArray(entry.components) ? entry.components.slice(0, 50) : [];

    for (const item of comps) {
      if (!item?.name || !Number.isFinite(Number(item?.benchmarkScore)) || Number(item.benchmarkScore) <= 0) {
        skippedOperations.push({type: 'component', category, reason: 'invalid_component_data', name: String(item?.name ?? '')});
        continue;
      }

      const compId = buildComponentId(category, item);
      if (!SAFE_DOC_ID_REGEX.test(compId)) {
        skippedOperations.push({type: 'component', category, reason: 'invalid_component_id', docId: compId});
        continue;
      }

      const existingComp = prevComponents[compId] || null;
      const existingNormalized = (prevOffersByComp[compId] || [])
        .map((o) =>
          normalizeOfferDoc(
            {
              componentId: compId,
              ...o,
              shippingEur: o?.shippingEur === undefined ? null : o.shippingEur,
            },
            {
              nowIso: normalizeIsoTimestamp(o?.checkedAtIso) || startedAtIso,
              updatedByUid,
              fallbackVariant: item.name,
              preserveMissingCreatedAt: true,
            }
          )
        )
        .filter(Boolean);

      const incomingNormalized = (Array.isArray(item.offers) ? item.offers : [])
        .slice(0, 50)
        .map((o) =>
          normalizeOfferDoc(
            {
              componentId: compId,
              ...o,
              shippingEur: o?.shippingEur === undefined ? null : o.shippingEur,
            },
            {nowIso: startedAtIso, updatedByUid, fallbackVariant: item.name}
          )
        )
        .filter(Boolean);

      // Detect deterministic offerId collisions BEFORE persisting any colliding offer
      const collisionCheck = detectOfferCollisions([...existingNormalized, ...incomingNormalized]);
      const collidingIds = new Set();
      if (collisionCheck.hasCollisions) {
        catHadCollision = true;
        for (const c of collisionCheck.collisions) {
          collidingIds.add(c.offerId);
          offerCollisions.push({componentId: compId, ...c});
          errorMessages.push(`Colisión offerId ${c.offerId} en ${compId}`);
        }
        allFailedSources.push(`${metaSlug}:offer_id_collision`);
      }

      const safeIncoming = incomingNormalized.filter((o) => !collidingIds.has(o.offerId));
      const safeExisting = existingNormalized.filter((o) => !collidingIds.has(o.offerId));

      const mergeResult = mergeOffersWithPrevious({
        existingOffers: safeExisting,
        incomingOffers: safeIncoming,
        failedStoreIds: catFailedStoreIds,
        checkedStores: catCheckedStores,
        nowIso: startedAtIso,
        updatedByUid,
        staleThresholdMs,
      });

      offersCreated += mergeResult.created.length;
      offersUpdated += mergeResult.updated.length;
      offersUnchanged += mergeResult.unchanged.length;
      offersMarkedStale += mergeResult.markedStale.length;

      const summary = computeComponentPriceSummary(mergeResult.mergedOffers, startedAtIso);
      for (const o of mergeResult.mergedOffers) {
        if (isOfferEligibleForSummary(o)) {
          catStores.add(o.storeId);
        }
      }
      catOfferCount += summary.offerCount;

      const compBuilt = buildComponentPatchPayload(category, item, {
        nowIso: startedAtIso,
        updatedByUid,
        existingComponent: existingComp,
        summary,
      });

      componentPatches.push({
        docId: compId,
        category,
        writeMode: 'upsert',
        currentDocumentExists: undefined,
        name: String(item.name).slice(0, 140),
        benchmarkScore: Math.round(Number(item.benchmarkScore)),
        isNew: !existingComp,
        bestPriceEur: summary.bestPriceEur,
        bestShippingEur: summary.bestShippingEur,
        bestTotalEur: summary.bestTotalEur,
        bestStoreId: summary.bestStoreId,
        offerCount: summary.offerCount,
        storeCount: summary.storeCount,
        shippingKnownCount: summary.shippingKnownCount,
        medianPriceEur: summary.medianPriceEur,
        meanPriceEur: summary.meanPriceEur,
        fields: compBuilt.fields,
        fieldPaths: compBuilt.fieldPaths,
      });

      for (const offer of mergeResult.created) {
        const built = buildOfferPatchPayload(offer, true);
        offerPatches.push({
          action: 'create',
          writeMode: 'create',
          currentDocumentExists: false,
          componentId: compId,
          offerId: offer.offerId,
          storeId: offer.storeId,
          priceEur: offer.priceEur,
          shippingEur: offer.shippingEur,
          totalPriceEur: offer.totalPriceEur,
          availabilityStatus: offer.availabilityStatus,
          url: offer.url,
          originalUrl: offer.originalUrl,
          fields: built.fields,
          fieldPaths: built.fieldPaths,
        });
      }
      for (const offer of mergeResult.updated) {
        const built = buildOfferPatchPayload(offer, false);
        offerPatches.push({
          action: 'update',
          writeMode: 'update',
          currentDocumentExists: true,
          componentId: compId,
          offerId: offer.offerId,
          storeId: offer.storeId,
          priceEur: offer.priceEur,
          shippingEur: offer.shippingEur,
          totalPriceEur: offer.totalPriceEur,
          availabilityStatus: offer.availabilityStatus,
          url: offer.url,
          originalUrl: offer.originalUrl,
          fields: built.fields,
          fieldPaths: built.fieldPaths,
        });
      }
      for (const offer of mergeResult.markedStale) {
        const built = buildOfferPatchPayload(offer, false);
        offerPatches.push({
          action: 'stale',
          writeMode: 'update',
          currentDocumentExists: true,
          componentId: compId,
          offerId: offer.offerId,
          storeId: offer.storeId,
          priceEur: offer.priceEur,
          shippingEur: offer.shippingEur,
          totalPriceEur: offer.totalPriceEur,
          availabilityStatus: offer.availabilityStatus,
          url: offer.url,
          originalUrl: offer.originalUrl,
          fields: built.fields,
          fieldPaths: built.fieldPaths,
        });
      }

      if (isValidDateKey(dateKey)) {
        const candidatePoint = buildDailyPriceHistoryPoint({
          summary,
          dateKey,
          sourceCoverage: summary.storeCount,
          capturedAtIso: startedAtIso,
        });
        if (!candidatePoint) {
          priceHistorySkipped.push({componentId: compId, dateKey, reason: 'no_valid_offer'});
        } else {
          const prevPoints = prevHistoryByComp[compId] || {};
          if (prevPoints[dateKey]) {
            priceHistorySkipped.push({componentId: compId, dateKey, reason: 'already_exists_immutable'});
          } else {
            const prevKeys = Object.keys(prevPoints).sort();
            const prevLatest = prevKeys.length > 0 ? prevPoints[prevKeys[prevKeys.length - 1]] : null;
            if (shouldWritePriceHistoryPoint(prevLatest, candidatePoint)) {
              const builtHist = buildPriceHistoryPatchPayload(candidatePoint);
              priceHistoryWrites.push({
                componentId: compId,
                dateKey,
                writeMode: 'create',
                currentDocumentExists: false,
                point: candidatePoint,
                fields: builtHist.fields,
                fieldPaths: builtHist.fieldPaths,
              });
            } else {
              priceHistorySkipped.push({componentId: compId, dateKey, reason: 'unchanged'});
            }
          }
        }
      }
    }

    const catStatus =
      catFailedSources.length > 0 || catHadCollision || comps.length === 0 ? 'partial' : 'success';
    if (catStatus === 'success') hasSuccessCategory = true;
    else hasPartialCategory = true;

    const catErrorSummary =
      catFailedSources.length > 0
        ? `Fuentes fallidas: ${catFailedSources.join(', ')}`
        : catHadCollision
          ? 'Se detectaron colisiones de offerId.'
          : comps.length === 0
            ? 'Categoría sin componentes válidos.'
            : '';

    const metaDoc = buildSyncMetaDoc({
      category,
      status: catStatus,
      lastAttemptAtIso: startedAtIso,
      previousLastSuccessAtIso: prevSuccess,
      scheduleLabel: '1 vez al día (cada 24 horas)',
      nextSyncLabel: 'Próxima automática: en 24 horas',
      itemCount: comps.length,
      offerCount: catOfferCount,
      storeCount: catStores.size,
      sourceUrls,
      sourceTitles,
      failedSources: catHadCollision
        ? [...catFailedSources, 'offer_id_collision']
        : catFailedSources,
      errorSummary: catErrorSummary,
      updatedByUid,
    });
    const builtMeta = buildSyncMetaPatchPayload(metaDoc, startedAtIso);
    syncMetaPatches.push({
      docId: metaSlug,
      category,
      writeMode: 'upsert',
      currentDocumentExists: undefined,
      ...metaDoc,
      ...builtMeta,
    });
  }

  const resolvedFinishedIso = normalizedFinishedIso || startedAtIso;
  const overallStatus =
    processedCategories.length === 0
      ? 'failed'
      : !hasSuccessCategory && !hasPartialCategory && hasFailedCategory
        ? 'failed'
        : hasPartialCategory || hasFailedCategory
          ? 'partial'
          : 'success';

  const syncLog = buildSyncRunLogDoc({
    runId: resolvedRunId,
    startedAtIso,
    finishedAtIso: resolvedFinishedIso,
    status: overallStatus,
    categories: processedCategories.length > 0 ? processedCategories : [...ALLOWED_CATEGORIES],
    componentsProcessed: componentPatches.length,
    offersProcessed: offersCreated + offersUpdated + offersUnchanged + offersMarkedStale,
    offersCreated,
    offersUpdated,
    offersUnchanged,
    offersMarkedStale,
    failedSources: [...new Set(allFailedSources)],
    errorSummary: sanitizeSecretFreeText(errorMessages.join(' | '), 240),
    createdByUid: updatedByUid,
    actorType: updatedByUid === DEFAULT_UPDATED_BY ? 'service_account' : 'admin_user',
    actorLabel: updatedByUid === DEFAULT_UPDATED_BY ? DEFAULT_UPDATED_BY : 'admin-ui',
    legacyMessage: `Históricos escritos: ${priceHistoryWrites.length}, omitidos: ${priceHistorySkipped.length}.`,
  });
  const builtLog = buildSyncLogPatchPayload(syncLog);

  return {
    status: overallStatus,
    dateKey,
    runId: resolvedRunId,
    componentPatches,
    offerPatches,
    offerCollisions,
    priceHistoryWrites,
    priceHistorySkipped,
    syncMetaPatches,
    syncLog,
    syncLogPatch: {
      writeMode: 'create',
      currentDocumentExists: false,
      ...builtLog,
    },
    skippedOperations,
    counts: {
      components: componentPatches.length,
      offersCreated,
      offersUpdated,
      offersUnchanged,
      offersMarkedStale,
      offerPatches: offerPatches.length,
      offerCollisions: offerCollisions.length,
      priceHistoryWritten: priceHistoryWrites.length,
      priceHistorySkipped: priceHistorySkipped.length,
      syncMetaPatches: syncMetaPatches.length,
      syncLogs: 1,
      skippedOperations: skippedOperations.length,
    },
  };
}

/**
 * Zero-network fixture simulation backed directly by planSyncOperations().
 */
export function simulatePipelineFromFixtures(fixture, options = {}) {
  const plan = planSyncOperations({
    results: fixture?.results || [],
    previousState: fixture?.previousState || {},
    startedAtIso: options.startedAtIso || fixture?.capturedAtIso || new Date().toISOString(),
    finishedAtIso: options.finishedAtIso || null,
    runId: options.runId || null,
    updatedByUid: options.updatedByUid || DEFAULT_UPDATED_BY,
    staleThresholdMs: options.staleThresholdMs ?? DEFAULT_STALE_THRESHOLD_MS,
  });

  return {
    simulated: true,
    remoteWrites: 0,
    ...plan,
  };
}

/**
 * Paginated Firestore REST collection reader using nextPageToken.
 * Guards against repeated tokens, infinite loops, duplicate documents,
 * and silent partial results on intermediate HTTP errors.
 */
export async function fetchAllFirestoreDocuments(
  collectionUrl,
  {headers = {}, fetchImpl = fetch, pageSize = 100, maxPages = 50} = {}
) {
  const safePageSize = Math.max(1, Math.min(300, Math.floor(Number(pageSize) || 100)));
  const safeMaxPages = Math.max(1, Math.floor(Number(maxPages) || 50));
  const seenTokens = new Set();
  const seenDocNames = new Set();
  const documents = [];
  let pageToken = '';
  let pagesFetched = 0;

  while (true) {
    if (pagesFetched >= safeMaxPages) {
      return {
        ok: false,
        status: 0,
        error: 'max_pages_exceeded',
        partial: true,
        pagesFetched,
        documents: [],
      };
    }

    const sep = collectionUrl.includes('?') ? '&' : '?';
    let url = `${collectionUrl}${sep}pageSize=${encodeURIComponent(String(safePageSize))}`;
    if (pageToken) {
      url += `&pageToken=${encodeURIComponent(pageToken)}`;
    }

    let res;
    try {
      res = await fetchImpl(url, {method: 'GET', headers});
    } catch (err) {
      return {
        ok: false,
        status: 0,
        error: sanitizeSecretFreeText(err?.message || String(err), 120),
        partial: pagesFetched > 0,
        pagesFetched,
        documents: [],
      };
    }

    if (!res.ok) {
      if (res.status === 404 && pagesFetched === 0) {
        return {ok: true, status: 404, notFound: true, pagesFetched: 1, documents: []};
      }
      return {
        ok: false,
        status: res.status,
        error: `http_${res.status}`,
        partial: pagesFetched > 0,
        pagesFetched: pagesFetched + 1,
        documents: [],
      };
    }

    pagesFetched += 1;
    let data;
    try {
      data = await res.json();
    } catch (err) {
      return {
        ok: false,
        status: res.status,
        error: `invalid_json: ${sanitizeSecretFreeText(err?.message || String(err), 80)}`,
        partial: pagesFetched > 1,
        pagesFetched,
        documents: [],
      };
    }

    const pageDocs = Array.isArray(data?.documents) ? data.documents : [];
    for (const doc of pageDocs) {
      const key = typeof doc?.name === 'string' && doc.name ? doc.name : null;
      if (key) {
        if (seenDocNames.has(key)) continue;
        seenDocNames.add(key);
      }
      documents.push(doc);
    }

    const nextToken = typeof data?.nextPageToken === 'string' ? data.nextPageToken : '';
    if (!nextToken) {
      return {ok: true, status: 200, pagesFetched, documents};
    }
    if (seenTokens.has(nextToken)) {
      return {
        ok: false,
        status: 0,
        error: 'repeated_page_token',
        partial: true,
        pagesFetched,
        documents: [],
      };
    }
    seenTokens.add(nextToken);
    pageToken = nextToken;
  }
}

async function readExistingFirestoreState(baseUrl, accessToken, results, dateKey, fetchImpl) {
  const previousState = {
    components: {},
    offers: {},
    priceHistory: {},
    syncMeta: {},
  };
  const readErrors = [];
  const headers = {Authorization: `Bearer ${accessToken}`};

  for (const entry of Array.isArray(results) ? results : []) {
    if (!ALLOWED_CATEGORIES.includes(entry?.category)) continue;
    const metaSlug = getSyncMetaSlug(entry.category);

    // 1. Read existing sync_meta/{slug}
    try {
      const metaRes = await fetchImpl(`${baseUrl}/sync_meta/${encodeURIComponent(metaSlug)}`, {
        method: 'GET',
        headers,
      });
      if (metaRes.ok) {
        const metaData = fromFirestoreDoc(await metaRes.json());
        if (metaData) previousState.syncMeta[metaSlug] = metaData;
      } else if (metaRes.status !== 404) {
        readErrors.push({path: `sync_meta/${metaSlug}`, status: metaRes.status});
      }
    } catch (err) {
      readErrors.push({path: `sync_meta/${metaSlug}`, status: 0, error: sanitizeSecretFreeText(err?.message || String(err), 120)});
    }

    if (entry.status !== 'ok' || !Array.isArray(entry.components)) continue;

    // 2. Read existing component, offers subcollection, and current day price_history
    for (const item of entry.components.slice(0, 50)) {
      if (!item?.name || !Number.isFinite(Number(item?.benchmarkScore))) continue;
      const compId = buildComponentId(entry.category, item);
      if (!SAFE_DOC_ID_REGEX.test(compId)) continue;

      try {
        const compRes = await fetchImpl(`${baseUrl}/components/${encodeURIComponent(compId)}`, {
          method: 'GET',
          headers,
        });
        if (compRes.ok) {
          const compData = fromFirestoreDoc(await compRes.json());
          if (compData) previousState.components[compId] = compData;
        } else if (compRes.status !== 404) {
          readErrors.push({path: `components/${compId}`, status: compRes.status});
        }
      } catch (err) {
        readErrors.push({path: `components/${compId}`, status: 0, error: sanitizeSecretFreeText(err?.message || String(err), 120)});
      }

      const offersPage = await fetchAllFirestoreDocuments(
        `${baseUrl}/components/${encodeURIComponent(compId)}/offers`,
        {headers, fetchImpl, pageSize: 100}
      );
      if (offersPage.ok) {
        previousState.offers[compId] = offersPage.documents
          .map(fromFirestoreDoc)
          .filter(Boolean);
      } else {
        readErrors.push({
          path: `components/${compId}/offers`,
          status: offersPage.status,
          error: offersPage.error,
          pagesFetched: offersPage.pagesFetched,
          partial: Boolean(offersPage.partial),
        });
      }

      try {
        const histRes = await fetchImpl(
          `${baseUrl}/components/${encodeURIComponent(compId)}/price_history/${encodeURIComponent(dateKey)}`,
          {method: 'GET', headers}
        );
        if (histRes.ok) {
          const histData = fromFirestoreDoc(await histRes.json());
          if (histData) {
            previousState.priceHistory[compId] = {[dateKey]: histData};
          }
        } else if (histRes.status !== 404) {
          readErrors.push({path: `components/${compId}/price_history/${dateKey}`, status: histRes.status});
        }
      } catch (err) {
        readErrors.push({path: `components/${compId}/price_history/${dateKey}`, status: 0, error: sanitizeSecretFreeText(err?.message || String(err), 120)});
      }
    }
  }

  return {previousState, readErrors};
}

/**
 * Executes a planned sync against Firestore REST API using OAuth2 bearer auth.
 * When dryRun is true, guarantees remoteWrites === 0 (zero HTTP write calls).
 */
export async function writeResultsToFirestore(
  results,
  {
    cfg,
    saJson,
    fetchImpl = fetch,
    dryRun = false,
    previousState = null,
    startedAtIso = new Date().toISOString(),
    finishedAtIso = null,
    runId = null,
    updatedByUid = DEFAULT_UPDATED_BY,
  } = {}
) {
  const baseUrl = buildFirestoreBaseUrl(cfg);
  const accessToken = dryRun
    ? 'DRY_RUN_TOKEN'
    : await getServiceAccountAccessToken(JSON.parse(saJson), fetchImpl);
  const normalizedStartIso = normalizeIsoTimestamp(startedAtIso);
  if (!normalizedStartIso) {
    throw new Error('startedAtIso inválido en writeResultsToFirestore.');
  }
  const dateKey = buildUtcDateKey(normalizedStartIso);
  if (!dateKey) {
    throw new Error('No se pudo derivar dateKey válido desde startedAtIso.');
  }

  let effectivePrevState = previousState;
  const readErrors = [];
  if (!effectivePrevState) {
    if (dryRun) {
      effectivePrevState = {components: {}, offers: {}, priceHistory: {}, syncMeta: {}};
    } else {
      const loaded = await readExistingFirestoreState(baseUrl, accessToken, results, dateKey, fetchImpl);
      effectivePrevState = loaded.previousState;
      readErrors.push(...loaded.readErrors);
    }
  }

  const plan = planSyncOperations({
    results,
    previousState: effectivePrevState,
    startedAtIso,
    finishedAtIso,
    runId,
    updatedByUid,
  });

  const operations = [];
  const writeErrors = [];
  const writeConflicts = [];
  let remoteWrites = 0;

  async function classifyWriteConflict(opType, res, meta) {
    let errorStatus = '';
    try {
      const body = await res.json();
      errorStatus = typeof body?.error?.status === 'string' ? body.error.status : '';
    } catch {
      errorStatus = '';
    }
    const isConflictHttp =
      res.status === 409 ||
      res.status === 412 ||
      errorStatus === 'ALREADY_EXISTS' ||
      errorStatus === 'FAILED_PRECONDITION';
    if (!isConflictHttp) return null;
    const code = errorStatus || (res.status === 409 ? 'ALREADY_EXISTS' : 'FAILED_PRECONDITION');
    const writeMode =
      meta.writeMode ||
      (meta.currentDocumentExists === false
        ? 'create'
        : meta.currentDocumentExists === true
          ? 'update'
          : 'upsert');
    let classification = 'precondition_conflict';
    if (opType === 'price_history' && writeMode === 'create') {
      classification = 'immutable_history_exists';
    } else if (opType === 'sync_log' && writeMode === 'create') {
      classification = 'immutable_log_exists';
    } else if (opType === 'offer' && writeMode === 'create') {
      classification = 'offer_create_exists';
    } else if (opType === 'offer' && writeMode === 'update') {
      classification = 'offer_update_missing';
    }
    return {conflict: true, code, classification, writeMode};
  }

  async function sendPatch(opType, collectionPath, docId, fieldPaths, fields, meta = {}) {
    const currentDocumentExists =
      typeof meta.currentDocumentExists === 'boolean' ? meta.currentDocumentExists : undefined;
    const writeMode =
      meta.writeMode ||
      (currentDocumentExists === false ? 'create' : currentDocumentExists === true ? 'update' : 'upsert');
    const url = buildFirestorePatchUrl(baseUrl, collectionPath, docId, fieldPaths, {
      currentDocumentExists,
    });
    const opRecord = {
      type: opType,
      docId,
      url,
      fieldPaths,
      writeMode,
      ...(currentDocumentExists !== undefined ? {currentDocumentExists} : {}),
      ...meta,
    };
    operations.push(opRecord);

    if (dryRun) {
      opRecord.executed = false;
      return {ok: true, dryRun: true};
    }

    try {
      const res = await fetchImpl(url, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({fields}),
      });
      remoteWrites++;
      if (!res.ok) {
        const conflictInfo = await classifyWriteConflict(opType, res, {writeMode, currentDocumentExists});
        const path = `${collectionPath}/${docId}`;
        if (conflictInfo) {
          const conflictEntry = {
            type: opType,
            path,
            status: res.status,
            code: conflictInfo.code,
            classification: conflictInfo.classification,
            writeMode: conflictInfo.writeMode,
          };
          writeConflicts.push(conflictEntry);
          writeErrors.push({...conflictEntry, conflict: true});
          opRecord.executed = true;
          opRecord.status = res.status;
          opRecord.conflict = true;
          opRecord.conflictCode = conflictInfo.code;
          opRecord.conflictClassification = conflictInfo.classification;
          return {ok: false, status: res.status, conflict: true, ...conflictInfo};
        }
        const err = {type: opType, path, status: res.status, writeMode};
        writeErrors.push(err);
        opRecord.executed = true;
        opRecord.status = res.status;
        return {ok: false, status: res.status};
      }
      opRecord.executed = true;
      opRecord.status = res.status;
      return {ok: true, status: res.status};
    } catch (err) {
      const message = sanitizeSecretFreeText(err instanceof Error ? err.message : String(err), 160);
      writeErrors.push({type: opType, path: `${collectionPath}/${docId}`, status: 0, error: message, writeMode});
      opRecord.executed = true;
      opRecord.status = 0;
      opRecord.error = message;
      return {ok: false, status: 0, error: message};
    }
  }

  // Track write errors per category so sync_meta reflects write failures accurately
  const failedCategoryWrites = new Map();
  const recordCatError = (category, label) => {
    const list = failedCategoryWrites.get(category) ?? [];
    list.push(label);
    failedCategoryWrites.set(category, list);
  };

  // 1. Components (UPSERT by design — metadata refreshed each sync)
  for (const comp of plan.componentPatches) {
    const res = await sendPatch('component', 'components', comp.docId, comp.fieldPaths, comp.fields, {
      category: comp.category,
      writeMode: comp.writeMode || 'upsert',
      currentDocumentExists: comp.currentDocumentExists,
    });
    if (!res.ok) recordCatError(comp.category, `component:${comp.docId}`);
  }

  // 2. Offers (CREATE uses exists=false; UPDATE/STALE use exists=true — unchanged omitted)
  for (const offer of plan.offerPatches) {
    const res = await sendPatch(
      'offer',
      `components/${encodeURIComponent(offer.componentId)}/offers`,
      offer.offerId,
      offer.fieldPaths,
      offer.fields,
      {
        action: offer.action,
        componentId: offer.componentId,
        storeId: offer.storeId,
        writeMode: offer.writeMode || (offer.action === 'create' ? 'create' : 'update'),
        currentDocumentExists:
          typeof offer.currentDocumentExists === 'boolean'
            ? offer.currentDocumentExists
            : offer.action === 'create'
              ? false
              : true,
      }
    );
    if (!res.ok) {
      const parentComp = plan.componentPatches.find((c) => c.docId === offer.componentId);
      recordCatError(
        parentComp?.category || 'unknown',
        res.conflict ? `offer_conflict:${offer.storeId}:${res.code}` : `offer:${offer.storeId}`
      );
    }
  }

  // 3. Daily aggregated price history (exclusive CREATE — immutable, never overwrites)
  for (const hist of plan.priceHistoryWrites) {
    const res = await sendPatch(
      'price_history',
      `components/${encodeURIComponent(hist.componentId)}/price_history`,
      hist.dateKey,
      hist.fieldPaths,
      hist.fields,
      {
        componentId: hist.componentId,
        dateKey: hist.dateKey,
        writeMode: hist.writeMode || 'create',
        currentDocumentExists:
          typeof hist.currentDocumentExists === 'boolean' ? hist.currentDocumentExists : false,
      }
    );
    if (!res.ok) {
      const parentComp = plan.componentPatches.find((c) => c.docId === hist.componentId);
      recordCatError(
        parentComp?.category || 'unknown',
        res.conflict ? `price_history_conflict:${hist.componentId}:${res.code}` : `price_history:${hist.componentId}`
      );
    }
  }

  // 4. sync_meta (downgrade status if writes failed for that category, preserving lastSuccessAt)
  const finalSyncMetaPatches = [];
  for (const meta of plan.syncMetaPatches) {
    const catWriteErrs = failedCategoryWrites.get(meta.category) || [];
    let effectiveMeta = meta;
    if (catWriteErrs.length > 0) {
      const prevSuccess = effectivePrevState?.syncMeta?.[meta.docId]?.lastSuccessAt ?? null;
      const mergedFailed = [...new Set([...(meta.failedSources || []), ...catWriteErrs.map((e) => e.slice(0, 60))])];
      const downgradedDoc = buildSyncMetaDoc({
        category: meta.category,
        status: meta.status === 'failed' ? 'failed' : 'partial',
        lastAttemptAtIso: meta.lastAttemptAt,
        previousLastSuccessAtIso: prevSuccess,
        scheduleLabel: meta.scheduleLabel,
        nextSyncLabel: meta.nextSyncLabel,
        itemCount: meta.itemCount,
        offerCount: meta.offerCount,
        storeCount: meta.storeCount,
        sourceUrls: meta.sourceUrls,
        sourceTitles: meta.sourceTitles,
        failedSources: mergedFailed,
        errorSummary: sanitizeSecretFreeText(`Errores de escritura: ${catWriteErrs.join(', ')}`, 240),
        updatedByUid,
      });
      const built = buildSyncMetaPatchPayload(downgradedDoc, meta.lastAttemptAt);
      effectiveMeta = {docId: meta.docId, category: meta.category, ...downgradedDoc, ...built};
    }
    finalSyncMetaPatches.push(effectiveMeta);
    await sendPatch('sync_meta', 'sync_meta', effectiveMeta.docId, effectiveMeta.fieldPaths, effectiveMeta.fields, {
      category: effectiveMeta.category,
      status: effectiveMeta.status,
    });
  }

  // 5. sync_logs (final execution log reflecting read/write failures accurately)
  const allErrors = [...readErrors, ...writeErrors];
  const finalStatus =
    allErrors.length === 0
      ? plan.status
      : plan.status === 'failed'
        ? 'failed'
        : 'partial';
  const combinedErrMsg = [
    plan.syncLog.errorSummary,
    ...allErrors.map((e) => `${e.path}:${e.status}${e.error ? ` ${e.error}` : ''}`),
  ]
    .filter(Boolean)
    .join(' | ');
  const finalSyncLog = {
    ...plan.syncLog,
    status: finalStatus,
    failedSources: [
      ...new Set([
        ...(plan.syncLog.failedSources || []),
        ...writeErrors.map((e) => sanitizeSecretFreeText(e.type, 40)),
      ]),
    ],
    errorSummary: sanitizeSecretFreeText(combinedErrMsg, 240),
  };
  const finalLogBuilt = buildSyncLogPatchPayload(finalSyncLog);
  const logRes = await sendPatch('sync_log', 'sync_logs', finalSyncLog.runId, finalLogBuilt.fieldPaths, finalLogBuilt.fields, {
    status: finalStatus,
    writeMode: plan.syncLogPatch?.writeMode || 'create',
    currentDocumentExists:
      typeof plan.syncLogPatch?.currentDocumentExists === 'boolean'
        ? plan.syncLogPatch.currentDocumentExists
        : false,
  });

  // If persisting sync_logs itself failed, downgrade report and final syncLog status accurately
  let effectiveFinalStatus = finalStatus;
  let effectiveFinalSyncLog = finalSyncLog;
  if (!logRes.ok) {
    effectiveFinalStatus = plan.status === 'failed' ? 'failed' : 'partial';
    const logErrDetail = `sync_logs/${finalSyncLog.runId}:${logRes.status}${logRes.code ? ` ${logRes.code}` : ''}${logRes.error ? ` ${logRes.error}` : ''}`;
    effectiveFinalSyncLog = {
      ...finalSyncLog,
      status: effectiveFinalStatus,
      failedSources: [...new Set([...(finalSyncLog.failedSources || []), logRes.conflict ? 'sync_log_conflict' : 'sync_log'])],
      errorSummary: sanitizeSecretFreeText(
        [finalSyncLog.errorSummary, logErrDetail].filter(Boolean).join(' | '),
        240
      ),
    };
  }

  // Backwards-compatible return: array of operations with summary metadata attached on return object via helper,
  // plus explicit report export function runWritePlanWithReport().
  const report = {
    dryRun,
    remoteWrites,
    status: effectiveFinalStatus,
    counts: plan.counts,
    offerCollisions: plan.offerCollisions,
    skippedOperations: plan.skippedOperations,
    readErrors,
    writeErrors,
    writeConflicts,
    syncMetaPatches: finalSyncMetaPatches,
    syncLog: effectiveFinalSyncLog,
    operations,
  };

  // Preserve compatibility with callers expecting an array while exposing report fields non-enumerably.
  Object.defineProperty(operations, 'report', {value: report, enumerable: false});
  return operations;
}

export function parseTargetCategories(requestedCategory) {
  const trimmed = typeof requestedCategory === 'string' ? requestedCategory.trim() : '';
  if (!trimmed) {
    return [...ALLOWED_CATEGORIES];
  }
  if (!ALLOWED_CATEGORIES.includes(trimmed)) {
    throw new Error(
      `Categoría no válida: "${trimmed}". Valores admitidos: ${ALLOWED_CATEGORIES.join(', ')}.`
    );
  }
  return [trimmed];
}

export async function runSequentialCategorySync({
  appUrl,
  cronSecret,
  categories = ALLOWED_CATEGORIES,
  fetchImpl = fetch,
}) {
  const cleanUrl = String(appUrl || '').replace(/\/+$/, '');
  const succeeded = [];
  const failed = [];
  let quotaHit = null;

  for (const category of categories) {
    try {
      const response = await fetchImpl(`${cleanUrl}/api/cron/sync-daily`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cronSecret}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({category}),
      });

      const data = await response.json().catch(() => ({}));
      if (response.status === 429) {
        quotaHit = {
          category,
          retryAtIso: data.retryAtIso || 'medianoche hora del Pacífico',
        };
        failed.push({
          category,
          status: response.status,
          error: sanitizeSecretFreeText(data.error || 'Cuota diaria alcanzada.', 200),
        });
        break;
      }

      if (!response.ok) {
        failed.push({
          category,
          status: response.status,
          error: sanitizeSecretFreeText(
            data.error || `Error HTTP ${response.status} al sincronizar ${category}.`,
            200
          ),
        });
        continue;
      }

      const categoryResult = Array.isArray(data.results)
        ? data.results.find((r) => r.category === category) ?? data.results[0]
        : null;

      if (!categoryResult || categoryResult.status !== 'ok') {
        failed.push({
          category,
          status: response.status,
          error: sanitizeSecretFreeText(
            categoryResult?.error || `Respuesta sin resultados válidos para ${category}.`,
            200
          ),
        });
        continue;
      }

      succeeded.push(categoryResult);
    } catch (err) {
      failed.push({
        category,
        status: 0,
        error: sanitizeSecretFreeText(err instanceof Error ? err.message : String(err), 200),
      });
    }
  }

  return {succeeded, failed, quotaHit};
}

async function main() {
  const simulateArg = process.argv.find((arg) => arg === '--simulate' || arg.startsWith('--simulate='));
  if (simulateArg) {
    const fixturePath = simulateArg.includes('=')
      ? path.resolve(process.cwd(), simulateArg.slice('--simulate='.length))
      : path.resolve(process.cwd(), 'scripts/fixtures/phase2-sample.json');
    const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
    const report = simulatePipelineFromFixtures(fixture);
    console.log(
      JSON.stringify(
        {
          mode: 'local_simulation',
          remoteWrites: report.remoteWrites,
          status: report.status,
          counts: report.counts,
          offerCollisions: report.offerCollisions,
          skippedOperations: report.skippedOperations,
          errors: report.syncLog.errorSummary ? [report.syncLog.errorSummary] : [],
          syncLog: report.syncLog,
        },
        null,
        2
      )
    );
    return;
  }

  const APP_URL = (process.env.APP_URL || '').replace(/\/+$/, '');
  const CRON_SECRET = (process.env.CRON_SECRET || '').trim();
  const SA_JSON = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  const DRY_RUN = process.env.DRY_RUN === 'true' || process.argv.includes('--dry-run');
  const categoryArg = process.argv.find((arg) => arg.startsWith('--category='));
  const requestedCategory = categoryArg ? categoryArg.slice('--category='.length) : process.env.SYNC_CATEGORY;

  if (!APP_URL || !CRON_SECRET) {
    console.error('Faltan APP_URL o CRON_SECRET en las variables de entorno.');
    process.exit(1);
  }

  const targetCategories = parseTargetCategories(requestedCategory);
  const firebaseCfg = SA_JSON ? loadFirebaseConfig() : null;

  const {succeeded, failed, quotaHit} = await runSequentialCategorySync({
    appUrl: APP_URL,
    cronSecret: CRON_SECRET,
    categories: targetCategories,
  });

  console.log(
    'Resumen secuencial:',
    JSON.stringify({
      succeeded: succeeded.map((r) => ({category: r.category, itemCount: r.itemCount})),
      failed,
    })
  );

  if (quotaHit) {
    console.log(`Cuota diaria alcanzada en ${quotaHit.category}. Próximo reinicio: ${quotaHit.retryAtIso}`);
  }

  if (SA_JSON && firebaseCfg && (succeeded.length > 0 || failed.length > 0)) {
    const failedEntries = failed.map((f) => ({
      category: f.category,
      status: 'error',
      error: f.error,
      failedSources: ['cron_endpoint'],
      components: [],
      sources: [],
    }));
    const ops = await writeResultsToFirestore([...succeeded, ...failedEntries], {
      cfg: firebaseCfg,
      saJson: SA_JSON,
      dryRun: DRY_RUN,
    });
    const report = ops.report;
    console.log(
      DRY_RUN ? 'Modo dry-run (0 escrituras reales):' : 'Resultado persistencia Firestore:',
      JSON.stringify({
        remoteWrites: report.remoteWrites,
        status: report.status,
        counts: report.counts,
        writeErrors: report.writeErrors.length,
        readErrors: report.readErrors.length,
      })
    );
    if (report.writeErrors.length > 0 && failed.length === 0) {
      process.exit(1);
    }
  } else if (!SA_JSON) {
    console.log(
      'Sincronización completada en servidor. Añade FIREBASE_SERVICE_ACCOUNT_JSON si deseas escritura directa en Firestore desde GitHub Actions.'
    );
  }

  if (failed.length > 0) {
    console.error(
      `Categorías fallidas (${failed.length}): ${failed.map((f) => f.category).join(', ')}. Puedes reintentar individualmente con --category="<nombre>".`
    );
    process.exit(1);
  }
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  main().catch((err) => {
    console.error(sanitizeSecretFreeText(err instanceof Error ? err.message : String(err), 300));
    process.exit(1);
  });
}
