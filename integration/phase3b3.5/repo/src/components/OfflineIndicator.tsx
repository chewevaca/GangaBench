import {WifiOff} from 'lucide-react';
import {useOnlineStatus} from '../hooks/useOnlineStatus';

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();

  if (isOnline) {
    return null;
  }

  return (
    <div
      role="status"
      className="fixed bottom-20 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2 text-xs font-medium text-[#92400E] shadow-md md:bottom-5"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0 text-[#B45309]" aria-hidden="true" />
      <span>Sin conexión · Mostrando datos guardados en caché</span>
    </div>
  );
}
