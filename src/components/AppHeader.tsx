import {ArrowLeft} from 'lucide-react';
import {HardwareCategory} from '../types/hardware';
import {CATEGORY_LIST} from '../data/stores';
import {PWAInstallButton} from './PWAInstallButton';

interface AppHeaderProps {
  activeCategory: HardwareCategory;
  onSelectCategory: (category: HardwareCategory) => void;
  selectedComponentName: string | null;
  onBack: () => void;
}

export function AppHeader({
  activeCategory,
  onSelectCategory,
  selectedComponentName,
  onBack,
}: AppHeaderProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-[#E2E6EC] bg-white/95 backdrop-blur-md">
      <div className="mx-auto flex h-12 max-w-6xl items-center justify-between gap-4 px-4 md:h-14 md:gap-8 md:px-6">
        <div
          className={
            selectedComponentName
              ? 'flex min-w-0 flex-1 items-center gap-2 md:flex-none'
              : 'flex min-w-0 items-center gap-2 shrink-0'
          }
        >
          {selectedComponentName ? (
            <>
              <button
                type="button"
                onClick={onBack}
                className="-ml-2 flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-[#0F172A] transition-colors hover:bg-[#F4F5F7] md:hidden"
                aria-label="Volver al ranking"
              >
                <ArrowLeft className="h-5 w-5" />
              </button>
              <span className="truncate font-display text-base font-bold tracking-tight text-[#0F172A] md:hidden">
                {selectedComponentName}
              </span>
              <button
                type="button"
                onClick={onBack}
                className="hidden whitespace-nowrap shrink-0 font-display text-lg font-bold tracking-tight text-[#0F172A] transition-colors hover:text-[#0E5A8A] md:inline-flex"
              >
                GangaBench
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => onSelectCategory(activeCategory)}
              className="whitespace-nowrap shrink-0 font-display text-lg font-bold tracking-tight text-[#0F172A]"
            >
              GangaBench
            </button>
          )}
        </div>

        <nav
          aria-label="Categorías de hardware"
          className="hidden items-center gap-6 md:flex"
        >
          {CATEGORY_LIST.map((category) => {
            const isActive = category.id === activeCategory;
            return (
              <button
                key={category.id}
                type="button"
                onClick={() => {
                  onSelectCategory(category.id);
                }}
                className={`relative h-14 whitespace-nowrap shrink-0 px-1 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E5A8A] focus-visible:ring-offset-2 ${
                  isActive
                    ? 'text-[#0E5A8A]'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
                aria-current={isActive ? 'page' : undefined}
              >
                {category.label}
                {isActive && (
                  <span
                    className="absolute inset-x-0 bottom-0 h-0.5 bg-[#0E5A8A]"
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="flex shrink-0 items-center">
          <PWAInstallButton />
        </div>
      </div>
    </header>
  );
}
