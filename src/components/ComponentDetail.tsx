import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpDown,
  CheckCircle2,
  Clock,
  ExternalLink,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Store,
} from 'lucide-react';
import {
  ComponentWithStats,
  LiveOffersResult,
  OfferConditionFilter,
  OfferSortOption,
  OfferWithTotal,
  PriceHistoryDoc,
  PriceValidationStats,
  StoreCheckStatus,
  StoreId,
} from '../types/hardware';
import {CATEGORY_MAP, STORES} from '../data/stores';
import {
  fetchComponentOffersFromFirestore,
  fetchPriceHistoryFromFirestore,
} from '../data/firestoreCatalog';
import {fetchLiveHtmlPrices} from '../data/liveApi';
import {filterAndSortOffers} from '../utils/catalogView';
import {
  formatAvailabilityStatus,
  formatCheckedDate,
  formatEur,
  formatPriceSource,
  formatRatio,
  formatScore,
  formatShipping,
} from '../utils/format';
import {CategoryVisual} from './CategoryVisual';
import {PriceHistoryChart} from './PriceHistoryChart';
import {StoreBadge} from './StoreBadge';

interface ComponentDetailProps {
  component: ComponentWithStats;
  categoryTopScore: number;
  initialLivePrices?: LiveOffersResult | null;
  onLivePricesLoaded?: (result: LiveOffersResult) => void;
  onBack: () => void;
}

const STORE_STATUS_LABEL: Record<StoreCheckStatus['status'], string> = {
  ok: 'HTML en vivo',
  no_match: 'Sin coincidencia',
  blocked: 'Bloqueada por antibot',
  error: 'No disponible',
};

const STORE_STATUS_TONE: Record<StoreCheckStatus['status'], string> = {
  ok: 'text-[#15803D]',
  no_match: 'text-[#64748B]',
  blocked: 'text-[#B45309]',
  error: 'text-[#B91C1C]',
};

const AVAILABILITY_TONE: Record<'ok' | 'warn' | 'muted' | 'danger', string> = {
  ok: 'text-[#15803D]',
  warn: 'text-[#B45309]',
  muted: 'text-[#64748B]',
  danger: 'text-[#B91C1C]',
};

const OFFER_SORT_OPTIONS: Array<{value: OfferSortOption; label: string}> = [
  {value: 'total_asc', label: 'Menor total (envío incl.)'},
  {value: 'price_asc', label: 'Menor precio base'},
  {value: 'checked_desc', label: 'Más reciente'},
];

export function ComponentDetail({
  component,
  categoryTopScore,
  initialLivePrices = null,
  onLivePricesLoaded,
  onBack,
}: ComponentDetailProps) {
  const [conditionFilter, setConditionFilter] = useState<OfferConditionFilter>('all');
  const [officialOnly, setOfficialOnly] = useState(false);
  const [inStockOnly, setInStockOnly] = useState(false);
  const [offerSort, setOfferSort] = useState<OfferSortOption>('total_asc');

  const [offers, setOffers] = useState<OfferWithTotal[]>(initialLivePrices?.offers ?? []);
  const [offersOrigin, setOffersOrigin] = useState<'live' | 'firestore' | null>(
    initialLivePrices ? 'live' : null
  );
  const [storeStatuses, setStoreStatuses] = useState<StoreCheckStatus[]>(
    initialLivePrices?.storeStatuses ?? []
  );
  const [priceStats, setPriceStats] = useState<PriceValidationStats | null>(
    initialLivePrices?.priceStats ?? component.priceStats ?? null
  );
  const [checkedAtIso, setCheckedAtIso] = useState<string | null>(
    initialLivePrices?.checkedAtIso ?? component.latestCheckIso ?? null
  );
  const [loading, setLoading] = useState(!initialLivePrices);
  const [error, setError] = useState<string | null>(null);

  const [historyPoints, setHistoryPoints] = useState<PriceHistoryDoc[]>([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const meta = CATEGORY_MAP[component.category];

  const loadPriceHistory = useCallback(
    async (forceRefresh = false) => {
      setHistoryLoading(true);
      setHistoryError(null);
      try {
        const points = await fetchPriceHistoryFromFirestore(component.id, {forceRefresh});
        setHistoryPoints(points);
      } catch {
        setHistoryError('No se pudo leer el histórico desde Firestore en este momento.');
      } finally {
        setHistoryLoading(false);
      }
    },
    [component.id]
  );

  const loadLiveOffers = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);

    try {
      const live = await fetchLiveHtmlPrices(component, controller.signal);
      if (controller.signal.aborted) return;

      if (live.offers.length > 0) {
        setOffers(live.offers);
        setOffersOrigin('live');
        setStoreStatuses(live.storeStatuses ?? []);
        setPriceStats(live.priceStats ?? null);
        setCheckedAtIso(live.checkedAtIso);
        onLivePricesLoaded?.(live);
        return;
      }

      // If live HTML lookup returned no offers, check cached daily offers in Firestore.
      setStoreStatuses(live.storeStatuses ?? []);
      setPriceStats(live.priceStats ?? component.priceStats ?? null);
      setCheckedAtIso(live.checkedAtIso);

      try {
        const persisted = await fetchComponentOffersFromFirestore(component.id);
        if (controller.signal.aborted) return;
        if (persisted.length > 0) {
          setOffers(persisted);
          setOffersOrigin('firestore');
          return;
        }
      } catch {
        // Keep transparent empty live state below
      }

      setOffers([]);
      setOffersOrigin('live');
      onLivePricesLoaded?.(live);
    } catch (err) {
      if (controller.signal.aborted) return;
      try {
        const persisted = await fetchComponentOffersFromFirestore(component.id);
        if (controller.signal.aborted) return;
        if (persisted.length > 0) {
          setOffers(persisted);
          setOffersOrigin('firestore');
          setError(null);
          return;
        }
      } catch {
        // Surface the live error below if Firestore fallback also fails/is empty
      }
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudieron consultar los precios en tiempo real en las tiendas de España.'
      );
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [component, onLivePricesLoaded]);

  useEffect(() => {
    void loadPriceHistory(false);
  }, [loadPriceHistory]);

  useEffect(() => {
    // Reuse session live results without redundant re-scraping on reopen.
    if (initialLivePrices) {
      setOffers(initialLivePrices.offers);
      setOffersOrigin('live');
      setStoreStatuses(initialLivePrices.storeStatuses ?? []);
      setPriceStats(initialLivePrices.priceStats ?? component.priceStats ?? null);
      setCheckedAtIso(initialLivePrices.checkedAtIso);
      setLoading(false);
      setError(null);
      return;
    }
    void loadLiveOffers();
    return () => {
      abortRef.current?.abort();
    };
  }, [component.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const effectiveTopScore = Math.max(categoryTopScore, component.benchmarkScore);
  const relativePct =
    effectiveTopScore > 0
      ? Math.min(100, Math.max(4, Math.round((component.benchmarkScore / effectiveTopScore) * 100)))
      : 100;

  const filteredOffers = useMemo(
    () =>
      filterAndSortOffers(offers, {
        conditionFilter,
        officialOnly,
        inStockOnly,
        sortBy: offerSort,
      }),
    [offers, conditionFilter, officialOnly, inStockOnly, offerSort]
  );

  const knownTotalOffers = useMemo(
    () =>
      offers
        .filter((offer) => offer.totalPriceEur !== null)
        .sort((a, b) => (a.totalPriceEur ?? 0) - (b.totalPriceEur ?? 0)),
    [offers]
  );
  const filteredKnownTotalOffers = useMemo(
    () =>
      filteredOffers.filter(
        (offer) =>
          offer.totalPriceEur !== null &&
          offer.inStock &&
          offer.availabilityStatus !== 'confirmed_out_of_stock' &&
          offer.availabilityStatus !== 'confirmed_unavailable'
      ),
    [filteredOffers]
  );
  const bestFilteredPool =
    filteredKnownTotalOffers.length > 0
      ? filteredKnownTotalOffers
      : filteredOffers.filter((offer) => offer.totalPriceEur !== null);

  const lowestFilteredTotal =
    bestFilteredPool.length > 0
      ? Math.min(...bestFilteredPool.map((offer) => offer.totalPriceEur as number))
      : null;

  const unknownShippingCount = offers.length - knownTotalOffers.length;
  const bestInStockOffer = knownTotalOffers.find((o) => o.inStock) ?? null;
  const lowestOffer = bestInStockOffer ?? knownTotalOffers[0] ?? null;
  const highestOffer =
    knownTotalOffers.length > 0 ? knownTotalOffers[knownTotalOffers.length - 1] : null;
  const activeStoreCount = useMemo(
    () => new Set(offers.map((offer) => offer.storeId)).size,
    [offers]
  );
  const perfPerEuro =
    lowestOffer && lowestOffer.totalPriceEur !== null && lowestOffer.totalPriceEur > 0
      ? component.benchmarkScore / lowestOffer.totalPriceEur
      : component.performancePerEuro;
  const priceSpread =
    lowestOffer?.totalPriceEur != null && highestOffer?.totalPriceEur != null
      ? highestOffer.totalPriceEur - lowestOffer.totalPriceEur
      : 0;

  const storeSummary = useMemo(() => {
    const comparableOffers = filteredOffers.filter((o) => o.totalPriceEur !== null);
    const map = new Map<
      StoreId,
      {total: number; condition: 'new' | 'refurbished'; inStock: boolean}
    >();
    for (const offer of comparableOffers) {
      if (offer.totalPriceEur === null) continue;
      const existing = map.get(offer.storeId);
      if (!existing || offer.totalPriceEur < existing.total) {
        map.set(offer.storeId, {
          total: offer.totalPriceEur,
          condition: offer.condition,
          inStock: offer.inStock,
        });
      }
    }
    return Array.from(map.entries())
      .map(([storeId, data]) => ({storeId, ...data}))
      .sort((a, b) => a.total - b.total);
  }, [filteredOffers]);

  const maxStorePrice =
    storeSummary.length > 0 ? storeSummary[storeSummary.length - 1].total : 1;

  const identifiers = [
    component.ean ? {label: 'EAN', value: component.ean} : null,
    component.gtin && component.gtin !== component.ean
      ? {label: 'GTIN', value: component.gtin}
      : null,
    component.mpn ? {label: 'MPN', value: component.mpn} : null,
    component.manufacturerSku ? {label: 'SKU', value: component.manufacturerSku} : null,
  ].filter((entry): entry is {label: string; value: string} => entry !== null);

  return (
    <div className="animate-view-enter mx-auto max-w-6xl px-4 pb-24 pt-4 md:px-6 md:pb-14 md:pt-6">
      <button
        type="button"
        onClick={onBack}
        className="mb-5 hidden items-center gap-1.5 text-sm font-medium text-[#475569] transition-colors hover:text-[#0E5A8A] md:inline-flex"
      >
        <ArrowLeft className="h-4 w-4" />
        <span>Volver al ranking de {meta.label}</span>
      </button>

      {/* Main summary card */}
      <section className="overflow-hidden rounded-2xl border border-[#E2E6EC] bg-white">
        <div className="grid grid-cols-1 items-stretch md:grid-cols-[300px_1fr] lg:grid-cols-[340px_1fr]">
          <CategoryVisual
            category={component.category}
            className="h-44 w-full border-b border-[#E2E6EC] md:h-full md:border-b-0 md:border-r"
          />

          <div className="flex flex-col justify-between p-5 md:p-7">
            <div>
              <p className="text-xs font-medium text-[#64748B]">
                {meta.label}
                <span aria-hidden="true"> · </span>
                {meta.spanishTitle}
                <span aria-hidden="true"> · </span>
                Ranking #{component.categoryRankByScore} por rendimiento
                {component.categoryRankByValue !== null && (
                  <>
                    <span aria-hidden="true"> · </span>
                    #{component.categoryRankByValue} en valor
                  </>
                )}
              </p>

              <h1 className="mt-1.5 font-display text-2xl font-bold leading-tight tracking-tight text-[#0F172A] [text-wrap:balance] md:text-3xl">
                {component.name}
              </h1>

              {component.summary && (
                <p className="mt-2.5 max-w-2xl text-[15px] leading-relaxed text-[#475569]">
                  {component.summary}
                </p>
              )}

              {component.specs.length > 0 && (
                <p className="mt-3 text-xs leading-relaxed text-[#64748B]">
                  {component.specs.map((spec, idx) => (
                    <span key={`${spec}-${idx}`}>
                      {idx > 0 && <span aria-hidden="true"> · </span>}
                      {spec}
                    </span>
                  ))}
                </p>
              )}

              {identifiers.length > 0 && (
                <dl className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[#64748B]">
                  {identifiers.map((id) => (
                    <div key={id.label} className="inline-flex items-baseline gap-1">
                      <dt className="font-semibold text-[#475569]">{id.label}:</dt>
                      <dd className="font-mono tabular-nums">{id.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>

            <div className="mt-6 border-t border-[#E2E6EC] pt-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <span className="text-xs font-medium text-[#64748B]">
                    {meta.benchmarkLabel}
                  </span>
                  <div className="mt-0.5 flex items-baseline gap-2">
                    <span className="font-mono text-2xl font-semibold text-[#0F172A] tabular-nums md:text-3xl">
                      {formatScore(component.benchmarkScore)}
                    </span>
                    <span className="text-xs text-[#64748B]">{meta.benchmarkUnit}</span>
                  </div>
                </div>
                <div className="text-right">
                  <span className="text-xs font-medium text-[#64748B]">
                    {meta.secondaryMetricLabel}
                  </span>
                  <div className="mt-0.5 font-mono text-sm font-medium text-[#334155] tabular-nums">
                    {component.passmarkUrl ? (
                      <a
                        href={component.passmarkUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[#0E5A8A] hover:underline"
                      >
                        <span>Ver ficha PassMark</span>
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      </a>
                    ) : (
                      component.secondaryMetricValue
                    )}
                  </div>
                </div>
              </div>

              <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-[#EDF1F5]">
                <div
                  className="animate-bar-grow h-full rounded-full bg-[#0E5A8A]"
                  style={{width: `${relativePct}%`}}
                />
              </div>
              <p className="mt-1.5 text-xs text-[#64748B]">
                Alcanza el <span className="font-mono tabular-nums">{relativePct}%</span> del máximo
                registrado en {meta.label}.
              </p>
            </div>
          </div>
        </div>

        {/* 4-metric strip */}
        <div className="grid grid-cols-2 divide-x divide-y divide-[#E2E6EC] border-t border-[#E2E6EC] bg-[#FAFBFD] md:grid-cols-4 md:divide-y-0">
          <div className="p-4 md:px-6">
            <span className="text-xs text-[#64748B]">Mejor precio total</span>
            <p
              className={`mt-1 font-mono text-lg font-semibold tabular-nums ${
                lowestOffer?.totalPriceEur != null ? 'text-[#15803D]' : 'text-[#475569]'
              }`}
            >
              {lowestOffer?.totalPriceEur != null
                ? formatEur(lowestOffer.totalPriceEur)
                : loading
                  ? '...'
                  : unknownShippingCount > 0
                    ? 'Total pendiente'
                    : '—'}
            </p>
            <p className="mt-0.5 truncate text-xs text-[#64748B]">
              {lowestOffer
                ? (STORES[lowestOffer.storeId]?.name ?? lowestOffer.storeId)
                : loading
                  ? 'Consultando tiendas...'
                  : unknownShippingCount > 0
                    ? 'Envío por confirmar'
                    : 'Sin ofertas directas'}
            </p>
          </div>
          <div className="p-4 md:px-6">
            <span className="text-xs text-[#64748B]">Rendimiento / € ({meta.benchmarkUnit})</span>
            <p className="mt-1 font-mono text-lg font-semibold text-[#0F172A] tabular-nums">
              {perfPerEuro !== null ? formatRatio(perfPerEuro) : loading ? '...' : '—'}
            </p>
            <p className="mt-0.5 text-xs text-[#64748B]">
              {offersOrigin === 'firestore'
                ? 'Con ofertas en caché diaria'
                : offersOrigin === 'live' && lowestOffer
                  ? 'Calculado con precio en vivo'
                  : 'Requiere total con envío'}
            </p>
          </div>
          <div className="p-4 md:px-6">
            <span className="text-xs text-[#64748B]">Mediana / Media verificada</span>
            <p className="mt-1 font-mono text-lg font-semibold text-[#0F172A] tabular-nums">
              {priceStats?.medianPriceEur != null
                ? formatEur(priceStats.medianPriceEur)
                : loading
                  ? '...'
                  : '—'}
            </p>
            <p className="mt-0.5 truncate text-xs text-[#64748B]">
              {priceStats?.meanPriceEur != null
                ? `Media: ${formatEur(priceStats.meanPriceEur)}${
                    priceStats.discardedCount > 0
                      ? ` · ${priceStats.discardedCount} atípico${priceStats.discardedCount === 1 ? '' : 's'} descartado${priceStats.discardedCount === 1 ? '' : 's'}`
                      : ''
                  }`
                : priceSpread > 0
                  ? `Rango: ${formatEur(priceSpread)}`
                  : 'Sin muestras suficientes'}
            </p>
          </div>
          <div className="p-4 md:px-6">
            <span className="text-xs text-[#64748B]">Ofertas verificadas</span>
            <p className="mt-1 font-mono text-lg font-semibold text-[#0F172A] tabular-nums">
              {loading ? '...' : offers.length}
            </p>
            <p className="mt-0.5 truncate text-xs text-[#64748B]">
              {offersOrigin === 'firestore'
                ? 'Recuperadas de caché diaria'
                : priceStats?.confidence === 'high'
                  ? 'Fiabilidad alta (3+ tiendas)'
                  : priceStats?.confidence === 'medium'
                    ? 'Fiabilidad media (2 tiendas)'
                    : priceStats?.confidence === 'low'
                      ? 'Fiabilidad baja (1 fuente)'
                      : checkedAtIso
                        ? formatCheckedDate(checkedAtIso)
                        : 'Filtro anti-anuncios falsos'}
            </p>
          </div>
        </div>
      </section>

      {/* Offers + store comparison & anti-bot transparency panel */}
      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[1fr_320px] lg:items-start">
        <div className="space-y-6">
          <section>
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="font-display text-lg font-bold tracking-tight text-[#0F172A]">
                    Comparación de ofertas en España
                  </h2>
                  <p className="mt-0.5 text-xs text-[#64748B]">
                    {offersOrigin === 'firestore'
                      ? 'Mostrando ofertas guardadas de la caché diaria de Firestore porque no se recibieron precios HTML en vivo.'
                      : 'Las ofertas con envío por confirmar nunca se mezclan como envío gratis.'}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void loadLiveOffers()}
                  className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-[#E2E6EC] bg-white px-3.5 text-xs font-semibold text-[#0E5A8A] transition-colors hover:bg-[#EAF2F8] disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  <span>{loading ? 'Consultando...' : 'Volver a consultar'}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="Filtrar por estado"
                  className="inline-flex rounded-lg border border-[#E2E6EC] bg-white p-0.5"
                >
                  {(
                    [
                      {id: 'all', label: 'Todas'},
                      {id: 'new', label: 'Nuevo'},
                      {id: 'refurbished', label: 'Reacond.'},
                    ] as const
                  ).map((option) => {
                    const active = conditionFilter === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        onClick={() => setConditionFilter(option.id)}
                        className={`min-h-[34px] whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors ${
                          active
                            ? 'bg-[#0E5A8A] text-white'
                            : 'text-[#475569] hover:text-[#0F172A]'
                        }`}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => setOfficialOnly((prev) => !prev)}
                  aria-pressed={officialOnly}
                  className={`min-h-[38px] whitespace-nowrap rounded-lg border px-3 text-xs font-medium transition-colors ${
                    officialOnly
                      ? 'border-[#0E5A8A] bg-[#EAF2F8] text-[#0E5A8A]'
                      : 'border-[#E2E6EC] bg-white text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  Solo tienda oficial
                </button>

                <button
                  type="button"
                  onClick={() => setInStockOnly((prev) => !prev)}
                  aria-pressed={inStockOnly}
                  className={`min-h-[38px] whitespace-nowrap rounded-lg border px-3 text-xs font-medium transition-colors ${
                    inStockOnly
                      ? 'border-[#15803D] bg-[#F0FDF4] text-[#15803D]'
                      : 'border-[#E2E6EC] bg-white text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  Solo en stock
                </button>

                <label className="relative ml-auto flex items-center">
                  <ArrowUpDown
                    className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-[#64748B]"
                    aria-hidden="true"
                  />
                  <span className="sr-only">Ordenar ofertas</span>
                  <select
                    value={offerSort}
                    onChange={(e) => setOfferSort(e.target.value as OfferSortOption)}
                    className="h-[38px] rounded-lg border border-[#E2E6EC] bg-white pl-8 pr-3 text-xs font-medium text-[#0F172A] focus:border-[#0E5A8A] focus:outline-none focus:ring-2 focus:ring-[#0E5A8A]/15"
                  >
                    {OFFER_SORT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            <div className="mt-3 overflow-hidden rounded-2xl border border-[#E2E6EC] bg-white">
              {loading ? (
                <div aria-busy="true" aria-label="Consultando precios en tiempo real">
                  <div className="flex items-center gap-2.5 border-b border-[#E2E6EC] bg-[#EFF6FF] px-4 py-3 text-xs font-medium text-[#1E40AF] md:px-5">
                    <RefreshCw className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
                    <span>
                      Consultando precios en tiempo real vía HTML en tiendas de España... Puede
                      tardar unos segundos.
                    </span>
                  </div>
                  <div className="divide-y divide-[#E2E6EC]">
                    {Array.from({length: 4}).map((_, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-4 p-4 md:p-5">
                        <div className="flex flex-1 items-start gap-3">
                          <div className="h-9 w-9 shrink-0 rounded-lg bg-[#EDF1F5]" />
                          <div className="flex-1 space-y-2">
                            <div className="h-4 w-44 max-w-full rounded bg-[#EDF1F5]" />
                            <div className="h-3.5 w-64 max-w-full rounded bg-[#F1F5F9]" />
                          </div>
                        </div>
                        <div className="hidden h-9 w-28 rounded-lg bg-[#EDF1F5] sm:block" />
                      </div>
                    ))}
                  </div>
                </div>
              ) : error ? (
                <div
                  role="alert"
                  className="flex flex-col items-center justify-center px-6 py-12 text-center"
                >
                  <AlertCircle className="h-7 w-7 text-[#B91C1C]" aria-hidden="true" />
                  <p className="mt-2.5 text-sm font-medium text-[#0F172A]">{error}</p>
                  <button
                    type="button"
                    onClick={() => void loadLiveOffers()}
                    className="mt-4 inline-flex min-h-[40px] items-center rounded-lg bg-[#0E5A8A] px-4 text-xs font-semibold text-white hover:bg-[#0A466C]"
                  >
                    Reintentar consulta
                  </button>
                </div>
              ) : filteredOffers.length === 0 ? (
                <div className="px-6 py-12 text-center">
                  <p className="text-sm font-medium text-[#0F172A]">
                    {offers.length === 0
                      ? 'No se han encontrado precios automáticos para este modelo en este momento.'
                      : 'No hay ofertas que coincidan con estos filtros.'}
                  </p>
                  {offers.length === 0 ? (
                    <p className="mx-auto mt-1.5 max-w-md text-xs text-[#64748B]">
                      Usa los enlaces directos del panel «Estado de tiendas en España» para
                      comprobarlo en un toque en PcComponentes, MediaMarkt, Coolmod, APP Informática
                      o Amazon España.
                    </p>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setConditionFilter('all');
                        setOfficialOnly(false);
                        setInStockOnly(false);
                      }}
                      className="mt-3 inline-flex min-h-[40px] items-center rounded-lg border border-[#E2E6EC] bg-white px-4 text-xs font-medium text-[#0E5A8A] hover:bg-[#F8FAFC]"
                    >
                      Mostrar todas las ofertas
                    </button>
                  )}
                </div>
              ) : (
                filteredOffers.map((offer) => {
                  const store = STORES[offer.storeId];
                  const storeDisplayName = store?.name ?? offer.storeId;
                  const availability = formatAvailabilityStatus(
                    offer.availabilityStatus,
                    offer.inStock
                  );
                  const isBest =
                    offer.totalPriceEur !== null &&
                    lowestFilteredTotal !== null &&
                    offer.totalPriceEur === lowestFilteredTotal &&
                    (offer.inStock || filteredKnownTotalOffers.length === 0);
                  const sourceLabel = formatPriceSource(
                    offer.priceSource ?? (offersOrigin === 'firestore' ? undefined : 'direct_html')
                  );

                  return (
                    <article
                      key={offer.id}
                      className={`border-b border-[#E2E6EC] p-4 transition-colors last:border-b-0 md:p-5 ${
                        isBest ? 'bg-[#F8FDF9]' : 'bg-white'
                      }`}
                    >
                      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                        <div className="flex min-w-0 items-start gap-3">
                          {store && <StoreBadge storeId={offer.storeId} />}
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span className="text-sm font-semibold text-[#0F172A]">
                                {storeDisplayName}
                              </span>
                              {isBest && (
                                <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#15803D]">
                                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                                  Mejor precio total
                                </span>
                              )}
                              <span className="text-[11px] font-medium text-[#0369A1]">
                                · {sourceLabel}
                              </span>
                            </div>

                            <p className="mt-0.5 text-[14px] leading-snug text-[#334155]">
                              {offer.variant}
                            </p>

                            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#64748B]">
                              <span className={`font-medium ${AVAILABILITY_TONE[availability.tone]}`}>
                                {availability.label}
                              </span>

                              <span aria-hidden="true">·</span>

                              <span
                                className={`inline-flex items-center gap-1 font-medium ${
                                  offer.condition === 'refurbished'
                                    ? 'text-[#B45309]'
                                    : 'text-[#334155]'
                                }`}
                              >
                                {offer.condition === 'refurbished' ? (
                                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                                ) : (
                                  <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                                )}
                                {offer.condition === 'refurbished' ? 'Reacondicionado' : 'Nuevo'}
                              </span>

                              <span aria-hidden="true">·</span>

                              <span
                                className={`inline-flex items-center gap-1 ${
                                  offer.sellerType === 'marketplace'
                                    ? 'text-[#B45309]'
                                    : 'text-[#475569]'
                                }`}
                              >
                                <Store className="h-3 w-3" aria-hidden="true" />
                                {offer.sellerType === 'store'
                                  ? `Vende ${storeDisplayName}`
                                  : `Externo: ${offer.sellerName}`}
                              </span>

                              <span aria-hidden="true">·</span>

                              <span className="inline-flex items-center gap-1">
                                <Clock className="h-3 w-3" aria-hidden="true" />
                                {formatCheckedDate(offer.checkedAtIso || offer.lastSeenAt)}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-4 border-t border-[#E2E6EC] pt-3 sm:shrink-0 sm:flex-col sm:items-end sm:border-t-0 sm:pt-0">
                          <div className="sm:text-right">
                            {offer.totalPriceEur !== null ? (
                              <div
                                className={`font-mono text-lg font-semibold tabular-nums ${
                                  isBest ? 'text-[#15803D]' : 'text-[#0F172A]'
                                }`}
                              >
                                {formatEur(offer.totalPriceEur)}
                              </div>
                            ) : (
                              <div className="text-sm font-semibold text-[#B45309]">
                                Total pendiente
                              </div>
                            )}
                            <div className="text-xs text-[#64748B] tabular-nums">
                              {formatEur(offer.priceEur)}
                              <span aria-hidden="true"> · </span>
                              {formatShipping(offer.shippingEur)}
                            </div>
                          </div>

                          <a
                            href={offer.originalUrl || offer.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-4 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E5A8A] focus-visible:ring-offset-2 sm:min-h-[38px] ${
                              isBest
                                ? 'bg-[#0E5A8A] text-white hover:bg-[#0A466C]'
                                : 'border border-[#CBD2DC] bg-white text-[#0F172A] hover:border-[#0E5A8A] hover:text-[#0E5A8A]'
                            }`}
                          >
                            <span>Abrir oferta</span>
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                          </a>
                        </div>
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          </section>

          {/* Honest Firestore Price History Chart */}
          <PriceHistoryChart
            points={historyPoints}
            loading={historyLoading}
            error={historyError}
            onRetry={() => void loadPriceHistory(true)}
          />
        </div>

        <aside className="space-y-4">
          {/* Price comparison chart */}
          <div className="rounded-2xl border border-[#E2E6EC] bg-white p-5">
            <h3 className="font-display text-base font-bold tracking-tight text-[#0F172A]">
              Precio mínimo por tienda
            </h3>
            <p className="mt-1 text-xs text-[#64748B]">
              Comparativa solo con envío confirmado ({storeSummary.length} tiendas comparables de{' '}
              {activeStoreCount}).
              {unknownShippingCount > 0 ? ` ${unknownShippingCount} sin envío confirmado.` : ''}
            </p>

            {loading ? (
              <div className="mt-5 space-y-4">
                {Array.from({length: 3}).map((_, idx) => (
                  <div key={idx} className="space-y-2">
                    <div className="h-3 w-32 rounded bg-[#EDF1F5]" />
                    <div className="h-2 w-full rounded-full bg-[#F1F5F9]" />
                  </div>
                ))}
              </div>
            ) : storeSummary.length === 0 ? (
              <p className="mt-4 text-xs text-[#64748B]">
                {unknownShippingCount > 0
                  ? 'Todas las ofertas tienen el envío por confirmar.'
                  : 'Sin precios comparables todavía.'}
              </p>
            ) : (
              <div className="mt-5 space-y-4">
                {(() => {
                  const inStockEntries = storeSummary.filter((e) => e.inStock);
                  const lowestInStockTotal =
                    inStockEntries.length > 0
                      ? Math.min(...inStockEntries.map((e) => e.total))
                      : null;
                  return storeSummary.map((entry) => {
                    const storeName = STORES[entry.storeId]?.name ?? entry.storeId;
                    const barWidth = Math.max(12, Math.round((entry.total / maxStorePrice) * 100));
                    const isBestInStock =
                      entry.inStock &&
                      lowestInStockTotal !== null &&
                      entry.total === lowestInStockTotal;
                    const barColor = !entry.inStock
                      ? '#94A3B8'
                      : isBestInStock
                        ? '#15803D'
                        : '#0E5A8A';
                    return (
                      <div key={entry.storeId}>
                        <div className="flex items-baseline justify-between gap-2 text-xs">
                          <span className="truncate font-medium text-[#0F172A]">
                            {storeName}
                            {entry.condition === 'refurbished' && (
                              <span className="ml-1 text-[#B45309]">(reacond.)</span>
                            )}
                            {!entry.inStock && (
                              <span className="ml-1 text-[#B91C1C]">(sin stock)</span>
                            )}
                          </span>
                          <span
                            className={`shrink-0 font-mono tabular-nums ${
                              !entry.inStock
                                ? 'text-[#64748B]'
                                : isBestInStock
                                  ? 'font-semibold text-[#15803D]'
                                  : 'text-[#334155]'
                            }`}
                          >
                            {formatEur(entry.total)}
                          </span>
                        </div>
                        <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[#EDF1F5]">
                          <div
                            className="animate-bar-grow h-full rounded-full"
                            style={{
                              width: `${barWidth}%`,
                              backgroundColor: barColor,
                            }}
                          />
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            )}
          </div>

          {/* Store status transparency */}
          {storeStatuses.length > 0 && (
            <div className="rounded-2xl border border-[#E2E6EC] bg-white p-5">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-4 w-4 text-[#0E5A8A]" aria-hidden="true" />
                <h3 className="font-display text-sm font-bold tracking-tight text-[#0F172A]">
                  Estado de tiendas en España
                </h3>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[#64748B]">
                Algunas tiendas protegen su HTML con Cloudflare o antibots. Desde aquí puedes abrir
                la búsqueda directa en 1 toque.
              </p>

              <ul className="mt-3 divide-y divide-[#E2E6EC] text-xs">
                {storeStatuses.map((item) => (
                  <li key={item.storeId} className="flex items-center justify-between gap-2 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-[#0F172A]">{item.storeName}</p>
                      <p className={`truncate text-[11px] ${STORE_STATUS_TONE[item.status]}`}>
                        {STORE_STATUS_LABEL[item.status]}
                        {item.offersFound > 0 ? ` (${item.offersFound})` : ''}
                      </p>
                      {item.note && (
                        <p className="truncate text-[10px] text-[#64748B]">{item.note}</p>
                      )}
                    </div>
                    <a
                      href={item.searchUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[38px] shrink-0 items-center gap-1 rounded-md border border-[#E2E6EC] px-2.5 text-xs font-medium text-[#0E5A8A] hover:bg-[#F8FAFC]"
                    >
                      <span>Buscar</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <p className="rounded-2xl border border-[#E2E6EC] bg-white p-4 text-xs leading-relaxed text-[#64748B]">
            El precio mínimo verificado se actualiza cada 24 h en el ranking y se comprueba en tiempo
            real al abrir esta ficha. Verifica siempre el stock y el envío final en la web de la
            tienda.
          </p>
        </aside>
      </div>
    </div>
  );
}
