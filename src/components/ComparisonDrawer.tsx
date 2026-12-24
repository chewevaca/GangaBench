import {X} from 'lucide-react';
import {ComponentWithStats} from '../types/hardware';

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
