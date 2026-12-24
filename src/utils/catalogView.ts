import {
  ComponentWithStats,
  HistoryPeriod,
  OfferConditionFilter,
  OfferSortOption,
  OfferWithTotal,
  PriceAvailabilityFilter,
  PriceHistoryDoc,
  SortOption,
} from '../types/hardware';

export function normalizeSearchText(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function matchesComponentSearch(
  item: Pick<
    ComponentWithStats,
    'name' | 'brand' | 'secondaryMetricValue' | 'specs' | 'ean' | 'gtin' | 'mpn' | 'manufacturerSku'
  >,
  rawQuery: string
): boolean {
  const normalized = normalizeSearchText(rawQuery);
  if (!normalized) return true;

  const tokens = normalized.split(' ').filter(Boolean);
  const haystack = normalizeSearchText(
    [
      item.name,
      item.brand,
      item.secondaryMetricValue,
      ...item.specs,
      item.ean ?? '',
      item.gtin ?? '',
      item.mpn ?? '',
      item.manufacturerSku ?? '',
    ].join(' ')
  );

  return tokens.every((token) => haystack.includes(token));
}

export function extractAvailableBrands(
  items: Pick<ComponentWithStats, 'brand'>[]
): Array<{brand: string; count: number}> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const clean = item.brand.trim();
    if (!clean) continue;
    counts.set(clean, (counts.get(clean) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([brand, count]) => ({brand, count}))
    .sort((a, b) => b.count - a.count || a.brand.localeCompare(b.brand, 'es'));
}

const GENERIC_SPEC_NOISE = new Set([
  'pts',
  'mb/s',
  'cpu mark',
  'g3d mark',
  'disk mark',
  'memory read',
]);

export function extractAvailableSpecTags(
  items: Pick<ComponentWithStats, 'specs'>[],
  maxTags = 12
): Array<{tag: string; count: number}> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const seenInItem = new Set<string>();
    for (const rawSpec of item.specs) {
      const clean = rawSpec.trim();
      const key = normalizeSearchText(clean);
      if (!clean || key.length < 2 || GENERIC_SPEC_NOISE.has(key) || seenInItem.has(key)) {
        continue;
      }
      seenInItem.add(key);
      counts.set(clean, (counts.get(clean) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({tag, count}))
    .filter((entry) => entry.count >= 2 || counts.size <= 6)
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'es'))
    .slice(0, maxTags);
}

export function hasDistinctReleaseYears(
  items: Pick<ComponentWithStats, 'releaseYear'>[]
): boolean {
  const years = new Set<number>();
  for (const item of items) {
    if (Number.isFinite(item.releaseYear) && item.releaseYear >= 2000) {
      years.add(item.releaseYear);
      if (years.size > 1) return true;
    }
  }
  return false;
}

export interface CatalogFilterOptions {
  searchQuery: string;
  brand: string;
  specTag: string;
  priceFilter: PriceAvailabilityFilter;
  sortBy: SortOption;
}

export function filterAndSortComponents(
  items: ComponentWithStats[],
  options: CatalogFilterOptions
): ComponentWithStats[] {
  const {searchQuery, brand, specTag, priceFilter, sortBy} = options;
  const normalizedBrand = normalizeSearchText(brand);
  const normalizedSpec = normalizeSearchText(specTag);

  const filtered = items.filter((item) => {
    if (!matchesComponentSearch(item, searchQuery)) {
      return false;
    }
    if (normalizedBrand && normalizeSearchText(item.brand) !== normalizedBrand) {
      return false;
    }
    if (
      normalizedSpec &&
      !item.specs.some((spec) => normalizeSearchText(spec) === normalizedSpec)
    ) {
      return false;
    }
    if (priceFilter === 'with_price' && item.lowestTotalEur === null) {
      return false;
    }
    if (priceFilter === 'without_price' && item.lowestTotalEur !== null) {
      return false;
    }
    return true;
  });

  return [...filtered].sort((a, b) => {
    switch (sortBy) {
      case 'value_desc': {
        const hasA = a.performancePerEuro !== null && Number.isFinite(a.performancePerEuro);
        const hasB = b.performancePerEuro !== null && Number.isFinite(b.performancePerEuro);
        if (hasA !== hasB) return hasA ? -1 : 1;
        if (hasA && hasB && a.performancePerEuro !== b.performancePerEuro) {
          return (b.performancePerEuro ?? 0) - (a.performancePerEuro ?? 0);
        }
        return b.benchmarkScore - a.benchmarkScore || a.name.localeCompare(b.name, 'es');
      }
      case 'price_asc': {
        const hasA = a.lowestTotalEur !== null && Number.isFinite(a.lowestTotalEur);
        const hasB = b.lowestTotalEur !== null && Number.isFinite(b.lowestTotalEur);
        if (hasA !== hasB) return hasA ? -1 : 1;
        if (hasA && hasB && a.lowestTotalEur !== b.lowestTotalEur) {
          return (a.lowestTotalEur ?? 0) - (b.lowestTotalEur ?? 0);
        }
        return b.benchmarkScore - a.benchmarkScore || a.name.localeCompare(b.name, 'es');
      }
      case 'price_desc': {
        const hasA = a.lowestTotalEur !== null && Number.isFinite(a.lowestTotalEur);
        const hasB = b.lowestTotalEur !== null && Number.isFinite(b.lowestTotalEur);
        if (hasA !== hasB) return hasA ? -1 : 1;
        if (hasA && hasB && a.lowestTotalEur !== b.lowestTotalEur) {
          return (b.lowestTotalEur ?? 0) - (a.lowestTotalEur ?? 0);
        }
        return b.benchmarkScore - a.benchmarkScore || a.name.localeCompare(b.name, 'es');
      }
      case 'name_asc': {
        const cmp = a.name.localeCompare(b.name, 'es', {sensitivity: 'base'});
        if (cmp !== 0) return cmp;
        return b.benchmarkScore - a.benchmarkScore;
      }
      case 'score_desc':
      default: {
        if (b.benchmarkScore !== a.benchmarkScore) {
          return b.benchmarkScore - a.benchmarkScore;
        }
        return a.name.localeCompare(b.name, 'es');
      }
    }
  });
}

export interface OfferFilterOptions {
  conditionFilter: OfferConditionFilter;
  officialOnly: boolean;
  inStockOnly: boolean;
  sortBy: OfferSortOption;
}

export function filterAndSortOffers(
  offers: OfferWithTotal[],
  options: OfferFilterOptions
): OfferWithTotal[] {
  const {conditionFilter, officialOnly, inStockOnly, sortBy} = options;

  const filtered = offers.filter((offer) => {
    if (conditionFilter !== 'all' && offer.condition !== conditionFilter) {
      return false;
    }
    if (officialOnly && offer.sellerType !== 'store') {
      return false;
    }
    if (
      inStockOnly &&
      (!offer.inStock ||
        offer.availabilityStatus === 'confirmed_out_of_stock' ||
        offer.availabilityStatus === 'confirmed_unavailable')
    ) {
      return false;
    }
    return true;
  });

  return [...filtered].sort((a, b) => {
    if (sortBy === 'price_asc') {
      if (a.priceEur !== b.priceEur) return a.priceEur - b.priceEur;
      const aTotal = a.totalPriceEur ?? Number.POSITIVE_INFINITY;
      const bTotal = b.totalPriceEur ?? Number.POSITIVE_INFINITY;
      return aTotal - bTotal;
    }
    if (sortBy === 'checked_desc') {
      const aTs = Date.parse(a.checkedAtIso || '');
      const bTs = Date.parse(b.checkedAtIso || '');
      const safeA = Number.isNaN(aTs) ? 0 : aTs;
      const safeB = Number.isNaN(bTs) ? 0 : bTs;
      if (safeB !== safeA) return safeB - safeA;
    }
    // Default total_asc: known total strictly ahead of unknown-shipping offers (null).
    const hasA = a.totalPriceEur !== null && Number.isFinite(a.totalPriceEur);
    const hasB = b.totalPriceEur !== null && Number.isFinite(b.totalPriceEur);
    if (hasA !== hasB) return hasA ? -1 : 1;
    if (hasA && hasB && a.totalPriceEur !== b.totalPriceEur) {
      return (a.totalPriceEur ?? 0) - (b.totalPriceEur ?? 0);
    }
    if (a.inStock !== b.inStock) {
      return a.inStock ? -1 : 1;
    }
    return a.priceEur - b.priceEur;
  });
}

export interface PriceHistoryChartPoint {
  date: string;
  valueEur: number;
  isTotalKnown: boolean;
  minPriceEur: number;
  bestTotalEur: number | null;
  medianPriceEur: number | null;
  meanPriceEur: number | null;
  bestStoreId: string;
  offerCount: number;
  storeCount: number;
  shippingKnownCount: number;
}

export interface PriceHistorySummary {
  status: 'empty' | 'single' | 'series';
  period: HistoryPeriod;
  periodLabel: string;
  metricMode: 'best_total' | 'base_min' | 'mixed';
  points: PriceHistoryChartPoint[];
  minEur: number | null;
  maxEur: number | null;
  meanEur: number | null;
  latestPoint: PriceHistoryChartPoint | null;
  firstPoint: PriceHistoryChartPoint | null;
  deltaEur: number | null;
  deltaPct: number | null;
  totalPointsInDb: number;
  knownTotalCount: number;
  baseOnlyCount: number;
}

const PERIOD_DAYS: Record<Exclude<HistoryPeriod, 'all'>, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

const PERIOD_LABELS: Record<HistoryPeriod, string> = {
  '7d': 'Últimos 7 días',
  '30d': 'Últimos 30 días',
  '90d': 'Últimos 90 días',
  all: 'Todo el histórico',
};

export function summarizePriceHistory(
  rawPoints: PriceHistoryDoc[],
  period: HistoryPeriod = '30d',
  referenceDateIso?: string
): PriceHistorySummary {
  const validSorted = rawPoints
    .filter(
      (p) =>
        typeof p.date === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(p.date) &&
        typeof p.minPriceEur === 'number' &&
        Number.isFinite(p.minPriceEur) &&
        p.minPriceEur > 0
    )
    .sort((a, b) => a.date.localeCompare(b.date));

  if (validSorted.length === 0) {
    return {
      status: 'empty',
      period,
      periodLabel: PERIOD_LABELS[period],
      metricMode: 'best_total',
      points: [],
      minEur: null,
      maxEur: null,
      meanEur: null,
      latestPoint: null,
      firstPoint: null,
      deltaEur: null,
      deltaPct: null,
      totalPointsInDb: 0,
      knownTotalCount: 0,
      baseOnlyCount: 0,
    };
  }

  let scoped = validSorted;
  if (period !== 'all') {
    const refMs = referenceDateIso
      ? Date.parse(referenceDateIso)
      : Date.parse(`${validSorted[validSorted.length - 1].date}T23:59:59Z`);
    const effectiveRef = Number.isNaN(refMs)
      ? Date.parse(`${validSorted[validSorted.length - 1].date}T23:59:59Z`)
      : refMs;
    const cutoffMs = effectiveRef - (PERIOD_DAYS[period] - 1) * 24 * 60 * 60 * 1000;
    const filtered = validSorted.filter((p) => {
      const pointMs = Date.parse(`${p.date}T12:00:00Z`);
      return !Number.isNaN(pointMs) && pointMs >= cutoffMs;
    });
    scoped = filtered;
  }

  if (scoped.length === 0) {
    return {
      status: 'empty',
      period,
      periodLabel: PERIOD_LABELS[period],
      metricMode: 'best_total',
      points: [],
      minEur: null,
      maxEur: null,
      meanEur: null,
      latestPoint: null,
      firstPoint: null,
      deltaEur: null,
      deltaPct: null,
      totalPointsInDb: validSorted.length,
      knownTotalCount: 0,
      baseOnlyCount: 0,
    };
  }

  const points: PriceHistoryChartPoint[] = scoped.map((p) => {
    const hasBestTotal =
      typeof p.bestTotalEur === 'number' && Number.isFinite(p.bestTotalEur) && p.bestTotalEur > 0;
    return {
      date: p.date,
      valueEur: hasBestTotal ? (p.bestTotalEur as number) : p.minPriceEur,
      isTotalKnown: hasBestTotal,
      minPriceEur: p.minPriceEur,
      bestTotalEur: hasBestTotal ? (p.bestTotalEur as number) : null,
      medianPriceEur:
        typeof p.medianPriceEur === 'number' && Number.isFinite(p.medianPriceEur)
          ? p.medianPriceEur
          : null,
      meanPriceEur:
        typeof p.meanPriceEur === 'number' && Number.isFinite(p.meanPriceEur)
          ? p.meanPriceEur
          : null,
      bestStoreId: typeof p.bestStoreId === 'string' ? p.bestStoreId : '',
      offerCount: typeof p.offerCount === 'number' ? p.offerCount : 0,
      storeCount: typeof p.storeCount === 'number' ? p.storeCount : 0,
      shippingKnownCount: typeof p.shippingKnownCount === 'number' ? p.shippingKnownCount : 0,
    };
  });

  const knownTotalCount = points.filter((p) => p.isTotalKnown).length;
  const baseOnlyCount = points.length - knownTotalCount;
  const metricMode: PriceHistorySummary['metricMode'] =
    knownTotalCount === points.length
      ? 'best_total'
      : baseOnlyCount === points.length
        ? 'base_min'
        : 'mixed';

  // Aggregate strictly over comparable values: if all points know shipping, use total;
  // if mixed, compute min/max/mean over points using the exact same metric label without blending shipping silently.
  const values =
    metricMode === 'mixed'
      ? points.filter((p) => p.isTotalKnown).map((p) => p.valueEur)
      : points.map((p) => p.valueEur);

  const minEur = values.length > 0 ? Math.min(...values) : null;
  const maxEur = values.length > 0 ? Math.max(...values) : null;
  const meanEur =
    values.length > 0
      ? Number((values.reduce((acc, v) => acc + v, 0) / values.length).toFixed(2))
      : null;

  const firstPoint = points[0];
  const latestPoint = points[points.length - 1];
  const canCompareEnds =
    points.length >= 2 && firstPoint.isTotalKnown === latestPoint.isTotalKnown && firstPoint.valueEur > 0;
  const deltaEur = canCompareEnds
    ? Number((latestPoint.valueEur - firstPoint.valueEur).toFixed(2))
    : null;
  const deltaPct =
    deltaEur !== null && firstPoint.valueEur > 0
      ? Number(((deltaEur / firstPoint.valueEur) * 100).toFixed(1))
      : null;

  return {
    status: points.length === 1 ? 'single' : 'series',
    period,
    periodLabel: PERIOD_LABELS[period],
    metricMode,
    points,
    minEur,
    maxEur,
    meanEur,
    latestPoint,
    firstPoint,
    deltaEur,
    deltaPct,
    totalPointsInDb: validSorted.length,
    knownTotalCount,
    baseOnlyCount,
  };
}
