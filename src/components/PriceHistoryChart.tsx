import {useMemo, useState} from 'react';
import {AlertCircle, Calendar, RefreshCw, TrendingDown, TrendingUp} from 'lucide-react';
import {HistoryPeriod, PriceHistoryDoc, StoreId} from '../types/hardware';
import {STORES} from '../data/stores';
import {summarizePriceHistory} from '../utils/catalogView';
import {formatDateKey, formatEur, formatShortDateKey} from '../utils/format';

interface PriceHistoryChartProps {
  points: PriceHistoryDoc[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

const PERIOD_OPTIONS: Array<{id: HistoryPeriod; label: string}> = [
  {id: '7d', label: '7 días'},
  {id: '30d', label: '30 días'},
  {id: '90d', label: '90 días'},
  {id: 'all', label: 'Todo'},
];

const SVG_WIDTH = 640;
const SVG_HEIGHT = 210;
const PAD_LEFT = 58;
const PAD_RIGHT = 18;
const PAD_TOP = 18;
const PAD_BOTTOM = 30;
const CHART_W = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
const CHART_H = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;

export function PriceHistoryChart({
  points,
  loading,
  error,
  onRetry,
}: PriceHistoryChartProps) {
  const [period, setPeriod] = useState<HistoryPeriod>('30d');
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const summary = useMemo(
    () => summarizePriceHistory(points, period),
    [points, period]
  );

  const chartGeometry = useMemo(() => {
    if (summary.points.length < 2) {
      return null;
    }
    const vals = summary.points.map((p) => p.valueEur);
    const rawMin = Math.min(...vals);
    const rawMax = Math.max(...vals);
    const span = rawMax - rawMin;
    const pad = span > 0 ? span * 0.12 : Math.max(5, rawMin * 0.05);
    const yMin = Math.max(0, rawMin - pad);
    const yMax = rawMax + pad;
    const yRange = Math.max(1, yMax - yMin);

    const coords = summary.points.map((p, idx) => {
      const x =
        summary.points.length === 1
          ? PAD_LEFT + CHART_W / 2
          : PAD_LEFT + (idx / (summary.points.length - 1)) * CHART_W;
      const y = PAD_TOP + CHART_H - ((p.valueEur - yMin) / yRange) * CHART_H;
      return {x, y, point: p};
    });

    const linePath = coords
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');
    const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(PAD_TOP + CHART_H).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(PAD_TOP + CHART_H).toFixed(1)} Z`;

    const yTicks = [0, 0.5, 1].map((t) => {
      const val = yMin + t * yRange;
      const y = PAD_TOP + CHART_H - t * CHART_H;
      return {val, y};
    });

    const xLabelIndexes =
      coords.length <= 3
        ? coords.map((_, i) => i)
        : [0, Math.floor((coords.length - 1) / 2), coords.length - 1];

    return {coords, linePath, areaPath, yTicks, xLabelIndexes};
  }, [summary.points]);

  const focusedPoint =
    activeIndex !== null && summary.points[activeIndex]
      ? summary.points[activeIndex]
      : summary.latestPoint;

  const storeName = (storeId: string) => {
    if (!storeId) return 'Sin tienda';
    return STORES[storeId as StoreId]?.shortName ?? storeId;
  };

  const metricLabel =
    summary.metricMode === 'base_min'
      ? 'Precio base mínimo (envío por confirmar)'
      : summary.metricMode === 'mixed'
        ? 'Total con envío (puntos con envío pendiente marcados)'
        : 'Mejor precio total (envío incluido)';

  return (
    <section
      aria-labelledby="price-history-heading"
      className="rounded-2xl border border-[#E2E6EC] bg-white p-5"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2
            id="price-history-heading"
            className="font-display text-lg font-bold tracking-tight text-[#0F172A]"
          >
            Histórico de precios
          </h2>
          <p className="mt-0.5 text-xs text-[#64748B]">
            Registros diarios reales guardados en Firestore. Nunca se generan puntos ficticios.
          </p>
        </div>

        <div
          role="group"
          aria-label="Periodo del histórico"
          className="inline-flex shrink-0 self-start rounded-lg border border-[#E2E6EC] bg-[#F8F9FB] p-0.5"
        >
          {PERIOD_OPTIONS.map((opt) => {
            const active = period === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setPeriod(opt.id);
                  setActiveIndex(null);
                }}
                className={`min-h-[34px] whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E5A8A] ${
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
      </div>

      {loading ? (
        <div className="mt-5 space-y-3" aria-busy="true" aria-label="Cargando histórico de precios">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {Array.from({length: 4}).map((_, idx) => (
              <div key={idx} className="h-14 rounded-xl bg-[#F1F5F9]" />
            ))}
          </div>
          <div className="h-44 w-full rounded-xl bg-[#F1F5F9]" />
        </div>
      ) : error ? (
        <div
          role="alert"
          className="mt-4 flex flex-col items-center justify-center rounded-xl border border-[#E2E6EC] bg-[#FAFBFD] px-5 py-8 text-center"
        >
          <AlertCircle className="h-6 w-6 text-[#B91C1C]" aria-hidden="true" />
          <p className="mt-2 text-sm font-medium text-[#0F172A]">
            No se pudo cargar el histórico de precios
          </p>
          <p className="mt-1 max-w-md text-xs text-[#64748B]">{error}</p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-4 inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E2E6EC] bg-white px-3.5 text-xs font-semibold text-[#0E5A8A] hover:bg-[#EAF2F8]"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Reintentar
          </button>
        </div>
      ) : summary.status === 'empty' ? (
        <div className="mt-4 flex flex-col items-center justify-center rounded-xl border border-dashed border-[#CBD2DC] bg-[#FAFBFD] px-5 py-9 text-center">
          <Calendar className="h-7 w-7 text-[#64748B]" aria-hidden="true" />
          <p className="mt-2.5 text-sm font-semibold text-[#0F172A]">
            {summary.totalPointsInDb > 0
              ? `No hay registros en ${summary.periodLabel.toLowerCase()}`
              : 'Sin histórico acumulado todavía'}
          </p>
          <p className="mt-1 max-w-md text-xs leading-relaxed text-[#64748B]">
            {summary.totalPointsInDb > 0
              ? `Hay ${summary.totalPointsInDb} registro${summary.totalPointsInDb === 1 ? '' : 's'} en periodos anteriores. Selecciona «Todo» para consultarlos.`
              : 'El gráfico aparecerá automáticamente cuando la sincronización diaria registre capturas reales de este modelo.'}
          </p>
          {summary.totalPointsInDb > 0 && period !== 'all' && (
            <button
              type="button"
              onClick={() => setPeriod('all')}
              className="mt-3.5 inline-flex min-h-[38px] items-center rounded-lg border border-[#E2E6EC] bg-white px-3.5 text-xs font-semibold text-[#0E5A8A] hover:bg-[#EAF2F8]"
            >
              Ver todo el histórico
            </button>
          )}
        </div>
      ) : (
        <div className="mt-5">
          {/* Summary KPIs */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-[#E2E6EC] bg-[#FAFBFD] px-3.5 py-2.5">
              <span className="block text-[11px] text-[#64748B]">
                Mínimo ({summary.period === 'all' ? 'total' : summary.period})
              </span>
              <span className="mt-0.5 block font-mono text-sm font-semibold text-[#15803D] tabular-nums">
                {summary.minEur !== null ? formatEur(summary.minEur) : '—'}
              </span>
            </div>
            <div className="rounded-xl border border-[#E2E6EC] bg-[#FAFBFD] px-3.5 py-2.5">
              <span className="block text-[11px] text-[#64748B]">Máximo</span>
              <span className="mt-0.5 block font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                {summary.maxEur !== null ? formatEur(summary.maxEur) : '—'}
              </span>
            </div>
            <div className="rounded-xl border border-[#E2E6EC] bg-[#FAFBFD] px-3.5 py-2.5">
              <span className="block text-[11px] text-[#64748B]">Media del periodo</span>
              <span className="mt-0.5 block font-mono text-sm font-semibold text-[#0F172A] tabular-nums">
                {summary.meanEur !== null ? formatEur(summary.meanEur) : '—'}
              </span>
            </div>
            <div className="rounded-xl border border-[#E2E6EC] bg-[#FAFBFD] px-3.5 py-2.5">
              <span className="block text-[11px] text-[#64748B]">Variación / Último</span>
              {summary.deltaEur !== null && summary.deltaPct !== null ? (
                <span
                  className={`mt-0.5 inline-flex items-center gap-1 font-mono text-sm font-semibold tabular-nums ${
                    summary.deltaEur < 0
                      ? 'text-[#15803D]'
                      : summary.deltaEur > 0
                        ? 'text-[#B91C1C]'
                        : 'text-[#334155]'
                  }`}
                >
                  {summary.deltaEur < 0 ? (
                    <TrendingDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : summary.deltaEur > 0 ? (
                    <TrendingUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  ) : null}
                  {summary.deltaEur > 0 ? '+' : ''}
                  {summary.deltaPct.toFixed(1).replace('.', ',')}%
                </span>
              ) : (
                <span className="mt-0.5 block font-mono text-xs font-medium text-[#475569] tabular-nums">
                  {summary.latestPoint ? formatShortDateKey(summary.latestPoint.date) : '—'}
                </span>
              )}
            </div>
          </div>

          <p className="mt-3 text-[11px] text-[#64748B]">
            Serie mostrada: <span className="font-medium text-[#334155]">{metricLabel}</span>
            <span aria-hidden="true"> · </span>
            {summary.points.length} {summary.points.length === 1 ? 'registro' : 'registros'} en{' '}
            {summary.periodLabel.toLowerCase()}
            {summary.latestPoint && (
              <>
                <span aria-hidden="true"> · </span>
                Último: {formatDateKey(summary.latestPoint.date)}
              </>
            )}
          </p>

          {summary.status === 'single' && summary.latestPoint ? (
            <div className="mt-3 rounded-xl border border-[#E2E6EC] bg-[#FAFBFD] px-4 py-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div>
                  <span className="text-xs font-medium text-[#475569]">
                    Registro del {formatDateKey(summary.latestPoint.date)}
                  </span>
                  <p className="mt-0.5 font-mono text-lg font-semibold text-[#0F172A] tabular-nums">
                    {formatEur(summary.latestPoint.valueEur)}
                    <span className="ml-2 font-sans text-xs font-normal text-[#64748B]">
                      {summary.latestPoint.isTotalKnown ? 'total con envío' : 'base (envío pendiente)'}
                    </span>
                  </p>
                </div>
                <span className="text-xs text-[#64748B]">
                  {storeName(summary.latestPoint.bestStoreId)}
                  {summary.latestPoint.offerCount > 0 &&
                    ` · ${summary.latestPoint.offerCount} ofertas`}
                </span>
              </div>
              <p className="mt-2 text-xs text-[#64748B]">
                Solo hay 1 día registrado en este periodo; la línea de evolución aparecerá a partir del segundo registro diario.
              </p>
            </div>
          ) : chartGeometry ? (
            <div className="mt-3">
              {/* Interactive focus readout */}
              {focusedPoint && (
                <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg bg-[#F4F5F7] px-3 py-2 text-xs">
                  <span className="font-medium text-[#0F172A]">
                    {formatDateKey(focusedPoint.date)}
                    {activeIndex === null && (
                      <span className="ml-1.5 font-normal text-[#64748B]">(último)</span>
                    )}
                  </span>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono tabular-nums text-[#334155]">
                    <span className="font-semibold text-[#0E5A8A]">
                      {formatEur(focusedPoint.valueEur)}{' '}
                      <span className="font-sans text-[11px] font-normal text-[#64748B]">
                        {focusedPoint.isTotalKnown ? 'total' : 'base s/envío'}
                      </span>
                    </span>
                    {focusedPoint.medianPriceEur !== null && (
                      <span className="text-[11px] text-[#64748B]">
                        med. {formatEur(focusedPoint.medianPriceEur)}
                      </span>
                    )}
                    <span className="font-sans text-[11px] text-[#64748B]">
                      {storeName(focusedPoint.bestStoreId)}
                      {focusedPoint.storeCount > 0
                        ? ` · ${focusedPoint.storeCount} tienda${focusedPoint.storeCount === 1 ? '' : 's'}`
                        : ''}
                    </span>
                  </div>
                </div>
              )}

              <div className="w-full overflow-hidden rounded-xl border border-[#E2E6EC] bg-white">
                <svg
                  viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
                  className="block h-auto w-full"
                  role="img"
                  aria-label={`Evolución histórica de precio: ${metricLabel}`}
                  onMouseLeave={() => setActiveIndex(null)}
                >
                  {/* Grid lines */}
                  {chartGeometry.yTicks.map((tick, idx) => (
                    <g key={idx}>
                      <line
                        x1={PAD_LEFT}
                        x2={SVG_WIDTH - PAD_RIGHT}
                        y1={tick.y}
                        y2={tick.y}
                        stroke="#E2E6EC"
                        strokeDasharray={idx === 0 ? undefined : '4 4'}
                      />
                      <text
                        x={PAD_LEFT - 8}
                        y={tick.y + 4}
                        textAnchor="end"
                        fill="#64748B"
                        fontSize="11"
                        fontFamily="IBM Plex Mono, monospace"
                      >
                        {Math.round(tick.val)} €
                      </text>
                    </g>
                  ))}

                  {/* Area fill */}
                  <path d={chartGeometry.areaPath} fill="#0E5A8A" fillOpacity="0.08" />

                  {/* Price line */}
                  <path
                    d={chartGeometry.linePath}
                    fill="none"
                    stroke="#0E5A8A"
                    strokeWidth="2.2"
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />

                  {/* Interactive points */}
                  {chartGeometry.coords.map((c, idx) => {
                    const isFocused =
                      activeIndex === idx ||
                      (activeIndex === null && idx === chartGeometry.coords.length - 1);
                    return (
                      <g
                        key={c.point.date}
                        className="cursor-pointer outline-none"
                        tabIndex={0}
                        role="button"
                        aria-label={`${formatDateKey(c.point.date)}: ${formatEur(c.point.valueEur)}`}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onFocus={() => setActiveIndex(idx)}
                        onBlur={() => setActiveIndex(null)}
                        onClick={() => setActiveIndex(idx)}
                      >
                        <circle cx={c.x} cy={c.y} r="14" fill="transparent" />
                        <circle
                          cx={c.x}
                          cy={c.y}
                          r={isFocused ? 5 : 3.2}
                          fill={c.point.isTotalKnown ? (isFocused ? '#0E5A8A' : '#FFFFFF') : '#B45309'}
                          stroke={c.point.isTotalKnown ? '#0E5A8A' : '#B45309'}
                          strokeWidth="2"
                        />
                      </g>
                    );
                  })}

                  {/* X axis labels */}
                  {chartGeometry.xLabelIndexes.map((idx, pos) => {
                    const c = chartGeometry.coords[idx];
                    if (!c) return null;
                    const anchor =
                      pos === 0
                        ? 'start'
                        : pos === chartGeometry.xLabelIndexes.length - 1
                          ? 'end'
                          : 'middle';
                    return (
                      <text
                        key={`${c.point.date}-${pos}`}
                        x={c.x}
                        y={SVG_HEIGHT - 8}
                        textAnchor={anchor}
                        fill="#64748B"
                        fontSize="11"
                        fontFamily="DM Sans, sans-serif"
                      >
                        {formatShortDateKey(c.point.date)}
                      </text>
                    );
                  })}
                </svg>
              </div>
              {summary.baseOnlyCount > 0 && (
                <p className="mt-2 text-[11px] text-[#B45309]">
                  Nota: {summary.baseOnlyCount}{' '}
                  {summary.baseOnlyCount === 1 ? 'punto está marcado' : 'puntos están marcados'} en ámbar porque ninguna oferta de ese día tenía envío confirmado; se muestra su precio base sin asumir envío gratis.
                </p>
              )}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
