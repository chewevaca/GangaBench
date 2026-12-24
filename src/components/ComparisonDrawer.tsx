import {X} from 'lucide-react';
import {ComponentWithStats} from '../types/hardware';
import {CATEGORY_MAP, STORES} from '../data/stores';
import {formatEur, formatRatio, formatScore} from '../utils/format';

interface ComparisonTrayProps {
  items: ComponentWithStats[];
  onRemove: (id: string) => void;
  onClear: () => void;
  onOpenModal: () => void;
}

export function ComparisonTray({
  items,
  onRemove,
  onClear,
  onOpenModal,
}: ComparisonTrayProps) {
  if (items.length === 0) {
    return null;
  }

  return (
    <div
      role="region"
      aria-label="Componentes seleccionados para comparar"
      className="fixed bottom-14 left-0 right-0 z-30 border-t border-[#CBD2DC] bg-white/95 px-4 py-2.5 shadow-lg backdrop-blur-md md:bottom-0"
    >
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 overflow-x-auto">
          <span className="shrink-0 text-xs font-semibold text-[#0F172A]">
            Comparar ({items.length}/3):
          </span>
          {items.map((item) => (
            <span
              key={item.id}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#E2E6EC] bg-[#F8F9FB] pl-2 pr-1 py-1 text-xs text-[#334155]"
            >
              <span className="max-w-[130px] truncate">{item.name}</span>
              <button
                type="button"
                onClick={() => onRemove(item.id)}
                className="flex h-5 w-5 items-center justify-center rounded text-[#64748B] hover:bg-[#E2E6EC] hover:text-[#0F172A]"
                aria-label={`Quitar ${item.name} de la comparativa`}
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onClear}
            className="hidden min-h-[38px] items-center rounded-lg px-2.5 text-xs font-medium text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A] sm:inline-flex"
          >
            Vaciar
          </button>
          <button
            type="button"
            disabled={items.length < 2}
            onClick={onOpenModal}
            className="inline-flex min-h-[38px] items-center rounded-lg bg-[#0E5A8A] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#0A466C] disabled:opacity-50"
          >
            Ver tabla ({items.length})
          </button>
        </div>
      </div>
    </div>
  );
}

interface ComparisonModalProps {
  items: ComponentWithStats[];
  open: boolean;
  onClose: () => void;
  onRemove: (id: string) => void;
  onSelectComponent: (component: ComponentWithStats) => void;
}

export function ComparisonModal({
  items,
  open,
  onClose,
  onRemove,
  onSelectComponent,
}: ComparisonModalProps) {
  if (!open || items.length < 2) {
    return null;
  }

  const maxScore = Math.max(...items.map((i) => i.benchmarkScore));
  const knownPrices = items
    .map((i) => i.lowestTotalEur)
    .filter((p): p is number => p !== null && p > 0);
  const minPrice = knownPrices.length > 0 ? Math.min(...knownPrices) : null;
  const knownRatios = items
    .map((i) => i.performancePerEuro)
    .filter((r): r is number => r !== null && r > 0);
  const maxRatio = knownRatios.length > 0 ? Math.max(...knownRatios) : null;
  const categoryUnit = CATEGORY_MAP[items[0].category].benchmarkUnit;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="comparison-modal-title"
      onClick={onClose}
    >
      <div
        className="max-h-[90vh] w-full max-w-4xl overflow-hidden rounded-t-2xl bg-white shadow-2xl sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[#E2E6EC] px-5 py-4">
          <div>
            <h2
              id="comparison-modal-title"
              className="font-display text-lg font-bold tracking-tight text-[#0F172A]"
            >
              Comparativa lado a lado
            </h2>
            <p className="text-xs text-[#64748B]">
              {CATEGORY_MAP[items[0].category].spanishTitle} · Solo datos reales del catálogo activo
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-10 w-10 items-center justify-center rounded-lg text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
            aria-label="Cerrar comparativa"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="max-h-[calc(90vh-80px)] overflow-x-auto overflow-y-auto p-5">
          <table className="w-full min-w-[560px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-[#E2E6EC]">
                <th className="w-36 pb-3 pr-3 text-left text-xs font-medium text-[#64748B]">
                  Métrica
                </th>
                {items.map((item) => (
                  <th key={item.id} className="pb-3 px-3 text-left align-top">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onSelectComponent(item);
                        }}
                        className="text-left font-display text-sm font-bold leading-snug text-[#0F172A] hover:text-[#0E5A8A]"
                      >
                        {item.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemove(item.id)}
                        className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
                        aria-label={`Quitar ${item.name}`}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <span className="mt-0.5 block text-xs font-normal text-[#64748B]">
                      {item.brand}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E6EC] text-xs">
              <tr>
                <td className="py-3 pr-3 font-medium text-[#475569]">
                  Puntuación ({categoryUnit})
                </td>
                {items.map((item) => {
                  const isBest = item.benchmarkScore === maxScore;
                  const pct = maxScore > 0 ? Math.round((item.benchmarkScore / maxScore) * 100) : 0;
                  return (
                    <td key={item.id} className="py-3 px-3">
                      <span
                        className={`font-mono text-sm font-semibold tabular-nums ${
                          isBest ? 'text-[#0E5A8A]' : 'text-[#0F172A]'
                        }`}
                      >
                        {formatScore(item.benchmarkScore)}
                      </span>
                      <span className="ml-1.5 font-mono text-[11px] text-[#64748B] tabular-nums">
                        ({pct}%)
                      </span>
                    </td>
                  );
                })}
              </tr>
              <tr>
                <td className="py-3 pr-3 font-medium text-[#475569]">
                  Mejor precio total conocido
                </td>
                {items.map((item) => {
                  const isBest =
                    minPrice !== null && item.lowestTotalEur !== null && item.lowestTotalEur === minPrice;
                  const store = item.bestStoreId ? STORES[item.bestStoreId]?.shortName : null;
                  return (
                    <td key={item.id} className="py-3 px-3">
                      {item.lowestTotalEur !== null ? (
                        <div>
                          <span
                            className={`font-mono text-sm font-semibold tabular-nums ${
                              isBest ? 'text-[#15803D]' : 'text-[#0F172A]'
                            }`}
                          >
                            {formatEur(item.lowestTotalEur)}
                          </span>
                          {store && (
                            <span className="mt-0.5 block text-[11px] text-[#64748B]">
                              {store}
                            </span>
                          )}
                        </div>
                      ) : item.offerCount > 0 ? (
                        <span className="font-medium text-[#B45309]">Envío por confirmar</span>
                      ) : (
                        <span className="text-[#64748B]">Sin precio verificado</span>
                      )}
                    </td>
                  );
                })}
              </tr>
              <tr>
                <td className="py-3 pr-3 font-medium text-[#475569]">
                  Rendimiento por euro
                </td>
                {items.map((item) => {
                  const isBest =
                    maxRatio !== null &&
                    item.performancePerEuro !== null &&
                    item.performancePerEuro === maxRatio;
                  return (
                    <td key={item.id} className="py-3 px-3">
                      {item.performancePerEuro !== null ? (
                        <span
                          className={`font-mono text-sm tabular-nums ${
                            isBest ? 'font-semibold text-[#15803D]' : 'text-[#334155]'
                          }`}
                        >
                          {formatRatio(item.performancePerEuro)}
                        </span>
                      ) : (
                        <span className="text-[#94A3B8]">—</span>
                      )}
                    </td>
                  );
                })}
              </tr>
              <tr>
                <td className="py-3 pr-3 font-medium text-[#475569]">Ranking categoría</td>
                {items.map((item) => (
                  <td key={item.id} className="py-3 px-3 font-mono tabular-nums text-[#334155]">
                    #{item.categoryRankByScore} rendimiento
                    {item.categoryRankByValue !== null
                      ? ` · #${item.categoryRankByValue} valor`
                      : ''}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-3 pr-3 font-medium text-[#475569]">Métrica / Ref.</td>
                {items.map((item) => (
                  <td key={item.id} className="py-3 px-3 text-[#334155]">
                    {item.secondaryMetricValue}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-3 pr-3 font-medium text-[#475569]">Especificaciones</td>
                {items.map((item) => (
                  <td key={item.id} className="py-3 px-3 text-[#475569]">
                    {item.specs.length > 0 ? item.specs.join(' · ') : '—'}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-3 pr-3 font-medium text-[#475569]">Ofertas / Tiendas</td>
                {items.map((item) => (
                  <td key={item.id} className="py-3 px-3 font-mono tabular-nums text-[#334155]">
                    {item.offerCount} {item.offerCount === 1 ? 'oferta' : 'ofertas'} ·{' '}
                    {item.storeCount} {item.storeCount === 1 ? 'tienda' : 'tiendas'}
                  </td>
                ))}
              </tr>
              <tr>
                <td className="py-3 pr-3" />
                {items.map((item) => (
                  <td key={item.id} className="py-3 px-3">
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onSelectComponent(item);
                      }}
                      className="inline-flex min-h-[38px] items-center rounded-lg border border-[#CBD2DC] bg-white px-3 text-xs font-semibold text-[#0E5A8A] hover:border-[#0E5A8A] hover:bg-[#EAF2F8]"
                    >
                      Abrir ficha completa
                    </button>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
