import {StoreId} from '../types/hardware';
import {STORES} from '../data/stores';

interface StoreBadgeProps {
  storeId: StoreId;
  size?: 'sm' | 'md';
}

export function StoreBadge({storeId, size = 'md'}: StoreBadgeProps) {
  const store = STORES[storeId];
  const dimensions = size === 'sm' ? 'h-7 w-7 text-[11px]' : 'h-9 w-9 text-xs';

  return (
    <div
      className={`flex shrink-0 items-center justify-center rounded-lg border border-[#E2E6EC] font-mono font-semibold tracking-tight ${dimensions}`}
      style={{
        backgroundColor: store.accentBgHex,
        color: store.accentHex,
      }}
      aria-hidden="true"
    >
      {store.monogram}
    </div>
  );
}
