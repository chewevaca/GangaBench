import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import esbuild from 'esbuild';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gangabench-p4-'));
const catalogOut = path.join(tmpDir, 'catalogView.mjs');
const formatOut = path.join(tmpDir, 'format.mjs');

try {
  await esbuild.build({
    entryPoints: ['src/utils/catalogView.ts'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: catalogOut,
  });
  await esbuild.build({
    entryPoints: ['src/utils/format.ts'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: formatOut,
  });

  const cv = await import(pathToFileURL(catalogOut).href);
  const fmt = await import(pathToFileURL(formatOut).href);

  let passed = 0;
  let failed = 0;

  function test(name, fn) {
    try {
      fn();
      passed++;
      console.log(`PASS ${name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL ${name}: ${err?.message || err}`);
    }
  }

  const sampleComponents = [
    {
      id: 'cpu-ryzen-9800x3d',
      category: 'CPU',
      name: 'AMD Ryzen 7 9800X3D',
      brand: 'AMD',
      benchmarkScore: 40000,
      secondaryMetricValue: '#rk12 PassMark',
      specs: ['AM5', 'DDR5'],
      releaseYear: 2024,
      summary: '',
      ean: '0730143315289',
      offers: [],
      sortedOffers: [],
      bestOffer: null,
      lowestTotalEur: 529.99,
      highestTotalEur: 549.99,
      bestStoreId: 'pccomponentes',
      performancePerEuro: 40000 / 529.99,
      offerCount: 2,
      storeCount: 2,
      categoryRankByScore: 2,
      categoryRankByValue: 1,
      latestCheckIso: '2026-12-20T08:00:00Z',
    },
    {
      id: 'cpu-intel-285k',
      category: 'CPU',
      name: 'Intel Core Ultra 9 285K',
      brand: 'Intel',
      benchmarkScore: 46000,
      secondaryMetricValue: '#rk8 PassMark',
      specs: ['LGA1851', 'DDR5'],
      releaseYear: 2024,
      summary: '',
      mpn: 'BX80768285K',
      offers: [],
      sortedOffers: [],
      bestOffer: null,
      lowestTotalEur: null,
      highestTotalEur: null,
      bestStoreId: null,
      performancePerEuro: null,
      offerCount: 1,
      storeCount: 1,
      categoryRankByScore: 1,
      categoryRankByValue: null,
      latestCheckIso: '2026-12-20T08:00:00Z',
    },
    {
      id: 'cpu-amd-9950x',
      category: 'CPU',
      name: 'AMD Ryzen 9 9950X',
      brand: 'AMD',
      benchmarkScore: 66000,
      secondaryMetricValue: '#rk2 PassMark',
      specs: ['AM5', 'DDR5', 'Gráficos integrados'],
      releaseYear: 2024,
      summary: '',
      offers: [],
      sortedOffers: [],
      bestOffer: null,
      lowestTotalEur: 659.9,
      highestTotalEur: 699.9,
      bestStoreId: 'coolmod',
      performancePerEuro: 66000 / 659.9,
      offerCount: 3,
      storeCount: 3,
      categoryRankByScore: 1,
      categoryRankByValue: 1,
      latestCheckIso: '2026-12-20T08:00:00Z',
    },
    {
      id: 'cpu-amd-7600',
      category: 'CPU',
      name: 'ÁMD Ryzen 5 7600',
      brand: 'AMD',
      benchmarkScore: 27000,
      secondaryMetricValue: '#rk40 PassMark',
      specs: ['AM5', 'pts'],
      releaseYear: 2024,
      summary: '',
      offers: [],
      sortedOffers: [],
      bestOffer: null,
      lowestTotalEur: 199.0,
      highestTotalEur: 210.0,
      bestStoreId: 'amazon_es',
      performancePerEuro: 27000 / 199.0,
      offerCount: 2,
      storeCount: 2,
      categoryRankByScore: 4,
      categoryRankByValue: 1,
      latestCheckIso: '2026-12-20T08:00:00Z',
    },
  ];

  // Search tests
  test('normalizeSearchText strips diacritics and collapses whitespace', () => {
    assert.equal(cv.normalizeSearchText('  ÁMD   Gráficos  Éxtra '), 'amd graficos extra');
  });

  test('matchesComponentSearch supports accent-insensitive multi-token search', () => {
    assert.equal(cv.matchesComponentSearch(sampleComponents[2], 'graficos am5'), true);
    assert.equal(cv.matchesComponentSearch(sampleComponents[0], 'ryzen 9800'), true);
    assert.equal(cv.matchesComponentSearch(sampleComponents[3], 'amd 7600'), true);
    assert.equal(cv.matchesComponentSearch(sampleComponents[0], '0730143315289'), true);
    assert.equal(cv.matchesComponentSearch(sampleComponents[1], 'bx80768285k'), true);
    assert.equal(cv.matchesComponentSearch(sampleComponents[0], 'intel 9800'), false);
  });

  // Brand & spec extraction
  test('extractAvailableBrands sorts by count desc then name asc', () => {
    const brands = cv.extractAvailableBrands(sampleComponents);
    assert.deepEqual(brands, [
      {brand: 'AMD', count: 3},
      {brand: 'Intel', count: 1},
    ]);
  });

  test('extractAvailableSpecTags strips generic unit noise and uses real specs only', () => {
    const tags = cv.extractAvailableSpecTags(sampleComponents);
    const names = tags.map((t) => t.tag);
    assert.equal(names.includes('pts'), false);
    assert.equal(names[0], 'AM5');
    assert.equal(names[1], 'DDR5');
  });

  test('hasDistinctReleaseYears detects uniform scraped years honestly', () => {
    assert.equal(cv.hasDistinctReleaseYears(sampleComponents), false);
    assert.equal(
      cv.hasDistinctReleaseYears([...sampleComponents, {releaseYear: 2023}]),
      true
    );
  });

  // Filtering & sorting
  test('filterAndSortComponents price_asc puts null price strictly at the end', () => {
    const sorted = cv.filterAndSortComponents(sampleComponents, {
      searchQuery: '',
      brand: '',
      specTag: '',
      priceFilter: 'all',
      sortBy: 'price_asc',
    });
    assert.deepEqual(
      sorted.map((c) => c.id),
      ['cpu-amd-7600', 'cpu-ryzen-9800x3d', 'cpu-amd-9950x', 'cpu-intel-285k']
    );
  });

  test('filterAndSortComponents price_desc puts null price strictly at the end', () => {
    const sorted = cv.filterAndSortComponents(sampleComponents, {
      searchQuery: '',
      brand: '',
      specTag: '',
      priceFilter: 'all',
      sortBy: 'price_desc',
    });
    assert.deepEqual(
      sorted.map((c) => c.id),
      ['cpu-amd-9950x', 'cpu-ryzen-9800x3d', 'cpu-amd-7600', 'cpu-intel-285k']
    );
  });

  test('filterAndSortComponents value_desc puts null ratio at the end', () => {
    const sorted = cv.filterAndSortComponents(sampleComponents, {
      searchQuery: '',
      brand: '',
      specTag: '',
      priceFilter: 'all',
      sortBy: 'value_desc',
    });
    assert.equal(sorted[sorted.length - 1].id, 'cpu-intel-285k');
    assert.equal(sorted[0].id, 'cpu-amd-7600');
  });

  test('filterAndSortComponents filters by brand, spec, and price availability', () => {
    const onlyWithPrice = cv.filterAndSortComponents(sampleComponents, {
      searchQuery: '',
      brand: 'AMD',
      specTag: 'DDR5',
      priceFilter: 'with_price',
      sortBy: 'score_desc',
    });
    assert.deepEqual(
      onlyWithPrice.map((c) => c.id),
      ['cpu-amd-9950x', 'cpu-ryzen-9800x3d']
    );

    const onlyWithoutPrice = cv.filterAndSortComponents(sampleComponents, {
      searchQuery: '',
      brand: '',
      specTag: '',
      priceFilter: 'without_price',
      sortBy: 'name_asc',
    });
    assert.deepEqual(
      onlyWithoutPrice.map((c) => c.id),
      ['cpu-intel-285k']
    );
  });

  test('filterAndSortComponents name_asc handles Spanish collation', () => {
    const sorted = cv.filterAndSortComponents(sampleComponents, {
      searchQuery: '',
      brand: '',
      specTag: '',
      priceFilter: 'all',
      sortBy: 'name_asc',
    });
    assert.equal(sorted[0].id, 'cpu-amd-7600');
    assert.equal(sorted[sorted.length - 1].id, 'cpu-intel-285k');
  });

  // Offer filtering & sorting
  const sampleOffers = [
    {
      id: 'o1',
      componentId: 'cpu-amd-9950x',
      storeId: 'coolmod',
      variant: 'Box',
      priceEur: 640,
      shippingEur: null,
      totalPriceEur: null,
      condition: 'new',
      sellerType: 'store',
      sellerName: 'Coolmod',
      inStock: true,
      availabilityStatus: 'confirmed_in_stock',
      checkedAtIso: '2026-12-20T10:00:00Z',
      url: 'https://www.coolmod.com/a',
    },
    {
      id: 'o2',
      componentId: 'cpu-amd-9950x',
      storeId: 'pccomponentes',
      variant: 'Box',
      priceEur: 659.9,
      shippingEur: 0,
      totalPriceEur: 659.9,
      condition: 'new',
      sellerType: 'store',
      sellerName: 'PcComponentes',
      inStock: true,
      availabilityStatus: 'confirmed_in_stock',
      checkedAtIso: '2026-12-20T09:00:00Z',
      url: 'https://www.pccomponentes.com/a',
    },
    {
      id: 'o3',
      componentId: 'cpu-amd-9950x',
      storeId: 'amazon_es',
      variant: 'Tray',
      priceEur: 620,
      shippingEur: 3.99,
      totalPriceEur: 623.99,
      condition: 'refurbished',
      sellerType: 'marketplace',
      sellerName: 'Tercero',
      inStock: false,
      availabilityStatus: 'confirmed_out_of_stock',
      checkedAtIso: '2026-12-20T11:00:00Z',
      url: 'https://www.amazon.es/a',
    },
  ];

  test('filterAndSortOffers keeps shippingEur:null strictly after known totals in total_asc', () => {
    const res = cv.filterAndSortOffers(sampleOffers, {
      conditionFilter: 'all',
      officialOnly: false,
      inStockOnly: false,
      sortBy: 'total_asc',
    });
    assert.deepEqual(
      res.map((o) => o.id),
      ['o3', 'o2', 'o1']
    );
  });

  test('filterAndSortOffers respects inStockOnly, officialOnly, conditionFilter, and checked_desc', () => {
    const filtered = cv.filterAndSortOffers(sampleOffers, {
      conditionFilter: 'new',
      officialOnly: true,
      inStockOnly: true,
      sortBy: 'checked_desc',
    });
    assert.deepEqual(
      filtered.map((o) => o.id),
      ['o1', 'o2']
    );

    const byBasePrice = cv.filterAndSortOffers(sampleOffers, {
      conditionFilter: 'all',
      officialOnly: false,
      inStockOnly: false,
      sortBy: 'price_asc',
    });
    assert.deepEqual(
      byBasePrice.map((o) => o.id),
      ['o3', 'o1', 'o2']
    );
  });

  // Price history summarization
  test('summarizePriceHistory returns honest empty state with zero points', () => {
    const summary = cv.summarizePriceHistory([], '30d');
    assert.equal(summary.status, 'empty');
    assert.equal(summary.points.length, 0);
    assert.equal(summary.minEur, null);
    assert.equal(summary.deltaEur, null);
  });

  test('summarizePriceHistory returns single state for 1 valid point without inventing trend', () => {
    const summary = cv.summarizePriceHistory(
      [
        {
          date: '2026-12-20',
          currency: 'EUR',
          minPriceEur: 500,
          medianPriceEur: 510,
          meanPriceEur: 512,
          bestTotalEur: 503.95,
          bestStoreId: 'pccomponentes',
          sampleCount: 3,
          offerCount: 3,
          storeCount: 3,
          shippingKnownCount: 3,
          sourceCoverage: 3,
          capturedAt: '2026-12-20T06:00:00Z',
        },
      ],
      '30d'
    );
    assert.equal(summary.status, 'single');
    assert.equal(summary.metricMode, 'best_total');
    assert.equal(summary.minEur, 503.95);
    assert.equal(summary.maxEur, 503.95);
    assert.equal(summary.deltaEur, null);
  });

  test('summarizePriceHistory calculates min/max/mean/delta over series and filters period', () => {
    const pts = [
      {
        date: '2026-11-01',
        currency: 'EUR',
        minPriceEur: 540,
        medianPriceEur: null,
        meanPriceEur: null,
        bestTotalEur: 545,
        bestStoreId: 'coolmod',
        sampleCount: 2,
        offerCount: 2,
        storeCount: 2,
        shippingKnownCount: 2,
        sourceCoverage: 2,
        capturedAt: '2026-11-01T06:00:00Z',
      },
      {
        date: '2026-12-15',
        currency: 'EUR',
        minPriceEur: 500,
        medianPriceEur: null,
        meanPriceEur: null,
        bestTotalEur: 500,
        bestStoreId: 'pccomponentes',
        sampleCount: 2,
        offerCount: 2,
        storeCount: 2,
        shippingKnownCount: 2,
        sourceCoverage: 2,
        capturedAt: '2026-12-15T06:00:00Z',
      },
      {
        date: '2026-12-20',
        currency: 'EUR',
        minPriceEur: 480,
        medianPriceEur: null,
        meanPriceEur: null,
        bestTotalEur: 480,
        bestStoreId: 'amazon_es',
        sampleCount: 3,
        offerCount: 3,
        storeCount: 3,
        shippingKnownCount: 3,
        sourceCoverage: 3,
        capturedAt: '2026-12-20T06:00:00Z',
      },
    ];
    const p7 = cv.summarizePriceHistory(pts, '7d', '2026-12-20T12:00:00Z');
    assert.equal(p7.status, 'series');
    assert.equal(p7.points.length, 2);
    assert.equal(p7.minEur, 480);
    assert.equal(p7.maxEur, 500);
    assert.equal(p7.meanEur, 490);
    assert.equal(p7.deltaEur, -20);
    assert.equal(p7.deltaPct, -4);

    const all = cv.summarizePriceHistory(pts, 'all');
    assert.equal(all.points.length, 3);
    assert.equal(all.maxEur, 545);
  });

  test('summarizePriceHistory marks base_min and mixed series honestly when bestTotalEur is null', () => {
    const baseOnly = cv.summarizePriceHistory(
      [
        {
          date: '2026-12-19',
          currency: 'EUR',
          minPriceEur: 300,
          medianPriceEur: null,
          meanPriceEur: null,
          bestTotalEur: null,
          bestStoreId: 'coolmod',
          sampleCount: 1,
          offerCount: 1,
          storeCount: 1,
          shippingKnownCount: 0,
          sourceCoverage: 1,
          capturedAt: '2026-12-19T06:00:00Z',
        },
        {
          date: '2026-12-20',
          currency: 'EUR',
          minPriceEur: 290,
          medianPriceEur: null,
          meanPriceEur: null,
          bestTotalEur: null,
          bestStoreId: 'coolmod',
          sampleCount: 1,
          offerCount: 1,
          storeCount: 1,
          shippingKnownCount: 0,
          sourceCoverage: 1,
          capturedAt: '2026-12-20T06:00:00Z',
        },
      ],
      '30d'
    );
    assert.equal(baseOnly.metricMode, 'base_min');
    assert.equal(baseOnly.baseOnlyCount, 2);
    assert.equal(baseOnly.knownTotalCount, 0);

    const mixed = cv.summarizePriceHistory(
      [
        {
          date: '2026-12-19',
          currency: 'EUR',
          minPriceEur: 300,
          medianPriceEur: null,
          meanPriceEur: null,
          bestTotalEur: null,
          bestStoreId: 'coolmod',
          sampleCount: 1,
          offerCount: 1,
          storeCount: 1,
          shippingKnownCount: 0,
          sourceCoverage: 1,
          capturedAt: '2026-12-19T06:00:00Z',
        },
        {
          date: '2026-12-20',
          currency: 'EUR',
          minPriceEur: 290,
          medianPriceEur: null,
          meanPriceEur: null,
          bestTotalEur: 294.95,
          bestStoreId: 'pccomponentes',
          sampleCount: 1,
          offerCount: 1,
          storeCount: 1,
          shippingKnownCount: 1,
          sourceCoverage: 1,
          capturedAt: '2026-12-20T06:00:00Z',
        },
      ],
      '30d'
    );
    assert.equal(mixed.metricMode, 'mixed');
    assert.equal(mixed.deltaEur, null);
    assert.equal(mixed.minEur, 294.95);
    assert.equal(mixed.baseOnlyCount, 1);
  });

  // Formatters
  test('formatShipping preserves null vs 0 distinction', () => {
    assert.equal(fmt.formatShipping(null), 'Envío por confirmar');
    assert.equal(fmt.formatShipping(undefined), 'Envío por confirmar');
    assert.equal(fmt.formatShipping(0), 'Envío gratis');
    assert.match(fmt.formatShipping(4.95), /4,95/);
  });

  test('formatPriceSource, formatAvailabilityStatus, and formatDateKey return clear Spanish labels', () => {
    assert.equal(fmt.formatPriceSource('direct_html'), 'HTML en tiempo real');
    assert.equal(fmt.formatPriceSource('search_index'), 'Referencia indexada');
    assert.equal(fmt.formatPriceSource('affiliate_feed'), 'Feed afiliado');
    assert.equal(fmt.formatPriceSource('manual_import'), 'Importación manual');
    assert.equal(fmt.formatPriceSource(undefined), 'Caché diaria');

    assert.deepEqual(fmt.formatAvailabilityStatus('confirmed_in_stock', true), {
      label: 'En stock',
      tone: 'ok',
    });
    assert.deepEqual(fmt.formatAvailabilityStatus('confirmed_out_of_stock', false), {
      label: 'Sin stock',
      tone: 'danger',
    });
    assert.deepEqual(fmt.formatAvailabilityStatus('stale_suspect', null), {
      label: 'Antigua / sin verificar',
      tone: 'warn',
    });
    assert.deepEqual(fmt.formatAvailabilityStatus('unconfirmed_last_sync', null), {
      label: 'Sin confirmar hoy',
      tone: 'warn',
    });

    assert.equal(fmt.formatDateKey('bad-date'), 'Fecha no disponible');
    assert.match(fmt.formatDateKey('2026-12-20'), /20.*dic.*2026/i);
  });

  console.log(`\nPhase 4 catalog view tests: ${passed}/${passed + failed} PASS`);
  if (failed > 0) {
    process.exitCode = 1;
  }
} finally {
  fs.rmSync(tmpDir, {recursive: true, force: true});
}
