#!/usr/bin/env node
/**
 * GangaBench — Fase 3B.3.10
 * Suite offline de endurecimiento técnico:
 *   - EXT-04: Precondiciones REST currentDocument.exists + clasificación 409/412
 *   - EXT-05 / AUD-01: Paginación nextPageToken + protección contra bucles y pérdida silenciosa
 *   - AUD-02 / EXT-06: Endurecimiento de isUrl8to500 / isValidHttpUrl en firestore.rules
 *   - RSK-06: Endurecimiento estático de .github/workflows/daily-sync.yml
 *   - Integración / Paridad --simulate vs persistencia REST mockeada (0 peticiones reales)
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import {
  buildFirestoreBaseUrl,
  buildFirestorePatchUrl,
  fetchAllFirestoreDocuments,
  simulatePipelineFromFixtures,
  writeResultsToFirestore,
} from './sync-daily.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

// Guard global: ninguna prueba puede abrir red real.
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url) => {
  throw new Error(`REAL_NETWORK_BLOCKED: ${String(url)}`);
};

const {privateKey} = crypto.generateKeyPairSync('rsa', {modulusLength: 2048});
const MOCK_SA_JSON = JSON.stringify({
  type: 'service_account',
  project_id: 'sodium-orb-3m2sj',
  client_email: 'mock-offline-only@sodium-orb-3m2sj.iam.gserviceaccount.com',
  private_key: privateKey.export({type: 'pkcs8', format: 'pem'}),
});
const TEST_CFG = {
  projectId: 'sodium-orb-3m2sj',
  firestoreDatabaseId: 'ai-studio-preciobench-1ce95a78-0095-4d12-b374-d22c7d859dfa',
};
const BASE_URL = buildFirestoreBaseUrl(TEST_CFG);
const NOW = '2026-12-24T11:00:00.000Z';

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

/**
 * Simulador REST en memoria que aplica estrictamente currentDocument.exists.
 */
function createPreconditionAwareMockFirestore({seed = {}, conflictStatus = 409} = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, structuredClone(v)]));
  const calls = [];
  let tokenCount = 0;

  async function fetchImpl(rawUrl, init = {}) {
    const url = String(rawUrl);
    if (url === 'https://oauth2.googleapis.com/token') {
      tokenCount += 1;
      return jsonRes(200, {access_token: `mock-tok-${tokenCount}`, expires_in: 3600});
    }
    if (!url.startsWith(BASE_URL)) {
      throw new Error(`UNEXPECTED_URL: ${url}`);
    }
    const parsed = new URL(url);
    const method = (init.method || 'GET').toUpperCase();
    const prefix = `${new URL(BASE_URL).pathname}/`;
    const docPath = decodeURIComponent(parsed.pathname.slice(prefix.length));
    const existsParam = parsed.searchParams.get('currentDocument.exists');
    const mask = parsed.searchParams.getAll('updateMask.fieldPaths');
    calls.push({method, docPath, url, existsParam, mask});

    if (method === 'GET') {
      if (parsed.searchParams.has('pageSize')) {
        const colPrefix = `${docPath}/`;
        const docs = [];
        for (const [k, v] of store.entries()) {
          if (k.startsWith(colPrefix) && !k.slice(colPrefix.length).includes('/')) {
            docs.push({name: `${BASE_URL}/${k}`, fields: v});
          }
        }
        docs.sort((a, b) => a.name.localeCompare(b.name));
        return jsonRes(200, {documents: docs});
      }
      const existing = store.get(docPath);
      if (!existing) return jsonRes(404, {error: {code: 404, status: 'NOT_FOUND'}});
      return jsonRes(200, {name: `${BASE_URL}/${docPath}`, fields: existing});
    }

    if (method === 'PATCH') {
      const exists = store.has(docPath);
      if (existsParam === 'false' && exists) {
        return jsonRes(conflictStatus, {
          error: {
            code: conflictStatus,
            status: conflictStatus === 409 ? 'ALREADY_EXISTS' : 'FAILED_PRECONDITION',
            message: 'Document already exists',
          },
        });
      }
      if (existsParam === 'true' && !exists) {
        return jsonRes(412, {
          error: {
            code: 412,
            status: 'FAILED_PRECONDITION',
            message: 'Document does not exist',
          },
        });
      }
      const body = JSON.parse(init.body || '{}');
      const incoming = body.fields || {};
      const next = exists ? {...store.get(docPath)} : {};
      if (mask.length > 0) {
        for (const f of mask) {
          if (f in incoming) next[f] = incoming[f];
        }
      } else {
        Object.assign(next, incoming);
      }
      store.set(docPath, next);
      return jsonRes(200, {name: `${BASE_URL}/${docPath}`, fields: next});
    }

    throw new Error(`UNEXPECTED_METHOD: ${method}`);
  }

  return {store, calls, fetchImpl};
}

function makeSampleResults(price = 399, storeId = 'amazon_es') {
  return [
    {
      category: 'CPU',
      status: 'ok',
      components: [
        {
          name: 'AMD Ryzen 7 7800X3D',
          brand: 'AMD',
          benchmarkScore: 34200,
          offers: [
            {
              storeId,
              variant: 'Box',
              sellerName: 'Amazon',
              condition: 'new',
              priceEur: price,
              shippingEur: 0,
              currency: 'EUR',
              inStock: true,
              availabilityStatus: 'confirmed_in_stock',
              url: 'https://www.amazon.es/dp/B0BTZB7F88',
              originalUrl: 'https://www.amazon.es/dp/B0BTZB7F88',
              priceSource: 'direct_html',
            },
          ],
        },
      ],
    },
  ];
}

const results = [];
async function test(id, group, name, fn) {
  try {
    await fn();
    results.push({id, group, name, status: 'PASS'});
  } catch (err) {
    results.push({id, group, name, status: 'FAIL', error: err instanceof Error ? err.message : String(err)});
  }
}

// ---------- EXT-04 ----------
await test('EXT04-01', 'EXT-04', 'buildFirestorePatchUrl añade currentDocument.exists=false/true y omite en upsert', () => {
  const uCreate = new URL(buildFirestorePatchUrl(BASE_URL, 'sync_logs', 'run-1', ['status'], {currentDocumentExists: false}));
  assert.equal(uCreate.searchParams.get('currentDocument.exists'), 'false');
  const uUpdate = new URL(buildFirestorePatchUrl(BASE_URL, 'components/c1/offers', 'o1', ['priceEur'], {currentDocumentExists: true}));
  assert.equal(uUpdate.searchParams.get('currentDocument.exists'), 'true');
  const uUpsert = new URL(buildFirestorePatchUrl(BASE_URL, 'components', 'c1', ['name']));
  assert.equal(uUpsert.searchParams.has('currentDocument.exists'), false);
});

await test('EXT04-02', 'EXT-04', 'CREATE exclusivo sobre documentos inexistentes funciona y adjunta exists=false', async () => {
  const mock = createPreconditionAwareMockFirestore();
  const ops = await writeResultsToFirestore(makeSampleResults(399), {
    cfg: TEST_CFG,
    saJson: MOCK_SA_JSON,
    fetchImpl: mock.fetchImpl,
    startedAtIso: NOW,
    runId: 'run-ext04-create-ok',
  });
  assert.equal(ops.report.writeErrors.length, 0);
  assert.equal(ops.report.writeConflicts.length, 0);
  const patchOffer = mock.calls.find((c) => c.method === 'PATCH' && c.docPath.includes('/offers/'));
  const patchHist = mock.calls.find((c) => c.method === 'PATCH' && c.docPath.includes('/price_history/'));
  const patchLog = mock.calls.find((c) => c.method === 'PATCH' && c.docPath.startsWith('sync_logs/'));
  const patchComp = mock.calls.find((c) => c.method === 'PATCH' && c.docPath.startsWith('components/') && !c.docPath.includes('/offers/') && !c.docPath.includes('/price_history/'));
  assert.equal(patchOffer.existsParam, 'false');
  assert.equal(patchHist.existsParam, 'false');
  assert.equal(patchLog.existsParam, 'false');
  assert.equal(patchComp.existsParam, null);
});

await test('EXT04-03', 'EXT-04', 'price_history existente nunca se sobrescribe (409 ALREADY_EXISTS)', async () => {
  const mock = createPreconditionAwareMockFirestore({conflictStatus: 409});
  const baseRes = makeSampleResults(399);
  const sim = simulatePipelineFromFixtures({results: baseRes}, {startedAtIso: NOW, runId: 'run-hist-seed'});
  const hist = sim.priceHistoryWrites[0];
  const histPath = `components/${hist.componentId}/price_history/${hist.dateKey}`;
  const sentinel = {minPriceEur: {doubleValue: 111.11}};
  mock.store.set(histPath, sentinel);

  const ops = await writeResultsToFirestore(baseRes, {
    cfg: TEST_CFG,
    saJson: MOCK_SA_JSON,
    fetchImpl: mock.fetchImpl,
    previousState: {}, // Fuerza intento de CREATE simulando fallo de pre-lectura / carrera
    startedAtIso: NOW,
    runId: 'run-hist-conflict-409',
  });
  assert.deepEqual(mock.store.get(histPath), sentinel);
  const conflict = ops.report.writeConflicts.find((c) => c.classification === 'immutable_history_exists');
  assert.ok(conflict, 'debe registrar conflicto immutable_history_exists');
  assert.equal(conflict.code, 'ALREADY_EXISTS');
  assert.equal(mock.calls.filter((c) => c.method === 'PATCH' && c.docPath === histPath).length, 1);
});

await test('EXT04-04', 'EXT-04', 'price_history conflicto HTTP 412 FAILED_PRECONDITION clasificado y sin sobrescribir', async () => {
  const mock = createPreconditionAwareMockFirestore({conflictStatus: 412});
  const baseRes = makeSampleResults(389);
  const sim = simulatePipelineFromFixtures({results: baseRes}, {startedAtIso: NOW, runId: 'run-hist-412-seed'});
  const hist = sim.priceHistoryWrites[0];
  const histPath = `components/${hist.componentId}/price_history/${hist.dateKey}`;
  const sentinel = {minPriceEur: {doubleValue: 222.22}};
  mock.store.set(histPath, sentinel);

  const ops = await writeResultsToFirestore(baseRes, {
    cfg: TEST_CFG,
    saJson: MOCK_SA_JSON,
    fetchImpl: mock.fetchImpl,
    previousState: {},
    startedAtIso: NOW,
    runId: 'run-hist-412',
  });
  assert.deepEqual(mock.store.get(histPath), sentinel);
  const conflict = ops.report.writeConflicts.find((c) => c.classification === 'immutable_history_exists');
  assert.ok(conflict);
  assert.equal(conflict.status, 412);
  assert.equal(conflict.code, 'FAILED_PRECONDITION');
});

await test('EXT04-05', 'EXT-04', 'sync_logs existente nunca se sobrescribe y reporta immutable_log_exists', async () => {
  const mock = createPreconditionAwareMockFirestore({conflictStatus: 409});
  const sentinel = {status: {stringValue: 'success'}, errorSummary: {stringValue: 'original'}};
  mock.store.set('sync_logs/run-fixed-id', sentinel);

  const ops = await writeResultsToFirestore(makeSampleResults(399), {
    cfg: TEST_CFG,
    saJson: MOCK_SA_JSON,
    fetchImpl: mock.fetchImpl,
    startedAtIso: NOW,
    runId: 'run-fixed-id',
  });
  assert.deepEqual(mock.store.get('sync_logs/run-fixed-id'), sentinel);
  assert.ok(ops.report.writeConflicts.some((c) => c.classification === 'immutable_log_exists'));
  assert.equal(ops.report.status, 'partial');
});

await test('EXT04-06', 'EXT-04', 'offers action=create existente nunca se sobrescribe y preserva createdAt', async () => {
  const mock = createPreconditionAwareMockFirestore({conflictStatus: 409});
  const baseRes = makeSampleResults(350);
  const sim = simulatePipelineFromFixtures({results: baseRes}, {startedAtIso: NOW, runId: 'run-off-seed'});
  const off = sim.offerPatches[0];
  const offPath = `components/${off.componentId}/offers/${off.offerId}`;
  const sentinel = {createdAt: {timestampValue: '2026-01-01T00:00:00.000Z'}, priceEur: {doubleValue: 999}};
  mock.store.set(offPath, sentinel);

  const ops = await writeResultsToFirestore(baseRes, {
    cfg: TEST_CFG,
    saJson: MOCK_SA_JSON,
    fetchImpl: mock.fetchImpl,
    previousState: {}, // Fuerza CREATE pese a existir en BD
    startedAtIso: NOW,
    runId: 'run-off-conflict',
  });
  assert.deepEqual(mock.store.get(offPath), sentinel);
  assert.ok(ops.report.writeConflicts.some((c) => c.classification === 'offer_create_exists'));
  assert.equal(mock.calls.filter((c) => c.method === 'PATCH' && c.docPath === offPath).length, 1);
});

await test('EXT04-07', 'EXT-04', 'UPDATE legítimo de oferta usa currentDocument.exists=true y preserva createdAt', async () => {
  const mock = createPreconditionAwareMockFirestore();
  await writeResultsToFirestore(makeSampleResults(399), {
    cfg: TEST_CFG,
    saJson: MOCK_SA_JSON,
    fetchImpl: mock.fetchImpl,
    startedAtIso: '2026-12-23T10:00:00.000Z',
    runId: 'run-upd-1',
  });
  const ops2 = await writeResultsToFirestore(makeSampleResults(379), {
    cfg: TEST_CFG,
    saJson: MOCK_SA_JSON,
    fetchImpl: mock.fetchImpl,
    startedAtIso: NOW,
    runId: 'run-upd-2',
  });
  assert.equal(ops2.report.writeErrors.length, 0);
  const updateCalls = mock.calls.filter((c) => c.method === 'PATCH' && c.docPath.includes('/offers/') && c.existsParam === 'true');
  assert.equal(updateCalls.length, 1);
  assert.equal(updateCalls[0].mask.includes('createdAt'), false);
});

await test('EXT04-08', 'EXT-04', 'UPDATE sobre documento inexistente falla de forma controlada (412 offer_update_missing)', async () => {
  const mock = createPreconditionAwareMockFirestore();
  const baseRes = makeSampleResults(399);
  const sim = simulatePipelineFromFixtures({results: baseRes}, {startedAtIso: '2026-12-23T10:00:00.000Z', runId: 'run-miss-seed'});
  const off = sim.offerPatches[0];
  const ops = await writeResultsToFirestore(makeSampleResults(350), {
    cfg: TEST_CFG,
    saJson: MOCK_SA_JSON,
    fetchImpl: mock.fetchImpl,
    previousState: {
      offers: {
        [off.componentId]: [
          {
            offerId: off.offerId,
            componentId: off.componentId,
            storeId: 'amazon_es',
            variant: 'Box',
            sellerName: 'Amazon',
            sellerType: 'store',
            condition: 'new',
            priceEur: 399,
            shippingEur: 0,
            totalPriceEur: 399,
            currency: 'EUR',
            inStock: true,
            availabilityStatus: 'confirmed_in_stock',
            priceSource: 'direct_html',
            url: 'https://www.amazon.es/dp/B0BTZB7F88',
            originalUrl: 'https://www.amazon.es/dp/B0BTZB7F88',
            checkedAtIso: '2026-12-23T10:00:00.000Z',
            lastSeenAt: '2026-12-23T10:00:00.000Z',
            createdAt: '2026-12-20T10:00:00.000Z',
          },
        ],
      },
    },
    startedAtIso: NOW,
    runId: 'run-miss-update',
  });
  const conflict = ops.report.writeConflicts.find((c) => c.classification === 'offer_update_missing');
  assert.ok(conflict);
  assert.equal(conflict.status, 412);
});

await test('EXT04-09', 'EXT-04', 'Reintento tras CREATE completado es seguro (sin conflictos ni sobrescrituras)', async () => {
  const mock = createPreconditionAwareMockFirestore();
  await writeResultsToFirestore(makeSampleResults(399), {
    cfg: TEST_CFG,
    saJson: MOCK_SA_JSON,
    fetchImpl: mock.fetchImpl,
    startedAtIso: NOW,
    runId: 'run-retry-1',
  });
  const ops2 = await writeResultsToFirestore(makeSampleResults(399), {
    cfg: TEST_CFG,
    saJson: MOCK_SA_JSON,
    fetchImpl: mock.fetchImpl,
    startedAtIso: NOW,
    runId: 'run-retry-2',
  });
  assert.equal(ops2.report.writeConflicts.length, 0);
  assert.equal(ops2.report.writeErrors.length, 0);
  assert.equal(ops2.report.counts.priceHistoryWritten, 0);
  assert.equal(ops2.report.counts.priceHistorySkipped, 1);
  assert.equal(ops2.report.counts.offerPatches, 0);
});

// ---------- EXT-05 / AUD-01 ----------
await test('EXT05-01', 'EXT-05', 'Una sola página sin nextPageToken', async () => {
  const r = await fetchAllFirestoreDocuments(`${BASE_URL}/components/c1/offers`, {
    fetchImpl: async () => jsonRes(200, {documents: [{name: 'd1'}, {name: 'd2'}]}),
  });
  assert.equal(r.ok, true);
  assert.equal(r.pagesFetched, 1);
  assert.deepEqual(r.documents.map((d) => d.name), ['d1', 'd2']);
});

await test('EXT05-02', 'EXT-05', 'Dos páginas con pageToken y página final sin token', async () => {
  const seenUrls = [];
  const r = await fetchAllFirestoreDocuments(`${BASE_URL}/components/c1/offers`, {
    pageSize: 2,
    fetchImpl: async (url) => {
      seenUrls.push(String(url));
      if (!String(url).includes('pageToken=')) {
        return jsonRes(200, {documents: [{name: 'd1'}, {name: 'd2'}], nextPageToken: 'tok-2'});
      }
      return jsonRes(200, {documents: [{name: 'd3'}]});
    },
  });
  assert.equal(r.ok, true);
  assert.equal(r.pagesFetched, 2);
  assert.ok(seenUrls[1].includes('pageToken=tok-2'));
  assert.ok(seenUrls[1].includes('pageSize=2'));
  assert.deepEqual(r.documents.map((d) => d.name), ['d1', 'd2', 'd3']);
});

await test('EXT05-03', 'EXT-05', 'Cuatro páginas con orden determinista preservado', async () => {
  const pages = {
    '': {documents: [{name: 'a'}, {name: 'b'}], nextPageToken: 'p2'},
    p2: {documents: [{name: 'c'}], nextPageToken: 'p3'},
    p3: {documents: [{name: 'd'}], nextPageToken: 'p4'},
    p4: {documents: [{name: 'e'}]},
  };
  const r = await fetchAllFirestoreDocuments(`${BASE_URL}/components/c1/offers`, {
    pageSize: 2,
    fetchImpl: async (url) => {
      const tok = new URL(url).searchParams.get('pageToken') || '';
      return jsonRes(200, pages[tok]);
    },
  });
  assert.equal(r.ok, true);
  assert.equal(r.pagesFetched, 4);
  assert.deepEqual(r.documents.map((d) => d.name), ['a', 'b', 'c', 'd', 'e']);
});

await test('EXT05-04', 'EXT-05', 'Página vacía intermedia con nextPageToken continúa hasta el final', async () => {
  const pages = {
    '': {documents: [], nextPageToken: 'p2'},
    p2: {documents: [{name: 'x'}]},
  };
  const r = await fetchAllFirestoreDocuments(`${BASE_URL}/components/c1/offers`, {
    fetchImpl: async (url) => jsonRes(200, pages[new URL(url).searchParams.get('pageToken') || '']),
  });
  assert.equal(r.ok, true);
  assert.equal(r.pagesFetched, 2);
  assert.deepEqual(r.documents.map((d) => d.name), ['x']);
});

await test('EXT05-05', 'EXT-05', 'Detecta token repetido y evita bucle infinito', async () => {
  const r = await fetchAllFirestoreDocuments(`${BASE_URL}/components/c1/offers`, {
    fetchImpl: async () => jsonRes(200, {documents: [{name: 'd1'}], nextPageToken: 'loop-tok'}),
  });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'repeated_page_token');
  assert.equal(r.partial, true);
  assert.equal(r.documents.length, 0);
});

await test('EXT05-06', 'EXT-05', 'Respeta maxPages como salvaguarda contra tokens infinitos', async () => {
  let i = 0;
  const r = await fetchAllFirestoreDocuments(`${BASE_URL}/components/c1/offers`, {
    maxPages: 3,
    fetchImpl: async () => {
      i += 1;
      return jsonRes(200, {documents: [{name: `d${i}`}], nextPageToken: `tok-${i}`});
    },
  });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'max_pages_exceeded');
  assert.equal(r.pagesFetched, 3);
  assert.equal(r.documents.length, 0);
});

await test('EXT05-07', 'EXT-05', 'Error HTTP en página intermedia no produce resultado aparentemente completo', async () => {
  const r = await fetchAllFirestoreDocuments(`${BASE_URL}/components/c1/offers`, {
    fetchImpl: async (url) => {
      if (!String(url).includes('pageToken=')) {
        return jsonRes(200, {documents: [{name: 'd1'}], nextPageToken: 'p2'});
      }
      return jsonRes(500, {error: {code: 500, status: 'INTERNAL'}});
    },
  });
  assert.equal(r.ok, false);
  assert.equal(r.status, 500);
  assert.equal(r.partial, true);
  assert.equal(r.documents.length, 0);
});

await test('EXT05-08', 'EXT-05', 'Elimina documentos duplicados entre páginas manteniendo el primero', async () => {
  const pages = {
    '': {documents: [{name: 'd1', v: 1}, {name: 'd2', v: 1}], nextPageToken: 'p2'},
    p2: {documents: [{name: 'd2', v: 2}, {name: 'd3', v: 1}]},
  };
  const r = await fetchAllFirestoreDocuments(`${BASE_URL}/components/c1/offers`, {
    fetchImpl: async (url) => jsonRes(200, pages[new URL(url).searchParams.get('pageToken') || '']),
  });
  assert.equal(r.ok, true);
  assert.equal(r.documents.length, 3);
  assert.equal(r.documents.find((d) => d.name === 'd2').v, 1);
});

await test('EXT05-09', 'EXT-05', 'writeResultsToFirestore usa paginación nextPageToken y actualiza oferta en página 2', async () => {
  const baseRes = makeSampleResults(360);
  const sim = simulatePipelineFromFixtures({results: baseRes}, {startedAtIso: NOW, runId: 'run-p2-seed'});
  const targetOff = sim.offerPatches[0];
  const compId = targetOff.componentId;
  const targetDoc = {
    name: `${BASE_URL}/components/${compId}/offers/${targetOff.offerId}`,
    fields: {
      offerId: {stringValue: targetOff.offerId},
      componentId: {stringValue: compId},
      storeId: {stringValue: 'amazon_es'},
      variant: {stringValue: 'Box'},
      sellerName: {stringValue: 'Amazon'},
      sellerType: {stringValue: 'store'},
      condition: {stringValue: 'new'},
      priceEur: {doubleValue: 399},
      shippingEur: {doubleValue: 0},
      totalPriceEur: {doubleValue: 399},
      currency: {stringValue: 'EUR'},
      inStock: {booleanValue: true},
      availabilityStatus: {stringValue: 'confirmed_in_stock'},
      priceSource: {stringValue: 'direct_html'},
      url: {stringValue: 'https://www.amazon.es/dp/B0BTZB7F88'},
      originalUrl: {stringValue: 'https://www.amazon.es/dp/B0BTZB7F88'},
      checkedAtIso: {stringValue: '2026-12-23T10:00:00.000Z'},
      lastSeenAt: {stringValue: '2026-12-23T10:00:00.000Z'},
      createdAt: {stringValue: '2026-12-20T10:00:00.000Z'},
    },
  };
  const patchCalls = [];
  const fetchImpl = async (rawUrl, init = {}) => {
    const url = String(rawUrl);
    if (url === 'https://oauth2.googleapis.com/token') return jsonRes(200, {access_token: 'mock-tok', expires_in: 3600});
    const parsed = new URL(url);
    if ((init.method || 'GET') === 'GET' && parsed.pathname.endsWith('/offers')) {
      const tok = parsed.searchParams.get('pageToken');
      if (!tok) return jsonRes(200, {documents: [], nextPageToken: 'page-2'});
      return jsonRes(200, {documents: [targetDoc]});
    }
    if ((init.method || 'GET') === 'GET') return jsonRes(404, {error: {code: 404}});
    patchCalls.push({url, exists: parsed.searchParams.get('currentDocument.exists')});
    return jsonRes(200, {});
  };
  const ops = await writeResultsToFirestore(baseRes, {
    cfg: TEST_CFG,
    saJson: MOCK_SA_JSON,
    fetchImpl,
    startedAtIso: NOW,
    runId: 'run-p2-ok',
  });
  assert.equal(ops.report.readErrors.length, 0);
  const offPatch = patchCalls.find((c) => c.url.includes(`/offers/${targetOff.offerId}`));
  assert.ok(offPatch);
  assert.equal(offPatch.exists, 'true');
});

// ---------- AUD-02 / EXT-06 ----------
const rulesText = fs.readFileSync(path.join(REPO_ROOT, 'firestore.rules'), 'utf8');
const urlFnMatch = rulesText.match(/function isUrl8to500\(val\)\s*\{[\s\S]*?val\.matches\('([^']+)'\);/);
assert.ok(urlFnMatch, 'No se pudo extraer regex de isUrl8to500 desde firestore.rules');
const extractedPattern = urlFnMatch[1].replace(/\\\\/g, '\\');
const urlRegex = new RegExp(extractedPattern);
function isUrl8to500Local(val) {
  return typeof val === 'string' && val.length >= 8 && val.length <= 500 && urlRegex.test(val);
}

await test('AUD02-01', 'AUD-02', 'isValidHttpUrl delega en isUrl8to500 y aplica longitud 8..500', () => {
  assert.ok(rulesText.includes('function isValidHttpUrl(val) {\n      return isUrl8to500(val);'));
  assert.ok(rulesText.includes('val.size() >= 8 && val.size() <= 500'));
});

const validUrls = [
  ['https://www.amazon.es/dp/B0BTZB7F88', 'tienda HTTPS'],
  ['http://a.es/x', 'HTTP válida corta'],
  ['https://www.pccomponentes.com/procesador?id=12&ref=gb', 'query string'],
  ['https://www.coolmod.com/producto#precio', 'fragmento'],
  ['https://sub-1.alternate.es:8443/item?a=1#top', 'subdominio + puerto + query + hash'],
  ['https://www.ldlc.com/es-es/ficha/PB001.html', 'ldlc'],
  ['https://www.neobyte.es/amd-ryzen-7-7800x3d.html', 'neobyte'],
  ['https://www.aussar.es/cpu/ryzen.html', 'aussar'],
  ['https://www.wipoid.com/amd-7800x3d.html', 'wipoid'],
  ['https://www.reichelt.com/es/es/product.html', 'reichelt'],
  ['https://lifeinformatica.com/tienda/amd.html', 'lifeinformatica'],
];
for (let i = 0; i < validUrls.length; i++) {
  const [u, label] = validUrls[i];
  await test(`AUD02-V${String(i + 1).padStart(2, '0')}`, 'AUD-02', `Acepta URL válida (${label})`, () => {
    assert.equal(isUrl8to500Local(u), true, `Debería aceptar: ${u}`);
  });
}

const invalidUrls = [
  ['https://', 'https:// sin host'],
  ['http://', 'http:// sin host'],
  ['https:///path', 'triple barra sin host'],
  ['http://?q=1', 'query sin host'],
  ['https://#frag', 'fragmento sin host'],
  ['javascript:alert(1)', 'protocolo javascript:'],
  ['data:text/html,<h1>x</h1>', 'protocolo data:'],
  ['file:///etc/passwd', 'protocolo file:'],
  ['ftp://ftp.example.com/a', 'protocolo ftp:'],
  ['', 'cadena vacía'],
  ['http://', 'longitud < 8'],
  ['https://a.es/' + 'a'.repeat(500), 'longitud > 500'],
  ['https://.example.com/a', 'host empieza por punto'],
  ['https://-bad.example.com/a', 'host empieza por guión'],
  ['https://solo-etiqueta/path', 'sin dominio válido (sin punto)'],
  ['https://bad host.es/a', 'espacio en hostname'],
  ['https://www.amazon.es/a b', 'espacio en path'],
  ['https://www.amazon.es/a\nb', 'salto de línea (control char)'],
  ['https://www.amazon.es/a\rb', 'retorno de carro (control char)'],
  ['https://www.amazon.es/a\x00b', 'byte nulo (control char)'],
];
for (let i = 0; i < invalidUrls.length; i++) {
  const [u, label] = invalidUrls[i];
  await test(`AUD02-I${String(i + 1).padStart(2, '0')}`, 'AUD-02', `Rechaza URL inválida (${label})`, () => {
    assert.equal(isUrl8to500Local(u), false, `Debería rechazar: ${JSON.stringify(u)}`);
  });
}

// ---------- RSK-06 ----------
const wfText = fs.readFileSync(path.join(REPO_ROOT, '.github/workflows/daily-sync.yml'), 'utf8');
await test('RSK06-01', 'RSK-06', 'Declara permissions mínimos (contents: read) sin escritura', () => {
  assert.match(wfText, /^permissions:\n\s+contents:\s*read$/m);
  assert.doesNotMatch(wfText, /:\s*write\b/);
});
await test('RSK06-02', 'RSK-06', 'Declara concurrency estable con cancel-in-progress: false', () => {
  assert.match(wfText, /^concurrency:/m);
  assert.match(wfText, /cancel-in-progress:\s*false/);
});
await test('RSK06-03', 'RSK-06', 'Declara timeout-minutes explícito y acotado (<= 30)', () => {
  const m = wfText.match(/timeout-minutes:\s*(\d+)/);
  assert.ok(m, 'falta timeout-minutes');
  const mins = Number(m[1]);
  assert.ok(mins >= 5 && mins <= 30, `timeout fuera de rango: ${mins}`);
});
await test('RSK06-04', 'RSK-06', 'workflow_dispatch usa input opcional mode con default seguro simulate', () => {
  assert.match(wfText, /default:\s*simulate/);
  assert.match(wfText, /required:\s*false/);
  assert.match(wfText, /node scripts\/sync-daily\.mjs --simulate/);
});
await test('RSK06-05', 'RSK-06', 'Paso simulate no recibe secretos y paso live solo corre en schedule o mode=live', () => {
  const simIdx = wfText.indexOf('Simulación offline');
  const liveIdx = wfText.indexOf('Ejecutar sincronización diaria');
  assert.ok(simIdx > 0 && liveIdx > simIdx);
  const simBlock = wfText.slice(simIdx, liveIdx);
  const liveBlock = wfText.slice(liveIdx);
  assert.doesNotMatch(simBlock, /secrets\./);
  assert.match(liveBlock, /github\.event_name == 'schedule' \|\| \(github\.event_name == 'workflow_dispatch' && inputs\.mode == 'live'\)/);
});

// ---------- PARIDAD / INTEGRACIÓN ----------
await test('INT-01', 'Integración', 'Paridad exacta writeMode/currentDocumentExists entre --simulate y writeResultsToFirestore', async () => {
  const sampleFixture = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'scripts/fixtures/phase2-sample.json'), 'utf8'));
  const sim = simulatePipelineFromFixtures(sampleFixture, {startedAtIso: NOW, runId: 'run-parity-3b310'});
  const ops = await writeResultsToFirestore(sampleFixture.results, {
    cfg: TEST_CFG,
    dryRun: true,
    previousState: sampleFixture.previousState,
    startedAtIso: NOW,
    runId: 'run-parity-3b310',
    fetchImpl: async () => { throw new Error('NO_FETCH'); },
  });
  assert.equal(ops.report.remoteWrites, 0);
  assert.deepEqual(ops.report.counts, sim.counts);
  for (const off of sim.offerPatches) {
    const matched = ops.find((o) => o.type === 'offer' && o.docId === off.offerId);
    assert.ok(matched);
    assert.equal(matched.writeMode, off.writeMode);
    assert.equal(matched.currentDocumentExists, off.currentDocumentExists);
  }
  const histOps = ops.filter((o) => o.type === 'price_history');
  for (const h of histOps) {
    assert.equal(h.writeMode, 'create');
    assert.equal(h.currentDocumentExists, false);
  }
  const logOp = ops.find((o) => o.type === 'sync_log');
  assert.equal(logOp.writeMode, 'create');
  assert.equal(logOp.currentDocumentExists, false);
});

await test('INT-02', 'Integración', 'Cuatro categorías canónicas funcionan de extremo a extremo con mocks', async () => {
  const fourCats = [
    ...makeSampleResults(399, 'amazon_es'),
    {
      category: 'Video Card',
      status: 'ok',
      components: [{name: 'RTX 4070 Super', brand: 'NVIDIA', benchmarkScore: 29500, offers: [{storeId: 'pccomponentes', priceEur: 629, shippingEur: null, currency: 'EUR', inStock: true, availabilityStatus: 'confirmed_in_stock', url: 'https://www.pccomponentes.com/rtx-4070-super', originalUrl: 'https://www.pccomponentes.com/rtx-4070-super', priceSource: 'direct_html'}]}],
    },
    {
      category: 'Hard Drive',
      status: 'ok',
      components: [{name: 'Samsung 990 Pro 2TB', brand: 'Samsung', benchmarkScore: 42000, offers: [{storeId: 'coolmod', priceEur: 169, shippingEur: 4.95, currency: 'EUR', inStock: true, availabilityStatus: 'confirmed_in_stock', url: 'https://www.coolmod.com/samsung-990-pro', originalUrl: 'https://www.coolmod.com/samsung-990-pro', priceSource: 'direct_html'}]}],
    },
    {
      category: 'RAM',
      status: 'ok',
      components: [{name: 'Corsair Vengeance 32GB DDR5', brand: 'Corsair', benchmarkScore: 4100, offers: [{storeId: 'alternate_es', priceEur: 109, shippingEur: 0, currency: 'EUR', inStock: true, availabilityStatus: 'confirmed_in_stock', url: 'https://www.alternate.es/corsair-32gb', originalUrl: 'https://www.alternate.es/corsair-32gb', priceSource: 'direct_html'}]}],
    },
  ];
  const mock = createPreconditionAwareMockFirestore();
  const ops = await writeResultsToFirestore(fourCats, {
    cfg: TEST_CFG,
    saJson: MOCK_SA_JSON,
    fetchImpl: mock.fetchImpl,
    startedAtIso: NOW,
    runId: 'run-four-cats',
  });
  assert.equal(ops.report.writeErrors.length, 0);
  assert.equal(ops.report.writeConflicts.length, 0);
  assert.equal(ops.report.counts.syncMetaPatches, 4);
  assert.equal(ops.report.counts.components, 4);
  assert.equal(ops.report.counts.offerPatches, 4);
});

globalThis.fetch = originalFetch;

const passed = results.filter((r) => r.status === 'PASS').length;
const failed = results.filter((r) => r.status === 'FAIL').length;
console.log(JSON.stringify({total: results.length, passed, failed, remoteRequests: 0, results}, null, 2));
if (failed > 0) process.exit(1);
