import {useCallback, useEffect, useMemo, useState} from 'react';
import {AlertCircle, Clock, Search, X} from 'lucide-react';
import {
  ComponentWithStats,
  HardwareCategory,
  LiveOffersResult,
  PriceSyncStatus,
  SortOption,
  SyncMetaRecord,
} from './types/hardware';
import {CATEGORY_MAP} from './data/stores';
import {
  fetchCategoryFromFirestore,
  isSyncDue,
  SYNC_SCHEDULE_LABEL,
} from './data/firestoreCatalog';
import {fetchPassMarkHtmlRankings} from './data/liveApi';
import {formatCheckedDate, formatEur, formatRatio, formatScore} from './utils/format';
import {AppHeader} from './components/AppHeader';
import {BottomCategoryBar} from './components/BottomCategoryBar';
import {CategoryVisual} from './components/CategoryVisual';
import {RankingRow} from './components/RankingRow';
import {ComponentDetail} from './components/ComponentDetail';
import {SourcesStrip} from './components/SourcesStrip';
import {OfflineIndicator} from './components/OfflineIndicator';
import {AdminView} from './components/AdminView';

function isAdminHash(): boolean {
  return typeof window !== 'undefined' && window.location.hash.startsWith('#/admin');
}

export default function App() {
  const [showAdminView, setShowAdminView] = useState<boolean>(() => isAdminHash());
  const [activeCategory, setActiveCategory] = useState<HardwareCategory>('CPU');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortOption>('score_desc');
  const [components, setComponents] = useState<ComponentWithStats[]>([]);
  const [activeMeta, setActiveMeta] = useState<SyncMetaRecord | null>(null);
  const [rankingOrigin, setRankingOrigin] = useState<'firestore' | 'html' | null>(null);
  const [priceSync, setPriceSync] = useState<PriceSyncStatus | null>(null);
  const [sessionPrices, setSessionPrices] = useState<Record<string, LiveOffersResult>>({});
  const [selectedComponent, setSelectedComponent] = useState<ComponentWithStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleHashChange = () => {
      setShowAdminView(isAdminHash());
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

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
        // Keep the daily verified lowest price from Firestore or PassMark 24h HTML cache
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

  const visibleComponents = useMemo(() => {
    const normalized = searchQuery.trim().toLowerCase();
    const filtered = normalized
      ? mergedComponents.filter((item) => {
          const haystack = [
            item.name,
            item.brand,
            item.secondaryMetricValue,
            ...item.specs,
          ]
            .join(' ')
            .toLowerCase();
          return haystack.includes(normalized);
        })
      : mergedComponents;

    return [...filtered].sort((a, b) => {
      if (sortBy === 'value_desc') {
        const valA = a.performancePerEuro ?? -1;
        const valB = b.performancePerEuro ?? -1;
        if (valB !== valA) {
          return valB - valA;
        }
      }
      return b.benchmarkScore - a.benchmarkScore;
    });
  }, [mergedComponents, searchQuery, sortBy]);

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
      <AdminView
        onBackToCatalog={() => {
          window.location.hash = '';
          setShowAdminView(false);
          void loadCategoryData(activeCategory, true);
        }}
      />
    );
  }

  const handleSelectCategory = (category: HardwareCategory) => {
    setActiveCategory(category);
    setSearchQuery('');
    setSelectedComponent(null);
    window.scrollTo({top: 0, behavior: 'smooth'});
  };

  const handleSelectComponent = (component: ComponentWithStats) => {
    setSelectedComponent(component);
    window.scrollTo({top: 0});
  };

  const handleBack = () => {
    setSelectedComponent(null);
    window.scrollTo({top: 0});
  };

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
          <div className="mx-auto max-w-6xl px-4 pb-24 pt-4 md:px-6 md:pb-12 md:pt-7">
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
                        {rankingOrigin === 'firestore' ? 'Caché diaria Firestore' : 'Caché diaria 24 h'}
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
                <div className="p-3.5 md:px-6 md:py-4">
                  <span className="block truncate text-[11px] text-[#64748B] md:text-xs">
                    Máxima ({activeCategoryMeta.benchmarkUnit})
                  </span>
                  <span className="mt-0.5 block font-mono text-sm font-semibold text-[#0F172A] tabular-nums md:text-base">
                    {categoryStats.topScoreItem
                      ? formatScore(categoryStats.topScoreItem.benchmarkScore)
                      : '—'}
                  </span>
                  <span className="hidden truncate text-xs text-[#64748B] sm:block">
                    {categoryStats.topScoreItem?.name ?? 'Sin datos todavía'}
                  </span>
                </div>

                <div className="p-3.5 md:px-6 md:py-4">
                  <span className="block truncate text-[11px] text-[#64748B] md:text-xs">
                    Mejor valor ({activeCategoryMeta.benchmarkUnit}/€)
                  </span>
                  <span className="mt-0.5 block font-mono text-sm font-semibold text-[#15803D] tabular-nums md:text-base">
                    {categoryStats.topValueItem?.performancePerEuro != null
                      ? formatRatio(categoryStats.topValueItem.performancePerEuro)
                      : '—'}
                  </span>
                  <span className="hidden truncate text-xs text-[#64748B] sm:block">
                    {categoryStats.topValueItem?.name ?? 'Pulsa un modelo para consultar'}
                  </span>
                </div>

                <div className="p-3.5 md:px-6 md:py-4">
                  <span className="block truncate text-[11px] text-[#64748B] md:text-xs">
                    Mínimo verificado
                  </span>
                  <span className="mt-0.5 block font-mono text-sm font-semibold text-[#0F172A] tabular-nums md:text-base">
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

            {/* Search & sort toolbar */}
            <section
              aria-label="Buscar y ordenar componentes"
              className="mt-4 flex flex-col gap-3 md:mt-5 md:flex-row md:items-center md:justify-between"
            >
              <div className="relative flex-1 md:max-w-md">
                <Search
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={`Buscar en ${activeCategoryMeta.label} por nombre o marca...`}
                  aria-label="Buscar componente por nombre"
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

              <div
                role="group"
                aria-label="Ordenar ranking"
                className="grid grid-cols-2 rounded-xl border border-[#E2E6EC] bg-white p-1 md:inline-flex md:shrink-0"
              >
                <button
                  type="button"
                  onClick={() => setSortBy('score_desc')}
                  className={`min-h-[38px] whitespace-nowrap rounded-lg px-3.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E5A8A] ${
                    sortBy === 'score_desc'
                      ? 'bg-[#0E5A8A] text-white'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  Mayor puntuación
                </button>
                <button
                  type="button"
                  onClick={() => setSortBy('value_desc')}
                  className={`min-h-[38px] whitespace-nowrap rounded-lg px-3.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E5A8A] ${
                    sortBy === 'value_desc'
                      ? 'bg-[#15803D] text-white'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  Mejor rendimiento por euro
                </button>
              </div>
            </section>

            {priceSync?.running && !loading && (
              <div className="mt-3 rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] px-4 py-2.5 text-xs text-[#1E40AF]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Verificando precios mínimos diarios en tiendas de España ({priceSync.completed}/{priceSync.total}) y descartando anuncios falsos o PCs completos frente a la mediana...
                  </span>
                  <span className="font-mono font-semibold tabular-nums">
                    {priceSync.foundWithPrice} con precio
                  </span>
                </div>
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#DBEAFE]">
                  <div
                    className="h-full rounded-full bg-[#0E5A8A] transition-all duration-300"
                    style={{
                      width: `${Math.min(100, Math.round((priceSync.completed / Math.max(1, priceSync.total)) * 100))}%`,
                    }}
                  />
                </div>
              </div>
            )}

            {sortBy === 'value_desc' && categoryStats.checkedCount === 0 && !loading && !priceSync?.running && components.length > 0 && (
              <div className="mt-3 rounded-xl border border-[#E2E6EC] bg-[#FAFBFD] px-4 py-2.5 text-xs text-[#475569]">
                Todavía no hay precios verificados disponibles para esta categoría. Pulsa cualquier componente para buscar su precio en tiempo real en España.
              </div>
            )}

            {/* Ranking list */}
            <section
              aria-label={`Ranking de ${activeCategoryMeta.spanishTitle}`}
              className="mt-4 overflow-hidden rounded-2xl border border-[#E2E6EC] bg-white"
            >
              <div className="hidden border-b border-[#E2E6EC] bg-[#FAFBFD] px-5 py-2.5 text-xs font-medium text-[#64748B] md:grid md:grid-cols-[44px_minmax(0,1.55fr)_minmax(180px,1.15fr)_136px_112px_20px] md:gap-4">
                <span>#</span>
                <span>Componente</span>
                <span>{activeCategoryMeta.benchmarkLabel}</span>
                <span className="text-right">Precio mín. verif.</span>
                <span className="text-right">Rendimiento / €</span>
                <span aria-hidden="true" />
              </div>

              {loading ? (
                <div className="divide-y divide-[#E2E6EC]" aria-busy="true" aria-label="Cargando rankings">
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
                    Los datos de esta categoría todavía no se han cargado en el catálogo. Se actualizan de forma automática una vez al día.
                  </p>
                </div>
              ) : visibleComponents.length === 0 ? (
                <div className="px-6 py-14 text-center">
                  <p className="text-sm font-semibold text-[#0F172A]">
                    No se encontraron componentes para «{searchQuery}»
                  </p>
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="mt-4 inline-flex min-h-[40px] items-center rounded-lg border border-[#E2E6EC] bg-white px-4 text-xs font-semibold text-[#0E5A8A] hover:bg-[#F8FAFC]"
                  >
                    Limpiar búsqueda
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
                        : item.categoryRankByScore
                    }
                    maxScore={categoryStats.maxScore}
                    maxRatio={categoryStats.maxRatio}
                    sortBy={sortBy}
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
                GangaBench · Rankings TOP 50 de PassMark HTML ({SYNC_SCHEDULE_LABEL}) con precio mínimo verificado en España frente a la mediana y búsqueda en tiempo real al abrir cada ficha.
              </p>
            </footer>
          </div>
        )}
      </main>

      <BottomCategoryBar
        activeCategory={activeCategory}
        onSelectCategory={handleSelectCategory}
      />

      <OfflineIndicator />
    </div>
  );
}
