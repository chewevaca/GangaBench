#!/usr/bin/env node
/**
 * GangaBench — Fase 3B.3: Suite Integral End-to-End Offline
 *
 * Garantías:
 *  - Sustituye globalThis.fetch, http.request/get y https.request/get por guardias bloqueantes.
 *  - Cero peticiones HTTP reales (remoteRequests === 0).
 *  - Cero escrituras remotas en Firestore (remoteWrites === 0).
 *  - Clave RSA efímera generada en memoria únicamente para probar el flujo OAuth2 contra fetchImpl mockeado.
 *  - 100 % determinista y reproducible en Node.js 22 (sin dependencias adicionales).
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';

// ---------------------------------------------------------------------------
// 1. AISLAMIENTO TOTAL DE RED (antes de importar o ejecutar cualquier lógica)
// ---------------------------------------------------------------------------
let realRemoteRequests = 0;
let realRemoteWrites = 0;
const blockedAttempts = [];

function blockNetwork(kind, target) {
  realRemoteRequests += 1;
  blockedAttempts.push({kind, target: String(target ?? '')});
  throw new Error(`NETWORK_FORBIDDEN[${kind}]: ${String(target ?? '')}`);
}

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const method = String(init?.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') realRemoteWrites += 1;
  return blockNetwork(`fetch:${method}`, typeof input === 'string' ? input : input?.url);
};

const origHttpRequest = http.request;
const origHttpGet = http.get;
const origHttpsRequest = https.request;
const origHttpsGet = https.get;
http.request = (url, opts) => blockNetwork(`http.request:${opts?.method || 'GET'}`, typeof url === 'string' ? url : url?.hostname);
http.get = (url) => blockNetwork('http.get', typeof url === 'string' ? url : url?.hostname);
https.request = (url, opts) => blockNetwork(`https.request:${opts?.method || 'GET'}`, typeof url === 'string' ? url : url?.hostname);
https.get = (url) => blockNetwork('https.get', typeof url === 'string' ? url : url?.hostname);

// Importar módulos reales del pipeline (no realizan red al importarse)
import {
  ALLOWED_CATEGORIES,
  CANONICAL_STORE_IDS,
  COMPONENT_PATCH_FIELDS,
  COMPONENT_PRESERVED_EXTERNAL_FIELDS,
  DEFAULT_STALE_THRESHOLD_MS,
  OFFER_PATCH_FIELDS,
  OFFER_PRESERVED_EXTERNAL_FIELDS,
  PRICE_HISTORY_PATCH_FIELDS,
  SYNC_ACTOR_TYPES,
  SYNC_LOG_FIELDS,
  SYNC_META_PATCH_FIELDS,
  SYNC_META_SLUGS,
  buildCanonicalComponentId,
  buildDailyPriceHistoryPoint,
  buildStableOfferId,
  buildSyncMetaDoc,
  buildSyncRunLogDoc,
  buildUtcDateKey,
  compareIsoTimestampsDesc,
  compareOffersByKnownTotal,
  compareOffersForBest,
  computeComponentPriceSummary,
  computeTotalPriceEur,
  deduplicateIncomingOffers,
  detectOfferCollisions,
  isOfferContentChanged,
  isOfferEligibleForSummary,
  isValidDateKey,
  isValidIsoTimestamp,
  isValidPriceEur,
  isValidShippingEur,
  isValidStoreId,
  mergeOffersWithPrevious,
  normalizeAvailabilityStatus,
  normalizeIsoTimestamp,
  normalizeNullableShipping,
  normalizeOfferDoc,
  normalizeOfferUrl,
  normalizePriceSource,
  sanitizeSecretFreeText,
  shouldWritePriceHistoryPoint,
} from '../src/data/catalogModel.ts';
import {
  formatCheckedDate,
  formatShipping,
  formatShortDate,
} from '../src/utils/format.ts';
import {
  buildComponentId,
  buildComponentPatchPayload,
  buildFirestoreBaseUrl,
  buildFirestorePatchUrl,
  buildOfferPatchPayload,
  buildPriceHistoryPatchPayload,
  buildSyncLogPatchPayload,
  buildSyncMetaPatchPayload,
  fromFirestoreDoc,
  fromFirestoreValue,
  getSyncMetaSlug,
  parseTargetCategories,
  planSyncOperations,
  resolveFirebaseConfig,
  runSequentialCategorySync,
  simulatePipelineFromFixtures,
  toFirestoreValue,
  writeResultsToFirestore,
} from './sync-daily.mjs';

const TEST_CFG = {
  projectId: 'sodium-orb-3m2sj',
  firestoreDatabaseId: 'ai-studio-preciobench-1ce95a78-0095-4d12-b374-d22c7d859dfa',
};
const EXPECTED_BASE_URL =
  'https://firestore.googleapis.com/v1/projects/sodium-orb-3m2sj/databases/ai-studio-preciobench-1ce95a78-0095-4d12-b374-d22c7d859dfa/documents';

// Clave RSA efímera local (NO es una credencial real)
const ephemeralKeyPair = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: {type: 'pkcs8', format: 'pem'},
  publicKeyEncoding: {type: 'spki', format: 'pem'},
});
const MOCK_SA_JSON = JSON.stringify({
  client_email: 'offline-test@sodium-orb-3m2sj.iam.gserviceaccount.com',
  private_key: ephemeralKeyPair.privateKey,
});

// Adaptador REST Firestore en memoria (permite probar GET/PATCH/updateMask/errores/reintentos offline)
function createInMemoryFirestoreTransport(options = {}) {
  const store = new Map(); // fullPath ("sync_meta/cpu", "components/id", "components/id/offers/oid", ...) -> doc fields map
  const calls = [];
  const faults = options.faults || null; // ({ method, url, docPath, opIndex }) => { status, body, throwError, rawText } | null
  let mockReads = 0;
  let mockWrites = 0;
  let opIndex = 0;

  function seed(docPath, plainObj) {
    const fields = {};
    for (const [k, v] of Object.entries(plainObj)) {
      if (v === undefined) continue;
      if (
        (k === 'updatedAt' || k === 'createdAt' || k === 'lastAttemptAt' || k === 'lastSuccessAt' || k === 'lastSyncedAt' || k === 'capturedAt') &&
        typeof v === 'string' &&
        normalizeIsoTimestamp(v)
      ) {
        fields[k] = {timestampValue: normalizeIsoTimestamp(v)};
      } else {
        fields[k] = toFirestoreValue(v);
      }
    }
    store.set(docPath, fields);
  }

  function getPlain(docPath) {
    const fields = store.get(docPath);
    if (!fields) return null;
    return fromFirestoreDoc({name: `${EXPECTED_BASE_URL}/${docPath}`, fields});
  }

  function listCollection(prefix) {
    const docs = [];
    const norm = prefix.endsWith('/') ? prefix : `${prefix}/`;
    for (const [p, fields] of store.entries()) {
      if (p.startsWith(norm) && !p.slice(norm.length).includes('/')) {
        docs.push({name: `${EXPECTED_BASE_URL}/${p}`, fields});
      }
    }
    return docs;
  }

  function makeJsonResponse(status, data) {
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() {
        return data;
      },
      async text() {
        return JSON.stringify(data);
      },
    };
  }

  async function fetchImpl(urlStr, init = {}) {
    const url = String(urlStr);
    const method = String(init.method || 'GET').toUpperCase();
    const currentIdx = opIndex++;

    // Intercept OAuth2 token endpoint (offline only)
    if (url === 'https://oauth2.googleapis.com/token' && method === 'POST') {
      calls.push({method, url, docPath: '__oauth2__'});
      const fault = faults ? faults({method, url, docPath: '__oauth2__', opIndex: currentIdx}) : null;
      if (fault?.throwError) throw fault.throwError;
      if (fault?.status) return makeJsonResponse(fault.status, fault.body ?? {error: 'mock_oauth_fail'});
      return makeJsonResponse(200, {access_token: 'MOCK_OFFLINE_TOKEN', expires_in: 3600});
    }

    // Reject anything outside the custom Firestore DB
    if (!url.startsWith(`${EXPECTED_BASE_URL}/`)) {
      blockNetwork(`mock_disallowed_url:${method}`, url);
    }
    if (url.includes('(default)')) {
      throw new Error('FORBIDDEN_DEFAULT_DATABASE_USED');
    }

    const parsed = new URL(url);
    const docPathRaw = parsed.pathname.slice(parsed.pathname.indexOf('/documents/') + '/documents/'.length);
    const docPath = docPathRaw.split('/').map(decodeURIComponent).join('/');
    calls.push({method, url, docPath, mask: parsed.searchParams.getAll('updateMask.fieldPaths'), body: init.body ? JSON.parse(init.body) : null});

    const fault = faults ? faults({method, url, docPath, opIndex: currentIdx}) : null;
    if (fault?.throwError) throw fault.throwError;
    if (fault?.rawText !== undefined) {
      return {
        ok: (fault.status ?? 200) >= 200 && (fault.status ?? 200) < 300,
        status: fault.status ?? 200,
        async json() {
          return JSON.parse(fault.rawText);
        },
      };
    }
    if (fault?.status) {
      return makeJsonResponse(fault.status, fault.body ?? {error: {status: fault.status, message: 'Injected fault'}});
    }

    if (method === 'GET') {
      mockReads += 1;
      if (parsed.searchParams.has('pageSize')) {
        const docs = listCollection(docPath);
        return makeJsonResponse(200, {documents: docs});
      }
      const existing = store.get(docPath);
      if (!existing) return makeJsonResponse(404, {error: {code: 404, message: 'NOT_FOUND'}});
      return makeJsonResponse(200, {name: `${EXPECTED_BASE_URL}/${docPath}`, fields: existing});
    }

    if (method === 'PATCH') {
      mockWrites += 1;
      const body = JSON.parse(init.body || '{}');
      const incomingFields = body.fields || {};
      const mask = parsed.searchParams.getAll('updateMask.fieldPaths');
      const prevFields = store.get(docPath) ? {...store.get(docPath)} : {};
      if (mask.length > 0) {
        for (const fieldName of mask) {
          if (fieldName in incomingFields) {
            prevFields[fieldName] = incomingFields[fieldName];
          }
        }
      } else {
        Object.assign(prevFields, incomingFields);
      }
      store.set(docPath, prevFields);
      return makeJsonResponse(200, {name: `${EXPECTED_BASE_URL}/${docPath}`, fields: prevFields});
    }

    throw new Error(`UNEXPECTED_METHOD_IN_MOCK: ${method} ${docPath}`);
  }

  return {
    store,
    calls,
    seed,
    getPlain,
    listCollection,
    fetchImpl,
    get stats() {
      return {mockReads, mockWrites, totalCalls: calls.length};
    },
  };
}

function makeBaseOffer(overrides = {}) {
  return {
    storeId: 'alternate_es',
    variant: 'AMD Ryzen 7 7800X3D Box',
    sellerName: 'Alternate España',
    sellerType: 'store',
    condition: 'new',
    priceEur: 349.0,
    shippingEur: 5.99,
    inStock: true,
    priceSource: 'direct_html',
    url: 'https://www.alternate.es/AMD/Ryzen-7-7800X3D/html/product/1901592',
    ...overrides,
  };
}

function makeBaseComponent(overrides = {}) {
  return {
    id: 'cpu-amd-ryzen-7-7800x3d',
    name: 'AMD Ryzen 7 7800X3D',
    brand: 'AMD',
    benchmarkScore: 34250,
    secondaryMetricValue: '8 cores / 16 threads',
    specs: ['AM5', '3D V-Cache', '120W TDP'],
    releaseYear: 2023,
    summary: 'Procesador orientado a gaming de alta eficiencia.',
    offers: [makeBaseOffer()],
    ...overrides,
  };
}

function normalizeDynamicFields(plan) {
  // Normaliza únicamente campos temporales dinámicos generados por reloj de ejecución si difieren;
  // en esta suite usamos startedAtIso fijo así que hasta los timestamps coinciden bit a bit.
  return {
    status: plan.status,
    dateKey: plan.dateKey,
    runId: plan.runId,
    counts: plan.counts,
    offerCollisions: plan.offerCollisions,
    skippedOperations: plan.skippedOperations,
    components: plan.componentPatches.map((c) => ({
      docId: c.docId,
      category: c.category,
      isNew: c.isNew,
      bestPriceEur: c.bestPriceEur,
      bestShippingEur: c.bestShippingEur,
      bestTotalEur: c.bestTotalEur,
      bestStoreId: c.bestStoreId,
      offerCount: c.offerCount,
      storeCount: c.storeCount,
      fieldPaths: [...c.fieldPaths].sort(),
      fields: c.fields,
    })),
    offers: plan.offerPatches.map((o) => ({
      action: o.action,
      componentId: o.componentId,
      offerId: o.offerId,
      storeId: o.storeId,
      priceEur: o.priceEur,
      shippingEur: o.shippingEur,
      totalPriceEur: o.totalPriceEur,
      availabilityStatus: o.availabilityStatus,
      url: o.url,
      originalUrl: o.originalUrl,
      fieldPaths: [...o.fieldPaths].sort(),
      fields: o.fields,
    })),
    priceHistory: plan.priceHistoryWrites.map((h) => ({
      componentId: h.componentId,
      dateKey: h.dateKey,
      fieldPaths: [...h.fieldPaths].sort(),
      point: h.point,
      fields: h.fields,
    })),
    priceHistorySkipped: plan.priceHistorySkipped,
    syncMeta: plan.syncMetaPatches.map((m) => ({
      docId: m.docId,
      category: m.category,
      status: m.status,
      itemCount: m.itemCount,
      offerCount: m.offerCount,
      storeCount: m.storeCount,
      lastSuccessAt: m.lastSuccessAt,
      failedSources: m.failedSources,
      fieldPaths: [...m.fieldPaths].sort(),
      fields: m.fields,
    })),
    syncLogFields: plan.syncLogPatch.fields,
    syncLogFieldPaths: [...plan.syncLogPatch.fieldPaths].sort(),
  };
}

// ---------------------------------------------------------------------------
// 2. REGISTRO Y EJECUCIÓN DE CASOS
// ---------------------------------------------------------------------------
const results = [];
const findings = [];

async function test(id, group, name, fn) {
  const beforeReqs = realRemoteRequests;
  try {
    const note = await fn();
    if (realRemoteRequests !== beforeReqs) {
      throw new Error(`REAL_NETWORK_ATTEMPT_DETECTED (${realRemoteRequests - beforeReqs})`);
    }
    results.push({id, group, name, status: 'PASS', note: note || undefined});
  } catch (err) {
    results.push({
      id,
      group,
      name,
      status: 'FAIL',
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function main() {
  const NOW = '2026-12-23T10:00:00.000Z';
  const PREV = '2026-12-22T10:00:00.000Z';
  const OLD_96H = '2026-12-19T08:00:00.000Z';

  const fixturePath = path.resolve(process.cwd(), 'scripts/fixtures/phase2-sample.json');
  const sampleFixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

  // ===== SECCIÓN 5: AISLAMIENTO DE RED =====
  await test('NET-01', 'Aislamiento', 'globalThis.fetch bloqueado y lanza excepción controlada', async () => {
    let threw = false;
    const saved = realRemoteRequests;
    const savedAttempts = blockedAttempts.length;
    try {
      await globalThis.fetch('https://firestore.googleapis.com/v1/test', {method: 'PATCH'});
    } catch (e) {
      threw = String(e.message).includes('NETWORK_FORBIDDEN');
    }
    assert.equal(threw, true);
    assert.equal(realRemoteRequests, saved + 1);
    // Revertir exclusivamente el intento sintético del propio autotest del guardia
    realRemoteRequests = saved;
    realRemoteWrites = 0;
    blockedAttempts.length = savedAttempts;
    return 'guardia fetch verificada y contador restaurado tras autotest sintético';
  });

  await test('NET-02', 'Aislamiento', 'simulatePipelineFromFixtures ejecuta phase2-sample.json con 0 red', () => {
    const sim = simulatePipelineFromFixtures(sampleFixture);
    assert.equal(sim.simulated, true);
    assert.equal(sim.remoteWrites, 0);
    assert.equal(sim.counts.components, 3);
    assert.equal(sim.counts.syncLogs, 1);
  });

  await test('NET-03', 'Aislamiento', 'writeResultsToFirestore con dryRun:true no invoca fetchImpl ni OAuth2', async () => {
    let calls = 0;
    const ops = await writeResultsToFirestore(sampleFixture.results, {
      cfg: TEST_CFG,
      dryRun: true,
      previousState: sampleFixture.previousState,
      startedAtIso: sampleFixture.capturedAtIso,
      fetchImpl: async () => {
        calls += 1;
        throw new Error('NO_DEBE_LLAMARSE');
      },
    });
    assert.equal(calls, 0);
    assert.equal(ops.report.dryRun, true);
    assert.equal(ops.report.remoteWrites, 0);
  });

  // ===== SECCIÓN 6: PRUEBAS INTEGRALES DEL CATÁLOGO (10 casos) =====
  await test('CAT-01', 'Catálogo', 'Componente nuevo crea documento, ofertas, histórico y sync_meta', async () => {
    const transport = createInMemoryFirestoreTransport();
    const ops = await writeResultsToFirestore(
      [{category: 'CPU', status: 'ok', sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark'}], failedSources: [], components: [makeBaseComponent()]}],
      {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW}
    );
    assert.equal(ops.report.status, 'success');
    assert.equal(ops.report.counts.components, 1);
    assert.equal(ops.report.counts.offersCreated, 1);
    assert.equal(ops.report.counts.priceHistoryWritten, 1);
    assert.equal(transport.getPlain('components/cpu-amd-ryzen-7-7800x3d').bestTotalEur, 354.99);
    assert.equal(transport.getPlain('components/cpu-amd-ryzen-7-7800x3d').offerCount, 1);
  });

  await test('CAT-02', 'Catálogo', 'Componente existente sin cambios no duplica ni altera ofertas', async () => {
    const transport = createInMemoryFirestoreTransport();
    const resultsPayload = [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent()]}];
    await writeResultsToFirestore(resultsPayload, {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW});
    const run2 = await writeResultsToFirestore(resultsPayload, {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW});
    assert.equal(run2.report.counts.offersCreated, 0);
    assert.equal(run2.report.counts.offersUpdated, 0);
    assert.equal(run2.report.counts.offersUnchanged, 1);
    assert.equal(run2.report.counts.priceHistoryWritten, 0);
    assert.equal(run2.report.counts.priceHistorySkipped, 1);
  });

  await test('CAT-03', 'Catálogo', 'Componente con cambios de especificaciones actualiza specs y score', async () => {
    const transport = createInMemoryFirestoreTransport();
    transport.seed('components/cpu-amd-ryzen-7-7800x3d', {
      componentId: 'cpu-amd-ryzen-7-7800x3d',
      category: 'CPU',
      name: 'AMD Ryzen 7 7800X3D',
      brand: 'AMD',
      benchmarkScore: 34000,
      secondaryMetricValue: '8 cores / 16 threads',
      specs: ['AM5', '120W TDP'],
      releaseYear: 2023,
      summary: 'Old',
    });
    const updatedComp = makeBaseComponent({benchmarkScore: 34500, specs: ['AM5', '3D V-Cache', '120W TDP', '96MB L3']});
    await writeResultsToFirestore(
      [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [updatedComp]}],
      {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW}
    );
    const saved = transport.getPlain('components/cpu-amd-ryzen-7-7800x3d');
    assert.equal(saved.benchmarkScore, 34500);
    assert.deepEqual(saved.specs, ['AM5', '3D V-Cache', '120W TDP', '96MB L3']);
  });

  await test('CAT-04', 'Catálogo', 'Identificadores externos EAN/GTIN/MPN se preservan intactos (nunca en updateMask)', async () => {
    const transport = createInMemoryFirestoreTransport();
    transport.seed('components/cpu-amd-ryzen-7-7800x3d', {
      componentId: 'cpu-amd-ryzen-7-7800x3d',
      category: 'CPU',
      name: 'AMD Ryzen 7 7800X3D',
      brand: 'AMD',
      benchmarkScore: 34250,
      ean: '0730143314930',
      gtin: '00730143314930',
      mpn: '100-100000910WOF',
      manufacturerSku: 'AMD-7800X3D',
    });
    const incomingWithNewEan = makeBaseComponent({ean: '9999999999999', gtin: '8888888888888', mpn: 'OVERWRITE'});
    await writeResultsToFirestore(
      [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [incomingWithNewEan]}],
      {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW}
    );
    const saved = transport.getPlain('components/cpu-amd-ryzen-7-7800x3d');
    assert.equal(saved.ean, '0730143314930');
    assert.equal(saved.gtin, '00730143314930');
    assert.equal(saved.mpn, '100-100000910WOF');
    assert.equal(saved.manufacturerSku, 'AMD-7800X3D');
    const compCall = transport.calls.find((c) => c.method === 'PATCH' && c.docPath === 'components/cpu-amd-ryzen-7-7800x3d');
    for (const preserved of COMPONENT_PRESERVED_EXTERNAL_FIELDS) {
      assert.equal(compCall.mask.includes(preserved), false);
    }
    return 'sync-daily.mjs preserva EAN/GTIN/MPN existentes excluyéndolos del updateMask';
  });

  await test('CAT-05', 'Catálogo', 'Componente nuevo sin ofertas válidas almacena null/0 (nunca precio 0 artificial)', () => {
    const plan = planSyncOperations({
      results: [{category: 'Hard Drive', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({id: 'hard-drive-samsung-990', name: 'Samsung 990 PRO', brand: 'Samsung', benchmarkScore: 45000, offers: []})]}],
      startedAtIso: NOW,
    });
    const c = plan.componentPatches[0];
    assert.equal(c.bestPriceEur, null);
    assert.equal(c.bestShippingEur, null);
    assert.equal(c.bestTotalEur, null);
    assert.equal(c.offerCount, 0);
    assert.equal(plan.priceHistoryWrites.length, 0);
    assert.equal(plan.priceHistorySkipped[0].reason, 'no_valid_offer');
  });

  await test('CAT-06', 'Catálogo', 'Componente con múltiples ofertas válidas calcula resumen coherente', () => {
    const comp = makeBaseComponent({
      offers: [
        makeBaseOffer({storeId: 'alternate_es', priceEur: 349, shippingEur: 5.99}), // 354.99
        makeBaseOffer({storeId: 'pccomponentes', sellerName: 'PcComponentes', priceEur: 350, shippingEur: 0, url: 'https://www.pccomponentes.com/ryzen-7-7800x3d'}), // 350.00
        makeBaseOffer({storeId: 'lifeinformatica', sellerName: 'LIFE', priceEur: 330, shippingEur: null, url: 'https://lifeinformatica.com/7800x3d'}), // total null
      ],
    });
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [comp]}],
      startedAtIso: NOW,
    });
    const c = plan.componentPatches[0];
    assert.equal(c.offerCount, 3);
    assert.equal(c.storeCount, 3);
    assert.equal(c.shippingKnownCount, 2);
    assert.equal(c.bestPriceEur, 330);
    assert.equal(c.bestTotalEur, 350);
    assert.equal(c.bestStoreId, 'pccomponentes');
  });

  await test('CAT-07', 'Catálogo', 'Componente ausente en respuesta parcial NO se borra de Firestore', async () => {
    const transport = createInMemoryFirestoreTransport();
    transport.seed('components/cpu-keep-me', {componentId: 'cpu-keep-me', category: 'CPU', name: 'CPU Persistente', bestPriceEur: 299, bestTotalEur: 299, offerCount: 1});
    await writeResultsToFirestore(
      [{category: 'CPU', status: 'ok', sources: [], failedSources: ['pccomponentes'], components: [makeBaseComponent()]}],
      {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW}
    );
    assert.ok(transport.getPlain('components/cpu-keep-me'));
    assert.equal(transport.getPlain('components/cpu-keep-me').bestPriceEur, 299);
    assert.equal(transport.calls.some((c) => c.method === 'DELETE'), false);
  });

  await test('CAT-08', 'Catálogo', 'Componente cuya categoría falla mantiene datos previos y lastSuccessAt', async () => {
    const transport = createInMemoryFirestoreTransport();
    transport.seed('sync_meta/ram', {category: 'RAM', status: 'success', lastSuccessAt: PREV});
    transport.seed('components/ram-ddr5-32gb', {componentId: 'ram-ddr5-32gb', category: 'RAM', name: 'DDR5 32GB', bestPriceEur: 119});
    const ops = await writeResultsToFirestore(
      [{category: 'RAM', status: 'failed', error: 'PassMark 503', failedSources: ['passmark'], sources: [], components: []}],
      {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW}
    );
    assert.equal(ops.report.status, 'failed');
    assert.equal(transport.getPlain('components/ram-ddr5-32gb').bestPriceEur, 119);
    assert.equal(transport.getPlain('sync_meta/ram').lastSuccessAt, PREV);
    assert.equal(transport.getPlain('sync_meta/ram').status, 'failed');
  });

  await test('CAT-09', 'Catálogo', 'Componente con datos incompletos (sin nombre o score <= 0) se omite sin romper el lote', () => {
    const plan = planSyncOperations({
      results: [{
        category: 'CPU',
        status: 'ok',
        sources: [],
        failedSources: [],
        components: [
          {id: 'cpu-bad-1', name: '', benchmarkScore: 1000, offers: []},
          {id: 'cpu-bad-2', name: 'Sin Score', benchmarkScore: 0, offers: []},
          makeBaseComponent(),
        ],
      }],
      startedAtIso: NOW,
    });
    assert.equal(plan.counts.components, 1);
    assert.equal(plan.counts.skippedOperations, 2);
    assert.equal(plan.componentPatches[0].docId, 'cpu-amd-ryzen-7-7800x3d');
  });

  await test('CAT-10', 'Catálogo', 'Componente con identificador inválido (path traversal) se sanea de forma segura', () => {
    const safeId = buildComponentId('CPU', {id: 'cpu/../../etc/passwd', name: 'AMD Ryzen 9 9950X'});
    assert.match(safeId, /^cpu-[a-z0-9-]+$/);
    assert.equal(safeId.includes('/'), false);
    assert.equal(safeId.includes('..'), false);
  });

  // ===== SECCIÓN 7: PRUEBAS INTEGRALES DE OFERTAS (20 casos) =====
  await test('OFF-01', 'Ofertas', 'Oferta nueva recibe offerId determinista y createdAt', () => {
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent()]}],
      startedAtIso: NOW,
    });
    const op = plan.offerPatches[0];
    assert.equal(op.action, 'create');
    assert.equal(op.fieldPaths.includes('createdAt'), true);
    assert.equal(op.fields.createdAt.timestampValue, NOW);
    assert.match(op.offerId, /^alternate-es-/);
  });

  await test('OFF-02', 'Ofertas', 'Oferta existente sin cambios no genera PATCH', () => {
    const existing = normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer(), createdAt: PREV}, {nowIso: PREV, updatedByUid: 'cron-service'});
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent()]}],
      previousState: {offers: {'cpu-amd-ryzen-7-7800x3d': [existing]}},
      startedAtIso: NOW,
    });
    assert.equal(plan.counts.offersUnchanged, 1);
    assert.equal(plan.counts.offerPatches, 0);
  });

  await test('OFF-03', 'Ofertas', 'Oferta con cambio de precio actualiza preservando createdAt', () => {
    const existing = normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer({priceEur: 369}), createdAt: PREV}, {nowIso: PREV, updatedByUid: 'cron-service'});
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [makeBaseOffer({priceEur: 339})]})]}],
      previousState: {offers: {'cpu-amd-ryzen-7-7800x3d': [existing]}},
      startedAtIso: NOW,
    });
    assert.equal(plan.counts.offersUpdated, 1);
    assert.equal(plan.offerPatches[0].action, 'update');
    assert.equal(plan.offerPatches[0].priceEur, 339);
    assert.equal(plan.offerPatches[0].fieldPaths.includes('createdAt'), false);
  });

  await test('OFF-04', 'Ofertas', 'Oferta con cambio de envío recalcula totalPriceEur', () => {
    const existing = normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer({shippingEur: 5.99}), createdAt: PREV}, {nowIso: PREV, updatedByUid: 'cron-service'});
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [makeBaseOffer({shippingEur: 0})]})]}],
      previousState: {offers: {'cpu-amd-ryzen-7-7800x3d': [existing]}},
      startedAtIso: NOW,
    });
    assert.equal(plan.counts.offersUpdated, 1);
    assert.equal(plan.offerPatches[0].shippingEur, 0);
    assert.equal(plan.offerPatches[0].totalPriceEur, 349);
  });

  await test('OFF-05', 'Ofertas', 'Oferta con cambio de disponibilidad actualiza status y lastSeenAt', () => {
    const existing = normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer({inStock: true}), createdAt: PREV}, {nowIso: PREV, updatedByUid: 'cron-service'});
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [makeBaseOffer({inStock: false})]})]}],
      previousState: {offers: {'cpu-amd-ryzen-7-7800x3d': [existing]}},
      startedAtIso: NOW,
    });
    assert.equal(plan.counts.offersUpdated, 1);
    assert.equal(plan.offerPatches[0].availabilityStatus, 'confirmed_out_of_stock');
    assert.equal(plan.offerPatches[0].fields.lastSeenAt.stringValue, NOW);
  });

  await test('OFF-06', 'Ofertas', 'Oferta con cambio de vendedor genera offerId distinto sin sobrescribir la original', () => {
    const idA = buildStableOfferId({componentId: 'cpu-amd-ryzen-7-7800x3d', storeId: 'amazon_es', variant: 'Box', sellerName: 'Amazon ES', condition: 'new'});
    const idB = buildStableOfferId({componentId: 'cpu-amd-ryzen-7-7800x3d', storeId: 'amazon_es', variant: 'Box', sellerName: 'Marketplace Tech', condition: 'new'});
    assert.notEqual(idA, idB);
  });

  await test('OFF-07', 'Ofertas', 'Ofertas duplicadas en mismo lote entrante se consolidan en 1 único PATCH (F-3B3-01 resuelto)', () => {
    const dupOffer = makeBaseOffer();
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [dupOffer, {...dupOffer}]})]}],
      startedAtIso: NOW,
    });
    assert.equal(plan.componentPatches[0].offerCount, 1);
    assert.equal(plan.offerCollisions.length, 0);
    assert.equal(plan.counts.offersCreated, 1);
    assert.equal(plan.counts.offerPatches, 1);
    assert.equal(plan.offerPatches.length, 1);
    return 'F-3B3-01 resuelto: summary.offerCount=1, offersCreated=1, offerPatches=1';
  });

  await test('OFF-08', 'Ofertas', 'Colisión de identificadores offerId bloquea sobrescritura y degrada a partial', () => {
    const o1 = normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', offerId: 'forced-dup-id', storeId: 'amazon_es', sellerName: 'Amazon ES', variant: 'A', priceEur: 300, url: 'https://www.amazon.es/dp/A'}, {nowIso: NOW, updatedByUid: 'cron-service'});
    const o2 = normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', offerId: 'forced-dup-id', storeId: 'pccomponentes', sellerName: 'PcComponentes', variant: 'B', priceEur: 310, url: 'https://www.pccomponentes.com/b'}, {nowIso: NOW, updatedByUid: 'cron-service'});
    const col = detectOfferCollisions([o1, o2]);
    assert.equal(col.hasCollisions, true);
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [{...o1}, {...o2}]})]}],
      startedAtIso: NOW,
    });
    assert.equal(plan.status, 'partial');
    assert.equal(plan.counts.offerCollisions, 1);
    assert.equal(plan.offerPatches.filter((p) => p.offerId === 'forced-dup-id').length, 0);
  });

  await test('OFF-09', 'Ofertas', 'URL normalizada conserva parámetros funcionales y ordena query string', () => {
    const res = normalizeOfferUrl('https://lifeinformatica.com/tienda/amd/?z=2&a=1#frag');
    assert.equal(res.url, 'https://lifeinformatica.com/tienda/amd/?a=1&z=2');
    assert.equal(res.originalUrl, 'https://lifeinformatica.com/tienda/amd/?z=2&a=1#frag');
  });

  await test('OFF-10', 'Ofertas', 'Parámetros de tracking eliminados en url y conservados en originalUrl', () => {
    const raw = 'https://www.alternate.es/AMD/7800X3D?utm_source=google&utm_campaign=xmas&gclid=abc&fbclid=xyz&tag=aff&id=123';
    const res = normalizeOfferUrl(raw);
    assert.equal(res.url, 'https://www.alternate.es/AMD/7800X3D?id=123');
    assert.equal(res.originalUrl, raw);
    assert.equal(res.url.includes('utm_'), false);
    assert.equal(res.url.includes('gclid'), false);
    assert.equal(res.url.includes('fbclid'), false);
  });

  await test('OFF-11', 'Ofertas', 'Oferta sin EAN se normaliza y persiste correctamente', () => {
    const doc = normalizeOfferDoc({componentId: 'cpu-x', ...makeBaseOffer()}, {nowIso: NOW, updatedByUid: 'cron-service'});
    assert.ok(doc && !('ean' in doc));
  });

  await test('OFF-12', 'Ofertas', 'Oferta sin GTIN se normaliza y persiste correctamente', () => {
    const doc = normalizeOfferDoc({componentId: 'cpu-x', ...makeBaseOffer()}, {nowIso: NOW, updatedByUid: 'cron-service'});
    assert.ok(doc && !('gtin' in doc));
  });

  await test('OFF-13', 'Ofertas', 'Oferta sin MPN se normaliza y persiste correctamente', () => {
    const doc = normalizeOfferDoc({componentId: 'cpu-x', ...makeBaseOffer()}, {nowIso: NOW, updatedByUid: 'cron-service'});
    assert.ok(doc && !('mpn' in doc));
  });

  await test('OFF-14', 'Ofertas', 'Oferta con envío desconocido mantiene shippingEur=null y totalPriceEur=null', () => {
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [makeBaseOffer({shippingEur: null})]})]}],
      startedAtIso: NOW,
    });
    const op = plan.offerPatches[0];
    assert.equal(op.shippingEur, null);
    assert.equal(op.totalPriceEur, null);
    assert.equal(formatShipping(op.shippingEur), 'Envío por confirmar');
  });

  await test('OFF-15', 'Ofertas', 'Oferta con envío gratuito confirmado (0) calcula total=price', () => {
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [makeBaseOffer({shippingEur: 0})]})]}],
      startedAtIso: NOW,
    });
    const op = plan.offerPatches[0];
    assert.equal(op.shippingEur, 0);
    assert.equal(op.totalPriceEur, 349);
    assert.equal(formatShipping(op.shippingEur), 'Envío gratis');
  });

  await test('OFF-16', 'Ofertas', 'Oferta con envío conocido (>0) suma exactamente al total', () => {
    const doc = normalizeOfferDoc({componentId: 'cpu-x', ...makeBaseOffer({priceEur: 199.95, shippingEur: 4.95})}, {nowIso: NOW, updatedByUid: 'cron-service'});
    assert.equal(doc.shippingEur, 4.95);
    assert.equal(doc.totalPriceEur, 204.9);
    assert.match(formatShipping(doc.shippingEur), /^Envío\s+4,95\s*€$/);
  });

  await test('OFF-17', 'Ofertas', 'Oferta ausente en respuesta completa pasa a unconfirmed_last_sync o stale_suspect', () => {
    const recent = normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer({storeId: 'ldlc_es', sellerName: 'LDLC', url: 'https://www.ldlc.com/es-es/ficha/1.html', checkedAtIso: PREV}), createdAt: OLD_96H}, {nowIso: PREV, updatedByUid: 'cron-service'});
    const old = normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer({storeId: 'coolmod', sellerName: 'Coolmod', url: 'https://www.coolmod.com/1', checkedAtIso: OLD_96H}), createdAt: OLD_96H}, {nowIso: OLD_96H, updatedByUid: 'cron-service'});
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], checkedStores: ['alternate_es', 'ldlc_es', 'coolmod'], components: [makeBaseComponent()]}],
      previousState: {offers: {'cpu-amd-ryzen-7-7800x3d': [recent, old]}},
      startedAtIso: NOW,
    });
    const byStore = Object.fromEntries(plan.offerPatches.filter((p) => p.action === 'stale').map((p) => [p.storeId, p.availabilityStatus]));
    assert.equal(byStore.ldlc_es, 'unconfirmed_last_sync');
    assert.equal(byStore.coolmod, 'stale_suspect');
  });

  await test('OFF-18', 'Ofertas', 'Oferta ausente de tienda no comprobada en respuesta parcial permanece intacta', () => {
    const unchecked = normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer({storeId: 'pccomponentes', sellerName: 'PcComponentes', url: 'https://www.pccomponentes.com/1', checkedAtIso: OLD_96H}), createdAt: OLD_96H}, {nowIso: OLD_96H, updatedByUid: 'cron-service'});
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], checkedStores: ['alternate_es'], components: [makeBaseComponent()]}],
      previousState: {offers: {'cpu-amd-ryzen-7-7800x3d': [unchecked]}},
      startedAtIso: NOW,
    });
    assert.equal(plan.counts.offersMarkedStale, 0);
    assert.equal(plan.counts.offersUnchanged, 1);
    assert.equal(plan.offerPatches.some((p) => p.storeId === 'pccomponentes'), false);
  });

  await test('OFF-19', 'Ofertas', 'Tienda en failedSources no pierde ni degrada sus ofertas ni borra affiliate*', async () => {
    const transport = createInMemoryFirestoreTransport();
    const existing = normalizeOfferDoc({
      componentId: 'cpu-amd-ryzen-7-7800x3d',
      ...makeBaseOffer({storeId: 'reichelt_es', sellerName: 'Reichelt', url: 'https://www.reichelt.com/es/es/1.html', checkedAtIso: OLD_96H}),
      createdAt: OLD_96H,
      affiliateNetwork: 'awin',
      affiliateUrl: 'https://www.awin1.com/cread.php?id=1',
    }, {nowIso: OLD_96H, updatedByUid: 'cron-service'});
    transport.seed(`components/cpu-amd-ryzen-7-7800x3d/offers/${existing.offerId}`, existing);
    const ops = await writeResultsToFirestore(
      [{category: 'CPU', status: 'ok', sources: [], failedSources: ['reichelt_es'], components: [makeBaseComponent()]}],
      {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW}
    );
    assert.equal(ops.report.counts.offersMarkedStale, 0);
    const kept = transport.getPlain(`components/cpu-amd-ryzen-7-7800x3d/offers/${existing.offerId}`);
    assert.equal(kept.availabilityStatus, 'confirmed_in_stock');
    assert.equal(kept.affiliateNetwork, 'awin');
    assert.equal(kept.affiliateUrl, 'https://www.awin1.com/cread.php?id=1');
    assert.equal(kept.createdAt, OLD_96H);
    assert.equal(kept.lastSeenAt, OLD_96H);
  });

  await test('OFF-20', 'Ofertas', 'Oferta con precio inválido (0, negativo, NaN, >50000) se descarta', () => {
    for (const bad of [0, -10, NaN, Infinity, 60000, '300']) {
      assert.equal(normalizeOfferDoc({componentId: 'cpu-x', ...makeBaseOffer({priceEur: bad})}, {nowIso: NOW, updatedByUid: 'cron-service'}), null);
    }
  });

  // ===== SECCIÓN 8: PRUEBAS DE HISTÓRICOS (10 casos) =====
  await test('HIS-01', 'Históricos', 'Primera observación genera punto YYYY-MM-DD con moneda EUR y timestamp nativo', () => {
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent()]}],
      startedAtIso: NOW,
    });
    assert.equal(plan.priceHistoryWrites.length, 1);
    const h = plan.priceHistoryWrites[0];
    assert.equal(h.dateKey, '2026-12-23');
    assert.equal(h.point.currency, 'EUR');
    assert.equal(h.fields.capturedAt.timestampValue, NOW);
    assert.equal(h.point.minPriceEur, 349);
    assert.equal(h.point.bestTotalEur, 354.99);
    assert.equal('maxPriceEur' in h.point, false); // Documentado: el esquema no incluye maxPriceEur
  });

  await test('HIS-02', 'Históricos', 'Nueva observación con exactamente el mismo precio/cobertura se omite (idempotente)', () => {
    const prevPt = buildDailyPriceHistoryPoint({
      summary: computeComponentPriceSummary([normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer()}, {nowIso: PREV, updatedByUid: 'cron-service'})], PREV),
      dateKey: '2026-12-22',
      sourceCoverage: 1,
      capturedAtIso: PREV,
    });
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent()]}],
      previousState: {priceHistory: {'cpu-amd-ryzen-7-7800x3d': {'2026-12-22': prevPt}}},
      startedAtIso: NOW,
    });
    assert.equal(plan.priceHistoryWrites.length, 0);
    assert.equal(plan.priceHistorySkipped[0].reason, 'unchanged');
  });

  await test('HIS-03', 'Históricos', 'Nueva observación con precio distinto sí escribe nuevo punto', () => {
    const prevPt = buildDailyPriceHistoryPoint({
      summary: computeComponentPriceSummary([normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer({priceEur: 360})}, {nowIso: PREV, updatedByUid: 'cron-service'})], PREV),
      dateKey: '2026-12-22',
      sourceCoverage: 1,
      capturedAtIso: PREV,
    });
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [makeBaseOffer({priceEur: 340})]})]}],
      previousState: {priceHistory: {'cpu-amd-ryzen-7-7800x3d': {'2026-12-22': prevPt}}},
      startedAtIso: NOW,
    });
    assert.equal(plan.priceHistoryWrites.length, 1);
    assert.equal(plan.priceHistoryWrites[0].point.minPriceEur, 340);
  });

  await test('HIS-04', 'Históricos', 'Varias ofertas calculan min, mediana y media coherentes (sin inventar maxPriceEur)', () => {
    const offers = [
      normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer({storeId: 'alternate_es', priceEur: 300, shippingEur: 0})}, {nowIso: NOW, updatedByUid: 'cron-service'}),
      normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer({storeId: 'ldlc_es', sellerName: 'LDLC', priceEur: 330, shippingEur: 5, url: 'https://www.ldlc.com/1'})}, {nowIso: NOW, updatedByUid: 'cron-service'}),
      normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer({storeId: 'coolmod', sellerName: 'Coolmod', priceEur: 390, shippingEur: 0, url: 'https://www.coolmod.com/1'})}, {nowIso: NOW, updatedByUid: 'cron-service'}),
    ];
    const summary = computeComponentPriceSummary(offers, NOW);
    const pt = buildDailyPriceHistoryPoint({summary, dateKey: '2026-12-23', sourceCoverage: 3, capturedAtIso: NOW});
    assert.equal(pt.minPriceEur, 300);
    assert.equal(pt.medianPriceEur, 330);
    assert.equal(pt.meanPriceEur, 340);
    assert.equal(pt.bestTotalEur, 300);
    assert.equal(pt.sampleCount, 3);
    assert.equal(pt.storeCount, 3);
    assert.equal(pt.shippingKnownCount, 3);
  });

  await test('HIS-05', 'Históricos', 'Sin ofertas válidas no genera histórico ni escribe cero', () => {
    const summary = computeComponentPriceSummary([], NOW);
    assert.equal(buildDailyPriceHistoryPoint({summary, dateKey: '2026-12-23', sourceCoverage: 0, capturedAtIso: NOW}), null);
  });

  await test('HIS-06', 'Históricos', 'Todas las ofertas con envío desconocido mantienen bestTotalEur=null y shippingKnownCount=0', () => {
    const offer = normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer({priceEur: 335, shippingEur: null})}, {nowIso: NOW, updatedByUid: 'cron-service'});
    const pt = buildDailyPriceHistoryPoint({summary: computeComponentPriceSummary([offer], NOW), dateKey: '2026-12-23', sourceCoverage: 1, capturedAtIso: NOW});
    assert.equal(pt.minPriceEur, 335);
    assert.equal(pt.bestTotalEur, null);
    assert.equal(pt.shippingKnownCount, 0);
  });

  await test('HIS-07', 'Históricos', 'Error parcial de tienda preserva oferta previa y refleja cobertura correcta', () => {
    const prevOffer = normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer({storeId: 'reichelt_es', sellerName: 'Reichelt', priceEur: 360, url: 'https://www.reichelt.com/1', checkedAtIso: PREV}), createdAt: PREV}, {nowIso: PREV, updatedByUid: 'cron-service'});
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: ['reichelt_es'], components: [makeBaseComponent({offers: [makeBaseOffer({priceEur: 349})]})]}],
      previousState: {offers: {'cpu-amd-ryzen-7-7800x3d': [prevOffer]}},
      startedAtIso: NOW,
    });
    assert.equal(plan.priceHistoryWrites[0].point.offerCount, 2);
    assert.equal(plan.priceHistoryWrites[0].point.sourceCoverage, 2);
  });

  await test('HIS-08', 'Históricos', 'Reintento idempotente de misma ejecución no duplica histórico', async () => {
    const transport = createInMemoryFirestoreTransport();
    const res = [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent()]}];
    await writeResultsToFirestore(res, {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW});
    const r2 = await writeResultsToFirestore(res, {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW});
    assert.equal(r2.report.counts.priceHistoryWritten, 0);
    assert.equal(transport.listCollection('components/cpu-amd-ryzen-7-7800x3d/price_history').length, 1);
  });

  await test('HIS-09', 'Históricos', 'Mismo día con cambio de precio preserva el histórico inmutable sin sobrescribir ni borrar días previos', async () => {
    const transport = createInMemoryFirestoreTransport();
    transport.seed('components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-22', {date: '2026-12-22', currency: 'EUR', minPriceEur: 365, medianPriceEur: 365, meanPriceEur: 365, bestTotalEur: 370.99, bestStoreId: 'alternate_es', sampleCount: 1, offerCount: 1, storeCount: 1, shippingKnownCount: 1, sourceCoverage: 1, capturedAt: PREV});
    await writeResultsToFirestore([{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [makeBaseOffer({priceEur: 349})]})]}], {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW});
    const r2 = await writeResultsToFirestore([{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [makeBaseOffer({priceEur: 339})]})]}], {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: '2026-12-23T18:00:00.000Z'});
    assert.equal(transport.getPlain('components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-22').minPriceEur, 365);
    assert.equal(transport.getPlain('components/cpu-amd-ryzen-7-7800x3d/price_history/2026-12-23').minPriceEur, 349);
    assert.equal(r2.report.counts.priceHistoryWritten, 0);
    assert.equal(r2.report.counts.priceHistorySkipped, 1);
  });

  await test('HIS-10', 'Históricos', 'Nuevo día con cambio de precio añade documento independiente YYYY-MM-DD', () => {
    const prevPt = buildDailyPriceHistoryPoint({
      summary: computeComponentPriceSummary([normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer({priceEur: 349})}, {nowIso: PREV, updatedByUid: 'cron-service'})], PREV),
      dateKey: '2026-12-22',
      sourceCoverage: 1,
      capturedAtIso: PREV,
    });
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [makeBaseOffer({priceEur: 345})]})]}],
      previousState: {priceHistory: {'cpu-amd-ryzen-7-7800x3d': {'2026-12-22': prevPt}}},
      startedAtIso: '2026-12-24T10:00:00.000Z',
    });
    assert.equal(plan.priceHistoryWrites[0].dateKey, '2026-12-24');
  });

  // ===== SECCIÓN 9: PRUEBAS DE SYNC_META Y SYNC_LOGS (10 casos) =====
  await test('MET-01', 'Meta/Logs', 'Todas las tiendas funcionan -> status success y actualiza lastSuccessAt', () => {
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [{url: 'https://www.cpubenchmark.net/cpu.html', title: 'PassMark'}], failedSources: [], components: [makeBaseComponent()]}],
      startedAtIso: NOW,
    });
    assert.equal(plan.status, 'success');
    assert.equal(plan.syncMetaPatches[0].status, 'success');
    assert.equal(plan.syncMetaPatches[0].lastSuccessAt, NOW);
    assert.equal(plan.syncMetaPatches[0].storeCount, 1);
    assert.equal(plan.syncMetaPatches[0].itemCount, 1);
    assert.equal(plan.syncMetaPatches[0].offerCount, 1);
  });

  await test('MET-02', 'Meta/Logs', 'Una tienda falla -> status partial y preserva lastSuccessAt previo', () => {
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: ['reichelt_es'], components: [makeBaseComponent()]}],
      previousState: {syncMeta: {cpu: {lastSuccessAt: PREV}}},
      startedAtIso: NOW,
    });
    assert.equal(plan.status, 'partial');
    assert.equal(plan.syncMetaPatches[0].status, 'partial');
    assert.equal(plan.syncMetaPatches[0].lastAttemptAt, NOW);
    assert.equal(plan.syncMetaPatches[0].lastSuccessAt, PREV);
    assert.deepEqual(plan.syncMetaPatches[0].failedSources, ['reichelt_es']);
  });

  await test('MET-03', 'Meta/Logs', 'Varias tiendas fallan -> registra todas en failedSources sin duplicados', () => {
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: ['reichelt_es', 'ldlc_es', 'reichelt_es'], components: [makeBaseComponent()]}],
      startedAtIso: NOW,
    });
    assert.deepEqual(plan.syncMetaPatches[0].failedSources, ['reichelt_es', 'ldlc_es']);
    assert.deepEqual(plan.syncLog.failedSources, ['cpu:reichelt_es', 'cpu:ldlc_es']);
  });

  await test('MET-04', 'Meta/Logs', 'Todas las categorías fallan -> status failed y lastSuccessAt intacto (o null)', () => {
    const plan = planSyncOperations({
      results: [
        {category: 'CPU', status: 'failed', error: 'HTTP 503', failedSources: ['passmark'], components: []},
        {category: 'RAM', status: 'failed', error: 'Timeout', failedSources: ['passmark'], components: []},
      ],
      previousState: {syncMeta: {cpu: {lastSuccessAt: PREV}}},
      startedAtIso: NOW,
    });
    assert.equal(plan.status, 'failed');
    assert.equal(plan.syncMetaPatches[0].lastSuccessAt, PREV);
    assert.equal(plan.syncMetaPatches[1].lastSuccessAt, null);
  });

  await test('MET-05', 'Meta/Logs', 'HTTP 429 en runSequentialCategorySync detiene secuencia y devuelve quotaHit', async () => {
    const calls = [];
    const res = await runSequentialCategorySync({
      appUrl: 'https://offline.local',
      cronSecret: 'SECRET_TEST_429',
      categories: ['CPU', 'Video Card', 'Hard Drive', 'RAM'],
      fetchImpl: async (url, init) => {
        calls.push(JSON.parse(init.body).category);
        return {ok: false, status: 429, async json() { return {error: 'Cuota diaria alcanzada', retryAtIso: '2026-12-24T08:00:00Z'}; }};
      },
    });
    assert.deepEqual(calls, ['CPU']);
    assert.ok(res.quotaHit);
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0].status, 429);
  });

  await test('MET-06', 'Meta/Logs', 'HTTP 500 en una categoría continúa con las siguientes', async () => {
    const res = await runSequentialCategorySync({
      appUrl: 'https://offline.local',
      cronSecret: 'SECRET_TEST_500',
      categories: ['CPU', 'Video Card'],
      fetchImpl: async (_url, init) => {
        const cat = JSON.parse(init.body).category;
        if (cat === 'CPU') return {ok: false, status: 500, async json() { return {error: 'Internal error Bearer abc123'}; }};
        return {ok: true, status: 200, async json() { return {results: [{category: 'Video Card', status: 'ok', itemCount: 1, components: []}]}; }};
      },
    });
    assert.equal(res.succeeded.length, 1);
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0].error.includes('abc123'), false);
    assert.equal(res.failed[0].error.includes('[REDACTED]'), true);
  });

  await test('MET-07', 'Meta/Logs', 'Error de autenticación OAuth2 simulado falla limpio sin filtrar private_key', async () => {
    const transport = createInMemoryFirestoreTransport({
      faults: ({docPath}) => (docPath === '__oauth2__' ? {status: 401, body: {error: 'invalid_grant'}} : null),
    });
    let errMsg = '';
    try {
      await writeResultsToFirestore([], {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW});
    } catch (e) {
      errMsg = e.message;
    }
    assert.match(errMsg, /OAuth2.*401/);
    assert.equal(errMsg.includes('BEGIN PRIVATE KEY'), false);
  });

  await test('MET-08', 'Meta/Logs', 'Error de configuración (sin firestoreDatabaseId o (default)) lanza error explícito', () => {
    assert.throws(() => resolveFirebaseConfig({projectId: 'sodium-orb-3m2sj', firestoreDatabaseId: ''}));
    assert.throws(() => resolveFirebaseConfig({projectId: 'sodium-orb-3m2sj', firestoreDatabaseId: '(default)'}));
    assert.throws(() => resolveFirebaseConfig({projectId: '', firestoreDatabaseId: 'ai-studio-preciobench-1ce95a78-0095-4d12-b374-d22c7d859dfa'}));
  });

  await test('MET-09', 'Meta/Logs', 'Estado running soportado en modelo sync_meta y reintento exitoso actualiza lastSuccessAt', () => {
    const running = buildSyncMetaDoc({
      category: 'CPU', status: 'running', lastAttemptAtIso: PREV, previousLastSuccessAtIso: OLD_96H,
      scheduleLabel: '1 vez al día', nextSyncLabel: 'En curso', itemCount: 0, offerCount: 0, storeCount: 0,
      sourceUrls: [], sourceTitles: [], failedSources: [], updatedByUid: 'cron-service',
    });
    assert.equal(running.status, 'running');
    assert.equal(running.lastSuccessAt, OLD_96H);
    const recovered = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent()]}],
      previousState: {syncMeta: {cpu: running}},
      startedAtIso: NOW,
    });
    assert.equal(recovered.syncMetaPatches[0].status, 'success');
    assert.equal(recovered.syncMetaPatches[0].lastSuccessAt, NOW);
  });

  await test('MET-10', 'Meta/Logs', 'Identidad de log automático vs humano y sanitización de secretos', () => {
    const autoLog = buildSyncRunLogDoc({
      runId: 'sync-auto-1', startedAtIso: NOW, finishedAtIso: NOW, status: 'partial', categories: ['CPU'],
      componentsProcessed: 1, offersProcessed: 1, offersCreated: 1, offersUpdated: 0, offersUnchanged: 0, offersMarkedStale: 0,
      failedSources: [], errorSummary: 'Bearer eyJhbGciOiJIUzI1NiJ9.xxx api_key=AIzaSy12345678901234567890', createdByUid: 'cron-service',
    });
    assert.equal(autoLog.actorType, 'service_account');
    assert.equal(autoLog.actorLabel, 'cron-service');
    assert.equal(autoLog.errorSummary.includes('eyJhbGci'), false);
    assert.equal(autoLog.errorSummary.includes('AIzaSy'), false);
    assert.equal(autoLog.errorSummary.includes('[REDACTED]'), true);
    const humanLog = buildSyncRunLogDoc({
      runId: 'sync-human-1', startedAtIso: NOW, finishedAtIso: NOW, status: 'success', categories: ['CPU'],
      componentsProcessed: 1, offersProcessed: 1, offersCreated: 1, offersUpdated: 0, offersUnchanged: 0, offersMarkedStale: 0,
      failedSources: [], createdByUid: 'admin-uid-abc',
    });
    assert.equal(humanLog.actorType, 'admin_user');
    assert.equal(humanLog.actorLabel, 'admin-ui');
  });

  // ===== SECCIÓN 10: PRUEBAS DE RECUPERACIÓN Y ERRORES (15 escenarios) =====
  await test('REC-01', 'Recuperación', 'Interrupción HTTP 500 a mitad de categoría degrada a partial sin borrar previos', async () => {
    let patchCount = 0;
    const transport = createInMemoryFirestoreTransport({
      faults: ({method, docPath}) => {
        if (method === 'PATCH' && docPath.startsWith('components/cpu-amd-ryzen-7-7800x3d/offers/')) {
          patchCount += 1;
          return {status: 500};
        }
        return null;
      },
    });
    transport.seed('sync_meta/cpu', {category: 'CPU', status: 'success', lastSuccessAt: PREV});
    const ops = await writeResultsToFirestore(
      [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent()]}],
      {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW}
    );
    assert.equal(patchCount, 1);
    assert.equal(ops.report.status, 'partial');
    assert.equal(ops.report.writeErrors.length, 1);
    assert.equal(transport.getPlain('sync_meta/cpu').lastSuccessAt, PREV);
    assert.equal(transport.getPlain('sync_meta/cpu').status, 'partial');
  });

  await test('REC-02', 'Recuperación', 'Fallo de red en GET de una subcolección se captura en readErrors y degrada a partial', async () => {
    const transport = createInMemoryFirestoreTransport({
      faults: ({method, docPath}) => (method === 'GET' && docPath.endsWith('/offers') ? {throwError: new Error('ECONNRESET Bearer secret99')} : null),
    });
    const ops = await writeResultsToFirestore(
      [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent()]}],
      {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW}
    );
    assert.equal(ops.report.readErrors.length, 1);
    assert.equal(ops.report.readErrors[0].error.includes('secret99'), false);
    assert.equal(ops.report.status, 'partial');
  });

  await test('REC-03', 'Recuperación', 'Fallo de escritura en sync_logs degrada report.status y syncLog.status a partial', async () => {
    const transport = createInMemoryFirestoreTransport({
      faults: ({method, docPath}) => (method === 'PATCH' && docPath.startsWith('sync_logs/') ? {status: 503} : null),
    });
    const ops = await writeResultsToFirestore(
      [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent()]}],
      {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW}
    );
    assert.equal(ops.report.status, 'partial');
    assert.equal(ops.report.syncLog.status, 'partial');
    assert.ok(ops.report.syncLog.failedSources.includes('sync_log'));
  });

  await test('REC-04', 'Recuperación', 'Respuesta vacía en categoría (components: []) queda partial sin borrar catálogo', () => {
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: []}],
      previousState: {syncMeta: {cpu: {lastSuccessAt: PREV}}},
      startedAtIso: NOW,
    });
    assert.equal(plan.status, 'partial');
    assert.equal(plan.syncMetaPatches[0].lastSuccessAt, PREV);
  });

  await test('REC-05', 'Recuperación', 'JSON malformado en runSequentialCategorySync se captura sin abortar el resto', async () => {
    const res = await runSequentialCategorySync({
      appUrl: 'https://offline.local',
      cronSecret: 'SECRET_JSON',
      categories: ['CPU', 'RAM'],
      fetchImpl: async (_url, init) => {
        const cat = JSON.parse(init.body).category;
        if (cat === 'CPU') return {ok: true, status: 200, async json() { throw new SyntaxError('Unexpected token'); }};
        return {ok: true, status: 200, async json() { return {results: [{category: 'RAM', status: 'ok', itemCount: 1}]}; }};
      },
    });
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0].category, 'CPU');
    assert.equal(res.succeeded.length, 1);
    assert.equal(res.succeeded[0].category, 'RAM');
  });

  await test('REC-06', 'Recuperación', 'Categoría inválida se omite y registra en skippedOperations', () => {
    const plan = planSyncOperations({
      results: [
        {category: 'Motherboard', status: 'ok', components: []},
        {category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent()]},
      ],
      startedAtIso: NOW,
    });
    assert.equal(plan.counts.components, 1);
    assert.equal(plan.skippedOperations.length, 1);
    assert.equal(plan.skippedOperations[0].reason, 'invalid_category');
  });

  await test('REC-07', 'Recuperación', 'Error al planificar por startedAtIso inválido falla ruidoso (nunca fecha de hoy)', () => {
    assert.throws(() => planSyncOperations({results: [], startedAtIso: 'not-iso'}));
    assert.throws(() => planSyncOperations({results: [], startedAtIso: '2026-02-30T10:00:00Z'}));
  });

  await test('REC-08', 'Recuperación', 'Error en normalización de oferta (storeId inválido) la descarta sin abortar el resto', () => {
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [makeBaseOffer({storeId: 'ebay_fake'}), makeBaseOffer()]})]}],
      startedAtIso: NOW,
    });
    assert.equal(plan.counts.offersCreated, 1);
    assert.equal(plan.offerPatches[0].storeId, 'alternate_es');
  });

  await test('REC-09', 'Recuperación', 'Componente existente con 0 ofertas elegibles preserva precios previos', async () => {
    const transport = createInMemoryFirestoreTransport();
    transport.seed('components/cpu-amd-ryzen-7-7800x3d', {
      componentId: 'cpu-amd-ryzen-7-7800x3d', category: 'CPU', name: 'AMD Ryzen 7 7800X3D', brand: 'AMD',
      benchmarkScore: 34250, bestPriceEur: 349, bestShippingEur: 5.99, bestTotalEur: 354.99, bestStoreId: 'alternate_es', offerCount: 1, storeCount: 1,
    });
    await writeResultsToFirestore(
      [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: []})]}],
      {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW}
    );
    const saved = transport.getPlain('components/cpu-amd-ryzen-7-7800x3d');
    assert.equal(saved.bestPriceEur, 349);
    assert.equal(saved.bestTotalEur, 354.99);
    assert.equal(saved.offerCount, 1);
  });

  await test('REC-10', 'Recuperación', 'Fallo HTTP 429 en escritura de componente degrada sync_meta y conserva éxito de otra categoría', async () => {
    const transport = createInMemoryFirestoreTransport({
      faults: ({method, docPath}) => (method === 'PATCH' && docPath === 'components/cpu-amd-ryzen-7-7800x3d' ? {status: 429} : null),
    });
    const ops = await writeResultsToFirestore([
      {category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent()]},
      {category: 'Video Card', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({id: 'video-card-rtx-5080', name: 'GeForce RTX 5080', brand: 'NVIDIA', benchmarkScore: 36000, offers: [makeBaseOffer({storeId: 'materiel_net', sellerName: 'Materiel.net', priceEur: 1249, shippingEur: 0, url: 'https://www.materiel.net/rtx-5080'})]})]},
    ], {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW});
    assert.equal(ops.report.status, 'partial');
    assert.equal(transport.getPlain('sync_meta/cpu').status, 'partial');
    assert.equal(transport.getPlain('sync_meta/video_card').status, 'success');
    assert.equal(transport.getPlain('components/video-card-rtx-5080').bestTotalEur, 1249);
  });

  await test('REC-11', 'Recuperación', 'Fallo de red total en runSequentialCategorySync captura status 0 sin exponer secretos', async () => {
    const res = await runSequentialCategorySync({
      appUrl: 'https://offline.local',
      cronSecret: 'TOP_SECRET_CRON',
      categories: ['CPU'],
      fetchImpl: async () => { throw new Error('fetch failed Authorization: Bearer TOP_SECRET_CRON'); },
    });
    assert.equal(res.failed.length, 1);
    assert.equal(res.failed[0].status, 0);
    assert.equal(res.failed[0].error.includes('TOP_SECRET_CRON'), false);
  });

  await test('REC-12', 'Recuperación', 'Ejecución repetida de phase2-sample.json es estable y determinista', () => {
    const a = simulatePipelineFromFixtures(sampleFixture);
    const b = simulatePipelineFromFixtures(sampleFixture);
    assert.deepEqual(normalizeDynamicFields(a), normalizeDynamicFields(b));
  });

  await test('REC-13', 'Recuperación', 'Reintento tras fallo parcial completa únicamente las operaciones pendientes', async () => {
    let failFirst = true;
    const transport = createInMemoryFirestoreTransport({
      faults: ({method, docPath}) => {
        if (failFirst && method === 'PATCH' && docPath.includes('/offers/')) {
          failFirst = false;
          return {status: 500};
        }
        return null;
      },
    });
    const payload = [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent()]}];
    const r1 = await writeResultsToFirestore(payload, {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW});
    assert.equal(r1.report.status, 'partial');
    const r2 = await writeResultsToFirestore(payload, {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: '2026-12-23T10:05:00.000Z'});
    assert.equal(r2.report.status, 'success');
    assert.equal(r2.report.counts.offersCreated, 1);
    assert.equal(r2.report.counts.priceHistoryWritten, 0);
    assert.equal(transport.listCollection('components/cpu-amd-ryzen-7-7800x3d/offers').length, 1);
  });

  await test('REC-14', 'Recuperación', 'Sanitización de clave PEM completa y password= en errorSummary de logs', () => {
    const raw = 'Error -----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG\n-----END PRIVATE KEY----- password=supersecret';
    const clean = sanitizeSecretFreeText(raw, 240);
    assert.equal(clean.includes('MIIEvgIBADANBgkqhkiG'), false);
    assert.equal(clean.includes('supersecret'), false);
    assert.match(clean, /\[REDACTED_KEY\]/);
    assert.match(clean, /password=\[REDACTED\]/);
  });

  await test('REC-15', 'Recuperación', 'fromFirestoreDoc/toFirestoreValue soporta round-trip de mapValue anidado y null', () => {
    const original = {
      name: 'Test',
      price: 199.95,
      count: 3,
      empty: null,
      stats: {confidence: 'high', lowestTotalEur: 205.9, tags: ['AM5', 'X3D']},
    };
    const encoded = {fields: Object.fromEntries(Object.entries(original).map(([k, v]) => [k, toFirestoreValue(v)]))};
    const decoded = fromFirestoreDoc(encoded);
    assert.deepEqual(decoded, original);
  });

  // ===== SECCIÓN 11: PARIDAD SIMULACIÓN Y PERSISTENCIA (3 casos) =====
  await test('PAR-01', 'Paridad', 'planSyncOperations coincide exactamente entre simulatePipelineFromFixtures y writeResultsToFirestore(dryRun)', async () => {
    const sim = simulatePipelineFromFixtures(sampleFixture);
    const ops = await writeResultsToFirestore(sampleFixture.results, {
      cfg: TEST_CFG,
      dryRun: true,
      previousState: sampleFixture.previousState,
      startedAtIso: sampleFixture.capturedAtIso,
      fetchImpl: async () => { throw new Error('NO_FETCH'); },
    });
    assert.equal(ops.report.remoteWrites, 0);
    assert.equal(ops.report.status, sim.status);
    assert.deepEqual(ops.report.counts, sim.counts);
    assert.deepEqual(ops.report.offerCollisions, sim.offerCollisions);
    assert.deepEqual(ops.report.skippedOperations, sim.skippedOperations);
    assert.deepEqual(ops.report.syncLog, sim.syncLog);
    const expectedPatches =
      sim.componentPatches.length +
      sim.offerPatches.length +
      sim.priceHistoryWrites.length +
      sim.syncMetaPatches.length +
      1;
    assert.equal(ops.length, expectedPatches);
  });

  await test('PAR-02', 'Paridad', 'writeResultsToFirestore (transporte mock) produce exactamente los mismos PATCH que simulate', async () => {
    const sim = simulatePipelineFromFixtures(sampleFixture);
    const transport = createInMemoryFirestoreTransport();
    const ops = await writeResultsToFirestore(sampleFixture.results, {
      cfg: TEST_CFG,
      saJson: MOCK_SA_JSON,
      dryRun: false,
      previousState: sampleFixture.previousState,
      startedAtIso: sampleFixture.capturedAtIso,
      fetchImpl: transport.fetchImpl,
    });
    const patchCalls = transport.calls.filter((c) => c.method === 'PATCH');
    assert.equal(patchCalls.length, ops.length);
    assert.equal(ops.report.remoteWrites, ops.length);
    assert.equal(ops.report.status, sim.status);
    assert.deepEqual(ops.report.counts, sim.counts);
    // Verificar que cada campo en el body coincide con lo planificado por simulate
    for (const comp of sim.componentPatches) {
      const hit = patchCalls.find((c) => c.docPath === `components/${comp.docId}`);
      assert.ok(hit, `falta PATCH para components/${comp.docId}`);
      assert.deepEqual(hit.body.fields, comp.fields);
    }
    for (const off of sim.offerPatches) {
      const hit = patchCalls.find((c) => c.docPath === `components/${off.componentId}/offers/${off.offerId}`);
      assert.ok(hit, `falta PATCH para offer ${off.offerId}`);
      assert.deepEqual(hit.body.fields, off.fields);
    }
    for (const hist of sim.priceHistoryWrites) {
      const hit = patchCalls.find((c) => c.docPath === `components/${hist.componentId}/price_history/${hist.dateKey}`);
      assert.ok(hit, `falta PATCH para price_history ${hist.componentId}/${hist.dateKey}`);
      assert.deepEqual(hit.body.fields, hist.fields);
    }
    for (const meta of sim.syncMetaPatches) {
      const hit = patchCalls.find((c) => c.docPath === `sync_meta/${meta.docId}`);
      assert.ok(hit, `falta PATCH para sync_meta/${meta.docId}`);
      assert.deepEqual(hit.body.fields, meta.fields);
    }
    const logHit = patchCalls.find((c) => c.docPath === `sync_logs/${sim.runId}`);
    assert.ok(logHit);
    assert.deepEqual(logHit.body.fields, sim.syncLogPatch.fields);
  });

  await test('PAR-03', 'Paridad', 'Segunda pasada tras persistencia real mockeada logra convergencia idempotente', async () => {
    const transport = createInMemoryFirestoreTransport();
    const cleanFixture = {
      results: sampleFixture.results.filter((r) => r.status === 'ok').map((r) => ({...r, failedSources: []})),
    };
    const r1 = await writeResultsToFirestore(cleanFixture.results, {
      cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW,
    });
    assert.equal(r1.report.status, 'success');
    const r2 = await writeResultsToFirestore(cleanFixture.results, {
      cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: '2026-12-23T12:00:00.000Z',
    });
    assert.equal(r2.report.counts.offersCreated, 0);
    assert.equal(r2.report.counts.offersUpdated, 0);
    assert.equal(r2.report.counts.offersMarkedStale, 0);
    assert.equal(r2.report.counts.priceHistoryWritten, 0);
  });

  // ===== SECCIÓN 12: MATRIZ DE PRUEBAS POR CATEGORÍA (6 casos) =====
  const categoryFixtures = [
    {category: 'CPU', slug: 'cpu', prefix: 'cpu-', comp: makeBaseComponent({id: 'cpu-amd-ryzen-9-9950x', name: 'AMD Ryzen 9 9950X', brand: 'AMD', benchmarkScore: 66000})},
    {category: 'Video Card', slug: 'video_card', prefix: 'video-card-', comp: makeBaseComponent({id: 'video-card-rtx-5090', name: 'GeForce RTX 5090', brand: 'NVIDIA', benchmarkScore: 42000, offers: [makeBaseOffer({storeId: 'pccomponentes', sellerName: 'PcComponentes', priceEur: 2299, shippingEur: 0, url: 'https://www.pccomponentes.com/rtx-5090'})]})},
    {category: 'Hard Drive', slug: 'hard_drive', prefix: 'hard-drive-', comp: makeBaseComponent({id: 'hard-drive-wd-sn850x-2tb', name: 'WD Black SN850X 2TB', brand: 'Western Digital', benchmarkScore: 44000, offers: [makeBaseOffer({storeId: 'ldlc_es', sellerName: 'LDLC', priceEur: 159.95, shippingEur: 5.95, url: 'https://www.ldlc.com/sn850x'})]})},
    {category: 'RAM', slug: 'ram', prefix: 'ram-', comp: makeBaseComponent({id: 'ram-corsair-vengeance-32gb', name: 'Corsair Vengeance DDR5 32GB', brand: 'Corsair', benchmarkScore: 4100, offers: [makeBaseOffer({storeId: 'coolmod', sellerName: 'Coolmod', priceEur: 114.9, shippingEur: null, url: 'https://www.coolmod.com/corsair-ddr5'})]})},
  ];

  for (let i = 0; i < categoryFixtures.length; i++) {
    const cf = categoryFixtures[i];
    await test(`MAT-0${i + 1}`, 'Categorías', `Flujo aislado categoría ${cf.category} (slug=${cf.slug})`, async () => {
      assert.equal(getSyncMetaSlug(cf.category), cf.slug);
      assert.deepEqual(parseTargetCategories(cf.category), [cf.category]);
      const transport = createInMemoryFirestoreTransport();
      const ops = await writeResultsToFirestore(
        [{category: cf.category, status: 'ok', sources: [], failedSources: [], components: [cf.comp]}],
        {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW}
      );
      assert.equal(ops.report.status, 'success');
      assert.equal(ops.report.syncMetaPatches[0].docId, cf.slug);
      assert.ok(ops.report.syncMetaPatches[0].docId === cf.slug);
      const compId = buildComponentId(cf.category, cf.comp);
      assert.equal(compId.startsWith(cf.prefix), true);
      assert.equal(transport.getPlain(`components/${compId}`).category, cf.category);
      assert.equal(transport.getPlain(`sync_meta/${cf.slug}`).itemCount, 1);
      assert.equal(transport.getPlain(`sync_meta/${cf.slug}`).offerCount, 1);
    });
  }

  await test('MAT-05', 'Categorías', 'Aislamiento entre categorías: fallo en RAM no altera CPU, Video Card ni Hard Drive', async () => {
    const transport = createInMemoryFirestoreTransport();
    const ops = await writeResultsToFirestore([
      {category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [categoryFixtures[0].comp]},
      {category: 'Video Card', status: 'ok', sources: [], failedSources: [], components: [categoryFixtures[1].comp]},
      {category: 'Hard Drive', status: 'ok', sources: [], failedSources: [], components: [categoryFixtures[2].comp]},
      {category: 'RAM', status: 'failed', error: 'Error RAM simulado', failedSources: ['passmark'], sources: [], components: []},
    ], {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW});
    assert.equal(ops.report.status, 'partial');
    assert.equal(transport.getPlain('sync_meta/cpu').status, 'success');
    assert.equal(transport.getPlain('sync_meta/video_card').status, 'success');
    assert.equal(transport.getPlain('sync_meta/hard_drive').status, 'success');
    assert.equal(transport.getPlain('sync_meta/ram').status, 'failed');
  });

  await test('MAT-06', 'Categorías', 'parseTargetCategories rechaza categorías no válidas', () => {
    assert.deepEqual(parseTargetCategories(''), [...ALLOWED_CATEGORIES]);
    assert.throws(() => parseTargetCategories('GPU'));
    assert.throws(() => parseTargetCategories('SSD'));
  });

  // ===== SECCIÓN 13: SEGURIDAD Y PROTECCIÓN (11 casos) =====
  await test('SEC-01', 'Seguridad', 'buildFirestoreBaseUrl apunta exclusivamente a la base personalizada', () => {
    assert.equal(buildFirestoreBaseUrl(TEST_CFG), EXPECTED_BASE_URL);
    assert.equal(buildFirestoreBaseUrl(TEST_CFG).includes('(default)'), false);
  });

  await test('SEC-02', 'Seguridad', 'No existe fallback a (default) en ninguna configuración inválida', () => {
    for (const bad of [{projectId: 'sodium-orb-3m2sj'}, {projectId: 'sodium-orb-3m2sj', firestoreDatabaseId: '(default)'}, {projectId: 'sodium-orb-3m2sj', firestoreDatabaseId: '   '}]) {
      assert.throws(() => buildFirestoreBaseUrl(bad));
    }
  });

  await test('SEC-03', 'Seguridad', 'buildFirestorePatchUrl rechaza IDs de documento con caracteres no permitidos', () => {
    assert.throws(() => buildFirestorePatchUrl(EXPECTED_BASE_URL, 'components', '../admins/evil', ['name']));
    assert.throws(() => buildFirestorePatchUrl(EXPECTED_BASE_URL, 'sync_logs', 'bad id with spaces', ['status']));
  });

  await test('SEC-04', 'Seguridad', 'Payloads de componentes respetan estrictamente COMPONENT_PATCH_FIELDS', () => {
    const built = buildComponentPatchPayload('CPU', makeBaseComponent({ean: '123', gtin: '456', __ghost: true}), {nowIso: NOW});
    for (const f of built.fieldPaths) assert.ok(COMPONENT_PATCH_FIELDS.includes(f), `campo no permitido: ${f}`);
    assert.equal(built.fieldPaths.includes('__ghost'), false);
    assert.equal(built.fieldPaths.includes('ean'), false);
  });

  await test('SEC-05', 'Seguridad', 'Payloads de ofertas respetan OFFER_PATCH_FIELDS y protegen affiliate*/createdAt en update', () => {
    const offer = normalizeOfferDoc({componentId: 'cpu-x', ...makeBaseOffer(), createdAt: PREV, affiliateNetwork: 'awin', affiliateUrl: 'https://www.awin1.com/x'}, {nowIso: NOW, updatedByUid: 'cron-service'});
    const upd = buildOfferPatchPayload(offer, false);
    for (const f of upd.fieldPaths) assert.ok(OFFER_PATCH_FIELDS.includes(f), `campo no permitido en update: ${f}`);
    assert.equal(upd.fieldPaths.includes('createdAt'), false);
    assert.equal(upd.fieldPaths.includes('affiliateNetwork'), false);
    assert.equal(upd.fieldPaths.includes('affiliateUrl'), false);
  });

  await test('SEC-06', 'Seguridad', 'Payloads de sync_meta y price_history respetan allowlists exactas', () => {
    const meta = buildSyncMetaPatchPayload({category: 'CPU', status: 'ok', components: [makeBaseComponent()], sources: [], failedSources: []}, NOW);
    for (const f of meta.fieldPaths) assert.ok(SYNC_META_PATCH_FIELDS.includes(f), `campo meta no permitido: ${f}`);
    const pt = buildDailyPriceHistoryPoint({summary: computeComponentPriceSummary([normalizeOfferDoc({componentId: 'cpu-x', ...makeBaseOffer()}, {nowIso: NOW, updatedByUid: 'cron-service'})], NOW), dateKey: '2026-12-23', sourceCoverage: 1, capturedAtIso: NOW});
    const hist = buildPriceHistoryPatchPayload(pt);
    for (const f of hist.fieldPaths) assert.ok(PRICE_HISTORY_PATCH_FIELDS.includes(f), `campo hist no permitido: ${f}`);
  });

  await test('SEC-07', 'Seguridad', 'Payloads de sync_logs respetan whitelist hasOnly de firestore.rules', () => {
    const rules = fs.readFileSync('firestore.rules', 'utf8');
    const log = buildSyncRunLogDoc({
      runId: 'sync-sec-1', startedAtIso: NOW, finishedAtIso: NOW, status: 'success', categories: ['CPU'],
      componentsProcessed: 1, offersProcessed: 1, offersCreated: 1, offersUpdated: 0, offersUnchanged: 0, offersMarkedStale: 0,
      failedSources: [], createdByUid: 'cron-service',
    });
    const built = buildSyncLogPatchPayload(log);
    for (const f of built.fieldPaths) {
      assert.ok(SYNC_LOG_FIELDS.includes(f), `campo log fuera de SYNC_LOG_FIELDS: ${f}`);
      assert.ok(rules.includes(`'${f}'`), `campo log ausente en firestore.rules: ${f}`);
    }
  });

  await test('SEC-08', 'Seguridad', 'firestore.rules mantiene default-deny, email_verified, anti-suplantación y logs inmutables', () => {
    const rules = fs.readFileSync('firestore.rules', 'utf8');
    assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;/);
    assert.match(rules, /request\.auth\.token\.email_verified == true/);
    assert.match(rules, /allow update, delete: if false;/);
    assert.match(rules, /data\.actorType == 'admin_user'/);
    assert.match(rules, /incoming\(\)\.storeId == existing\(\)\.storeId/);
  });

  await test('SEC-09', 'Seguridad', 'Correo personal de admin no aparece en src/ (solo en firestore.rules)', () => {
    const walk = (dir) => fs.readdirSync(dir, {withFileTypes: true}).flatMap((e) => {
      const p = path.join(dir, e.name);
      return e.isDirectory() ? walk(p) : [p];
    });
    const hits = walk('src').filter((f) => fs.readFileSync(f, 'utf8').includes('sergio.cantero.saiz@gmail.com'));
    assert.deepEqual(hits, []);
  });

  await test('SEC-10', 'Seguridad', 'firebase-applet-config.json intacto con projectId y base personalizada esperados', () => {
    const cfg = JSON.parse(fs.readFileSync('firebase-applet-config.json', 'utf8'));
    assert.equal(cfg.projectId, TEST_CFG.projectId);
    assert.equal(cfg.firestoreDatabaseId, TEST_CFG.firestoreDatabaseId);
  });

  await test('SEC-11', 'Seguridad', 'Ningún archivo de configuración de producción (.github/workflows/daily-sync.yml) apunta a (default)', () => {
    const wf = fs.readFileSync('.github/workflows/daily-sync.yml', 'utf8');
    assert.equal(wf.includes('(default)'), false);
  });

  // ===== SECCIÓN 14: REGRESIONES FASES 2A/2B, 3B.1, 3B.2 y 3B.2.1 =====
  await test('REG-01', 'Regresión', '2A/2B: storeIds canónicos (11) idénticos entre catalogModel, blueprint y firestore.rules', () => {
    const bp = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8'));
    const bpStores = bp.entities.StoreOfferDoc.properties.storeId.enum;
    const rules = fs.readFileSync('firestore.rules', 'utf8');
    assert.equal(CANONICAL_STORE_IDS.length, 11);
    assert.deepEqual([...bpStores], [...CANONICAL_STORE_IDS]);
    for (const s of CANONICAL_STORE_IDS) {
      assert.ok(rules.includes(`'${s}'`), `storeId ausente en reglas: ${s}`);
      assert.equal(isValidStoreId(s), true);
    }
  });

  await test('REG-02', 'Regresión', '2A/2B: AffiliateNetwork (6) idéntico entre blueprint y firestore.rules', () => {
    const bp = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8'));
    const nets = bp.entities.StoreOfferDoc.properties.affiliateNetwork.enum;
    const rules = fs.readFileSync('firestore.rules', 'utf8');
    assert.equal(nets.length, 6);
    for (const n of nets) assert.ok(rules.includes(`'${n}'`), `affiliateNetwork ausente en reglas: ${n}`);
  });

  await test('REG-03', 'Regresión', '3B.2: Coherencia shipping/total en reglas y modelo (null <-> null, 0 gratis)', () => {
    assert.equal(computeTotalPriceEur(100, null), null);
    assert.equal(computeTotalPriceEur(100, 0), 100);
    assert.equal(computeTotalPriceEur(100, 5.5), 105.5);
    assert.equal(normalizeNullableShipping(0), 0);
    assert.equal(normalizeNullableShipping(null), null);
    assert.equal(isValidShippingEur(0), true);
    assert.equal(isValidPriceEur(0), false);
    const rules = fs.readFileSync('firestore.rules', 'utf8');
    assert.match(rules, /data\.shippingEur == null && data\.totalPriceEur == null/);
  });

  await test('REG-04', 'Regresión', '3B.2.1: Normalización temporal estricta (ISO sin zona, Z, offset, Timestamp-like, inválidos->null)', () => {
    assert.equal(normalizeIsoTimestamp('2026-12-23T10:00:00'), '2026-12-23T10:00:00.000Z');
    assert.equal(normalizeIsoTimestamp('2026-12-23T11:30:00+01:30'), '2026-12-23T10:00:00.000Z');
    assert.equal(normalizeIsoTimestamp({toDate: () => new Date(NOW)}), NOW);
    assert.equal(normalizeIsoTimestamp({timestampValue: NOW}), NOW);
    assert.equal(normalizeIsoTimestamp('2026-02-30T10:00:00Z'), null);
    assert.equal(isValidIsoTimestamp('bad-date'), false);
    assert.equal(buildUtcDateKey('invalid'), null);
    assert.equal(isValidDateKey('2024-02-29'), true);
    assert.equal(isValidDateKey('2025-02-29'), false);
    assert.equal(formatCheckedDate(null), 'Fecha no disponible');
    assert.equal(formatShortDate('invalid'), 'Fecha no disponible');
    const sorted = [null, PREV, NOW].sort(compareIsoTimestampsDesc);
    assert.equal(sorted[0], NOW);
  });

  await test('REG-05', 'Regresión', '3B.2.1: Oferta legacy sin createdAt no recibe createdAt fabricado y lastSeenAt es monótono', () => {
    const legacy = normalizeOfferDoc({componentId: 'cpu-x', ...makeBaseOffer({checkedAtIso: PREV})}, {nowIso: PREV, updatedByUid: 'cron-service', preserveMissingCreatedAt: true});
    assert.equal(legacy.createdAt, undefined);
    const newer = normalizeOfferDoc({componentId: 'cpu-x', ...makeBaseOffer({priceEur: 330, checkedAtIso: NOW})}, {nowIso: NOW, updatedByUid: 'cron-service'});
    const merged = mergeOffersWithPrevious({existingOffers: [legacy], incomingOffers: [newer], nowIso: NOW, updatedByUid: 'cron-service'});
    assert.equal('createdAt' in merged.mergedOffers[0], false);
    const newerSaved = normalizeOfferDoc({componentId: 'cpu-x', ...makeBaseOffer({checkedAtIso: NOW})}, {nowIso: NOW, updatedByUid: 'cron-service'});
    const olderRetry = normalizeOfferDoc({componentId: 'cpu-x', ...makeBaseOffer({checkedAtIso: PREV})}, {nowIso: PREV, updatedByUid: 'cron-service'});
    const mono = mergeOffersWithPrevious({existingOffers: [newerSaved], incomingOffers: [olderRetry], nowIso: PREV, updatedByUid: 'cron-service'});
    assert.equal(mono.mergedOffers[0].lastSeenAt, NOW);
  });

  await test('REG-06', 'Regresión', '3B.2.1: compareOffersByKnownTotal y compareOffersForBest nunca favorecen envío desconocido', () => {
    const a = {priceEur: 50, shippingEur: null, totalPriceEur: null, storeId: 'lifeinformatica', availabilityStatus: 'confirmed_in_stock', checkedAtIso: NOW};
    const b = {priceEur: 120, shippingEur: 0, totalPriceEur: 120, storeId: 'pccomponentes', availabilityStatus: 'confirmed_in_stock', checkedAtIso: NOW};
    assert.equal([a, b].sort(compareOffersByKnownTotal)[0].storeId, 'pccomponentes');
    assert.equal([a, b].sort(compareOffersForBest)[0].storeId, 'pccomponentes');
  });

  await test('REG-07', 'Regresión', '3B.2.1: SYNC_ACTOR_TYPES y omitir actorLabel vacío', () => {
    assert.deepEqual([...SYNC_ACTOR_TYPES].sort(), ['admin_user', 'service_account']);
    const log = buildSyncRunLogDoc({
      runId: 'r-1', startedAtIso: NOW, finishedAtIso: NOW, status: 'success', categories: ['CPU'],
      componentsProcessed: 0, offersProcessed: 0, offersCreated: 0, offersUpdated: 0, offersUnchanged: 0, offersMarkedStale: 0,
      failedSources: [], createdByUid: 'cron-service', actorLabel: '',
    });
    assert.equal(log.actorType, 'service_account');
    assert.equal('actorLabel' in log, false);
  });

  await test('REG-08', 'Regresión', '3B.2: firestoreCatalog.ts mantiene consultas duales de sync_logs y sin shipping ?? 0', () => {
    const fc = fs.readFileSync('src/data/firestoreCatalog.ts', 'utf8');
    assert.match(fc, /where\('createdByUid', '==', uid\)/);
    assert.match(fc, /where\('createdByUid', '==', CRON_SERVICE_ACTOR_ID\)/);
    assert.equal(fc.includes('nullableShipping ?? 0'), false);
    assert.equal(fc.includes('new Date().toISOString()') && fc.includes('timestampToIso(d.checkedAtIso) ?? new Date()'), false);
  });

  await test('REG-09', 'Regresión', '2A/2B: normalizeAvailabilityStatus, normalizePriceSource, shouldWritePriceHistoryPoint y isOfferContentChanged', () => {
    assert.equal(normalizeAvailabilityStatus(undefined, true), 'confirmed_in_stock');
    assert.equal(normalizeAvailabilityStatus(undefined, false), 'confirmed_out_of_stock');
    assert.equal(normalizeAvailabilityStatus(undefined, null), 'unconfirmed_last_sync');
    assert.equal(normalizePriceSource('unknown'), 'direct_html');
    const o1 = normalizeOfferDoc({componentId: 'cpu-x', ...makeBaseOffer()}, {nowIso: NOW, updatedByUid: 'cron-service'});
    const o2 = normalizeOfferDoc({componentId: 'cpu-x', ...makeBaseOffer({priceEur: 399})}, {nowIso: NOW, updatedByUid: 'cron-service'});
    assert.equal(isOfferContentChanged(o1, {...o1}), false);
    assert.equal(isOfferContentChanged(o1, o2), true);
    assert.equal(isOfferEligibleForSummary({...o1, availabilityStatus: 'stale_suspect'}), false);
    assert.equal(shouldWritePriceHistoryPoint(null, null), false);
    assert.equal(buildCanonicalComponentId('CPU', 'cpu-test', 'Test'), 'cpu-test');
  });

  await test('REG-10', 'Regresión', '3B.2: firestore.rules y firebase-blueprint.json mantienen paridad hasOnly en las 5 entidades', () => {
    const bp = JSON.parse(fs.readFileSync('firebase-blueprint.json', 'utf8'));
    const rules = fs.readFileSync('firestore.rules', 'utf8');
    const entities = ['SyncMeta', 'HardwareComponentDoc', 'StoreOfferDoc', 'PriceHistoryDoc', 'SyncLogDoc'];
    for (const ent of entities) {
      const props = Object.keys(bp.entities[ent].properties);
      for (const prop of props) {
        assert.ok(rules.includes(`'${prop}'`), `Propiedad ${ent}.${prop} no aparece en firestore.rules`);
      }
    }
    assert.match(rules, /is timestamp/);
    assert.equal(OFFER_PRESERVED_EXTERNAL_FIELDS.includes('createdAt'), true);
    assert.equal(DEFAULT_STALE_THRESHOLD_MS, 72 * 60 * 60 * 1000);
  });

  // ===== FASE 3B.3.1: DEDUPLICACIÓN INTRALOTE DE OFERTAS (DED-01..DED-30) =====
  const COMP_ID = 'cpu-amd-ryzen-7-7800x3d';
  const T_OLDER = '2026-12-22T09:00:00.000Z';
  const T_MID = '2026-12-23T08:00:00.000Z';
  const T_NEW = '2026-12-23T10:00:00.000Z';

  function seededShuffle(arr, seed) {
    const out = [...arr];
    let s = seed >>> 0;
    for (let i = out.length - 1; i > 0; i -= 1) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const j = s % (i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }

  function allPermutations(arr) {
    if (arr.length <= 1) return [[...arr]];
    const out = [];
    for (let i = 0; i < arr.length; i += 1) {
      const rest = arr.slice(0, i).concat(arr.slice(i + 1));
      for (const perm of allPermutations(rest)) {
        out.push([arr[i], ...perm]);
      }
    }
    return out;
  }

  function normOffer(overrides = {}, nowIso = NOW) {
    return normalizeOfferDoc(
      {componentId: COMP_ID, ...makeBaseOffer(overrides)},
      {nowIso, updatedByUid: 'cron-service'}
    );
  }

  await test('DED-01', 'Deduplicación', 'Dos ofertas idénticas consecutivas se consolidan en 1 sin conflictos', () => {
    const o = normOffer();
    const res = deduplicateIncomingOffers([o, {...o}]);
    assert.equal(res.offers.length, 1);
    assert.equal(res.report.inputCount, 2);
    assert.equal(res.report.outputCount, 1);
    assert.equal(res.report.duplicatesRemoved, 1);
    assert.equal(res.report.discardedInvalid, 0);
    assert.equal(res.report.conflicts.length, 0);
  });

  await test('DED-02', 'Deduplicación', 'Dos ofertas idénticas separadas por otra oferta distinta se consolidan correctamente', () => {
    const a = normOffer();
    const b = normOffer({storeId: 'pccomponentes', sellerName: 'PcComponentes', url: 'https://www.pccomponentes.com/amd-ryzen-7-7800x3d'});
    const res = deduplicateIncomingOffers([a, b, {...a}]);
    assert.equal(res.offers.length, 2);
    assert.equal(res.report.duplicatesRemoved, 1);
    assert.equal(res.report.conflicts.length, 0);
    assert.equal(res.offers.filter((x) => x.offerId === a.offerId).length, 1);
  });

  await test('DED-03', 'Deduplicación', 'Tres o más ofertas idénticas producen exactamente 1 documento y 1 operación', () => {
    const o = normOffer();
    const batch = [o, {...o}, {...o}, {...o}, {...o}];
    const res = deduplicateIncomingOffers(batch);
    assert.equal(res.offers.length, 1);
    assert.equal(res.report.duplicatesRemoved, 4);
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: batch.map((x) => ({...x}))})]}],
      startedAtIso: NOW,
    });
    assert.equal(plan.counts.offersCreated, 1);
    assert.equal(plan.counts.offerPatches, 1);
  });

  await test('DED-04', 'Deduplicación', 'Duplicados en posiciones aleatorias deterministas producen exactamente 1 por offerId', () => {
    const a = normOffer({storeId: 'alternate_es', sellerName: 'Alternate España'});
    const b = normOffer({storeId: 'pccomponentes', sellerName: 'PcComponentes', url: 'https://www.pccomponentes.com/7800x3d'});
    const c = normOffer({storeId: 'amazon_es', sellerName: 'Amazon ES', url: 'https://www.amazon.es/dp/B0BTZB7F88'});
    const pool = [a, {...b}, {...a}, c, {...b}, {...a}, {...c}, {...b}];
    const shuffled = seededShuffle(pool, 20261223);
    const res = deduplicateIncomingOffers(shuffled);
    assert.equal(res.offers.length, 3);
    assert.equal(res.report.duplicatesRemoved, 5);
    assert.equal(new Set(res.offers.map((x) => x.offerId)).size, 3);
  });

  await test('DED-05', 'Deduplicación', 'Conflicto de precio a igual timestamp elige menor precio y registra price_mismatch', () => {
    const high = normOffer({priceEur: 369, shippingEur: 5.99, checkedAtIso: T_NEW});
    const low = normOffer({priceEur: 349, shippingEur: 5.99, checkedAtIso: T_NEW});
    assert.equal(high.offerId, low.offerId);
    const res = deduplicateIncomingOffers([high, low]);
    assert.equal(res.offers.length, 1);
    assert.equal(res.offers[0].priceEur, 349);
    assert.equal(res.offers[0].totalPriceEur, 354.99);
    assert.equal(res.report.conflicts.length, 1);
    assert.ok(res.report.conflicts[0].reasons.includes('price_mismatch'));
  });

  await test('DED-06', 'Deduplicación', 'Conflicto de fechas distintas elige observación más reciente aunque sea más cara', () => {
    const oldCheap = normOffer({priceEur: 299, checkedAtIso: T_OLDER});
    const newPricey = normOffer({priceEur: 379, checkedAtIso: T_NEW});
    assert.equal(oldCheap.offerId, newPricey.offerId);
    const res = deduplicateIncomingOffers([oldCheap, newPricey]);
    assert.equal(res.offers.length, 1);
    assert.equal(res.offers[0].priceEur, 379);
    assert.equal(res.offers[0].checkedAtIso, T_NEW);
    assert.ok(res.report.conflicts[0].reasons.includes('price_mismatch'));
    assert.ok(res.report.conflicts[0].reasons.includes('timestamp_mismatch'));
  });

  await test('DED-07', 'Deduplicación', 'Conflicto de disponibilidad a igual fecha prioriza confirmed_in_stock > out_of_stock > unconfirmed', () => {
    const unconfirmed = normOffer({inStock: null, availabilityStatus: 'unconfirmed_last_sync', checkedAtIso: T_NEW});
    const outOfStock = normOffer({inStock: false, availabilityStatus: 'confirmed_out_of_stock', checkedAtIso: T_NEW});
    const inStock = normOffer({inStock: true, availabilityStatus: 'confirmed_in_stock', checkedAtIso: T_NEW});
    const res = deduplicateIncomingOffers([unconfirmed, outOfStock, inStock]);
    assert.equal(res.offers.length, 1);
    assert.equal(res.offers[0].availabilityStatus, 'confirmed_in_stock');
    assert.ok(res.report.conflicts[0].reasons.includes('availability_mismatch'));
    const res2 = deduplicateIncomingOffers([unconfirmed, outOfStock]);
    assert.equal(res2.offers[0].availabilityStatus, 'confirmed_out_of_stock');
  });

  await test('DED-08', 'Deduplicación', 'Conflicto envío null vs 0 a igual fecha elige envío 0 conocido sin confundir null con 0', () => {
    const unknownShip = normOffer({priceEur: 340, shippingEur: null, checkedAtIso: T_NEW});
    const freeShip = normOffer({priceEur: 349, shippingEur: 0, checkedAtIso: T_NEW});
    assert.equal(unknownShip.shippingEur, null);
    assert.equal(unknownShip.totalPriceEur, null);
    assert.equal(freeShip.shippingEur, 0);
    assert.equal(freeShip.totalPriceEur, 349);
    const res = deduplicateIncomingOffers([unknownShip, freeShip]);
    assert.equal(res.offers.length, 1);
    assert.equal(res.offers[0].shippingEur, 0);
    assert.equal(res.offers[0].totalPriceEur, 349);
    assert.ok(res.report.conflicts[0].reasons.includes('shipping_mismatch'));
  });

  await test('DED-09', 'Deduplicación', 'Observación más reciente con envío null conserva null y nunca copia envío obsoleto', () => {
    const olderKnown = normOffer({priceEur: 349, shippingEur: 5.99, checkedAtIso: T_OLDER});
    const newerNull = normOffer({priceEur: 355, shippingEur: null, checkedAtIso: T_NEW});
    const res = deduplicateIncomingOffers([olderKnown, newerNull]);
    assert.equal(res.offers.length, 1);
    assert.equal(res.offers[0].priceEur, 355);
    assert.equal(res.offers[0].shippingEur, null);
    assert.equal(res.offers[0].totalPriceEur, null);
    assert.ok(res.report.conflicts[0].reasons.includes('shipping_mismatch'));
    assert.ok(res.report.conflicts[0].reasons.includes('timestamp_mismatch'));
  });

  await test('DED-10', 'Deduplicación', 'Consolidación preserva affiliateNetwork, affiliateUrl y originalUrl de pares compatibles', () => {
    const baseNewer = normOffer({
      checkedAtIso: T_NEW,
      priceEur: 349,
      url: 'https://www.alternate.es/AMD/Ryzen-7-7800X3D/html/product/1901592',
    });
    const withAffiliate = normOffer({
      checkedAtIso: T_OLDER,
      priceEur: 359,
      affiliateNetwork: 'awin',
      affiliateUrl: 'https://www.awin1.com/cread.php?id=999',
      originalUrl: 'https://www.alternate.es/AMD/Ryzen-7-7800X3D/html/product/1901592?utm_source=bench',
    });
    const baseNoOrig = {...baseNewer, originalUrl: ''};
    const res = deduplicateIncomingOffers([baseNoOrig, withAffiliate]);
    assert.equal(res.offers.length, 1);
    assert.equal(res.offers[0].priceEur, 349);
    assert.equal(res.offers[0].affiliateNetwork, 'awin');
    assert.equal(res.offers[0].affiliateUrl, 'https://www.awin1.com/cread.php?id=999');
    assert.equal(res.offers[0].originalUrl, withAffiliate.originalUrl);
  });

  await test('DED-11', 'Deduplicación', 'Entradas inválidas mezcladas con válidas se descartan sin perder las válidas', () => {
    const valid = normOffer();
    const res = deduplicateIncomingOffers([
      null,
      undefined,
      {offerId: '', storeId: 'alternate_es', priceEur: 300},
      {offerId: 'bad-price', storeId: 'alternate_es', priceEur: -10},
      {offerId: 'bad-store', storeId: 'invalid_store', priceEur: 300},
      valid,
      {...valid},
    ]);
    assert.equal(res.report.inputCount, 7);
    assert.equal(res.report.discardedInvalid, 5);
    assert.equal(res.report.duplicatesRemoved, 1);
    assert.equal(res.offers.length, 1);
    assert.equal(res.offers[0].offerId, valid.offerId);
  });

  await test('DED-12', 'Deduplicación', 'Identidad incompatible con mismo offerId se marca como incompatible_identity y no mezcla campos', () => {
    const s1 = normOffer({
      offerId: 'forced-conflict-id',
      storeId: 'amazon_es',
      sellerName: 'Amazon ES',
      variant: 'Box',
      priceEur: 349,
      checkedAtIso: T_NEW,
      url: 'https://www.amazon.es/dp/A',
    });
    const s2 = normOffer({
      offerId: 'forced-conflict-id',
      storeId: 'pccomponentes',
      sellerName: 'PcComponentes',
      variant: 'Tray',
      priceEur: 310,
      checkedAtIso: T_OLDER,
      affiliateNetwork: 'amazon_associates',
      affiliateUrl: 'https://www.amazon.es/dp/WRONG_AFF',
      createdAt: '2026-01-01T00:00:00.000Z',
      url: 'https://www.pccomponentes.com/b',
    });
    const res = deduplicateIncomingOffers([s1, s2]);
    assert.equal(res.offers.length, 1);
    assert.equal(res.offers[0].sellerName, 'Amazon ES');
    assert.equal(res.offers[0].storeId, 'amazon_es');
    // Nunca contamina affiliate* ni createdAt desde el vendedor incompatible
    assert.equal(res.offers[0].affiliateNetwork, undefined);
    assert.equal(res.offers[0].affiliateUrl, undefined);
    assert.notEqual(res.offers[0].createdAt, '2026-01-01T00:00:00.000Z');
    assert.ok(res.report.conflicts[0].reasons.includes('incompatible_identity'));
    // Y en el pipeline completo sigue bloqueándose vía detectOfferCollisions
    const plan = planSyncOperations({
      results: [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [{...s1}, {...s2}]})]}],
      startedAtIso: NOW,
    });
    assert.equal(plan.status, 'partial');
    assert.equal(plan.counts.offerCollisions, 1);
    assert.equal(plan.offerPatches.filter((p) => p.offerId === 'forced-conflict-id').length, 0);
  });

  await test('DED-13', 'Deduplicación', 'Identidad: vendedores distintos en misma tienda NO se fusionan', () => {
    const a = normOffer({storeId: 'amazon_es', sellerName: 'Amazon ES', url: 'https://www.amazon.es/dp/1'});
    const b = normOffer({storeId: 'amazon_es', sellerName: 'Vendor Marketplace SL', sellerType: 'marketplace', url: 'https://www.amazon.es/dp/1'});
    assert.notEqual(a.offerId, b.offerId);
    const res = deduplicateIncomingOffers([a, b]);
    assert.equal(res.offers.length, 2);
    assert.equal(res.report.duplicatesRemoved, 0);
  });

  await test('DED-14', 'Deduplicación', 'Identidad: variantes distintas del mismo producto NO se fusionan', () => {
    const a = normOffer({variant: 'AMD Ryzen 7 7800X3D Box'});
    const b = normOffer({variant: 'AMD Ryzen 7 7800X3D Tray OEM'});
    assert.notEqual(a.offerId, b.offerId);
    const res = deduplicateIncomingOffers([a, b]);
    assert.equal(res.offers.length, 2);
  });

  await test('DED-15', 'Deduplicación', 'Identidad: tiendas distintas NO se fusionan', () => {
    const a = normOffer({storeId: 'alternate_es', sellerName: 'Alternate España'});
    const b = normOffer({storeId: 'coolmod', sellerName: 'Coolmod', url: 'https://www.coolmod.com/7800x3d'});
    assert.notEqual(a.offerId, b.offerId);
    const res = deduplicateIncomingOffers([a, b]);
    assert.equal(res.offers.length, 2);
  });

  await test('DED-16', 'Deduplicación', 'Identidad: condición new vs refurbished NO se fusionan', () => {
    const a = normOffer({condition: 'new'});
    const b = normOffer({condition: 'refurbished'});
    assert.notEqual(a.offerId, b.offerId);
    const res = deduplicateIncomingOffers([a, b]);
    assert.equal(res.offers.length, 2);
  });

  await test('DED-17', 'Deduplicación', 'Identidad: componentes distintos NO se fusionan', () => {
    const a = normalizeOfferDoc({componentId: 'cpu-amd-ryzen-7-7800x3d', ...makeBaseOffer()}, {nowIso: NOW, updatedByUid: 'cron-service'});
    const b = normalizeOfferDoc({componentId: 'cpu-amd-ryzen-9-9950x', ...makeBaseOffer()}, {nowIso: NOW, updatedByUid: 'cron-service'});
    assert.notEqual(a.offerId, b.offerId);
    const res = deduplicateIncomingOffers([a, b]);
    assert.equal(res.offers.length, 2);
  });

  await test('DED-18', 'Deduplicación', 'Determinismo: ambas permutaciones de 2 ofertas en conflicto dan resultado idéntico', () => {
    const a = normOffer({priceEur: 369, shippingEur: null, checkedAtIso: T_NEW, sellerType: 'marketplace'});
    const b = normOffer({priceEur: 349, shippingEur: 0, checkedAtIso: T_NEW, sellerType: 'store', affiliateNetwork: 'awin'});
    const r1 = deduplicateIncomingOffers([a, b]);
    const r2 = deduplicateIncomingOffers([b, a]);
    assert.deepEqual(r1, r2);
  });

  await test('DED-19', 'Deduplicación', 'Determinismo: las 120 permutaciones de 5 ofertas en conflicto producen idéntica salida', () => {
    const items = [
      normOffer({priceEur: 369, shippingEur: 5.99, checkedAtIso: T_OLDER, createdAt: '2026-12-01T00:00:00.000Z'}),
      normOffer({priceEur: 355, shippingEur: null, checkedAtIso: T_MID, availabilityStatus: 'unconfirmed_last_sync', inStock: null}),
      normOffer({priceEur: 349, shippingEur: 0, checkedAtIso: T_NEW, availabilityStatus: 'confirmed_in_stock', inStock: true}),
      normOffer({priceEur: 345, shippingEur: 6.0, checkedAtIso: T_NEW, availabilityStatus: 'confirmed_in_stock', inStock: true}),
      normOffer({priceEur: 349, shippingEur: 5.99, checkedAtIso: T_NEW, availabilityStatus: 'confirmed_out_of_stock', inStock: false, affiliateUrl: 'https://aff.example/1'}),
    ];
    const perms = allPermutations(items);
    assert.equal(perms.length, 120);
    const expected = JSON.stringify(deduplicateIncomingOffers(perms[0]));
    for (let i = 1; i < perms.length; i += 1) {
      assert.equal(JSON.stringify(deduplicateIncomingOffers(perms[i])), expected, `Permutación ${i} difiere`);
    }
  });

  await test('DED-20', 'Deduplicación', 'Determinismo: 25 permutaciones de 10 ofertas mixtas producen idéntica salida', () => {
    const items = [
      normOffer({priceEur: 349, checkedAtIso: T_NEW, storeId: 'alternate_es', sellerName: 'Alternate España'}),
      normOffer({priceEur: 345, checkedAtIso: T_NEW, storeId: 'alternate_es', sellerName: 'Alternate España', createdAt: '2026-11-15T10:00:00.000Z'}),
      normOffer({priceEur: 399, checkedAtIso: T_OLDER, storeId: 'alternate_es', sellerName: 'Alternate España', affiliateNetwork: 'awin'}),
      normOffer({priceEur: 360, checkedAtIso: T_MID, storeId: 'alternate_es', sellerName: 'Alternate España', shippingEur: null}),
      normOffer({priceEur: 350, checkedAtIso: T_NEW, storeId: 'pccomponentes', sellerName: 'PcComponentes', url: 'https://www.pccomponentes.com/7800x3d'}),
      normOffer({priceEur: 348, checkedAtIso: T_NEW, storeId: 'pccomponentes', sellerName: 'PcComponentes', url: 'https://www.pccomponentes.com/7800x3d'}),
      normOffer({priceEur: 352, checkedAtIso: T_OLDER, storeId: 'pccomponentes', sellerName: 'PcComponentes', url: 'https://www.pccomponentes.com/7800x3d'}),
      normOffer({priceEur: 355, checkedAtIso: T_NEW, storeId: 'amazon_es', sellerName: 'Amazon ES', url: 'https://www.amazon.es/dp/B0BTZB7F88'}),
      normOffer({priceEur: 355, checkedAtIso: T_NEW, storeId: 'amazon_es', sellerName: 'Amazon ES', url: 'https://www.amazon.es/dp/B0BTZB7F88', shippingEur: 0}),
      normOffer({priceEur: 330, checkedAtIso: T_NEW, storeId: 'coolmod', sellerName: 'Coolmod', url: 'https://www.coolmod.com/7800x3d'}),
    ];
    const baseline = JSON.stringify(deduplicateIncomingOffers(items));
    for (let seed = 1; seed <= 25; seed += 1) {
      const shuffled = seededShuffle(items, seed * 7919);
      assert.equal(JSON.stringify(deduplicateIncomingOffers(shuffled)), baseline, `Seed ${seed} difiere`);
    }
  });

  await test('DED-21', 'Deduplicación', 'Determinismo: múltiples ejecuciones repetidas devuelven exactamente el mismo resultado', () => {
    const batch = [
      normOffer({priceEur: 369, checkedAtIso: T_OLDER}),
      normOffer({priceEur: 349, checkedAtIso: T_NEW}),
      normOffer({priceEur: 349, checkedAtIso: T_NEW}),
    ];
    const first = JSON.stringify(deduplicateIncomingOffers(batch));
    for (let i = 0; i < 10; i += 1) {
      assert.equal(JSON.stringify(deduplicateIncomingOffers(batch)), first);
    }
  });

  await test('DED-22', 'Deduplicación', 'Paridad exacta entre simulatePipelineFromFixtures y writeResultsToFirestore (mock) con duplicados', async () => {
    const dupA = makeBaseOffer({priceEur: 359, checkedAtIso: T_OLDER});
    const dupB = makeBaseOffer({priceEur: 349, checkedAtIso: T_NEW});
    const fixtureResults = [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [dupA, dupB, {...dupB}]})]}];
    const sim = simulatePipelineFromFixtures({results: fixtureResults}, {startedAtIso: NOW, runId: 'ded-parity-1'});
    const transport = createInMemoryFirestoreTransport();
    const written = await writeResultsToFirestore(fixtureResults, {
      cfg: TEST_CFG,
      saJson: MOCK_SA_JSON,
      fetchImpl: transport.fetchImpl,
      startedAtIso: NOW,
      runId: 'ded-parity-1',
    });
    assert.equal(written.report.status, sim.status);
    assert.deepEqual(written.report.counts, sim.counts);
    assert.deepEqual(written.report.offerCollisions, sim.offerCollisions);
    assert.deepEqual(written.report.skippedOperations, sim.skippedOperations);
    assert.deepEqual(written.report.syncLog, sim.syncLog);
    const offerPatchCalls = transport.calls.filter((c) => c.method === 'PATCH' && c.docPath.includes('/offers/'));
    assert.equal(offerPatchCalls.length, sim.offerPatches.length);
    assert.equal(offerPatchCalls.length, 1);
    assert.deepEqual(offerPatchCalls[0].body.fields, sim.offerPatches[0].fields);
    assert.equal(sim.counts.offersCreated, 1);
    assert.equal(written.report.counts.offersCreated, 1);
  });

  await test('DED-23', 'Deduplicación', 'Persistencia mock: exactamente una petición PATCH por offerId en lote con duplicados', async () => {
    const dup = makeBaseOffer();
    const fixtureResults = [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [dup, {...dup}, {...dup}]})]}];
    const transport = createInMemoryFirestoreTransport();
    const written = await writeResultsToFirestore(fixtureResults, {
      cfg: TEST_CFG,
      saJson: MOCK_SA_JSON,
      fetchImpl: transport.fetchImpl,
      startedAtIso: NOW,
      runId: 'ded-single-patch',
    });
    const offerPatchCalls = transport.calls.filter((c) => c.method === 'PATCH' && c.docPath.includes('/offers/'));
    assert.equal(offerPatchCalls.length, 1);
    assert.equal(written.report.counts.offersCreated, 1);
    assert.equal(written.report.counts.offerPatches, 1);
  });

  await test('DED-24', 'Deduplicación', 'Persistencia: conserva el createdAt más antiguo intralote y el ya persistido en Firestore', () => {
    const earliest = '2026-10-01T08:00:00.000Z';
    const middle = '2026-11-01T08:00:00.000Z';
    const existing = normOffer({createdAt: earliest, checkedAtIso: PREV, priceEur: 360}, PREV);
    const inc1 = normOffer({createdAt: middle, checkedAtIso: NOW, priceEur: 349}, NOW);
    const inc2 = normOffer({createdAt: NOW, checkedAtIso: NOW, priceEur: 345}, NOW);
    const merged = mergeOffersWithPrevious({
      existingOffers: [existing],
      incomingOffers: [inc1, inc2],
      nowIso: NOW,
      updatedByUid: 'cron-service',
    });
    assert.equal(merged.mergedOffers.length, 1);
    assert.equal(merged.mergedOffers[0].createdAt, earliest);
    assert.equal(merged.mergedOffers[0].priceEur, 345);
    assert.equal(merged.deduplicationReport.duplicatesRemoved, 1);
    // Sin existente, conserva el createdAt más antiguo del propio lote
    const mergedNew = mergeOffersWithPrevious({
      existingOffers: [],
      incomingOffers: [inc2, inc1],
      nowIso: NOW,
      updatedByUid: 'cron-service',
    });
    assert.equal(mergedNew.mergedOffers[0].createdAt, middle);
  });

  await test('DED-25', 'Deduplicación', 'Persistencia: lastSeenAt es estrictamente monótono entre duplicados y estado previo', () => {
    const existing = normOffer({checkedAtIso: T_NEW}, T_NEW);
    const olderDup = normOffer({checkedAtIso: T_OLDER}, T_OLDER);
    const midDup = normOffer({checkedAtIso: T_MID}, T_MID);
    const merged = mergeOffersWithPrevious({
      existingOffers: [existing],
      incomingOffers: [olderDup, midDup],
      nowIso: T_MID,
      updatedByUid: 'cron-service',
    });
    assert.equal(merged.mergedOffers.length, 1);
    assert.equal(merged.mergedOffers[0].lastSeenAt, T_NEW);
  });

  await test('DED-26', 'Deduplicación', 'Persistencia: duplicados idénticos de una oferta ya guardada sin cambios generan 0 PATCH', async () => {
    const dup = makeBaseOffer({checkedAtIso: NOW});
    const fixtureResults = [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [dup, {...dup}, {...dup}]})]}];
    const transport = createInMemoryFirestoreTransport();
    // 1ª ejecución: crea
    await writeResultsToFirestore(fixtureResults, {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW, runId: 'ded-unch-1'});
    const callsBefore = transport.calls.length;
    // 2ª ejecución: mismos duplicados -> 0 PATCH de ofertas
    const second = await writeResultsToFirestore(fixtureResults, {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW, runId: 'ded-unch-2'});
    const secondOfferPatches = transport.calls.slice(callsBefore).filter((c) => c.method === 'PATCH' && c.docPath.includes('/offers/'));
    assert.equal(secondOfferPatches.length, 0);
    assert.equal(second.report.counts.offersCreated, 0);
    assert.equal(second.report.counts.offersUpdated, 0);
    assert.equal(second.report.counts.offersUnchanged, 1);
  });

  await test('DED-27', 'Deduplicación', 'Idempotencia: 3 ejecuciones repetidas con lote duplicado mantienen estado final idéntico', async () => {
    const o1 = makeBaseOffer({priceEur: 359, checkedAtIso: T_OLDER});
    const o2 = makeBaseOffer({priceEur: 349, checkedAtIso: T_NEW});
    const fixtureResults = [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [o1, o2, {...o1}, {...o2}]})]}];
    const transport = createInMemoryFirestoreTransport();
    await writeResultsToFirestore(fixtureResults, {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW, runId: 'ded-idem-1'});
    const offerPatchPaths = transport.calls.filter((c) => c.method === 'PATCH' && c.docPath.includes('/offers/')).map((c) => c.docPath);
    assert.equal(offerPatchPaths.length, 1);
    const offerPath = offerPatchPaths[0];
    const snap1 = transport.getPlain(offerPath);
    await writeResultsToFirestore(fixtureResults, {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW, runId: 'ded-idem-2'});
    const snap2 = transport.getPlain(offerPath);
    await writeResultsToFirestore(fixtureResults, {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW, runId: 'ded-idem-3'});
    const snap3 = transport.getPlain(offerPath);
    assert.deepEqual(snap2, snap1);
    assert.deepEqual(snap3, snap1);
  });

  await test('DED-28', 'Deduplicación', 'Histórico: duplicados en mismo lote escriben exactamente 1 punto en price_history', async () => {
    const dup = makeBaseOffer({priceEur: 349, shippingEur: 5.99, checkedAtIso: NOW});
    const fixtureResults = [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [dup, {...dup}, {...dup}]})]}];
    const transport = createInMemoryFirestoreTransport();
    const r1 = await writeResultsToFirestore(fixtureResults, {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW, runId: 'ded-hist-1'});
    const histPatches1 = transport.calls.filter((c) => c.method === 'PATCH' && c.docPath.includes('/price_history/'));
    assert.equal(histPatches1.length, 1);
    assert.equal(r1.report.counts.priceHistoryWritten, 1);
    const snapHist = transport.getPlain(`components/${COMP_ID}/price_history/2026-12-23`);
    assert.equal(snapHist.offerCount, 1);
    // 2ª ejecución idéntica: no reescribe price_history
    const before = transport.calls.length;
    const r2 = await writeResultsToFirestore(fixtureResults, {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW, runId: 'ded-hist-2'});
    const histPatches2 = transport.calls.slice(before).filter((c) => c.method === 'PATCH' && c.docPath.includes('/price_history/'));
    assert.equal(histPatches2.length, 0);
    assert.equal(r2.report.counts.priceHistoryWritten, 0);
    assert.equal(r2.report.counts.priceHistorySkipped, 1);
  });

  await test('DED-29', 'Deduplicación', 'Resiliencia: error parcial en una tienda no afecta la oferta deduplicada de otra tienda', async () => {
    const alt = makeBaseOffer({storeId: 'alternate_es', sellerName: 'Alternate España', priceEur: 349});
    const pcc = makeBaseOffer({storeId: 'pccomponentes', sellerName: 'PcComponentes', priceEur: 359, url: 'https://www.pccomponentes.com/7800x3d'});
    const fixtureResults = [{category: 'CPU', status: 'ok', sources: [], failedSources: [], components: [makeBaseComponent({offers: [alt, {...alt}, pcc, {...pcc}]})]}];
    const pccId = buildStableOfferId({componentId: COMP_ID, storeId: 'pccomponentes', variant: pcc.variant, sellerName: pcc.sellerName, condition: 'new'});
    const altId = buildStableOfferId({componentId: COMP_ID, storeId: 'alternate_es', variant: alt.variant, sellerName: alt.sellerName, condition: 'new'});
    const transport = createInMemoryFirestoreTransport({
      faults: ({method, docPath}) => (method === 'PATCH' && docPath.endsWith(`/offers/${pccId}`) ? {status: 500, body: {error: 'Transient failure'}} : null),
    });
    const res = await writeResultsToFirestore(fixtureResults, {cfg: TEST_CFG, saJson: MOCK_SA_JSON, fetchImpl: transport.fetchImpl, startedAtIso: NOW, runId: 'ded-partial-err'});
    assert.equal(transport.getPlain(`components/${COMP_ID}/offers/${altId}`)?.priceEur, 349);
    assert.equal(transport.getPlain(`components/${COMP_ID}/offers/${pccId}`), null);
    assert.ok(res.report.writeErrors.length >= 1);
    const altPatchCount = transport.calls.filter((c) => c.method === 'PATCH' && c.docPath.endsWith(`/offers/${altId}`)).length;
    assert.equal(altPatchCount, 1);
  });

  await test('DED-30', 'Deduplicación', 'Compatibilidad hacia atrás: buildStableOfferId conserva exactamente el identificador histórico', () => {
    const id = buildStableOfferId({
      componentId: 'cpu-amd-ryzen-7-7800x3d',
      storeId: 'alternate_es',
      variant: 'AMD Ryzen 7 7800X3D Box',
      sellerName: 'Alternate España',
      condition: 'new',
    });
    assert.equal(id, 'alternate-es-amd-ryzen-7-7800x3d-box-123e191a');
    // Precio o URL de tracking nunca alteran el offerId
    const doc1 = normOffer({priceEur: 349, url: 'https://www.alternate.es/AMD/Ryzen-7-7800X3D/html/product/1901592?utm_source=a'});
    const doc2 = normOffer({priceEur: 299, url: 'https://www.alternate.es/AMD/Ryzen-7-7800X3D/html/product/1901592?utm_source=b&gclid=99'});
    assert.equal(doc1.offerId, id);
    assert.equal(doc2.offerId, id);
  });

  // Restaurar referencias originales tras terminar
  globalThis.fetch = originalFetch;
  http.request = origHttpRequest;
  http.get = origHttpGet;
  https.request = origHttpsRequest;
  https.get = origHttpsGet;

  const passed = results.filter((r) => r.status === 'PASS').length;
  const failed = results.filter((r) => r.status === 'FAIL').length;
  const summary = {
    total: results.length,
    passed,
    failed,
    remoteRequests: realRemoteRequests,
    remoteWrites: realRemoteWrites,
    blockedAttempts,
    findings,
    byGroup: results.reduce((acc, r) => {
      acc[r.group] = acc[r.group] || {total: 0, passed: 0, failed: 0};
      acc[r.group].total += 1;
      acc[r.group][r.status === 'PASS' ? 'passed' : 'failed'] += 1;
      return acc;
    }, {}),
    results,
  };

  console.log(JSON.stringify(summary, null, 2));
  if (failed > 0 || realRemoteRequests > 0 || realRemoteWrites > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
