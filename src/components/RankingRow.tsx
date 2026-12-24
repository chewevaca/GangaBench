import {Check, ChevronRight, Plus} from 'lucide-react';
import {ComponentWithStats, SortOption} from '../types/hardware';
import {CATEGORY_MAP, STORES} from '../data/stores';
import {formatEur, formatRatio, formatScore} from '../utils/format';

interface RankingRowProps {
  component: ComponentWithStats;
  rank: number;
  maxScore: number;
  maxRatio: number;
  sortBy: SortOption;
  isCompared?: boolean;
  canAddCompare?: boolean;
  onToggleCompare?: (component: ComponentWithStats) => void;
  onSelect: (component: ComponentWithStats) => void;
}

export function RankingRow({
  component,
  rank,
  maxScore,
  maxRatio,
  sortBy,
  isCompared = false,
  canAddCompare = true,
  onToggleCompare,
  onSelect,
}: RankingRowProps) {
  const scorePct =
    maxScore > 0 ? Math.max(4, Math.round((component.benchmarkScore / maxScore) * 100)) : 0;
  const ratioPct =
    maxRatio > 0 && component.performancePerEuro !== null
      ? Math.max(4, Math.round((component.performancePerEuro / maxRatio) * 100))
      : 0;
  const isValueSort = sortBy === 'value_desc';
  const isPriceSort = sortBy === 'price_asc' || sortBy === 'price_desc';
  const barPct = isValueSort ? ratioPct : scorePct;
  const bestStoreName = component.bestStoreId
    ? (STORES[component.bestStoreId]?.shortName ?? component.bestStoreId)
    : component.bestOffer
      ? (STORES[component.bestOffer.storeId]?.shortName ?? component.bestOffer.storeId)
      : null;
  const unit = CATEGORY_MAP[component.category].benchmarkUnit;

  return (
    <div
      className={`group flex items-stretch border-b border-[#E2E6EC] transition-colors last:border-b-0 ${
        isCompared ? 'bg-[#F0F7FC]' : 'bg-white hover:bg-[#F8FAFC]'
      }`}
    >
      <button
        type="button"
        onClick={() => onSelect(component)}
        className="min-w-0 flex-1 px-4 py-3.5 text-left focus-visible:relative focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0E5A8A] md:px-5 md:py-4"
      >
        {/* Mobile & Tablet layout */}
        <div className="flex flex-col gap-2.5 lg:hidden">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <span className="mt-0.5 w-6 shrink-0 font-mono text-xs font-semibold text-[#64748B] tabular-nums">
                {rank}
              </span>
              <div className="min-w-0">
                <h3 className="text-[15px] font-semibold leading-snug text-[#0F172A] group-hover:text-[#0E5A8A]">
                  {component.name}
                </h3>
                <p className="mt-0.5 truncate text-xs text-[#64748B]">
                  {component.brand}
                  <span aria-hidden="true"> · </span>
                  {component.secondaryMetricValue}
                  {bestStoreName && (
                    <>
                      <span aria-hidden="true"> · </span>
                      {bestStoreName}
                    </>
                  )}
                </p>
              </div>
            </div>
            <ChevronRight
              className="mt-1 h-4 w-4 shrink-0 text-[#94A3B8] transition-transform group-hover:translate-x-0.5 group-hover:text-[#0E5A8A]"
              aria-hidden="true"
            />
          </div>

          <div className="pl-8">
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#EDF1F5]">
              <div
                className="animate-bar-grow h-full rounded-full"
                style={{
                  width: `${barPct}%`,
                  backgroundColor: isValueSort ? '#15803D' : '#0E5A8A',
                }}
              />
            </div>

            <div className="mt-2 flex items-baseline justify-between gap-3">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                  {formatScore(component.benchmarkScore)}
                </span>
                <span className="text-[11px] text-[#64748B]">{unit}</span>
                {component.performancePerEuro !== null && (
                  <>
                    <span className="text-xs text-[#CBD2DC]" aria-hidden="true">
                      ·
                    </span>
                    <span
                      className={`font-mono text-xs tabular-nums ${
                        isValueSort ? 'font-semibold text-[#15803D]' : 'text-[#475569]'
                      }`}
                    >
                      {formatRatio(component.performancePerEuro)}
                    </span>
                  </>
                )}
              </div>

              {component.lowestTotalEur !== null ? (
                <span
                  className={`shrink-0 font-mono text-sm font-semibold tabular-nums ${
                    isPriceSort ? 'text-[#0E5A8A]' : 'text-[#0F172A]'
                  }`}
                >
                  {formatEur(component.lowestTotalEur)}
                </span>
              ) : component.offerCount > 0 ? (
                <span className="text-xs font-medium text-[#B45309]">Total por confirmar</span>
              ) : (
                <span className="text-xs font-medium text-[#0E5A8A]">Ver precio</span>
              )}
            </div>
          </div>
        </div>

        {/* Desktop tabular layout */}
        <div className="hidden items-center gap-4 lg:grid lg:grid-cols-[44px_minmax(0,1.55fr)_minmax(180px,1.15fr)_136px_112px_20px]">
          <span className="font-mono text-sm font-medium text-[#64748B] tabular-nums">
            #{rank}
          </span>

          <div className="min-w-0">
            <h3 className="truncate text-[15px] font-semibold text-[#0F172A] transition-colors group-hover:text-[#0E5A8A]">
              {component.name}
            </h3>
            <p className="mt-0.5 truncate text-xs text-[#64748B]">
              {component.brand}
              <span aria-hidden="true"> · </span>
              {component.secondaryMetricValue}
              {component.specs[0] && (
                <>
                  <span aria-hidden="true"> · </span>
                  {component.specs[0]}
                </>
              )}
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                {formatScore(component.benchmarkScore)}
                <span className="ml-1 font-sans text-xs font-normal text-[#64748B]">{unit}</span>
              </span>
              <span className="font-mono text-[11px] text-[#64748B] tabular-nums">{scorePct}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#EDF1F5]">
              <div
                className="animate-bar-grow h-full rounded-full"
                style={{
                  width: `${barPct}%`,
                  backgroundColor: isValueSort ? '#15803D' : '#0E5A8A',
                }}
              />
            </div>
          </div>

          <div className="text-right">
            {component.lowestTotalEur !== null ? (
              <>
                <div
                  className={`font-mono text-sm font-semibold tabular-nums ${
                    isPriceSort ? 'text-[#0E5A8A]' : 'text-[#0F172A]'
                  }`}
                >
                  {formatEur(component.lowestTotalEur)}
                </div>
                <div className="mt-0.5 truncate text-xs text-[#64748B]">
                  {bestStoreName}
                  <span aria-hidden="true"> · </span>
                  {component.priceStats?.confidence === 'high'
                    ? 'verificado'
                    : component.priceStats?.confidence === 'medium'
                      ? '2 tiendas'
                      : component.storeCount > 1
                        ? `${component.storeCount} tiendas`
                        : component.priceStats?.confidence === 'low'
                          ? '1 fuente'
                          : `${component.offerCount || 1} oferta`}
                </div>
              </>
            ) : component.offerCount > 0 ? (
              <>
                <span className="text-xs font-medium text-[#B45309]">Total por confirmar</span>
                <div className="mt-0.5 truncate text-[11px] text-[#64748B]">
                  Envío pendiente ({component.offerCount})
                </div>
              </>
            ) : (
              <span className="text-xs font-medium text-[#0E5A8A]">Ver precio real</span>
            )}
          </div>

          <div className="text-right">
            {component.performancePerEuro !== null ? (
              <div
                className={`font-mono text-sm tabular-nums ${
                  isValueSort
                    ? 'font-semibold text-[#15803D]'
                    : 'font-medium text-[#334155]'
                }`}
              >
                {formatRatio(component.performancePerEuro)}
              </div>
            ) : (
              <span className="text-xs text-[#94A3B8]">—</span>
            )}
            <div className="mt-0.5 text-[11px] text-[#64748B]">
              #{component.categoryRankByValue ?? '—'} valor
            </div>
          </div>

          <ChevronRight
            className="h-4 w-4 text-[#94A3B8] transition-transform group-hover:translate-x-0.5 group-hover:text-[#0E5A8A]"
            aria-hidden="true"
          />
        </div>
      </button>

      {onToggleCompare && (
        <div className="flex shrink-0 items-center border-l border-[#E2E6EC]/70 pr-2 pl-2 md:pr-3 md:pl-3">
          <button
            type="button"
            disabled={!isCompared && !canAddCompare}
            onClick={() => onToggleCompare(component)}
            title={
              isCompared
                ? 'Quitar de la comparativa'
                : canAddCompare
                  ? 'Añadir a la comparativa'
                  : 'Máximo 3 modelos'
            }
            aria-pressed={isCompared}
            aria-label={
              isCompared
                ? `Quitar ${component.name} de la comparativa`
                : `Añadir ${component.name} a la comparativa`
            }
            className={`flex h-9 w-9 items-center justify-center rounded-lg border text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E5A8A] disabled:cursor-not-allowed disabled:opacity-40 ${
              isCompared
                ? 'border-[#0E5A8A] bg-[#0E5A8A] text-white'
                : 'border-[#E2E6EC] bg-white text-[#64748B] hover:border-[#0E5A8A] hover:text-[#0E5A8A]'
            }`}
          >
            {isCompared ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
          </button>
        </div>
      )}
    </div>
  );
}
