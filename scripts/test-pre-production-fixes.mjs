import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {getPassMarkRankingsHtml, scrapeLivePricesInSpain, __scraperTestHelpers} from '../server/htmlScrapers.ts';
import {buildCanonicalComponentId, buildStableOfferId} from '../src/data/catalogModel.ts';

// Hard-block outbound network access before importing Firebase-backed modules
const blockedUrls = [];
const originalFetch = globalThis.fetch;
let mockFetchHandler = null;

globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : String(input?.url ?? '');
  if (mockFetchHandler) {
    return mockFetchHandler(url, init);
  }
  blockedUrls.push(url);
  throw new Error(`NETWORK_BLOCKED_IN_OFFLINE_TEST: ${url}`);
};

const PASSMARK_CACHE_FILE = path.resolve('.cache', 'passmark-rankings.json');
const hadCacheFile = fs.existsSync(PASSMARK_CACHE_FILE);
const previousCacheRaw = hadCacheFile ? fs.readFileSync(PASSMARK_CACHE_FILE, 'utf8') : null;

const {saveCategorySyncWithAdapter} = await import('../src/data/categorySyncCore.ts');

const tests = [];
function test(id, description, fn) {
  tests.push({id, description, fn});
}

function createInMemoryStore() {
  const components = new Map();
  const offers = new Map(); // path -> data
  const syncMeta = new Map();
  const syncLogs = new Map();
  const dataBatchCalls = [];
  const metaBatchCalls = [];
  const completedCategories = [];

  const tsToken = {__serverTimestamp: true};
  const resolveVal = (v, nowIso) => (v === tsToken ? nowIso : v);
  const mergeDoc = (prev, next, nowIso) => {
    const out = {...(prev ?? {})};
    for (const [k, v] of Object.entries(next)) {
      out[k] = resolveVal(v, nowIso);
    }
    return out;
  };

  let failDataBatchOn = null;
  let failMetaBatch = false;
  let failReadOffersFor = null;
  let failReadCompExistsFor = null;
  let tick = 0;

  const adapter = {
    serverTimestamp: () => tsToken,
    getComponentExists: async (componentId) => {
      if (failReadCompExistsFor === componentId) {
        throw new Error('SIMULATED_COMPONENT_GET_FAILURE');
      }
      return components.has(componentId);
    },
    getExistingOffers: async (componentId) => {
      if (failReadOffersFor === componentId) {
        throw new Error('SIMULATED_OFFERS_LIST_FAILURE');
      }
      const prefix = `components/${componentId}/offers/`;
      const result = new Map();
      for (const [p, data] of offers.entries()) {
        if (p.startsWith(prefix)) {
          result.set(p.slice(prefix.length), {...data});
        }
      }
      return result;
    },
    commitDataBatch: async (ops, batchIndex) => {
      dataBatchCalls.push({batchIndex, ops: ops.map((o) => ({...o, data: {...o.data}}))});
      if (failDataBatchOn === batchIndex) {
        throw new Error(`SIMULATED_BATCH_FAILURE_${batchIndex}`);
      }
      const nowIso = new Date(Date.parse('2026-12-24T12:00:00.000Z') + tick++ * 1000).toISOString();
      for (const op of ops) {
        if (op.type === 'component') {
          components.set(op.componentId, mergeDoc(components.get(op.componentId), op.data, nowIso));
        } else if (op.type === 'offer' && op.offerId) {
          const p = `components/${op.componentId}/offers/${op.offerId}`;
          offers.set(p, mergeDoc(offers.get(p), op.data, nowIso));
        }
      }
    },
    commitMetaBatch: async ({metaSlug, metaData, logId, logData}) => {
      metaBatchCalls.push({metaSlug, metaData: {...metaData}, logId, logData: {...logData}});
      if (failMetaBatch) {
        throw new Error('SIMULATED_META_BATCH_FAILURE');
      }
      const nowIso = new Date(Date.parse('2026-12-24T12:00:00.000Z') + tick++ * 1000).toISOString();
      syncMeta.set(metaSlug, mergeDoc(syncMeta.get(metaSlug), metaData, nowIso));
      syncLogs.set(logId, mergeDoc(undefined, logData, nowIso));
    },
    onComplete: (category) => {
      completedCategories.push(category);
    },
  };

  return {
    components,
    offers,
    syncMeta,
    syncLogs,
    dataBatchCalls,
    metaBatchCalls,
    completedCategories,
    adapter,
    setFailDataBatchOn: (idx) => {
      failDataBatchOn = idx;
    },
    setFailMetaBatch: (flag) => {
      failMetaBatch = flag;
    },
    setFailReadOffersFor: (compId) => {
      failReadOffersFor = compId;
    },
    setFailReadCompExistsFor: (compId) => {
      failReadCompExistsFor = compId;
    },
  };
}

function makeComp(overrides = {}) {
  return {
    id: 'cpu-amd-ryzen-9-9950x',
    category: 'CPU',
    name: 'AMD Ryzen 9 9950X',
    brand: 'AMD',
    benchmarkScore: 66180,
    secondaryMetricValue: '#rk1 PassMark',
    specs: ['CPU Mark'],
    releaseYear: 2024,
    summary: 'Procesador de alto rendimiento del ranking PassMark.',
    passmarkUrl: 'https://www.cpubenchmark.net/high_end_cpus.html',
    offers: [],
    ...overrides,
  };
}

function makeOffer(overrides = {}) {
  return {
    id: 'tmp-1',
    componentId: 'cpu-amd-ryzen-9-9950x',
    storeId: 'pccomponentes',
    variant: 'AMD Ryzen 9 9950X Box',
    priceEur: 650,
    shippingEur: null,
    condition: 'new',
    sellerType: 'store',
    sellerName: 'PcComponentes',
    inStock: true,
    checkedAtIso: '2026-12-24T10:00:00.000Z',
    url: 'https://www.pccomponentes.com/amd-ryzen-9-9950x',
    priceSource: 'direct_html',
    ...overrides,
  };
}

// ============================================================
// PR-H03 — Separate catalog sync from store price scraping
// ============================================================

test('PR-H03-01', 'syncRunner envia skipPrices=1 y limpia offers defensivamente', () => {
  const runnerSrc = fs.readFileSync(path.resolve('src/data/syncRunner.ts'), 'utf8');
  assert.match(runnerSrc, /skipPrices:\s*true/);
  assert.match(runnerSrc, /offers:\s*\[\]/);

  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.match(serverSrc, /const skipPrices = req\.query\.skipPrices === '1';/);
  assert.match(serverSrc, /waitForPrices:\s*!skipPrices/);
  assert.match(serverSrc, /skipPrices,/);
});

test('PR-H03-02', 'getPassMarkRankingsHtml con skipPrices=true omite scraping y devuelve offers vacias sin borrar cache', async () => {
  const helpers = __scraperTestHelpers();
  helpers.resetAllForTest();

  const cachedOffer = makeOffer({priceEur: 629.9, shippingEur: 0});
  helpers.seedCacheForTest('CPU', {
    category: 'CPU',
    checkedAtIso: new Date().toISOString(),
    nextRefreshIso: new Date(Date.now() + 86_400_000).toISOString(),
    cached: true,
    sourceUrl: 'https://www.cpubenchmark.net/high_end_cpus.html',
    components: [makeComp({offers: [cachedOffer], priceStats: {medianPriceEur: 629.9, meanPriceEur: 629.9, lowestTotalEur: 629.9, sampleCount: 1, discardedCount: 0, confidence: 'low', checkedAtIso: '2026-12-24T10:00:00.000Z'}})],
    sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
    priceSync: {running: false, completed: 1, total: 1, foundWithPrice: 1, updatedAtIso: '2026-12-24T10:00:00.000Z'},
  });

  const requested = [];
  mockFetchHandler = async (url) => {
    requested.push(url);
    throw new Error(`Unexpected outbound fetch in skipPrices mode: ${url}`);
  };

  try {
    const res = await getPassMarkRankingsHtml('CPU', {skipPrices: true, waitForPrices: false});
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(requested.length, 0, 'No outbound store requests allowed when skipPrices=true');
    assert.equal(res.components.length, 1);
    assert.deepEqual(res.components[0].offers, []);
    assert.equal(res.components[0].priceStats, undefined);
    assert.equal(res.priceSync?.running, false);

    // Original cache must remain untouched for other consumers
    const cachedAfter = helpers.getCacheEntryForTest('CPU');
    assert.equal(cachedAfter?.components[0].offers.length, 1);
  } finally {
    mockFetchHandler = null;
  }
});

test('PR-H03-03', 'getPassMarkRankingsHtml sin skipPrices mantiene comportamiento normal de enriquecimiento', async () => {
  const helpers = __scraperTestHelpers();
  helpers.resetAllForTest();

  helpers.seedCacheForTest('CPU', {
    category: 'CPU',
    checkedAtIso: new Date().toISOString(),
    nextRefreshIso: new Date(Date.now() + 86_400_000).toISOString(),
    cached: true,
    sourceUrl: 'https://www.cpubenchmark.net/high_end_cpus.html',
    components: [makeComp({offers: []})],
    sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
    priceSync: {running: false, completed: 0, total: 1, foundWithPrice: 0, updatedAtIso: null},
  });

  const requested = [];
  mockFetchHandler = async (url) => {
    requested.push(url);
    return new Response('<html><body></body></html>', {
      status: 200,
      headers: {'content-type': 'text/html; charset=utf-8'},
    });
  };

  try {
    await getPassMarkRankingsHtml('CPU', {waitForPrices: true});
    assert.ok(requested.length > 0, 'Expected normal enrichment store fetches when skipPrices is omitted');
  } finally {
    mockFetchHandler = null;
  }
});

test('PR-H03-04', 'scrapeLivePricesInSpain sigue funcionando bajo demanda con fetch simulado', async () => {
  const helpers = __scraperTestHelpers();
  helpers.resetAllForTest();

  const mockHtml = `
    <li class="product type-product">
      <a href="https://lifeinformatica.com/tienda/amd-ryzen-9-9950x-box/">
        <h2 class="woocommerce-loop-product__title">AMD Ryzen 9 9950X Box</h2>
        <span class="woocommerce-Price-amount"><bdi>649,90 €</bdi></span>
      </a>
    </li>
  `;

  mockFetchHandler = async (url) =>
    new Response(url.includes('lifeinformatica.com') ? mockHtml : '<html></html>', {
      status: 200,
      headers: {'content-type': 'text/html; charset=utf-8'},
    });

  try {
    const result = await scrapeLivePricesInSpain({
      category: 'CPU',
      name: 'AMD Ryzen 9 9950X',
      componentId: 'cpu-amd-ryzen-9-9950x',
      skipSearchIndex: true,
    });

    assert.equal(result.offers.length, 1);
    assert.equal(result.offers[0].storeId, 'lifeinformatica');
    assert.equal(result.offers[0].priceEur, 649.9);
    assert.equal(result.offers[0].shippingEur, null);
  } finally {
    mockFetchHandler = null;
  }
});

test('PR-H03-05', 'fetchLiveRankings solo anade skipPrices=1 cuando se solicita explicitamente', () => {
  const liveApiSrc = fs.readFileSync(path.resolve('src/data/liveApi.ts'), 'utf8');
  assert.match(liveApiSrc, /skipPrices\?:\s*boolean/);
  assert.match(liveApiSrc, /if\s*\(options\?\.skipPrices\)\s*\{\s*params\.set\('skipPrices',\s*'1'\);/);
});

// ============================================================
// PR-M02 — Firestore write integrity in saveCategorySyncWithAdapter
// ============================================================

test('PR-M02-01', 'Ofertas duplicadas dentro de una importacion se deduplican deterministicamente', async () => {
  const store = createInMemoryStore();
  const older = makeOffer({priceEur: 620, checkedAtIso: '2026-12-24T08:00:00.000Z'});
  const newer = makeOffer({priceEur: 640, checkedAtIso: '2026-12-24T11:00:00.000Z'});

  const res = await saveCategorySyncWithAdapter(
    {
      category: 'CPU',
      components: [makeComp({offers: [older, newer]})],
      sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
      trigger: 'import',
      uid: 'admin-uid-1',
    },
    store.adapter
  );

  assert.equal(res.duplicatesRemoved, 1);
  assert.equal(res.offersProcessed, 1);
  assert.equal(res.offersCreated, 1);
  assert.equal(store.offers.size, 1);

  const savedOffer = [...store.offers.values()][0];
  assert.equal(savedOffer.priceEur, 640, 'Newer observation must win');
});

test('PR-M02-02', 'Ofertas validas de diferentes tiendas se conservan todas con IDs estables', async () => {
  const store = createInMemoryStore();
  const o1 = makeOffer({storeId: 'pccomponentes', sellerName: 'PcComponentes', priceEur: 640, url: 'https://www.pccomponentes.com/ryzen-9950x'});
  const o2 = makeOffer({storeId: 'coolmod', sellerName: 'Coolmod', priceEur: 635, shippingEur: 4.95, url: 'https://www.coolmod.com/ryzen-9950x'});
  const o3 = makeOffer({storeId: 'amazon_es', sellerName: 'Amazon ES', priceEur: 639, shippingEur: 0, url: 'https://www.amazon.es/dp/B000000001'});

  const res = await saveCategorySyncWithAdapter(
    {
      category: 'CPU',
      components: [makeComp({offers: [o1, o2, o3]})],
      sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
      trigger: 'import',
      uid: 'admin-uid-1',
    },
    store.adapter
  );

  assert.equal(res.offersCreated, 3);
  assert.equal(store.offers.size, 3);
  const compId = buildCanonicalComponentId('CPU', 'cpu-amd-ryzen-9-9950x', 'AMD Ryzen 9 9950X');
  assert.ok(store.offers.has(`components/${compId}/offers/${buildStableOfferId({componentId: compId, storeId: 'pccomponentes', variant: 'AMD Ryzen 9 9950X Box', sellerName: 'PcComponentes', condition: 'new'})}`));
  assert.ok(store.offers.has(`components/${compId}/offers/${buildStableOfferId({componentId: compId, storeId: 'coolmod', variant: 'AMD Ryzen 9 9950X Box', sellerName: 'Coolmod', condition: 'new'})}`));
  assert.ok(store.offers.has(`components/${compId}/offers/${buildStableOfferId({componentId: compId, storeId: 'amazon_es', variant: 'AMD Ryzen 9 9950X Box', sellerName: 'Amazon ES', condition: 'new'})}`));
});

test('PR-M02-03', 'Reejecucion con ofertas existentes omite unchanged y actualiza solo cambios sin duplicar', async () => {
  const store = createInMemoryStore();
  const baseOffer = makeOffer({priceEur: 640, shippingEur: 0});

  await saveCategorySyncWithAdapter(
    {
      category: 'CPU',
      components: [makeComp({offers: [baseOffer]})],
      sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
      trigger: 'import',
      uid: 'admin-uid-1',
    },
    store.adapter
  );
  assert.equal(store.offers.size, 1);

  const unchangedRes = await saveCategorySyncWithAdapter(
    {
      category: 'CPU',
      components: [makeComp({offers: [baseOffer]})],
      sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
      trigger: 'import',
      uid: 'admin-uid-1',
    },
    store.adapter
  );
  assert.equal(unchangedRes.offersUnchanged, 1);
  assert.equal(unchangedRes.offersCreated, 0);
  assert.equal(unchangedRes.offersUpdated, 0);
  assert.equal(store.offers.size, 1);

  const changedRes = await saveCategorySyncWithAdapter(
    {
      category: 'CPU',
      components: [makeComp({offers: [makeOffer({priceEur: 615, shippingEur: 0, checkedAtIso: '2026-12-24T13:00:00.000Z'})]})],
      sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
      trigger: 'import',
      uid: 'admin-uid-1',
    },
    store.adapter
  );
  assert.equal(changedRes.offersUpdated, 1);
  assert.equal(changedRes.offersCreated, 0);
  assert.equal(store.offers.size, 1);
});

test('PR-M02-04 & PR-M02-05', 'Reejecucion sin ofertas preserva resumen previo de precios en el componente padre', async () => {
  const store = createInMemoryStore();
  await saveCategorySyncWithAdapter(
    {
      category: 'CPU',
      components: [makeComp({offers: [makeOffer({priceEur: 640, shippingEur: 4.95})]})],
      sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
      trigger: 'import',
      uid: 'admin-uid-1',
    },
    store.adapter
  );

  const before = {...store.components.get('cpu-amd-ryzen-9-9950x')};
  assert.equal(before.bestPriceEur, 640);
  assert.equal(before.bestShippingEur, 4.95);
  assert.equal(before.bestTotalEur, 644.95);
  assert.equal(before.offerCount, 1);
  assert.equal(before.storeCount, 1);

  // Re-run catalog-only sync with offers: []
  await saveCategorySyncWithAdapter(
    {
      category: 'CPU',
      components: [makeComp({benchmarkScore: 67000, offers: []})],
      sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
      trigger: 'manual',
      uid: 'admin-uid-1',
    },
    store.adapter
  );

  const lastBatchOp = store.dataBatchCalls.at(-1).ops[0];
  assert.equal('bestPriceEur' in lastBatchOp.data, false, 'Must omit bestPriceEur on existing component with empty offers');
  assert.equal('bestShippingEur' in lastBatchOp.data, false);
  assert.equal('bestTotalEur' in lastBatchOp.data, false);
  assert.equal('offerCount' in lastBatchOp.data, false);
  assert.equal('storeCount' in lastBatchOp.data, false);

  const after = store.components.get('cpu-amd-ryzen-9-9950x');
  assert.equal(after.benchmarkScore, 67000);
  assert.equal(after.bestPriceEur, 640);
  assert.equal(after.bestShippingEur, 4.95);
  assert.equal(after.bestTotalEur, 644.95);
  assert.equal(after.offerCount, 1);
  assert.equal(after.storeCount, 1);
});

test('PR-M02-06', 'Componente nuevo sin ofertas escribe valores null y 0 permitidos por el modelo', async () => {
  const store = createInMemoryStore();
  await saveCategorySyncWithAdapter(
    {
      category: 'CPU',
      components: [makeComp({offers: []})],
      sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
      trigger: 'manual',
      uid: 'admin-uid-1',
    },
    store.adapter
  );

  const saved = store.components.get('cpu-amd-ryzen-9-9950x');
  assert.equal(saved.bestPriceEur, null);
  assert.equal(saved.bestShippingEur, null);
  assert.equal(saved.bestTotalEur, null);
  assert.equal(saved.bestStoreId, '');
  assert.equal(saved.offerCount, 0);
  assert.equal(saved.storeCount, 0);
  assert.equal(store.offers.size, 0);
});

test('PR-M02-07', 'Error leyendo ofertas existentes (o existencia del componente) aborta sin sobrescribir createdAt', async () => {
  const store = createInMemoryStore();
  store.setFailReadOffersFor('cpu-amd-ryzen-9-9950x');

  await assert.rejects(
    () =>
      saveCategorySyncWithAdapter(
        {
          category: 'CPU',
          components: [makeComp({offers: [makeOffer()]})],
          sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
          trigger: 'import',
          uid: 'admin-uid-1',
        },
        store.adapter
      ),
    /No se pudieron leer las ofertas existentes/
  );
  assert.equal(store.offers.size, 0);
  assert.equal(store.dataBatchCalls.length, 0);
  assert.equal(store.syncMeta.size, 0);
  assert.equal(store.completedCategories.length, 0);

  // Also check getComponentExists error path when offers: []
  const store2 = createInMemoryStore();
  store2.setFailReadCompExistsFor('cpu-amd-ryzen-9-9950x');
  await assert.rejects(
    () =>
      saveCategorySyncWithAdapter(
        {
          category: 'CPU',
          components: [makeComp({offers: []})],
          sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
          trigger: 'manual',
          uid: 'admin-uid-1',
        },
        store2.adapter
      ),
    /No se pudo comprobar si el componente/
  );
  assert.equal(store2.syncMeta.size, 0);
  assert.equal(store2.completedCategories.length, 0);
});

test('PR-M02-08', 'Actualizacion de oferta existente nunca envia createdAt y conserva el original', async () => {
  const store = createInMemoryStore();
  await saveCategorySyncWithAdapter(
    {
      category: 'CPU',
      components: [makeComp({offers: [makeOffer({priceEur: 650})]})],
      sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
      trigger: 'import',
      uid: 'admin-uid-1',
    },
    store.adapter
  );

  const firstOfferPath = [...store.offers.keys()][0];
  const originalCreatedAt = store.offers.get(firstOfferPath).createdAt;
  assert.ok(originalCreatedAt, 'New offer must receive createdAt');

  await saveCategorySyncWithAdapter(
    {
      category: 'CPU',
      components: [makeComp({offers: [makeOffer({priceEur: 599, checkedAtIso: '2026-12-24T14:00:00.000Z'})]})],
      sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
      trigger: 'import',
      uid: 'admin-uid-1',
    },
    store.adapter
  );

  const updateOfferOp = store.dataBatchCalls.at(-1).ops.find((op) => op.type === 'offer');
  assert.ok(updateOfferOp, 'Expected update op for changed offer');
  assert.equal('createdAt' in updateOfferOp.data, false, 'Update payload MUST NOT contain createdAt');
  assert.equal(store.offers.get(firstOfferPath).createdAt, originalCreatedAt);
  assert.equal(store.offers.get(firstOfferPath).priceEur, 599);
});

test('PR-M02-09', 'Conservacion estricta de shippingEur: null sin convertirlo en envio gratuito', async () => {
  const store = createInMemoryStore();
  await saveCategorySyncWithAdapter(
    {
      category: 'CPU',
      components: [makeComp({offers: [makeOffer({priceEur: 500, shippingEur: null})]})],
      sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
      trigger: 'import',
      uid: 'admin-uid-1',
    },
    store.adapter
  );

  const offer = [...store.offers.values()][0];
  const comp = store.components.get('cpu-amd-ryzen-9-9950x');
  assert.equal(offer.shippingEur, null);
  assert.equal(offer.totalPriceEur, null);
  assert.equal(comp.bestPriceEur, 500);
  assert.equal(comp.bestShippingEur, null);
  assert.equal(comp.bestTotalEur, null);
});

test('PR-M02-10, 11 & 12', 'Fallo parcial de batches/meta no marca categoria completada y reintento recupera sin duplicados', async () => {
  const store = createInMemoryStore();
  const comps = [
    makeComp({id: 'cpu-model-a', name: 'AMD Model A', offers: [makeOffer({storeId: 'pccomponentes', sellerName: 'PcComponentes'})]}),
    makeComp({id: 'cpu-model-b', name: 'AMD Model B', offers: [makeOffer({storeId: 'coolmod', sellerName: 'Coolmod', url: 'https://www.coolmod.com/b'})]}),
  ];

  // Fail batch #2 during data write
  store.setFailDataBatchOn(2);
  await assert.rejects(
    () =>
      saveCategorySyncWithAdapter(
        {
          category: 'CPU',
          components: comps,
          sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
          trigger: 'import',
          uid: 'admin-uid-1',
          maxOpsPerBatch: 2,
        },
        store.adapter
      ),
    /Fallo en el lote de datos #2/
  );
  assert.equal(store.syncMeta.size, 0, 'sync_meta must NOT be written after failed data batch');
  assert.equal(store.syncLogs.size, 0, 'sync_logs must NOT be written after failed data batch');
  assert.equal(store.completedCategories.length, 0, 'Category must NOT be marked complete on failure');

  // Clear failure and also fail meta batch once
  store.setFailDataBatchOn(null);
  store.setFailMetaBatch(true);
  await assert.rejects(
    () =>
      saveCategorySyncWithAdapter(
        {
          category: 'CPU',
          components: comps,
          sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
          trigger: 'import',
          uid: 'admin-uid-1',
          maxOpsPerBatch: 2,
        },
        store.adapter
      ),
    /falló el registro final sync_meta/
  );
  assert.equal(store.completedCategories.length, 0, 'onComplete must NOT run when metaBatch fails');
  assert.equal(store.components.size, 2);
  assert.equal(store.offers.size, 2);

  // Final clean retry: completes cleanly with zero duplicates
  store.setFailMetaBatch(false);
  const retryRes = await saveCategorySyncWithAdapter(
    {
      category: 'CPU',
      components: comps,
      sources: [{url: 'https://www.cpubenchmark.net/high_end_cpus.html', title: 'PassMark CPU'}],
      trigger: 'import',
      uid: 'admin-uid-1',
      maxOpsPerBatch: 2,
    },
    store.adapter
  );
  assert.equal(retryRes.itemsSaved, 2);
  assert.equal(retryRes.offersCreated, 0);
  assert.equal(retryRes.offersUpdated, 0);
  assert.equal(retryRes.offersUnchanged, 2);
  assert.equal(store.components.size, 2, 'Zero duplicate components after retries');
  assert.equal(store.offers.size, 2, 'Zero duplicate offers after retries');
  assert.equal(store.syncMeta.get('cpu').status, 'success');
  assert.equal(store.completedCategories.length, 1);
});

let passed = 0;
let failed = 0;
try {
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`PASS ${t.id} — ${t.description}`);
      passed++;
    } catch (err) {
      failed++;
      console.error(`FAIL ${t.id} — ${t.description}:`, err instanceof Error ? err.message : err);
    }
  }
} finally {
  globalThis.fetch = originalFetch;
  if (hadCacheFile && previousCacheRaw !== null) {
    fs.writeFileSync(PASSMARK_CACHE_FILE, previousCacheRaw, 'utf8');
  } else if (!hadCacheFile && fs.existsSync(PASSMARK_CACHE_FILE)) {
    fs.unlinkSync(PASSMARK_CACHE_FILE);
  }
}

console.log(`\nPRE-PRODUCTION FIXES TESTS: ${passed}/${tests.length} PASS (failed=${failed}, blockedOutboundAttempts=${blockedUrls.length})`);
if (failed > 0) {
  process.exit(1);
}
