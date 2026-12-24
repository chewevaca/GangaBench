import {lazy, Suspense, useCallback, useEffect, useMemo, useState} from 'react';
import {AlertCircle, ArrowUpDown, Clock, Filter, Search, X} from 'lucide-react';
import {
  ComponentWithStats,
  HardwareCategory,
  LiveOffersResult,
  PriceAvailabilityFilter,
  PriceSyncStatus,
  SortOption,
  SyncMetaRecord,
} from './types/hardware';
import {CATEGORY_LIST, CATEGORY_MAP} from './data/stores';
import {
  fetchCategoryFromFirestore,
  isSyncDue,
  SYNC_SCHEDULE_LABEL,
} from './data/firestoreCatalog';
import {fetchPassMarkHtmlRankings} from './data/liveApi';
import {
  extractAvailableBrands,
  extractAvailableSpecTags,
  filterAndSortComponents,
} from './utils/catalogView';
import {formatCheckedDate, formatEur, formatRatio, formatScore} from './utils/format';
import {AppHeader} from './components/AppHeader';
import {BottomCategoryBar} from './components/BottomCategoryBar';
import {CategoryVisual} from './components/CategoryVisual';
import {RankingRow} from './components/RankingRow';
import {ComponentDetail} from './components/ComponentDetail';
import {ComparisonTray} from './components/ComparisonDrawer';
import {SourcesStrip} from './components/SourcesStrip';
import {OfflineIndicator} from './components/OfflineIndicator';

const AdminView = lazy(() =>
  import('./components/AdminView').then((module) => ({default: module.AdminView}))
);
const ComparisonModal = lazy(() =>
  import('./components/ComparisonModal').then((module) => ({default: module.ComparisonModal}))
);

const SORT_OPTIONS: Array<{value: SortOption; label: string}> = [
  {value: 'score_desc', label: 'Mayor puntuación'},
  {value: 'value_desc', label: 'Mejor rendimiento / €'},
  {value: 'price_asc', label: 'Menor precio total'},
  {value: 'price_desc', label: 'Mayor precio total'},
  {value: 'name_asc', label: 'Nombre (A–Z)'},
];

const PRICE_FILTER_OPTIONS: Array<{value: PriceAvailabilityFilter; label: string}> = [
  {value: 'all', label: 'Todos'},
  {value: 'with_price', label: 'Con precio'},
  {value: 'without_price', label: 'Sin precio'},
];

const MAX_COMPARE_ITEMS = 3;

function parseRouteHash(): {
  admin: boolean;
  category: HardwareCategory | null;
  itemId: string | null;
} {
  if (typeof window === 'undefined') {
    return {admin: false, category: null, itemId: null};
  }
  const hash = window.location.hash || '';
  if (hash.startsWith('#/admin')) {
    return {admin: true, category: null, itemId: null};
  }
  const itemMatch = hash.match(/^#\/cat\/([a-z_]+)\/item\/([^/?#]+)/);
  if (itemMatch) {
    const cat = CATEGORY_LIST.find((c) => c.slug === itemMatch[1])?.id ?? null;
    return {admin: false, category: cat, itemId: decodeURIComponent(itemMatch[2])};
  }
  const catMatch = hash.match(/^#\/cat\/([a-z_]+)/);
  if (catMatch) {
    const cat = CATEGORY_LIST.find((c) => c.slug === catMatch[1])?.id ?? null;
    return {admin: false, category: cat, itemId: null};
  }
  return {admin: false, category: null, itemId: null};
}

function setCatalogHash(category: HardwareCategory, itemId?: string | null) {
  if (typeof window === 'undefined') return;
  const slug = CATEGORY_MAP[category].slug;
  const next = itemId ? `#/cat/${slug}/item/${encodeURIComponent(itemId)}` : `#/cat/${slug}`;
  if (window.location.hash !== next) {
    window.location.hash = next;
  }
}

export default function App() {
  const initialRoute = useMemo(() => parseRouteHash(), []);
  const [showAdminView, setShowAdminView] = useState<boolean>(initialRoute.admin);
  const [activeCategory, setActiveCategory] = useState<HardwareCategory>(
    initialRoute.category ?? 'CPU'
  );
  const [selectedComponentId, setSelectedComponentId] = useState<string | null>(
    initialRoute.itemId
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [brandFilter, setBrandFilter] = useState('');
  const [specFilter, setSpecFilter] = useState('');
  const [priceFilter, setPriceFilter] = useState<PriceAvailabilityFilter>('all');
  const [sortBy, setSortBy] = useState<SortOption>('score_desc');
  const [showFiltersMobile, setShowFiltersMobile] = useState(false);

  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [comparisonOpen, setComparisonOpen] = useState(false);

  const [components, setComponents] = useState<ComponentWithStats[]>([]);
  const [activeMeta, setActiveMeta] = useState<SyncMetaRecord | null>(null);
  const [rankingOrigin, setRankingOrigin] = useState<'firestore' | 'html' | null>(null);
  const [priceSync, setPriceSync] = useState<PriceSyncStatus | null>(null);
  const [sessionPrices, setSessionPrices] = useState<Record<string, LiveOffersResult>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleHashChange = () => {
      const route = parseRouteHash();
      setShowAdminView(route.admin);
      if (!route.admin) {
        if (route.category && route.category !== activeCategory) {
          setActiveCategory(route.category);
          setBrandFilter('');
          setSpecFilter('');
          setPriceFilter('all');
          setCompareIds([]);
          setComparisonOpen(false);
        }
        setSelectedComponentId(route.itemId);
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, [activeCategory]);

  const loadCategoryData = useCallback(
    async (category: HardwareCategory, forceRefresh = false) => {
      setLoading(true);
      setError(null);
      let firestoreResult: {components: ComponentWithStats[]; meta: SyncMetaRecord | null} | null =
        null;

      try {
        firestoreResult = await Promise.race([
          fetchCategoryFromFirestore(category, {forceRefresh}),
          new Promise<null>((resolve) => {
            window.setTimeout(() => resolve(null), 3500);
          }),
        ]);
      } catch {
        // Fallback to direct PassMark HTML 24h cache below
      }

      const firestoreHasPrices =
        firestoreResult !== null &&
        firestoreResult.components.some((c) => c.lowestTotalEur !== null && c.lowestTotalEur > 0);
      const firestoreFresh =
        firestoreResult !== null &&
        firestoreResult.components.length > 0 &&
        firestoreHasPrices &&
        !isSyncDue(firestoreResult.meta?.lastSyncedIso ?? null);

      if (firestoreFresh && firestoreResult) {
        setComponents(firestoreResult.components);
        setActiveMeta(firestoreResult.meta);
        setRankingOrigin('firestore');
        setPriceSync(null);
        setLoading(false);
        return;
      }

      try {
        const htmlResult = await fetchPassMarkHtmlRankings(category);
        setComponents(htmlResult.components);
        setPriceSync(htmlResult.priceSync ?? null);
        setActiveMeta({
          category,
          lastSyncedIso: htmlResult.checkedAtIso,
          scheduleLabel: SYNC_SCHEDULE_LABEL,
          nextSyncLabel: htmlResult.nextRefreshIso
            ? `Próxima diaria: ${formatCheckedDate(htmlResult.nextRefreshIso)}`
            : 'Actualización diaria (24 h)',
          itemCount: htmlResult.components.length,
          offerCount: htmlResult.components.filter((c) => c.lowestTotalEur !== null).length,
          sources: htmlResult.sources,
        });
        setRankingOrigin('html');
      } catch {
        if (firestoreResult && firestoreResult.components.length > 0) {
          setComponents(firestoreResult.components);
          setActiveMeta(firestoreResult.meta);
          setRankingOrigin('firestore');
          setPriceSync(null);
        } else {
          setError('No se pudieron cargar los rankings desde PassMark ni desde la caché diaria.');
        }
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (showAdminView) return;
    void loadCategoryData(activeCategory, false);
  }, [activeCategory, showAdminView, loadCategoryData]);

  // Poll gently while the server's 24h verified price enrichment finishes scanning TOP 50 models
  useEffect(() => {
    if (showAdminView || rankingOrigin !== 'html' || !priceSync?.running) return;
    const timer = window.setInterval(() => {
      void fetchPassMarkHtmlRankings(activeCategory)
        .then((res) => {
          setComponents(res.components);
          setPriceSync(res.priceSync ?? null);
          setActiveMeta((prev) =>
            prev
              ? {
                  ...prev,
                  offerCount: res.components.filter((c) => c.lowestTotalEur !== null).length,
                }
              : prev
          );
        })
        .catch(() => {
          // Keep current rows on transient poll error
        });
    }, 4000);
    return () => window.clearInterval(timer);
  }, [showAdminView, rankingOrigin, priceSync?.running, activeCategory]);

  const handleLivePricesLoaded = useCallback((result: LiveOffersResult) => {
    setSessionPrices((prev) => ({...prev, [result.componentId]: result}));
  }, []);

  const activeCategoryMeta = CATEGORY_MAP[activeCategory];

  const mergedComponents = useMemo(() => {
    const items = components.map((item) => {
      const live = sessionPrices[item.id];
      if (!live) {
        return {
          ...item,
          categoryRankByValue: null as number | null,
        };
      }
      const knownTotalOffers = live.offers.filter((o) => o.totalPriceEur !== null);
      const bestOffer = knownTotalOffers.find((o) => o.inStock) ?? knownTotalOffers[0] ?? null;
      const lowestTotalEur = bestOffer ? bestOffer.totalPriceEur : null;
      const highestTotalEur =
        knownTotalOffers.length > 0
          ? knownTotalOffers[knownTotalOffers.length - 1].totalPriceEur
          : null;
      const storeCount = new Set(live.offers.map((o) => o.storeId)).size;
      return {
        ...item,
        offers: live.offers,
        sortedOffers: live.offers,
        bestOffer,
        lowestTotalEur,
        highestTotalEur,
        bestStoreId: bestOffer ? bestOffer.storeId : null,
        performancePerEuro:
          lowestTotalEur !== null && lowestTotalEur > 0
            ? item.benchmarkScore / lowestTotalEur
            : null,
        offerCount: live.offers.length,
        storeCount,
        latestCheckIso: live.checkedAtIso,
        priceStats: live.priceStats ?? item.priceStats,
        categoryRankByValue: null as number | null,
      };
    });

    const byValue = [...items]
      .filter((item) => item.performancePerEuro !== null)
      .sort((a, b) => (b.performancePerEuro ?? 0) - (a.performancePerEuro ?? 0));
    byValue.forEach((item, index) => {
      item.categoryRankByValue = index + 1;
    });

    return items;
  }, [components, sessionPrices]);

  const selectedComponent = useMemo(() => {
    if (!selectedComponentId) return null;
    return mergedComponents.find((item) => item.id === selectedComponentId) ?? null;
  }, [mergedComponents, selectedComponentId]);

  const availableBrands = useMemo(
    () => extractAvailableBrands(mergedComponents),
    [mergedComponents]
  );

  const availableSpecTags = useMemo(
    () => extractAvailableSpecTags(mergedComponents),
    [mergedComponents]
  );

  const visibleComponents = useMemo(
    () =>
      filterAndSortComponents(mergedComponents, {
        searchQuery,
        brand: brandFilter,
        specTag: specFilter,
        priceFilter,
        sortBy,
      }),
    [mergedComponents, searchQuery, brandFilter, specFilter, priceFilter, sortBy]
  );

  const comparedComponents = useMemo(
    () =>
      compareIds
        .map((id) => mergedComponents.find((item) => item.id === id))
        .filter((item): item is ComponentWithStats => Boolean(item)),
    [compareIds, mergedComponents]
  );

  const activeFilterCount =
    (searchQuery.trim() ? 1 : 0) +
    (brandFilter ? 1 : 0) +
    (specFilter ? 1 : 0) +
    (priceFilter !== 'all' ? 1 : 0);

  const categoryStats = useMemo(() => {
    if (mergedComponents.length === 0) {
      return {
        maxScore: 0,
        maxRatio: 0,
        topScoreItem: null as ComponentWithStats | null,
        topValueItem: null as ComponentWithStats | null,
        lowestEntryPrice: null as number | null,
        checkedCount: 0,
      };
    }

    let maxScore = 0;
    let maxRatio = 0;
    let topScoreItem: ComponentWithStats | null = null;
    let topValueItem: ComponentWithStats | null = null;
    let lowestEntryPrice: number | null = null;
    let checkedCount = 0;

    for (const item of mergedComponents) {
      if (item.benchmarkScore > maxScore) {
        maxScore = item.benchmarkScore;
        topScoreItem = item;
      }
      if (item.lowestTotalEur !== null) {
        checkedCount++;
        if (lowestEntryPrice === null || item.lowestTotalEur < lowestEntryPrice) {
          lowestEntryPrice = item.lowestTotalEur;
        }
      }
      if (item.performancePerEuro !== null && item.performancePerEuro > maxRatio) {
        maxRatio = item.performancePerEuro;
        topValueItem = item;
      }
    }

    return {maxScore, maxRatio, topScoreItem, topValueItem, lowestEntryPrice, checkedCount};
  }, [mergedComponents]);

  if (showAdminView) {
    return (
      <Suspense
        fallback={
          <div className="flex min-h-screen items-center justify-center bg-[#F4F5F7] px-4 text-sm text-[#475569]">
            Cargando panel de administración...
          </div>
        }
      >
        <AdminView
          onBackToCatalog={() => {
            setCatalogHash(activeCategory, null);
            setShowAdminView(false);
            void loadCategoryData(activeCategory, true);
          }}
        />
      </Suspense>
    );
  }

  const clearAllFilters = () => {
    setSearchQuery('');
    setBrandFilter('');
    setSpecFilter('');
    setPriceFilter('all');
  };

  const handleSelectCategory = (category: HardwareCategory) => {
    setActiveCategory(category);
    setSearchQuery('');
    setBrandFilter('');
    setSpecFilter('');
    setPriceFilter('all');
    setSelectedComponentId(null);
    setCompareIds([]);
    setComparisonOpen(false);
    setShowFiltersMobile(false);
    setCatalogHash(category, null);
    window.scrollTo({top: 0, behavior: 'smooth'});
  };

  const handleSelectComponent = (component: ComponentWithStats) => {
    setSelectedComponentId(component.id);
    setCatalogHash(component.category, component.id);
    window.scrollTo({top: 0});
  };

  const handleBack = () => {
    setSelectedComponentId(null);
    setCatalogHash(activeCategory, null);
    window.scrollTo({top: 0});
  };

  const handleToggleCompare = (component: ComponentWithStats) => {
    setCompareIds((prev) => {
      if (prev.includes(component.id)) {
        return prev.filter((id) => id !== component.id);
      }
      if (prev.length >= MAX_COMPARE_ITEMS) {
        return prev;
      }
      return [...prev, component.id];
    });
  };

  const handleRemoveCompare = (id: string) => {
    setCompareIds((prev) => {
      const next = prev.filter((itemId) => itemId !== id);
      if (next.length < 2) {
        setComparisonOpen(false);
      }
      return next;
    });
  };

  const bottomPaddingClass =
    comparedComponents.length > 0 && !selectedComponent ? 'pb-36 md:pb-24' : 'pb-24 md:pb-12';

  const priceSyncPct = priceSync
    ? Math.min(100, Math.round((priceSync.completed / Math.max(1, priceSync.total)) * 100))
    : 0;

  return (
    <div className="flex min-h-screen flex-col bg-[#F4F5F7] text-[#0F172A]">
      <AppHeader
        activeCategory={activeCategory}
        onSelectCategory={handleSelectCategory}
        selectedComponentName={selectedComponent?.name ?? null}
        onBack={handleBack}
      />

      <main className="flex-1">
        {selectedComponent ? (
          <ComponentDetail
            component={selectedComponent}
            categoryTopScore={Math.max(categoryStats.maxScore, selectedComponent.benchmarkScore)}
            initialLivePrices={sessionPrices[selectedComponent.id] ?? null}
            onLivePricesLoaded={handleLivePricesLoaded}
            onBack={handleBack}
          />
        ) : (
          <div className={`mx-auto max-w-6xl px-4 pt-4 md:px-6 md:pt-7 ${bottomPaddingClass}`}>
            {/* Category header & summary metrics */}
            <section className="overflow-hidden rounded-2xl border border-[#E2E6EC] bg-white">
              <div className="grid grid-cols-1 items-stretch md:grid-cols-[1fr_280px] lg:grid-cols-[1fr_320px]">
                <div className="flex flex-col justify-center p-5 md:p-7">
                  <p className="text-xs font-medium text-[#64748B]">
                    {activeCategoryMeta.label}
                    <span aria-hidden="true"> · </span>
                    TOP 50 PassMark HTML
                    {rankingOrigin && (
                      <>
                        <span aria-hidden="true"> · </span>
                        {rankingOrigin === 'firestore'
                          ? 'Caché diaria Firestore'
                          : 'Caché diaria 24 h'}
                      </>
                    )}
                    {activeMeta?.lastSyncedIso && (
                      <>
                        <span aria-hidden="true"> · </span>
                        Actualizado {formatCheckedDate(activeMeta.lastSyncedIso)}
                      </>
                    )}
                  </p>
                  <h1 className="mt-1 font-display text-2xl font-bold leading-tight tracking-tight text-[#0F172A] [text-wrap:balance] md:text-3xl">
                    {activeCategoryMeta.spanishTitle}
                  </h1>
                  <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-[#475569]">
                    {activeCategoryMeta.spanishDescription}
                  </p>
                </div>

                <CategoryVisual
                  category={activeCategory}
                  className="hidden h-full w-full border-l border-[#E2E6EC] md:block"
                />
              </div>

              <div className="grid grid-cols-3 divide-x divide-[#E2E6EC] border-t border-[#E2E6EC] bg-[#FAFBFD]">
                <div className="p-3 sm:p-3.5 md:px-6 md:py-4">
                  <span className="block truncate text-[11px] text-[#64748B] md:text-xs">
                    Máxima ({activeCategoryMeta.benchmarkUnit})
                  </span>
                  <span className="mt-0.5 block whitespace-nowrap font-mono text-[13px] font-semibold text-[#0F172A] tabular-nums sm:text-sm md:text-base">
                    {categoryStats.topScoreItem
                      ? formatScore(categoryStats.topScoreItem.benchmarkScore)
                      : '—'}
                  </span>
                  <span className="hidden truncate text-xs text-[#64748B] sm:block">
                    {categoryStats.topScoreItem?.name ?? 'Sin datos todavía'}
                  </span>
                </div>

                <div className="p-3 sm:p-3.5 md:px-6 md:py-4">
                  <span className="block truncate text-[11px] text-[#64748B] md:text-xs">
                    Mejor valor ({activeCategoryMeta.benchmarkUnit}/€)
                  </span>
                  <span className="mt-0.5 block whitespace-nowrap font-mono text-[13px] font-semibold text-[#15803D] tabular-nums sm:text-sm md:text-base">
                    {categoryStats.topValueItem?.performancePerEuro != null
                      ? formatRatio(categoryStats.topValueItem.performancePerEuro)
                      : '—'}
                  </span>
                  <span className="hidden truncate text-xs text-[#64748B] sm:block">
                    {categoryStats.topValueItem?.name ?? 'Pulsa un modelo para consultar'}
                  </span>
                </div>

                <div className="p-3 sm:p-3.5 md:px-6 md:py-4">
                  <span className="block truncate text-[11px] text-[#64748B] md:text-xs">
                    Mínimo verificado
                  </span>
                  <span className="mt-0.5 block whitespace-nowrap font-mono text-[13px] font-semibold text-[#0F172A] tabular-nums sm:text-sm md:text-base">
                    {categoryStats.lowestEntryPrice !== null
                      ? formatEur(categoryStats.lowestEntryPrice)
                      : '—'}
                  </span>
                  <span className="hidden truncate text-xs text-[#64748B] sm:block">
                    {categoryStats.checkedCount > 0
                      ? `${categoryStats.checkedCount} / ${components.length} con precio en España`
                      : priceSync?.running
                        ? `Buscando precios (${priceSync.completed}/${priceSync.total})...`
                        : `${components.length} / 50 modelos`}
                  </span>
                </div>
              </div>
            </section>

            {/* Search, filters & sorting toolbar */}
            <section
              aria-label="Buscar, filtrar y ordenar componentes"
              className="mt-4 space-y-2.5 md:mt-5"
            >
              <div className="flex flex-col gap-2.5 md:flex-row md:items-center">
                <div className="relative flex-1">
                  <Search
                    className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Buscar modelo, marca o atributo..."
                    aria-label="Buscar componente por nombre, marca o especificación"
                    className="h-11 w-full rounded-xl border border-[#E2E6EC] bg-white pl-10 pr-10 text-sm text-[#0F172A] placeholder:text-[#94A3B8] transition-colors focus:border-[#0E5A8A] focus:outline-none focus:ring-2 focus:ring-[#0E5A8A]/15"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-lg text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                      aria-label="Limpiar búsqueda"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowFiltersMobile((prev) => !prev)}
                    aria-expanded={showFiltersMobile}
                    className={`inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold transition-colors md:hidden ${
                      showFiltersMobile || activeFilterCount > 0
                        ? 'border-[#0E5A8A] bg-[#EAF2F8] text-[#0E5A8A]'
                        : 'border-[#E2E6EC] bg-white text-[#334155]'
                    }`}
                  >
                    <Filter className="h-4 w-4" aria-hidden="true" />
                    <span>Filtros</span>
                    {activeFilterCount > 0 && (
                      <span className="font-mono tabular-nums">({activeFilterCount})</span>
                    )}
                  </button>

                  <label className="relative flex flex-1 items-center md:w-56 md:flex-none">
                    <ArrowUpDown
                      className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-[#64748B]"
                      aria-hidden="true"
                    />
                    <span className="sr-only">Ordenar resultados</span>
                    <select
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as SortOption)}
                      className="h-11 w-full appearance-none rounded-xl border border-[#E2E6EC] bg-white pl-9 pr-8 text-xs font-semibold text-[#0F172A] transition-colors focus:border-[#0E5A8A] focus:outline-none focus:ring-2 focus:ring-[#0E5A8A]/15"
                    >
                      {SORT_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </div>

              {/* Real-field filters row */}
              {mergedComponents.length > 0 && (
                <div
                  className={`${
                    showFiltersMobile ? 'flex' : 'hidden'
                  } flex-wrap items-center gap-2 rounded-xl border border-[#E2E6EC] bg-white px-3.5 py-2.5 md:flex`}
                >
                  {availableBrands.length > 1 && (
                    <label className="inline-flex items-center gap-1.5 text-xs text-[#64748B]">
                      <span>Marca:</span>
                      <select
                        value={brandFilter}
                        onChange={(e) => setBrandFilter(e.target.value)}
                        aria-label="Filtrar por marca"
                        className="h-9 rounded-lg border border-[#E2E6EC] bg-[#FAFBFD] px-2.5 text-xs font-medium text-[#0F172A] focus:border-[#0E5A8A] focus:outline-none focus:ring-2 focus:ring-[#0E5A8A]/15"
                      >
                        <option value="">Todas ({availableBrands.length})</option>
                        {availableBrands.map((entry) => (
                          <option key={entry.brand} value={entry.brand}>
                            {entry.brand} ({entry.count})
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  {availableSpecTags.length > 0 && (
                    <label className="inline-flex items-center gap-1.5 text-xs text-[#64748B]">
                      <span>Atributo:</span>
                      <select
                        value={specFilter}
                        onChange={(e) => setSpecFilter(e.target.value)}
                        aria-label="Filtrar por especificación"
                        className="h-9 max-w-[190px] rounded-lg border border-[#E2E6EC] bg-[#FAFBFD] px-2.5 text-xs font-medium text-[#0F172A] focus:border-[#0E5A8A] focus:outline-none focus:ring-2 focus:ring-[#0E5A8A]/15"
                      >
                        <option value="">Todos</option>
                        {availableSpecTags.map((entry) => (
                          <option key={entry.tag} value={entry.tag}>
                            {entry.tag} ({entry.count})
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  <div
                    role="group"
                    aria-label="Filtrar por disponibilidad de precio"
                    className="inline-flex rounded-lg border border-[#E2E6EC] bg-[#F8F9FB] p-0.5"
                  >
                    {PRICE_FILTER_OPTIONS.map((opt) => {
                      const active = priceFilter === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setPriceFilter(opt.value)}
                          className={`min-h-[32px] whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors ${
                            active
                              ? 'bg-white font-semibold text-[#0E5A8A] shadow-sm'
                              : 'text-[#475569] hover:text-[#0F172A]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="ml-auto flex items-center gap-3 text-xs text-[#64748B]">
                    <span className="font-mono tabular-nums">
                      {visibleComponents.length} / {mergedComponents.length} modelos
                    </span>
                    {activeFilterCount > 0 && (
                      <button
                        type="button"
                        onClick={clearAllFilters}
                        className="inline-flex min-h-[32px] items-center gap-1 rounded-md px-2 font-semibold text-[#0E5A8A] hover:bg-[#EAF2F8]"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                        Limpiar
                      </button>
                    )}
                  </div>
                </div>
              )}
            </section>

            {priceSync?.running && !loading && (
              <div className="mt-3 rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] px-4 py-2.5 text-xs text-[#1E40AF]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Verificando precios mínimos diarios en tiendas de España ({priceSync.completed}/
                    {priceSync.total}) y descartando anuncios falsos o PCs completos frente a la
                    mediana...
                  </span>
                  <span className="font-mono font-semibold tabular-nums">
                    {priceSync.foundWithPrice} con precio
                  </span>
                </div>
                <div
                  role="progressbar"
                  aria-valuenow={priceSyncPct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label="Progreso de verificación diaria de precios"
                  className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#DBEAFE]"
                >
                  <div
                    className="h-full rounded-full bg-[#0E5A8A] transition-all duration-300"
                    style={{width: `${priceSyncPct}%`}}
                  />
                </div>
              </div>
            )}

            {(sortBy === 'value_desc' || sortBy === 'price_asc' || sortBy === 'price_desc') &&
              categoryStats.checkedCount === 0 &&
              !loading &&
              !priceSync?.running &&
              components.length > 0 && (
                <div className="mt-3 rounded-xl border border-[#E2E6EC] bg-[#FAFBFD] px-4 py-2.5 text-xs text-[#475569]">
                  Todavía no hay precios verificados disponibles para esta categoría. Los modelos
                  sin precio conocido se mantienen al final hasta consultarlos en tiempo real al
                  abrir su ficha.
                </div>
              )}

            {/* Selected item missing notice (e.g. stale bookmark hash) */}
            {selectedComponentId && !selectedComponent && !loading && components.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-2.5 text-xs text-[#92400E]">
                <span>No se encontró el componente solicitado en el ranking actual.</span>
                <button
                  type="button"
                  onClick={handleBack}
                  className="font-semibold text-[#92400E] underline underline-offset-2"
                >
                  Cerrar aviso
                </button>
              </div>
            )}

            {/* Ranking list */}
            <section
              aria-label={`Ranking de ${activeCategoryMeta.spanishTitle}`}
              className="mt-4 overflow-hidden rounded-2xl border border-[#E2E6EC] bg-white"
            >
              <div className="hidden border-b border-[#E2E6EC] bg-[#FAFBFD] pl-5 pr-3 py-2.5 text-xs font-medium text-[#64748B] lg:flex lg:items-center">
                <div className="grid flex-1 items-center gap-4 lg:grid-cols-[44px_minmax(0,1.55fr)_minmax(180px,1.15fr)_136px_112px_20px]">
                  <span>#</span>
                  <span>Componente</span>
                  <span>{activeCategoryMeta.benchmarkLabel}</span>
                  <span className="text-right">Precio mín. verif.</span>
                  <span className="text-right">Rendimiento / €</span>
                  <span aria-hidden="true" />
                </div>
                <span className="ml-3 w-9 shrink-0 text-center" title="Comparar hasta 3 modelos">
                  Comp.
                </span>
              </div>

              {loading ? (
                <div
                  className="divide-y divide-[#E2E6EC]"
                  aria-busy="true"
                  aria-label="Cargando rankings"
                >
                  {Array.from({length: 6}).map((_, idx) => (
                    <div key={idx} className="flex items-center justify-between gap-4 px-5 py-4">
                      <div className="flex-1 space-y-2">
                        <div className="h-4 w-56 max-w-full rounded bg-[#EDF1F5]" />
                        <div className="h-3 w-40 max-w-full rounded bg-[#F1F5F9]" />
                      </div>
                      <div className="hidden h-2 w-40 rounded-full bg-[#EDF1F5] md:block" />
                      <div className="h-4 w-20 rounded bg-[#EDF1F5]" />
                    </div>
                  ))}
                </div>
              ) : error ? (
                <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
                  <AlertCircle className="h-7 w-7 text-[#B91C1C]" aria-hidden="true" />
                  <p className="mt-2.5 text-sm font-medium text-[#0F172A]">{error}</p>
                  <button
                    type="button"
                    onClick={() => void loadCategoryData(activeCategory, true)}
                    className="mt-4 inline-flex min-h-[40px] items-center rounded-lg bg-[#0E5A8A] px-4 text-xs font-semibold text-white hover:bg-[#0A466C]"
                  >
                    Reintentar
                  </button>
                </div>
              ) : components.length === 0 ? (
                <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
                  <Clock className="h-8 w-8 text-[#0E5A8A]" aria-hidden="true" />
                  <h2 className="mt-3 font-display text-base font-bold text-[#0F172A]">
                    {activeCategoryMeta.label} en preparación
                  </h2>
                  <p className="mt-1.5 max-w-md text-sm text-[#475569]">
                    Los datos de esta categoría todavía no se han cargado en el catálogo. Se
                    actualizan de forma automática una vez al día.
                  </p>
                </div>
              ) : visibleComponents.length === 0 ? (
                <div className="px-6 py-14 text-center">
                  <p className="text-sm font-semibold text-[#0F172A]">
                    No se encontraron componentes con los filtros actuales
                    {searchQuery.trim() ? ` («${searchQuery.trim()}»)` : ''}
                  </p>
                  <p className="mt-1 text-xs text-[#64748B]">
                    Prueba a quitar alguno de los filtros o a buscar por otra palabra clave.
                  </p>
                  <button
                    type="button"
                    onClick={clearAllFilters}
                    className="mt-4 inline-flex min-h-[40px] items-center rounded-lg border border-[#E2E6EC] bg-white px-4 text-xs font-semibold text-[#0E5A8A] hover:bg-[#F8FAFC]"
                  >
                    Limpiar filtros
                  </button>
                </div>
              ) : (
                visibleComponents.map((item, idx) => (
                  <RankingRow
                    key={item.id}
                    component={item}
                    rank={
                      sortBy === 'value_desc'
                        ? (item.categoryRankByValue ?? idx + 1)
                        : sortBy === 'score_desc'
                          ? item.categoryRankByScore
                          : idx + 1
                    }
                    maxScore={categoryStats.maxScore}
                    maxRatio={categoryStats.maxRatio}
                    sortBy={sortBy}
                    isCompared={compareIds.includes(item.id)}
                    canAddCompare={compareIds.length < MAX_COMPARE_ITEMS}
                    onToggleCompare={handleToggleCompare}
                    onSelect={handleSelectComponent}
                  />
                ))
              )}
            </section>

            <SourcesStrip
              sources={activeMeta?.sources ?? []}
              title="Fuentes de la última actualización"
            />

            <footer className="mt-6 text-center text-xs text-[#64748B] sm:text-left">
              <p>
                GangaBench · Rankings TOP 50 de PassMark HTML (actualización diaria cada 24 horas)
                con precio mínimo verificado en España frente a la mediana y búsqueda en tiempo real
                al abrir cada ficha.
              </p>
            </footer>
          </div>
        )}
      </main>

      {!selectedComponent && (
        <ComparisonTray
          items={comparedComponents}
          onRemove={handleRemoveCompare}
          onClear={() => {
            setCompareIds([]);
            setComparisonOpen(false);
          }}
          onOpenModal={() => setComparisonOpen(true)}
        />
      )}

      {comparisonOpen && comparedComponents.length >= 2 && (
        <Suspense fallback={null}>
          <ComparisonModal
            items={comparedComponents}
            open={comparisonOpen}
            onClose={() => setComparisonOpen(false)}
            onRemove={handleRemoveCompare}
            onSelectComponent={handleSelectComponent}
          />
        </Suspense>
      )}

      <BottomCategoryBar
        activeCategory={activeCategory}
        onSelectCategory={handleSelectCategory}
      />

      <OfflineIndicator />
    </div>
  );
}
