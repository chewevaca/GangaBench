#!/usr/bin/env node
/**
 * Tarea diaria automatizada (sin abrir navegador ni móvil).
 * Ejecuta POST ${APP_URL}/api/cron/sync-daily con Bearer CRON_SECRET.
 * Opcionalmente, si FIREBASE_SERVICE_ACCOUNT_JSON está definido en Secrets,
 * escribe los resultados directamente en Firestore vía REST API con OAuth2 JWT.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const ALLOWED_CATEGORIES = ['CPU', 'Video Card', 'Hard Drive', 'RAM'];

// Slugs used by src/data/stores.ts (CATEGORY_MAP[category].slug) for sync_meta/{slug}
export const SYNC_META_SLUGS = {
  CPU: 'cpu',
  'Video Card': 'video_card',
  'Hard Drive': 'hard_drive',
  RAM: 'ram',
};

// Component ID prefixes used by server/htmlScrapers.ts (parsePassMarkChartHtml) for components/{id}
export const COMPONENT_ID_PREFIXES = {
  CPU: 'cpu',
  'Video Card': 'video-card',
  'Hard Drive': 'hard-drive',
  RAM: 'ram',
};

export const CANONICAL_STORE_IDS = [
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
];

const STORE_ID_SET = new Set(CANONICAL_STORE_IDS);
const DEFAULT_STALE_THRESHOLD_MS = 72 * 60 * 60 * 1000;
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

// Centralized allowlists for PATCH updateMask.fieldPaths.
// Future external fields (ean, gtin, mpn, manufacturerSku, affiliateNetwork, affiliateUrl)
// are intentionally excluded from automated PATCH masks so daily syncs never overwrite or delete them.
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
];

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
];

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
];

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
];

const SAFE_DOC_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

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

function toFirestoreValue(val) {
  if (val === null || val === undefined) return {nullValue: null};
  if (typeof val === 'boolean') return {booleanValue: val};
  if (typeof val === 'number') {
    return Number.isInteger(val) ? {integerValue: String(val)} : {doubleValue: val};
  }
  if (Array.isArray(val)) {
    return {arrayValue: {values: val.map(toFirestoreValue)}};
  }
  return {stringValue: String(val)};
}

export function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

// Parity helpers matching src/data/catalogModel.ts exactly
export function normalizeSlugPart(value, fallback = 'default', maxLen = 36) {
  const cleaned = String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, maxLen);
  return cleaned || fallback;
}

export function stableHashHex(input) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function sanitizeSecretFreeText(raw, maxLen = 240) {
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

export function normalizeOfferUrl(rawUrl) {
  const originalUrl = typeof rawUrl === 'string' ? rawUrl.trim().slice(0, 500) : '';
  if (!originalUrl || !/^https?:\/\//i.test(originalUrl)) {
    return {url: originalUrl, originalUrl};
  }
  try {
    const parsed = new URL(originalUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return {url: originalUrl, originalUrl};
    }
    const kept = [];
    for (const [k, v] of parsed.searchParams.entries()) {
      const lowerKey = k.toLowerCase();
      if (lowerKey.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(lowerKey)) continue;
      kept.push([k, v]);
    }
    kept.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
    parsed.search = '';
    for (const [k, v] of kept) parsed.searchParams.append(k, v);
    parsed.hash = '';
    return {url: parsed.toString().slice(0, 500), originalUrl};
  } catch {
    return {url: originalUrl, originalUrl};
  }
}

export function buildStableOfferId({componentId, storeId, variant, sellerName, condition}) {
  const componentPart = normalizeSlugPart(componentId, 'comp', 42);
  const storePart = normalizeSlugPart(storeId, 'store', 20);
  const variantNorm = normalizeSlugPart(variant, 'std', 48);
  const sellerNorm = normalizeSlugPart(sellerName, storePart, 36);
  const conditionNorm = condition === 'refurbished' ? 'refurbished' : 'new';
  const fingerprint = `${componentPart}|${storePart}|${variantNorm}|${sellerNorm}|${conditionNorm}`;
  const hash = stableHashHex(fingerprint);
  return `${storePart}-${conditionNorm === 'refurbished' ? 'ref-' : ''}${variantNorm.slice(0, 24)}-${hash}`.slice(0, 120);
}

function normalizeNullableShipping(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 500) return null;
  return Number(num.toFixed(2));
}

function computeTotalPriceEur(priceEur, shippingEur) {
  if (typeof priceEur !== 'number' || !Number.isFinite(priceEur) || priceEur <= 0 || priceEur > 50000) {
    return null;
  }
  if (shippingEur === null || shippingEur === undefined) return null;
  if (typeof shippingEur !== 'number' || !Number.isFinite(shippingEur) || shippingEur < 0 || shippingEur > 500) {
    return null;
  }
  return Number(Math.min(50500, priceEur + shippingEur).toFixed(2));
}

function normalizeOfferRecord(componentId, raw, nowIso, updatedByUid = 'cron-service') {
  if (!raw || !STORE_ID_SET.has(raw.storeId)) return null;
  const priceEurNum = Number(raw.priceEur);
  if (!Number.isFinite(priceEurNum) || priceEurNum <= 0 || priceEurNum > 50000) return null;
  const priceEur = Number(priceEurNum.toFixed(2));
  const shippingEur = normalizeNullableShipping(raw.shippingEur);
  const totalPriceEur = computeTotalPriceEur(priceEur, shippingEur);
  const condition = raw.condition === 'refurbished' ? 'refurbished' : 'new';
  const sellerType = raw.sellerType === 'marketplace' ? 'marketplace' : 'store';
  const sellerName = String(raw.sellerName || raw.storeId).trim().slice(0, 120);
  const variant = String(raw.variant || componentId).trim().slice(0, 180);
  const inStock = typeof raw.inStock === 'boolean' ? raw.inStock : null;
  const availabilityStatus =
    raw.availabilityStatus === 'confirmed_in_stock' ||
    raw.availabilityStatus === 'confirmed_out_of_stock' ||
    raw.availabilityStatus === 'confirmed_unavailable' ||
    raw.availabilityStatus === 'unconfirmed_last_sync' ||
    raw.availabilityStatus === 'stale_suspect'
      ? raw.availabilityStatus
      : inStock === true
        ? 'confirmed_in_stock'
        : inStock === false
          ? 'confirmed_out_of_stock'
          : 'unconfirmed_last_sync';
  const checkedAtIso =
    typeof raw.checkedAtIso === 'string' && raw.checkedAtIso.length >= 10
      ? raw.checkedAtIso.slice(0, 40)
      : nowIso;
  const {url, originalUrl} = normalizeOfferUrl(raw.originalUrl || raw.url || '');
  const offerId =
    typeof raw.offerId === 'string' && SAFE_DOC_ID_REGEX.test(raw.offerId)
      ? raw.offerId
      : buildStableOfferId({componentId, storeId: raw.storeId, variant, sellerName, condition});

  return {
    componentId,
    offerId,
    storeId: raw.storeId,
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
      raw.lastSeenAt ||
      (availabilityStatus === 'confirmed_in_stock' || availabilityStatus === 'confirmed_out_of_stock'
        ? checkedAtIso
        : nowIso),
    checkedAtIso,
    priceSource:
      raw.priceSource === 'search_index' ||
      raw.priceSource === 'affiliate_feed' ||
      raw.priceSource === 'manual_import'
        ? raw.priceSource
        : 'direct_html',
    url: url || originalUrl,
    originalUrl: originalUrl || url,
    createdAt: raw.createdAt || nowIso,
    updatedAt: nowIso,
    updatedByUid,
  };
}

function isOfferContentChanged(prev, next) {
  return (
    prev.priceEur !== next.priceEur ||
    prev.shippingEur !== next.shippingEur ||
    prev.totalPriceEur !== next.totalPriceEur ||
    prev.inStock !== next.inStock ||
    prev.availabilityStatus !== next.availabilityStatus ||
    prev.url !== next.url ||
    prev.variant !== next.variant ||
    prev.sellerName !== next.sellerName ||
    prev.condition !== next.condition
  );
}

function mergeOffers(existingOffers, incomingOffers, failedStoreIds, nowIso, staleThresholdMs = DEFAULT_STALE_THRESHOLD_MS) {
  const byId = new Map(existingOffers.map((o) => [o.offerId, o]));
  const incomingIds = new Set();
  const created = [];
  const updated = [];
  const unchanged = [];
  const markedStale = [];
  const mergedMap = new Map();
  const nowMs = Date.parse(nowIso);
  const failedSet = new Set(failedStoreIds || []);

  for (const next of incomingOffers) {
    incomingIds.add(next.offerId);
    const prev = byId.get(next.offerId);
    if (!prev) {
      created.push(next);
      mergedMap.set(next.offerId, next);
      continue;
    }
    const merged = {
      ...prev,
      ...next,
      createdAt: prev.createdAt || next.createdAt,
      lastSeenAt:
        next.availabilityStatus === 'confirmed_in_stock' ||
        next.availabilityStatus === 'confirmed_out_of_stock'
          ? next.checkedAtIso
          : prev.lastSeenAt,
    };
    if (isOfferContentChanged(prev, merged)) updated.push(merged);
    else unchanged.push(merged);
    mergedMap.set(merged.offerId, merged);
  }

  for (const prev of existingOffers) {
    if (incomingIds.has(prev.offerId)) continue;
    const lastSeenMs = Date.parse(prev.lastSeenAt || prev.checkedAtIso);
    const isOld = Number.isFinite(nowMs) && Number.isFinite(lastSeenMs) && nowMs - lastSeenMs >= staleThresholdMs;
    const nextStatus = isOld
      ? 'stale_suspect'
      : failedSet.has(prev.storeId)
        ? 'unconfirmed_last_sync'
        : 'unconfirmed_last_sync';
    const preserved = {...prev, availabilityStatus: nextStatus, updatedAt: nowIso, updatedByUid: 'cron-service'};
    if (prev.availabilityStatus !== nextStatus) markedStale.push(preserved);
    else unchanged.push(preserved);
    mergedMap.set(preserved.offerId, preserved);
  }

  return {mergedOffers: [...mergedMap.values()], created, updated, unchanged, markedStale};
}

function compareOffers(a, b) {
  const aIn = a.availabilityStatus === 'confirmed_in_stock' ? 1 : 0;
  const bIn = b.availabilityStatus === 'confirmed_in_stock' ? 1 : 0;
  if (aIn !== bIn) return bIn - aIn;
  const aTot = a.totalPriceEur !== null;
  const bTot = b.totalPriceEur !== null;
  if (aTot !== bTot) return aTot ? -1 : 1;
  if (aTot && bTot && a.totalPriceEur !== b.totalPriceEur) return a.totalPriceEur - b.totalPriceEur;
  if (a.priceEur !== b.priceEur) return a.priceEur - b.priceEur;
  const aT = Date.parse(a.checkedAtIso) || 0;
  const bT = Date.parse(b.checkedAtIso) || 0;
  if (aT !== bT) return bT - aT;
  return a.storeId.localeCompare(b.storeId);
}

function computeSummary(offers) {
  const eligible = offers.filter(
    (o) =>
      o.priceEur > 0 &&
      o.availabilityStatus !== 'unconfirmed_last_sync' &&
      o.availabilityStatus !== 'stale_suspect' &&
      o.availabilityStatus !== 'confirmed_unavailable'
  );
  if (eligible.length === 0) {
    return {
      bestPriceEur: null,
      bestShippingEur: null,
      bestTotalEur: null,
      bestStoreId: '',
      offerCount: 0,
      storeCount: 0,
      shippingKnownCount: 0,
      medianPriceEur: null,
      meanPriceEur: null,
    };
  }
  const ranked = [...eligible].sort(compareOffers);
  const withTotal = eligible.filter((o) => o.totalPriceEur !== null).sort(compareOffers);
  const best = withTotal[0] || ranked[0];
  const prices = eligible.map((o) => o.priceEur).sort((a, b) => a - b);
  const mid = Math.floor(prices.length / 2);
  const medianPriceEur = Number(
    (prices.length % 2 === 1 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2).toFixed(2)
  );
  const meanPriceEur = Number((prices.reduce((acc, v) => acc + v, 0) / prices.length).toFixed(2));
  return {
    bestPriceEur: Number(prices[0].toFixed(2)),
    bestShippingEur: withTotal.length > 0 ? best.shippingEur : best.shippingEur,
    bestTotalEur: withTotal.length > 0 ? best.totalPriceEur : null,
    bestStoreId: best.storeId,
    offerCount: eligible.length,
    storeCount: new Set(eligible.map((o) => o.storeId)).size,
    shippingKnownCount: withTotal.length,
    medianPriceEur,
    meanPriceEur,
  };
}

function shouldWriteHistoryPoint(prev, next) {
  if (!next || next.offerCount <= 0 || !(next.minPriceEur > 0)) return false;
  if (!prev) return true;
  return (
    prev.minPriceEur !== next.minPriceEur ||
    prev.medianPriceEur !== next.medianPriceEur ||
    prev.meanPriceEur !== next.meanPriceEur ||
    prev.bestTotalEur !== next.bestTotalEur ||
    prev.bestStoreId !== next.bestStoreId ||
    prev.offerCount !== next.offerCount ||
    prev.storeCount !== next.storeCount ||
    prev.shippingKnownCount !== next.shippingKnownCount ||
    prev.sourceCoverage !== next.sourceCoverage
  );
}

/**
 * Full 10-step local simulation pipeline using fixtures — ZERO remote network or Firestore writes.
 */
export function simulatePipelineFromFixtures(fixture, options = {}) {
  const startedAtIso = options.startedAtIso || fixture?.capturedAtIso || new Date().toISOString();
  const dateKey = startedAtIso.slice(0, 10);
  const runId = normalizeSlugPart(options.runId || `sim-${dateKey}-${stableHashHex(startedAtIso)}`, 'sim-run', 80);
  const prevOffersByComp = fixture?.previousState?.offers || {};
  const prevHistoryByComp = fixture?.previousState?.priceHistory || {};
  const prevMetaBySlug = fixture?.previousState?.syncMeta || {};
  const results = Array.isArray(fixture?.results) ? fixture.results : [];

  const componentPatches = [];
  const offerPatches = [];
  const priceHistoryWrites = [];
  const priceHistorySkipped = [];
  const syncMetaPatches = [];
  const allFailedSources = [];
  const processedCategories = [];
  const errorMessages = [];

  let offersCreated = 0;
  let offersUpdated = 0;
  let offersUnchanged = 0;
  let offersMarkedStale = 0;
  let hasSuccessCategory = false;
  let hasPartialOrFailedCategory = false;

  for (const entry of results) {
    if (!ALLOWED_CATEGORIES.includes(entry?.category)) continue;
    const category = entry.category;
    processedCategories.push(category);
    const metaSlug = getSyncMetaSlug(category);
    const catFailedSources = Array.isArray(entry.failedSources)
      ? entry.failedSources.map((s) => sanitizeSecretFreeText(s, 60)).filter(Boolean)
      : [];
    for (const s of catFailedSources) allFailedSources.push(`${metaSlug}:${s}`);

    // Emit initial running state marker for simulation traceability
    const prevSuccess = prevMetaBySlug[metaSlug]?.lastSuccessAt ?? null;
    if (entry.status !== 'ok') {
      hasPartialOrFailedCategory = true;
      const errMsg = sanitizeSecretFreeText(entry.error || `Fallo en ${category}`, 240);
      errorMessages.push(errMsg);
      syncMetaPatches.push({
        docId: metaSlug,
        status: 'failed',
        lastAttemptAt: startedAtIso,
        lastSuccessAt: prevSuccess,
        lastSyncedAt: prevSuccess || startedAtIso,
        itemCount: 0,
        offerCount: 0,
        storeCount: 0,
        failedSources: catFailedSources,
        errorSummary: errMsg,
      });
      continue;
    }

    const catStores = new Set();
    let catOfferCount = 0;
    const comps = Array.isArray(entry.components) ? entry.components.slice(0, 50) : [];

    for (const item of comps) {
      const compId = buildComponentId(category, item);
      const existingNormalized = (prevOffersByComp[compId] || [])
        .map((o) => normalizeOfferRecord(compId, o, o.checkedAtIso || startedAtIso))
        .filter(Boolean);
      const incomingNormalized = (item.offers || [])
        .map((o) => normalizeOfferRecord(compId, o, startedAtIso))
        .filter(Boolean);

      const mergeResult = mergeOffers(
        existingNormalized,
        incomingNormalized,
        catFailedSources,
        startedAtIso
      );
      offersCreated += mergeResult.created.length;
      offersUpdated += mergeResult.updated.length;
      offersUnchanged += mergeResult.unchanged.length;
      offersMarkedStale += mergeResult.markedStale.length;

      const summary = computeSummary(mergeResult.mergedOffers);
      for (const o of mergeResult.mergedOffers) {
        if (
          o.availabilityStatus !== 'unconfirmed_last_sync' &&
          o.availabilityStatus !== 'stale_suspect' &&
          o.availabilityStatus !== 'confirmed_unavailable'
        ) {
          catStores.add(o.storeId);
        }
      }
      catOfferCount += summary.offerCount;

      componentPatches.push({
        docId: compId,
        category,
        name: String(item.name || compId).slice(0, 140),
        benchmarkScore: Math.round(Number(item.benchmarkScore || 0)),
        ...summary,
        fieldPaths: COMPONENT_PATCH_FIELDS,
      });

      for (const offer of [...mergeResult.created, ...mergeResult.updated, ...mergeResult.markedStale]) {
        offerPatches.push({
          componentId: compId,
          offerId: offer.offerId,
          storeId: offer.storeId,
          priceEur: offer.priceEur,
          shippingEur: offer.shippingEur,
          totalPriceEur: offer.totalPriceEur,
          availabilityStatus: offer.availabilityStatus,
          url: offer.url,
          originalUrl: offer.originalUrl,
          fieldPaths: OFFER_PATCH_FIELDS,
        });
      }

      if (summary.offerCount > 0 && summary.bestPriceEur !== null) {
        const candidatePoint = {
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
          sourceCoverage: summary.storeCount,
          capturedAt: startedAtIso,
        };
        const prevPoints = prevHistoryByComp[compId] || {};
        const prevKeys = Object.keys(prevPoints).sort();
        const prevLatest = prevPoints[dateKey] || (prevKeys.length > 0 ? prevPoints[prevKeys[prevKeys.length - 1]] : null);
        if (shouldWriteHistoryPoint(prevLatest, candidatePoint)) {
          priceHistoryWrites.push({componentId: compId, dateKey, point: candidatePoint});
        } else {
          priceHistorySkipped.push({componentId: compId, dateKey, reason: 'unchanged'});
        }
      } else {
        priceHistorySkipped.push({componentId: compId, dateKey, reason: 'no_valid_offer'});
      }
    }

    const catStatus = catFailedSources.length > 0 ? 'partial' : 'success';
    if (catStatus === 'success') hasSuccessCategory = true;
    else hasPartialOrFailedCategory = true;

    syncMetaPatches.push({
      docId: metaSlug,
      category,
      status: catStatus,
      lastAttemptAt: startedAtIso,
      lastSuccessAt: catStatus === 'success' ? startedAtIso : prevSuccess,
      lastSyncedAt: catStatus === 'success' ? startedAtIso : prevSuccess || startedAtIso,
      itemCount: comps.length,
      offerCount: catOfferCount,
      storeCount: catStores.size,
      failedSources: catFailedSources,
      errorSummary: catFailedSources.length > 0 ? `Fuentes fallidas: ${catFailedSources.join(', ')}` : '',
    });
  }

  const finishedAtIso = options.finishedAtIso || startedAtIso;
  const overallStatus = !hasSuccessCategory && hasPartialOrFailedCategory
    ? 'failed'
    : hasPartialOrFailedCategory
      ? 'partial'
      : 'success';
  const durationMs = Math.max(0, (Date.parse(finishedAtIso) || 0) - (Date.parse(startedAtIso) || 0));

  const syncLog = {
    runId,
    startedAt: startedAtIso,
    finishedAt: finishedAtIso,
    status: overallStatus,
    categories: processedCategories,
    componentsProcessed: componentPatches.length,
    offersProcessed: offersCreated + offersUpdated + offersUnchanged + offersMarkedStale,
    offersCreated,
    offersUpdated,
    offersUnchanged,
    offersMarkedStale,
    failedSources: [...new Set(allFailedSources)],
    errorSummary: sanitizeSecretFreeText(errorMessages.join(' | '), 240),
    durationMs,
    createdAt: finishedAtIso,
    createdByUid: 'cron-service',
  };

  return {
    simulated: true,
    remoteWrites: 0,
    status: overallStatus,
    componentPatches,
    offerPatches,
    priceHistoryWrites,
    priceHistorySkipped,
    syncMetaPatches,
    syncLog,
  };
}

export function getSyncMetaSlug(category) {
  const slug = SYNC_META_SLUGS[category];
  if (!slug) {
    throw new Error(`Categoría no válida para sync_meta: ${String(category)}`);
  }
  return slug;
}

export function buildComponentId(category, item) {
  const prefix = COMPONENT_ID_PREFIXES[category];
  if (!prefix) {
    throw new Error(`Categoría no válida para ID de componente: ${String(category)}`);
  }
  if (
    typeof item?.id === 'string' &&
    SAFE_DOC_ID_REGEX.test(item.id) &&
    item.id.startsWith(`${prefix}-`)
  ) {
    return item.id;
  }
  return `${prefix}-${slugify(item?.name)}`;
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

export function buildFirestorePatchUrl(baseUrl, collectionPath, docId, fieldPaths) {
  const params = new URLSearchParams();
  for (const field of fieldPaths) {
    params.append('updateMask.fieldPaths', field);
  }
  const encodedId = encodeURIComponent(docId);
  return `${baseUrl}/${collectionPath}/${encodedId}?${params.toString()}`;
}

export function buildComponentPatchPayload(category, item, nowIso = new Date().toISOString()) {
  const allowedSet = new Set(COMPONENT_PATCH_FIELDS);
  const fields = {};
  const setField = (key, value) => {
    if (allowedSet.has(key)) {
      fields[key] = value;
    }
  };

  setField('category', toFirestoreValue(category));
  setField('name', toFirestoreValue(String(item.name).slice(0, 140)));
  setField('benchmarkScore', toFirestoreValue(Math.round(Number(item.benchmarkScore))));

  if (typeof item.brand === 'string' && item.brand.trim()) {
    setField('brand', toFirestoreValue(item.brand.trim().slice(0, 60)));
  }
  if (typeof item.secondaryMetricValue === 'string' && item.secondaryMetricValue.trim()) {
    setField('secondaryMetricValue', toFirestoreValue(item.secondaryMetricValue.trim().slice(0, 80)));
  }
  if (Array.isArray(item.specs) && item.specs.length > 0) {
    setField(
      'specs',
      toFirestoreValue(
        item.specs
          .filter((s) => typeof s === 'string' && s.trim())
          .map((s) => s.trim().slice(0, 120))
          .slice(0, 6)
      )
    );
  }
  const parsedYear = Number(item.releaseYear);
  if (Number.isInteger(parsedYear) && parsedYear >= 2000 && parsedYear <= 2035) {
    setField('releaseYear', toFirestoreValue(parsedYear));
  }
  if (typeof item.summary === 'string' && item.summary.trim()) {
    setField('summary', toFirestoreValue(item.summary.trim().slice(0, 320)));
  }

  const rawOffers = Array.isArray(item.offers) ? item.offers : [];
  const normalizedOffers = rawOffers
    .map((o) => normalizeOfferRecord(buildComponentId(category, item), o, nowIso))
    .filter(Boolean);
  const summary = computeSummary(normalizedOffers);
  if (summary.offerCount > 0 && summary.bestPriceEur !== null) {
    setField('bestPriceEur', toFirestoreValue(summary.bestPriceEur));
    setField('bestShippingEur', toFirestoreValue(summary.bestShippingEur));
    setField('bestTotalEur', toFirestoreValue(summary.bestTotalEur));
    setField('bestStoreId', toFirestoreValue(summary.bestStoreId));
    setField('offerCount', toFirestoreValue(summary.offerCount));
    setField('storeCount', toFirestoreValue(summary.storeCount));
  } else {
    const legacyPrice = Number(item.lowestPriceEur);
    if (Number.isFinite(legacyPrice) && legacyPrice > 0) {
      const legacyShipping = normalizeNullableShipping(item.shippingEur);
      const legacyTotal = computeTotalPriceEur(legacyPrice, legacyShipping);
      const legacyStoreId = String(item.storeId || '').trim();
      setField('bestPriceEur', toFirestoreValue(legacyPrice));
      setField('bestShippingEur', toFirestoreValue(legacyShipping));
      setField('bestTotalEur', toFirestoreValue(legacyTotal));
      if (legacyStoreId) {
        setField('bestStoreId', toFirestoreValue(legacyStoreId));
        setField('storeCount', toFirestoreValue(1));
      }
      setField('offerCount', toFirestoreValue(1));
    }
  }

  setField('updatedAt', {timestampValue: nowIso});
  setField('updatedByUid', toFirestoreValue('cron-service'));

  return {
    fields,
    fieldPaths: Object.keys(fields),
  };
}

export function buildSyncMetaPatchPayload(entry, nowIso = new Date().toISOString()) {
  const allowedSet = new Set(SYNC_META_PATCH_FIELDS);
  const fields = {};
  const setField = (key, value) => {
    if (allowedSet.has(key)) {
      fields[key] = value;
    }
  };

  setField('category', toFirestoreValue(entry.category));
  setField('lastSyncedAt', {timestampValue: nowIso});
  setField('scheduleLabel', toFirestoreValue('1 vez al día (cada 24 horas)'));
  setField('nextSyncLabel', toFirestoreValue('Próxima automática: en 24 horas'));
  setField('itemCount', toFirestoreValue(entry.components.length));
  setField(
    'offerCount',
    toFirestoreValue(
      entry.components.filter((c) => Number(c?.offers?.[0]?.priceEur ?? c?.lowestPriceEur) > 0).length
    )
  );
  if (Array.isArray(entry.sources) && entry.sources.length > 0) {
    setField('sourceUrls', toFirestoreValue(entry.sources.slice(0, 10).map((s) => s.url)));
    setField('sourceTitles', toFirestoreValue(entry.sources.slice(0, 10).map((s) => s.title)));
  }
  setField('updatedByUid', toFirestoreValue('cron-service'));

  return {
    fields,
    fieldPaths: Object.keys(fields),
  };
}

export function buildFirestoreBaseUrl(cfg) {
  const {projectId, firestoreDatabaseId} = resolveFirebaseConfig(cfg);
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(firestoreDatabaseId)}/documents`;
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
          error: data.error || 'Cuota diaria alcanzada.',
        });
        break;
      }

      if (!response.ok) {
        failed.push({
          category,
          status: response.status,
          error: data.error || `Error HTTP ${response.status} al sincronizar ${category}.`,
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
          error: categoryResult?.error || `Respuesta sin resultados válidos para ${category}.`,
        });
        continue;
      }

      succeeded.push(categoryResult);
    } catch (err) {
      failed.push({
        category,
        status: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {succeeded, failed, quotaHit};
}

export async function writeResultsToFirestore(results, {cfg, saJson, fetchImpl = fetch, dryRun = false}) {
  const baseUrl = buildFirestoreBaseUrl(cfg);
  const accessToken = dryRun ? 'DRY_RUN_TOKEN' : await getServiceAccountAccessToken(JSON.parse(saJson), fetchImpl);
  const operations = [];

  for (const entry of results) {
    if (entry.status !== 'ok' || !Array.isArray(entry.components) || entry.components.length === 0) {
      continue;
    }
    const metaSlug = getSyncMetaSlug(entry.category);

    for (const item of entry.components.slice(0, 50)) {
      if (!item?.name || !item?.benchmarkScore) continue;
      const compId = buildComponentId(entry.category, item);
      const {fields, fieldPaths} = buildComponentPatchPayload(entry.category, item);
      const url = buildFirestorePatchUrl(baseUrl, 'components', compId, fieldPaths);
      operations.push({type: 'component', category: entry.category, docId: compId, url, fieldPaths});

      if (!dryRun) {
        const res = await fetchImpl(url, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({fields}),
        });
        if (!res.ok) {
          console.warn(`Error guardando ${compId}: HTTP ${res.status}`);
        }
      }
    }

    const {fields: metaFields, fieldPaths: metaFieldPaths} = buildSyncMetaPatchPayload(entry);
    const metaUrl = buildFirestorePatchUrl(baseUrl, 'sync_meta', metaSlug, metaFieldPaths);
    operations.push({type: 'sync_meta', category: entry.category, docId: metaSlug, url: metaUrl, fieldPaths: metaFieldPaths});

    if (!dryRun) {
      const metaRes = await fetchImpl(metaUrl, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({fields: metaFields}),
      });
      if (!metaRes.ok) {
        console.warn(`Error guardando sync_meta/${metaSlug}: HTTP ${metaRes.status}`);
      } else {
        console.log(`Firestore actualizado: ${entry.category} -> sync_meta/${metaSlug} (${entry.components.length} modelos)`);
      }
    }
  }

  return operations;
}

async function main() {
  const simulateArg = process.argv.find((arg) => arg === '--simulate' || arg.startsWith('--simulate='));
  if (simulateArg) {
    const fixturePath = simulateArg.includes('=')
      ? path.resolve(process.cwd(), simulateArg.slice('--simulate='.length))
      : path.resolve(process.cwd(), 'scripts/fixtures/phase2-sample.json');
    const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
    const report = simulatePipelineFromFixtures(fixture);
    console.log(JSON.stringify({
      mode: 'local_simulation',
      remoteWrites: report.remoteWrites,
      status: report.status,
      components: report.componentPatches.length,
      offerPatches: report.offerPatches.length,
      priceHistoryWrites: report.priceHistoryWrites.length,
      priceHistorySkipped: report.priceHistorySkipped.length,
      syncMetaPatches: report.syncMetaPatches.length,
      syncLog: report.syncLog,
    }, null, 2));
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

  // Validate firebase-applet-config.json before performing any network call when Firestore writes are enabled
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

  if (SA_JSON && firebaseCfg && succeeded.length > 0) {
    const ops = await writeResultsToFirestore(succeeded, {
      cfg: firebaseCfg,
      saJson: SA_JSON,
      dryRun: DRY_RUN,
    });
    if (DRY_RUN) {
      console.log(`Modo dry-run: ${ops.length} operaciones PATCH simuladas sin escritura real.`);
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
    console.error(err);
    process.exit(1);
  });
}
