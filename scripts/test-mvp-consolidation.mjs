import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  __scraperTestHelpers,
  detectConfirmedFreeShipping,
  fetchHtmlWithGuards,
  isAllowedOutboundUrl,
  scrapeLivePricesInSpain,
  updateCachedComponentPrice,
} from '../server/htmlScrapers.ts';

// Hard-block any real outbound fetch during offline tests
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input) => {
  throw new Error(`Unexpected outbound fetch blocked in offline test: ${String(input)}`);
};

const PASSMARK_CACHE_FILE = path.resolve(process.cwd(), '.cache', 'passmark-rankings.json');
const hadCacheFileBefore = fs.existsSync(PASSMARK_CACHE_FILE);
const cacheBackup = hadCacheFileBefore ? fs.readFileSync(PASSMARK_CACHE_FILE) : null;

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name} -> ${err instanceof Error ? err.message : String(err)}`);
  }
}

const helpers = __scraperTestHelpers();

function makeStreamResponse(chunks, {status = 200, headers = {}} = {}) {
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
      }
      controller.close();
    },
  });
  return new Response(stream, {status, headers});
}

try {
  // 1. shippingEur: null vs confirmed 0 vs conditional/negated
  await test('SHIP-01: unconfirmed shipping returns null (never assumes fixed fee or 0)', () => {
    assert.equal(detectConfirmedFreeShipping('AMD Ryzen 7 9800X3D Box 549,00 € En stock'), null);
    assert.equal(detectConfirmedFreeShipping('Amazon Prime disponible 499,99 €'), null);
    assert.equal(detectConfirmedFreeShipping('Envío 4,95 € en 24h'), null);
    assert.equal(detectConfirmedFreeShipping(''), null);
  });

  await test('SHIP-02: explicitly confirmed free shipping returns 0', () => {
    assert.equal(detectConfirmedFreeShipping('PcComponentes · Envío gratis 24/48h'), 0);
    assert.equal(detectConfirmedFreeShipping('Portes gratis a península'), 0);
    assert.equal(detectConfirmedFreeShipping('Envío gratuito incluido'), 0);
    assert.equal(detectConfirmedFreeShipping('Envío 0,00 €'), 0);
  });

  await test('SHIP-03: negated or conditional free shipping stays null', () => {
    assert.equal(detectConfirmedFreeShipping('Sin envío gratis en este producto'), null);
    assert.equal(detectConfirmedFreeShipping('No envío gratuito'), null);
    assert.equal(detectConfirmedFreeShipping('Envío gratis desde 50 €'), null);
    assert.equal(detectConfirmedFreeShipping('Envío gratis a partir de 99 €'), null);
    assert.equal(detectConfirmedFreeShipping('Portes gratis en pedidos superiores a 100 €'), null);
  });

  await test('SHIP-04: validateOffersAgainstMedian handles null, 0, and numeric shipping honestly', () => {
    const now = '2026-12-24T12:00:00.000Z';
    const allUnknown = helpers.validateOffersAgainstMedian(
      [
        {
          id: 'o1',
          componentId: 'cpu-1',
          storeId: 'alternate_es',
          variant: 'Ryzen 7 9800X3D',
          priceEur: 500,
          shippingEur: null,
          condition: 'new',
          sellerType: 'store',
          sellerName: 'Alternate',
          inStock: true,
          checkedAtIso: now,
          url: 'https://www.alternate.es/html/product/1',
          priceSource: 'direct_html',
        },
        {
          id: 'o2',
          componentId: 'cpu-1',
          storeId: 'amazon_es',
          variant: 'Ryzen 7 9800X3D',
          priceEur: 490,
          shippingEur: null,
          condition: 'new',
          sellerType: 'store',
          sellerName: 'Amazon',
          inStock: true,
          checkedAtIso: now,
          url: 'https://www.amazon.es/dp/B001',
          priceSource: 'search_index',
        },
      ],
      'CPU',
      now
    );
    assert.equal(allUnknown.stats.lowestTotalEur, null);
    assert.equal(allUnknown.verifiedOffers[0].shippingEur, null);

    const mixed = helpers.validateOffersAgainstMedian(
      [
        {
          id: 'm1',
          componentId: 'cpu-1',
          storeId: 'alternate_es',
          variant: 'Ryzen 7 9800X3D',
          priceEur: 400,
          shippingEur: null,
          condition: 'new',
          sellerType: 'store',
          sellerName: 'Alternate',
          inStock: true,
          checkedAtIso: now,
          url: 'https://www.alternate.es/html/product/2',
          priceSource: 'direct_html',
        },
        {
          id: 'm2',
          componentId: 'cpu-1',
          storeId: 'ldlc_es',
          variant: 'Ryzen 7 9800X3D',
          priceEur: 495,
          shippingEur: 5.95,
          condition: 'new',
          sellerType: 'store',
          sellerName: 'LDLC',
          inStock: true,
          checkedAtIso: now,
          url: 'https://www.ldlc.com/es-es/ficha/2',
          priceSource: 'direct_html',
        },
        {
          id: 'm3',
          componentId: 'cpu-1',
          storeId: 'pccomponentes',
          variant: 'Ryzen 7 9800X3D',
          priceEur: 499,
          shippingEur: 0,
          condition: 'new',
          sellerType: 'store',
          sellerName: 'PcComponentes',
          inStock: true,
          checkedAtIso: now,
          url: 'https://www.pccomponentes.com/ryzen-9800x3d',
          priceSource: 'search_index',
        },
      ],
      'CPU',
      now
    );
    // Known totals sort BEFORE unknown-shipping offer even if base price is lower
    assert.equal(mixed.verifiedOffers[0].id, 'm3');
    assert.equal(mixed.verifiedOffers[1].id, 'm2');
    assert.equal(mixed.verifiedOffers[2].id, 'm1');
    assert.equal(mixed.stats.lowestTotalEur, 499);
  });

  // 2. Cache poisoning protection
  await test('CACHE-01: updateCachedComponentPrice rejects spoofed name with valid componentId', () => {
    helpers.resetAllForTest();
    const originalOffer = {
      id: 'orig-1',
      componentId: 'amd-ryzen-9-9950x',
      storeId: 'pccomponentes',
      variant: 'AMD Ryzen 9 9950X',
      priceEur: 649,
      shippingEur: 0,
      condition: 'new',
      sellerType: 'store',
      sellerName: 'PcComponentes',
      inStock: true,
      checkedAtIso: '2026-12-24T10:00:00.000Z',
      url: 'https://www.pccomponentes.com/amd-ryzen-9-9950x',
      priceSource: 'direct_html',
    };
    helpers.seedCacheForTest('CPU', {
      category: 'CPU',
      checkedAtIso: '2026-12-24T10:00:00.000Z',
      nextRefreshIso: '2026-12-25T10:00:00.000Z',
      cached: true,
      sourceUrl: 'https://www.cpubenchmark.net/high_end_cpus.html',
      sources: [],
      priceSync: {running: false, completed: 1, total: 1, foundWithPrice: 1, updatedAtIso: '2026-12-24T10:00:00.000Z'},
      components: [
        {
          id: 'amd-ryzen-9-9950x',
          category: 'CPU',
          name: 'AMD Ryzen 9 9950X',
          brand: 'AMD',
          benchmarkScore: 66000,
          secondaryMetricValue: '4700',
          specs: [],
          releaseYear: 2024,
          summary: '',
          passmarkUrl: 'https://www.cpubenchmark.net/cpu.php?cpu=AMD+Ryzen+9+9950X',
          offers: [originalOffer],
        },
      ],
    });

    const poisoned = updateCachedComponentPrice(
      'CPU',
      'amd-ryzen-9-9950x',
      'AMD Ryzen 5 5500 barato',
      [
        {
          ...originalOffer,
          id: 'poison-1',
          priceEur: 79,
          variant: 'AMD Ryzen 5 5500',
        },
      ],
      {
        medianPriceEur: 79,
        meanPriceEur: 79,
        lowestTotalEur: 79,
        sampleCount: 1,
        discardedCount: 0,
        confidence: 'low',
        checkedAtIso: '2026-12-24T11:00:00.000Z',
      }
    );
    assert.equal(poisoned, false);
    const cachedAfter = helpers.getCacheEntryForTest('CPU');
    assert.equal(cachedAfter.components[0].offers[0].priceEur, 649);
  });

  await test('CACHE-02: updateCachedComponentPrice accepts exact normalized id + name match', () => {
    const ok = updateCachedComponentPrice(
      'CPU',
      'amd-ryzen-9-9950x',
      '  amd   ryzen 9 9950x ',
      [
        {
          id: 'legit-2',
          componentId: 'amd-ryzen-9-9950x',
          storeId: 'alternate_es',
          variant: 'AMD Ryzen 9 9950X',
          priceEur: 629,
          shippingEur: 5.99,
          condition: 'new',
          sellerType: 'store',
          sellerName: 'Alternate',
          inStock: true,
          checkedAtIso: '2026-12-24T11:30:00.000Z',
          url: 'https://www.alternate.es/html/product/9950x',
          priceSource: 'direct_html',
        },
      ],
      {
        medianPriceEur: 629,
        meanPriceEur: 629,
        lowestTotalEur: 634.99,
        sampleCount: 1,
        discardedCount: 0,
        confidence: 'low',
        checkedAtIso: '2026-12-24T11:30:00.000Z',
      }
    );
    assert.equal(ok, true);
    assert.equal(helpers.getCacheEntryForTest('CPU').components[0].offers[0].priceEur, 629);
  });

  await test('CACHE-03: short TTL cache serves repeated scrapeLivePricesInSpain queries without network', async () => {
    helpers.resetAllForTest();
    helpers.setLivePriceCacheForTest('CPU', 'AMD Ryzen 7 9800X3D', {
      componentId: 'orig-id',
      name: 'AMD Ryzen 7 9800X3D',
      category: 'CPU',
      checkedAtIso: '2026-12-24T12:00:00.000Z',
      offers: [],
      storeStatuses: [],
      sources: [],
      priceStats: {
        medianPriceEur: null,
        meanPriceEur: null,
        lowestTotalEur: null,
        sampleCount: 0,
        discardedCount: 0,
        confidence: 'none',
        checkedAtIso: '2026-12-24T12:00:00.000Z',
      },
    });
    const res = await scrapeLivePricesInSpain({
      category: 'CPU',
      name: 'amd  ryzen 7 9800x3d',
      componentId: 'caller-id',
    });
    assert.equal(res.componentId, 'caller-id');
    assert.equal(res.name, 'AMD Ryzen 7 9800X3D');
    assert.equal(helpers.getLivePriceCacheSize(), 1);
  });

  // 3. Outbound host allowlist & mapHostToStoreId
  await test('HTTP-01: allowlist accepts official HTTPS hosts and blocks downgrade, loopback, private IPs, creds, ports, lookalikes', () => {
    assert.equal(isAllowedOutboundUrl('https://www.pccomponentes.com/buscar/?query=ryzen'), true);
    assert.equal(isAllowedOutboundUrl('https://lifeinformatica.com/?s=rtx'), true);
    assert.equal(isAllowedOutboundUrl('https://www.cpubenchmark.net/high_end_cpus.html'), true);
    assert.equal(isAllowedOutboundUrl('https://html.duckduckgo.com/html/?q=test'), true);

    assert.equal(isAllowedOutboundUrl('http://www.pccomponentes.com/buscar/?query=ryzen'), false);
    assert.equal(isAllowedOutboundUrl('https://localhost/test'), false);
    assert.equal(isAllowedOutboundUrl('https://127.0.0.1/test'), false);
    assert.equal(isAllowedOutboundUrl('https://169.254.169.254/computeMetadata/v1/'), false);
    assert.equal(isAllowedOutboundUrl('https://metadata.google.internal/computeMetadata/v1/'), false);
    assert.equal(isAllowedOutboundUrl('https://10.0.0.5/'), false);
    assert.equal(isAllowedOutboundUrl('https://172.16.0.1/'), false);
    assert.equal(isAllowedOutboundUrl('https://192.168.1.1/'), false);
    assert.equal(isAllowedOutboundUrl('https://evil-amazon.es.example.com/dp/123'), false);
    assert.equal(isAllowedOutboundUrl('https://user:pass@www.pccomponentes.com/'), false);
    assert.equal(isAllowedOutboundUrl('https://www.pccomponentes.com:8443/'), false);

    assert.equal(helpers.mapHostToStoreId('https://www.amazon.es/dp/B001'), 'amazon_es');
    assert.equal(helpers.mapHostToStoreId('https://evil-amazon.es.attacker.test/dp/B001'), null);
    assert.equal(helpers.mapHostToStoreId('https://pccomponentes.com.evil.test/foo'), null);
  });

  // 4. Redirect validation & response size caps
  await test('HTTP-02: fetchHtmlWithGuards follows allowed HTTPS redirect and returns final URL', async () => {
    const calls = [];
    const res = await fetchHtmlWithGuards('https://www.pccomponentes.com/start', {
      fetchImpl: async (u, init) => {
        calls.push({url: String(u), redirect: init?.redirect});
        if (calls.length === 1) {
          return new Response(null, {
            status: 302,
            headers: {location: 'https://www.pccomponentes.com/final'},
          });
        }
        return makeStreamResponse(['<html>ok</html>']);
      },
    });
    assert.equal(calls[0].redirect, 'manual');
    assert.equal(res.status, 200);
    assert.equal(res.redirectsFollowed, 1);
    assert.equal(res.finalUrl, 'https://www.pccomponentes.com/final');
    assert.equal(res.html, '<html>ok</html>');
  });

  await test('HTTP-03: fetchHtmlWithGuards blocks redirect to disallowed host and metadata IP', async () => {
    await assert.rejects(
      () =>
        fetchHtmlWithGuards('https://www.pccomponentes.com/start', {
          fetchImpl: async () =>
            new Response(null, {
              status: 302,
              headers: {location: 'https://169.254.169.254/computeMetadata/v1/'},
            }),
        }),
      /Redirección bloqueada/
    );
    await assert.rejects(
      () =>
        fetchHtmlWithGuards('https://www.pccomponentes.com/start', {
          fetchImpl: async () =>
            new Response(null, {
              status: 301,
              headers: {location: 'https://evil.example.com/steal'},
            }),
        }),
      /Redirección bloqueada/
    );
  });

  await test('HTTP-04: fetchHtmlWithGuards enforces maxRedirects limit', async () => {
    let i = 0;
    await assert.rejects(
      () =>
        fetchHtmlWithGuards('https://www.pccomponentes.com/loop0', {
          maxRedirects: 2,
          fetchImpl: async () =>
            new Response(null, {
              status: 302,
              headers: {location: `https://www.pccomponentes.com/loop${++i}`},
            }),
        }),
      /Demasiadas redirecciones/
    );
  });

  await test('HTTP-05: fetchHtmlWithGuards blocks oversized content-length and oversized streamed body', async () => {
    await assert.rejects(
      () =>
        fetchHtmlWithGuards('https://www.pccomponentes.com/big-header', {
          maxBytes: 100,
          fetchImpl: async () =>
            new Response('tiny', {
              status: 200,
              headers: {'content-length': '5000'},
            }),
        }),
      /demasiado grande/
    );

    await assert.rejects(
      () =>
        fetchHtmlWithGuards('https://www.pccomponentes.com/big-stream', {
          maxBytes: 50,
          fetchImpl: async () => makeStreamResponse(['a'.repeat(30), 'b'.repeat(30)]),
        }),
      /excede el límite/
    );
  });

  await test('HTTP-06: global scraping concurrency never exceeds MAX_GLOBAL_SCRAPE_CONCURRENCY (8)', async () => {
    helpers.resetPeakConcurrency();
    let inFlight = 0;
    let peakSeen = 0;
    const tasks = Array.from({length: 20}, (_, idx) =>
      fetchHtmlWithGuards(`https://www.pccomponentes.com/item-${idx}`, {
        fetchImpl: async () => {
          inFlight++;
          if (inFlight > peakSeen) peakSeen = inFlight;
          await new Promise((r) => setTimeout(r, 15));
          inFlight--;
          return makeStreamResponse(['ok']);
        },
      })
    );
    await Promise.all(tasks);
    assert.ok(peakSeen <= 8, `Expected peak <= 8, got ${peakSeen}`);
    assert.ok(helpers.getConcurrencyStats().peak <= 8);
    assert.equal(helpers.getConcurrencyStats().active, 0);
  });

  // 5. server.ts & lazy loading static checks
  await test('SERVER-01: /api/live/offers removed, iframe-safe headers present, public route cannot update cache', () => {
    const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
    assert.ok(!serverSrc.includes('/api/live/offers'), '/api/live/offers must be removed');
    assert.ok(serverSrc.includes("res.setHeader('X-Content-Type-Options', 'nosniff')"));
    assert.ok(
      serverSrc.includes("res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')")
    );
    assert.ok(!/X-Frame-Options['"]?\s*,\s*['"]DENY/i.test(serverSrc), 'Must not block AI Studio iframe');
    assert.ok(!serverSrc.includes('allowCacheUpdate: true'), 'Public route must not enable cache update');
  });

  await test('LAZY-01: App.tsx lazy-loads AdminView and ComparisonModal via React.lazy + Suspense', () => {
    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    assert.ok(appSrc.includes("import('./components/AdminView')"));
    assert.ok(appSrc.includes("import('./components/ComparisonModal')"));
    assert.ok(appSrc.includes('<Suspense'));
  });
} finally {
  globalThis.fetch = originalFetch;
  if (hadCacheFileBefore && cacheBackup) {
    fs.writeFileSync(PASSMARK_CACHE_FILE, cacheBackup);
  } else if (fs.existsSync(PASSMARK_CACHE_FILE)) {
    fs.unlinkSync(PASSMARK_CACHE_FILE);
  }
}

console.log(`\nMVP consolidation suite: ${passed}/${passed + failed} PASS (failed=${failed})`);
if (failed > 0) {
  process.exit(1);
}
